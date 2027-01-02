#!/usr/bin/env python3
"""Run upstream WorldMirror 3 in PyTorch and export the tensors the WebGPU port is checked against.

    python export-reference.py --upstream <pinned source tree> --checkpoint model.safetensors --out <dir>

The output directory gets one little-endian .bin per tensor, manifest.json naming each tensor's
shape and dtype, and report.json saying what actually ran: the attention dtype observed inside the
attention calls, the serial windows, the number of windows per serial layer, the torch version and
the device. report.json is written even when the run fails, naming the phase it failed in.

Upstream casts attention inputs to bfloat16 at inference on every device. --attention f32 (the
default) keeps them float32, so the reference is the model's arithmetic without that rounding;
--attention upstream leaves the cast in, which is what stock upstream computes on CPU.
--serial-windows overrides the released 4096,2048 window sizes so a small input still exercises
several windows and a padded last window.
--weights f16 rounds the matrices to binary16 first, so a port that stores them that way can be
checked to float32 rounding; comparing an f16 export against an f32 one measures what that rounding
costs on its own.
"""
import argparse
import json
import sys
import time
import traceback
import types
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--upstream', required=True, help='directory holding worldmirror3/ and wm_common/')
parser.add_argument('--checkpoint', required=True)
parser.add_argument('--out', required=True)
parser.add_argument('--frames', type=int, default=2)
parser.add_argument('--height', type=int, default=96)
parser.add_argument('--width', type=int, default=128)
parser.add_argument('--seed', type=int, default=7)
parser.add_argument('--images', nargs='*', default=None, help='image files, resized to --width x --height')
parser.add_argument('--attention', choices=['f32', 'upstream'], default='f32')
parser.add_argument('--serial-windows', default=None, help='two comma-separated window sizes replacing 4096,2048')
parser.add_argument('--weights', choices=['f32', 'f16'], default='f32',
                    help="f16 rounds every matrix (name ends in .weight, rank >= 2) through binary16, as the WebGPU port stores them")
parser.add_argument('--layers', choices=['all', 'cached'], default='all', help='which aggregator layers to export')
parser.add_argument('--upstream-commit', default=None)
parser.add_argument('--checkpoint-sha256', default=None)
args = parser.parse_args()

out = Path(args.out)
out.mkdir(parents=True, exist_ok=True)
report = {
    'schema': 'kaminos.worldmirror3-reference.v0',
    'status': 'running', 'phase': 'import',
    'requested': {k: v for k, v in vars(args).items()},
    'declared': {'upstreamCommit': args.upstream_commit, 'checkpointSha256': args.checkpoint_sha256},
    'effective': {},
}
manifest = {}


def write_report():
    (out / 'report.json').write_text(json.dumps(report, indent=1))


def save(name, tensor):
    import numpy as np
    import torch
    t = tensor.detach().to('cpu')
    if t.dtype in (torch.int64, torch.int32, torch.bool):
        array, dtype = t.to(torch.int32).numpy().astype('<i4'), 'i32'
    else:
        array, dtype = t.to(torch.float32).numpy().astype('<f4'), 'f32'
    file = name.replace('/', '__') + '.bin'
    np.ascontiguousarray(array).tofile(out / file)
    manifest[name] = {'file': file, 'shape': list(array.shape), 'dtype': dtype}


try:
    sys.path.insert(0, str(Path(args.upstream).resolve()))
    # Optional upstream dependencies the model path never calls.
    for missing in ('cv2', 'triton', 'triton.language'):
        try:
            __import__(missing)
        except Exception:
            sys.modules[missing] = types.ModuleType(missing)
    import numpy as np
    import torch
    import yaml
    from safetensors.torch import load_file

    torch.manual_seed(args.seed)
    torch.set_grad_enabled(False)

    report['phase'] = 'build'
    from worldmirror3.models.worldmirror import WorldMirror
    from worldmirror3.models.layers.dinov3.attention import DinoV3SelfAttention
    import worldmirror3.models.layers.dinov3.attention as attention_module

    config_path = Path(args.upstream) / 'worldmirror3/configs/model.yaml'
    config = yaml.safe_load(config_path.read_text())['model']
    if args.serial_windows:
        config['serial_patch_size'] = [int(v) for v in args.serial_windows.split(',')]
    model = WorldMirror(**config)
    state = load_file(str(Path(args.checkpoint).expanduser()), device='cpu')
    expected = model.state_dict()
    missing = [k for k in expected if k not in state]
    mismatch = [k for k in expected if k in state and expected[k].shape != state[k].shape]
    if missing or mismatch:
        raise ValueError(f'checkpoint is incompatible: missing={missing[:8]} mismatch={mismatch[:8]}')
    rounded = 0
    if args.weights == 'f16':
        for key in expected:
            if key.endswith('.weight') and state[key].dim() >= 2:
                state[key] = state[key].half().float()
                rounded += 1
    model.load_state_dict({k: state[k] for k in expected}, strict=True)
    del state, expected
    model.eval().requires_grad_(False)

    if args.attention == 'f32':
        DinoV3SelfAttention._flash_dtype = lambda self, ref: ref.dtype

    # Record what the attention calls actually received.
    observed = {'dtypes': {}, 'calls': 0}
    dense = attention_module.dense

    def dense_observed(q, k, v, *a, **kw):
        observed['calls'] += 1
        key = str(q.dtype).replace('torch.', '')
        observed['dtypes'][key] = observed['dtypes'].get(key, 0) + 1
        return dense(q, k, v, *a, **kw)

    attention_module.dense = dense_observed

    report['phase'] = 'inputs'
    F, H, W = args.frames, args.height, args.width
    if H % 16 or W % 16:
        raise ValueError('height and width must be multiples of 16')
    if args.images:
        from PIL import Image
        if len(args.images) != F:
            raise ValueError(f'{len(args.images)} images for {F} frames')
        frames = []
        for path in args.images:
            with Image.open(path) as source:
                image = source.convert('RGB').resize((W, H), Image.Resampling.BICUBIC)
            frames.append(torch.from_numpy(np.asarray(image, dtype=np.float32) / 255.0).permute(2, 0, 1))
        images = torch.stack(frames)[None]
    else:
        # Smooth seeded content: each frame is a shifted view of one low-frequency field plus noise.
        generator = torch.Generator().manual_seed(args.seed)
        yy, xx = torch.meshgrid(torch.linspace(0, 1, H), torch.linspace(0, 1, W), indexing='ij')
        frames = []
        for f in range(F):
            phase = 0.35 * f
            channels = [0.5 + 0.25 * torch.sin(6.0 * xx + phase + c) * torch.cos(5.0 * yy - 0.5 * c + phase)
                        + 0.15 * torch.sin(17.0 * (xx + yy) + 2.0 * c) for c in range(3)]
            frame = torch.stack(channels) + 0.05 * torch.randn(3, H, W, generator=generator)
            frames.append(frame.clamp(0, 1))
        images = torch.stack(frames)[None]
    images = images.to(torch.float32).contiguous()
    save('input/images', images[0])

    report['phase'] = 'hooks'
    aggregator = model.visual_geometry_transformer.aggregator
    # Keep every cached layer instead of offloading all but the DPT layers.
    aggregator.eval_keep_cached_indices = None
    cached = sorted(int(i) for i in aggregator.cached_layer_indices)
    wanted = set(range(aggregator.depth)) if args.layers == 'all' else set(cached)

    encoder_forward = aggregator.patch_embed.forward

    def encoder_observed(x):
        result = encoder_forward(x)
        save('encoder/patch_tokens', result['x_norm_patchtokens'])
        return result

    aggregator.patch_embed.forward = encoder_observed

    run_frame_block = aggregator._run_frame_block

    def frame_observed(tokens, batch_size, num_frames, num_tokens, embed_dim, block_idx, rope):
        if block_idx == 0:
            save('aggregator/input_tokens', tokens.reshape(num_frames, num_tokens, embed_dim))
        elif block_idx - 1 in wanted:
            save(f'aggregator/layer{block_idx - 1:02d}/inter', tokens.reshape(num_frames, num_tokens, embed_dim))
        result = run_frame_block(tokens, batch_size, num_frames, num_tokens, embed_dim, block_idx, rope)
        if block_idx in wanted:
            save(f'aggregator/layer{block_idx:02d}/frame', result[0].reshape(num_frames, num_tokens, embed_dim))
        return result

    aggregator._run_frame_block = frame_observed

    aggregator_forward = aggregator.forward

    def aggregator_observed(*a, **kw):
        outputs, patch_start, extra = aggregator_forward(*a, **kw)
        # The last layer has no following frame block to observe its output.
        final = outputs[-1]
        width = final.shape[-1] // 2
        save(f'aggregator/layer{aggregator.depth - 1:02d}/inter', final[0, ..., width:])
        return outputs, patch_start, extra

    aggregator.forward = aggregator_observed

    serial ={'windowsByLayer': {}, 'updates': {}}
    provider = aggregator._serial_provider

    def provider_observed(payload, images_5d, patch_grid, block_idx, **kw):
        orders = provider(payload, images_5d, patch_grid, block_idx, **kw)
        serial['updates'][int(block_idx)] = None if orders is None else len(orders)
        if orders is not None:
            for index, (order, inverse) in enumerate(orders):
                save(f'serial/layer{int(block_idx):02d}/order{index}', order[0])
        return orders

    aggregator._serial_provider = provider_observed

    compute_geometry = model._compute_layer_geometry

    def geometry_observed(payload, images_5d, patch_grid, block_idx, **kw):
        geometry = compute_geometry(payload, images_5d, patch_grid, block_idx, **kw)
        if geometry is not None:
            save(f'serial/layer{int(block_idx):02d}/world_xyz', geometry['world_xyz'][0])
        return geometry

    model._compute_layer_geometry = geometry_observed

    camera_calls = []
    camera_forward = model.cam_head.forward

    def camera_observed(feat_seq, extra_cam_tokens=None):
        result = camera_forward(feat_seq, extra_cam_tokens=extra_cam_tokens)
        last = result[-1]
        camera_calls.append(last['primary'] if isinstance(last, dict) else last)
        return result

    model.cam_head.forward = camera_observed

    for key, probe in model.depth_head_aux.items():
        def probe_observed(token_list, images, patch_start_idx, _forward=probe.forward, _key=key):
            depth, confidence = _forward(token_list, images=images, patch_start_idx=patch_start_idx)
            save(f'probe/{_key}/depth', depth[0, ..., 0])
            save(f'probe/{_key}/confidence', confidence[0])
            return depth, confidence
        probe.forward = probe_observed

    serial_forward = DinoV3SelfAttention.compute_serial_attention
    serial_layer = {'next': 0}
    serial_layers = list(aggregator.serial_layers)

    def serial_observed(self, x, order, inverse, patch_size, patch_start, **kw):
        layer = serial_layers[serial_layer['next']]
        serial_layer['next'] += 1
        m = x.shape[1] * (x.shape[2] - patch_start)
        window = int(patch_size)
        if window <= 0 or window >= m:
            window = m
        serial['windowsByLayer'][layer] = {'window': window, 'windows': (m + window - 1) // window,
                                           'pad': ((m + window - 1) // window) * window - m}
        return serial_forward(self, x, order, inverse, patch_size, patch_start, **kw)

    DinoV3SelfAttention.compute_serial_attention = serial_observed

    head = model.depth_head
    dpt = {}

    def keep(name):
        def hook(_module, _inputs, output):
            dpt[name] = output.detach().clone()
        return hook

    for index in range(4):
        head.projects[index].register_forward_hook(keep(f'dpt/project{index}'))
        head.resize_layers[index].register_forward_hook(keep(f'dpt/resize{index}'))
        getattr(head.scratch, f'layer{index + 1}_rn').register_forward_hook(keep(f'dpt/layer{index + 1}_rn'))
        getattr(head.scratch, f'refinenet{index + 1}').register_forward_hook(keep(f'dpt/refinenet{index + 1}'))
    head.scratch.output_conv1.register_forward_hook(keep('dpt/output_conv1'))
    head.scratch.output_conv2.register_forward_hook(keep('dpt/output_conv2'))

    report['phase'] = 'forward'
    started = time.time()
    outputs = model({'img': images}, cond_flags=[0, 0, 0], is_inference=True)
    elapsed = time.time() - started

    report['phase'] = 'export'
    for name, tensor in dpt.items():
        save(name, tensor)
    save('output/depth', outputs['depth'][0, ..., 0])
    save('output/confidence', outputs['depth_conf'][0])
    save('output/camera_poses', outputs['camera_poses'][0])
    save('output/camera_intrinsics', outputs['camera_intrs'][0])
    # Camera head calls in order: one per serial update layer, then the final one.
    for index, vector in enumerate(camera_calls):
        label = f'layer{aggregator.serial_update_layers[index]:02d}' if index < len(aggregator.serial_update_layers) else 'final'
        save(f'camera/{label}/vector', vector[0] if vector.dim() == 3 else vector)

    report['effective'] = {
        'torch': torch.__version__,
        'device': str(images.device),
        'attentionDtypes': observed['dtypes'],
        'weights': args.weights,
        'matricesRoundedToF16': rounded,
        'attentionCalls': observed['calls'],
        'serialWindowsConfigured': {str(k): v for k, v in sorted(aggregator._serial_ps_by_update_layer.items())},
        'serialLayers': {str(k): v for k, v in sorted(serial['windowsByLayer'].items())},
        'serialUpdates': {str(k): v for k, v in sorted(serial['updates'].items())},
        'frames': F, 'height': H, 'width': W,
        'patchTokenStart': int(aggregator.patch_token_start),
        'cachedLayers': cached,
        'registerLayers': [i for i, kind in enumerate(aggregator.inter_frame_attention_types) if kind == 'register'],
        'forwardSeconds': elapsed,
        'tensors': len(manifest),
    }
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=1))
    report['status'] = 'complete'
    report['phase'] = 'done'
    write_report()
    print(json.dumps(report['effective'], indent=1))
except Exception as error:  # noqa: BLE001 - the report must name the failing phase
    report['status'] = 'failed'
    report['error'] = f'{type(error).__name__}: {error}'
    report['traceback'] = traceback.format_exc()
    write_report()
    print(report['traceback'], file=sys.stderr)
    sys.exit(1)
