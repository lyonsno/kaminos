"""Prepare original checkpoints for browser generation without a model forward.

The only MLX operations are the small established RoPE/activation tables.
Checkpoint tensors are converted one at a time, retaining the existing F32 ABI
and lossless BF16/F16 storage. This module is invoked by pack-generation.py.
"""
import argparse
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import re
import struct
import subprocess
import sys

import numpy as np

from checkpoint_profiles import expanded_flow_specs


def digest(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def read_header(path):
    with Path(path).open('rb') as file:
        size = struct.unpack('<Q', file.read(8))[0]
        header = json.loads(file.read(size))
    return header, 8 + size


def decode(raw, dtype, shape):
    types = {'F32': '<f4', 'F16': '<f2', 'BF16': '<u2'}
    if dtype not in types or len(raw) != math.prod(shape) * np.dtype(types[dtype]).itemsize:
        raise ValueError('complete F32/F16/BF16 checkpoint tensor required')
    values = np.frombuffer(raw, dtype=types[dtype])
    if dtype == 'BF16':
        values = (values.astype('<u4') << 16).view('<f4')
    return values.astype('<f4', copy=False).reshape(shape)


def write_tensor(out, name, values, encoding=None, **provenance):
    values = np.ascontiguousarray(values, dtype='<f4')
    raw = values.tobytes()
    row = {'file': name + '.f32', 'shape': list(values.shape), 'dtype': 'float32',
           'byteLength': len(raw), 'sha256': hashlib.sha256(raw).hexdigest(), **provenance}
    if encoding:
        stored = ((values.view('<u4') >> 16).astype('<u2') if encoding == 'bf16-le'
                  else values.astype('<f2'))
        check = decode(stored.tobytes(), 'BF16' if encoding == 'bf16-le' else 'F16', values.shape)
        if check.tobytes() != raw:
            raise ValueError('lossless storage round trip required: ' + name)
        raw = stored.tobytes()
        row['storage'] = {'encoding': encoding, 'file': name + '.' + encoding,
                          'byteLength': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
    target = out / row.get('storage', row)['file']
    temporary = target.with_name(target.name + '.partial')
    temporary.write_bytes(raw)
    temporary.replace(target)
    return row


def flow_mapping():
    spec = importlib.util.spec_from_file_location('trellis_flow_maps', Path(__file__).with_name('export-sparse-flow.py'))
    maps = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(maps)
    return {**{'prefix.' + k: v for k, v in maps.PREFIX_KEYS.items()},
            **{f'block{i}.{k}': f'blocks.{i}.{v}' for i in range(30) for k, v in maps.BLOCK_KEYS.items()},
            'terminal.weight': 'out_layer.weight', 'terminal.bias': 'out_layer.bias'}


DINO_PREFIX = {'patchProjection': 'embeddings.patch_embeddings.weight',
               'patchBias': 'embeddings.patch_embeddings.bias', 'classToken': 'embeddings.cls_token',
               'registerTokens': 'embeddings.register_tokens'}
DINO_LAYER = {'norm1Weight': 'norm1.weight', 'norm1Bias': 'norm1.bias',
              'qWeight': 'attention.q_proj.weight', 'qBias': 'attention.q_proj.bias',
              'kWeight': 'attention.k_proj.weight', 'vWeight': 'attention.v_proj.weight',
              'vBias': 'attention.v_proj.bias', 'oWeight': 'attention.o_proj.weight',
              'oBias': 'attention.o_proj.bias', 'layerScale1': 'layer_scale1.lambda1',
              'norm2Weight': 'norm2.weight', 'norm2Bias': 'norm2.bias',
              'mlpUpWeight': 'mlp.up_proj.weight', 'mlpUpBias': 'mlp.up_proj.bias',
              'mlpDownWeight': 'mlp.down_proj.weight', 'mlpDownBias': 'mlp.down_proj.bias',
              'layerScale2': 'layer_scale2.lambda1'}


def decoder_layout(key, values):
    if values.ndim == 5 and values.shape[2] == values.shape[3] == values.shape[4] and values.shape[2] <= 7:
        values = values.transpose(0, 2, 3, 4, 1)
    if key.startswith('blocks.'):
        values = values.astype('<f2').astype('<f4')
    return values


def decoder_key(key):
    return re.sub(r'(blocks\.\d+\.\d+\.mlp)\.([02])', r'\1_\2', key)


def image_encoder_identity(identity, config):
    return {**identity, 'id': 'facebook/dinov3-vitl16-pretrain-lvd1689m',
            'config': config, 'files': {}}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    for name in ['repo-root', 'source-root', 'trellis-snapshot', 'dino-snapshot', 'occupancy-checkpoint', 'out']:
        p.add_argument('--' + name, type=Path, required=True)
    p.add_argument('--expected-commit', required=True)
    p.add_argument('--expected-source-commit', required=True)
    p.add_argument('--pipeline-type', choices=['512', '1024_cascade'], default='512')
    p.add_argument('--steps', type=int, help='Explicit sampler steps; otherwise use original pipeline defaults')
    a = p.parse_args(argv)
    a.out = a.out.resolve()
    # Reject unsafe output locations before mkdir or any failure-report write.
    # An invalid destination cannot receive a report; stderr carries this phase.
    for path in [a.trellis_snapshot, a.dino_snapshot, a.occupancy_checkpoint.parent, a.source_root, a.repo_root]:
        source_path = path.resolve()
        if a.out == source_path or a.out in source_path.parents or source_path in a.out.parents:
            print(json.dumps({'status': 'failed', 'phase': 'output-admission', 'modelCalls': 0,
                              'error': 'output must be outside source/checkpoint trees'}), file=sys.stderr)
            raise SystemExit(1)
    a.out.mkdir(parents=True, exist_ok=True)
    invocation = {k: str(v.resolve()) if isinstance(v, Path) else v for k, v in vars(a).items()}
    previous = a.out / 'manifest.json'
    if previous.is_file() and json.loads(previous.read_text()).get('preparationInvocation') != invocation:
        failure = {'status': 'failed', 'phase': 'output-admission', 'modelCalls': 0,
                   'error': 'Output belongs to another preparation; choose a separate --out directory',
                   'preparationInvocation': invocation}
        (a.out / 'preparation-failure.json').write_text(json.dumps(failure, indent=2) + '\n')
        raise SystemExit(failure['error'])
    m = {'schema': 'trellis2.generation-inputs.v0', 'status': 'failed', 'phase': 'checkpoint-admission',
         'preparationRoute': 'original-safetensors-lossless-storage', 'modelCalls': 0,
         'preparationInvocation': invocation,
         'tensors': {}, 'models': {}, 'pipelineType': a.pipeline_type,
         'meshResolution': 512 if a.pipeline_type == '512' else 1024, 'seed': 42,
         'comparison': 'Checkpoint preparation only; no source RNG or numerical-fidelity claim'}
    try:
        pipeline_file = a.trellis_snapshot / 'pipeline.json'
        pipeline = json.loads(pipeline_file.read_text())['args']
        stems = ['ss_flow_img_dit_1_3B_64_bf16', 'slat_flow_img2shape_dit_1_3B_512_bf16',
                 'shape_dec_next_dc_f16c32_fp16', 'tex_dec_next_dc_f16c32_fp16',
                 *(row[1] for row in expanded_flow_specs(a.pipeline_type))]
        required = [*(a.trellis_snapshot / 'ckpts' / (stem + suffix) for stem in stems for suffix in ['.json', '.safetensors']),
                    *(a.dino_snapshot / name for name in ['model.safetensors', 'config.json', 'preprocessor_config.json']),
                    a.occupancy_checkpoint, a.occupancy_checkpoint.with_suffix('.json')]
        for file in required:
            if not file.is_file():
                raise FileNotFoundError('Required original checkpoint file is missing: ' + str(file))
        if a.steps is not None and a.steps < 1:
            raise ValueError('positive sampler step count required')
        m['phase'] = 'source-identity'
        def source(root, expected):
            git = lambda *v: subprocess.check_output(['git', '-C', str(root), *v], text=True).strip()
            identity = {'root': str(root.resolve()), 'commit': git('rev-parse', 'HEAD'), 'dirty': git('status', '--porcelain')}
            if identity['commit'] != expected or identity['dirty']:
                raise ValueError('clean exact producer and table source required: ' + str(root))
            return identity
        m['producer'] = source(a.repo_root, a.expected_commit)
        m['producer']['scriptSha256'] = digest(__file__)
        m['tableSource'] = source(a.source_root, a.expected_source_commit)
        for name in ['trellmlx/models/dinov3.py', 'trellmlx/sparse_flow_rope.py', 'trellmlx/modules/rope.py',
                     'trellmlx/decoder_turing_silu.py', 'trellmlx/models/source_cuda_bf16_gelu_tanh_table.npy']:
            m['tableSource'][name] = digest(a.source_root / name)
        m['pipeline'] = {'path': str(pipeline_file.resolve()), 'sha256': digest(pipeline_file),
                         'defaultPipelineType': pipeline['default_pipeline_type']}
        if pipeline['default_pipeline_type'] != '1024_cascade':
            raise ValueError('canonical TRELLIS.2 pipeline required')
        def save(name, values, encoding=None, **extra):
            m['tensors'][name] = write_tensor(a.out, name, values, encoding, **extra)
            return name
        def checkpoint(path, mapping, transform=lambda key, v: v, ignored=()):
            header, offset = read_header(path)
            keys = set(header) - {'__metadata__'}
            if set(mapping.values()) != keys - set(ignored) or not set(ignored) <= keys:
                raise ValueError('complete exact checkpoint parameter coverage required: ' + str(path))
            identity = {'path': str(path.absolute()), 'resolvedPath': str(path.resolve()), 'sha256': digest(path),
                        'format': 'safetensors', 'ignoredParameters': list(ignored)}
            rows = {}
            with path.open('rb') as file:
                for name, key in mapping.items():
                    row = header[key]; start, end = row['data_offsets']
                    file.seek(offset + start); raw = file.read(end - start)
                    values = transform(key, decode(raw, row['dtype'], row['shape']))
                    if not np.isfinite(values).all():
                        raise ValueError('finite checkpoint weights required: ' + key)
                    encoding = 'bf16-le' if row['dtype'] == 'BF16' else 'f16-le' if row['dtype'] == 'F16' or key.startswith('blocks.') and transform == decoder_layout else None
                    rows[name] = save(name, values, encoding, checkpointKey=key, checkpointDtype=row['dtype'],
                                      checkpointTensorSha256=hashlib.sha256(raw).hexdigest())
            print(json.dumps({'phase': m['phase'], 'checkpoint': path.name, 'tensorCount': len(rows)}), flush=True)
            return rows, identity
        m['phase'] = 'mathematical-tables'
        sys.path.insert(0, str(a.source_root.resolve()))
        import mlx.core as mx
        from trellmlx.sparse_flow_rope import build_sparse_flow_rope_phases
        from trellmlx.decoder_turing_silu import silu
        bits = np.load(a.source_root / 'trellmlx/models/source_cuda_bf16_gelu_tanh_table.npy', allow_pickle=False)
        if bits.dtype != np.uint16 or bits.shape != (65536,):
            raise ValueError('complete source BF16 GELU table required')
        gelu = save('shared.gelu', (bits.astype('<u4') << 16).view('<f4'))
        half = mx.array(np.arange(65536, dtype=np.uint16).view(np.float16))
        table = silu(half); phases = build_sparse_flow_rope_phases(16, 128)
        mx.eval(table, phases)
        silu_name = save('shared.silu', np.asarray(table, dtype='<f4'))
        phase_name = save('sparse.phases', np.asarray(phases, dtype='<f4'))
        m['tableSource']['mlxVersion'] = mx.__version__
        m['phase'] = 'dino-checkpoint'
        config = json.loads((a.dino_snapshot / 'config.json').read_text())
        for key, expected in {'hidden_size': 1024, 'num_attention_heads': 16, 'num_hidden_layers': 24,
                              'patch_size': 16, 'num_register_tokens': 4, 'intermediate_size': 4096,
                              'rope_theta': 100, 'key_bias': False, 'use_gated_mlp': False}.items():
            if config.get(key) != expected:
                raise ValueError('canonical DINOv3 ViT-L/16 config required: ' + key)
        mapping = {**{'dino.' + k: v for k, v in DINO_PREFIX.items()},
                   **{f'dino.layer{i}.{k}': f'layer.{i}.{v}' for i in range(24) for k, v in DINO_LAYER.items()}}
        rows, identity = checkpoint(a.dino_snapshot / 'model.safetensors', mapping,
            lambda k, v: v.transpose(0, 2, 3, 1) if k == DINO_PREFIX['patchProjection'] else v,
            ignored=('embeddings.mask_token', 'norm.weight', 'norm.bias'))
        # TRELLIS conditioning uses all tokens and a final non-affine norm. The
        # checkpoint's affine norm and masked-pretraining token are not applied.
        identity = image_encoder_identity(identity, config)
        for name in ['model.safetensors', 'config.json', 'preprocessor_config.json']:
            file = a.dino_snapshot / name
            identity['files'][name] = {'path': str(file.absolute()), 'sha256': identity['sha256'] if name == 'model.safetensors' else digest(file),
                                       'byteLength': file.stat().st_size}
        m['dino'] = {'identity': identity, 'prefix': {k: rows['dino.' + k] for k in DINO_PREFIX},
                     'layers': [{k: rows[f'dino.layer{i}.{k}'] for k in DINO_LAYER} for i in range(24)]}
        inv_freq = 1.0 / (config['rope_theta'] ** np.arange(0, 1, 4 / 64, dtype=np.float32))
        coords = (np.arange(.5, 32) / 32) * 2 - 1
        y, x = np.meshgrid(coords, coords, indexing='ij')
        grid = np.stack([y.ravel(), x.ravel()], axis=-1)
        angles = np.tile((2 * math.pi * grid[:, :, None] * inv_freq[None, None, :]).reshape(1024, -1), 2)
        for key, values in [('ropeCos', np.cos(angles)), ('ropeSin', np.sin(angles))]:
            m['dino']['prefix'][key] = save('dino.' + key, values)
        m['phase'] = 'flow-checkpoints'
        specs = [('sparseFlow', 'ss_flow_img_dit_1_3B_64_bf16', 16, 'sparse_structure_sampler'),
                 ('lowResolutionShape', 'slat_flow_img2shape_dit_1_3B_512_bf16', 32, 'shape_slat_sampler'),
                 *expanded_flow_specs(a.pipeline_type)]
        mapping = flow_mapping()
        for role, stem, resolution, sampler in specs:
            file = a.trellis_snapshot / 'ckpts' / (stem + '.safetensors')
            config = json.loads(file.with_suffix('.json').read_text())['args']
            for key, value in {'resolution': resolution, 'model_channels': 1536, 'cond_channels': 1024, 'num_blocks': 30, 'num_heads': 12}.items():
                if config.get(key) != value:
                    raise ValueError('canonical flow config required: ' + role + '.' + key)
            sampler_config = pipeline[sampler]; params = sampler_config['params']
            config = {'channels': 1536, 'heads': 12, 'contextChannels': 1024, 'contextRows': 1029,
                      'hidden': 8192, 'frequencyDim': 256, 'numBlocks': 30,
                      'steps': a.steps if a.steps is not None else params['steps'], 'guidanceStrength': params['guidance_strength'],
                      'guidanceRescale': params['guidance_rescale'], 'guidanceInterval': params['guidance_interval'],
                      'rescaleT': params['rescale_t'], 'sigmaMin': sampler_config['args']['sigma_min']}
            rows, identity = checkpoint(file, {role + '.' + k: v for k, v in mapping.items()})
            m['models'][role] = {'config': config, 'identity': identity,
                                  'tensors': {k: rows[role + '.' + k] for k in mapping}}
            m['models'][role]['tensors']['gelu'] = gelu
        if a.steps is not None:
            m['samplingSteps'] = a.steps
        m['models']['sparseFlow']['phases'] = phase_name
        m['phase'] = 'occupancy-checkpoint'
        config = json.loads(a.occupancy_checkpoint.with_suffix('.json').read_text())['args']
        config = {'resolution': 16, 'latentChannels': config['latent_channels'], 'outChannels': config['out_channels'],
                  'channels': config['channels'], 'numResBlocks': config['num_res_blocks'],
                  'numResBlocksMiddle': config['num_res_blocks_middle']}
        header, _ = read_header(a.occupancy_checkpoint)
        rows, identity = checkpoint(a.occupancy_checkpoint, {'occupancy.' + k: k for k in header if k != '__metadata__'})
        m['models']['occupancyDecoder'] = {'config': config, 'identity': identity,
                                         'tensors': {k[len('occupancy.'):]: v for k, v in rows.items()}}
        m['phase'] = 'decoder-checkpoints'
        for role, stem, mode in [('shapeDecoder', 'shape_dec_next_dc_f16c32_fp16', 'shape'),
                                 ('textureDecoder', 'tex_dec_next_dc_f16c32_fp16', 'texture')]:
            file = a.trellis_snapshot / 'ckpts' / (stem + '.safetensors')
            config = json.loads(file.with_suffix('.json').read_text())['args']
            if config['model_channels'] != [1024, 512, 256, 128, 64] or config['num_blocks'] != [4, 16, 8, 4, 0] or config['latent_channels'] != 32 or config['use_fp16'] is not True:
                raise ValueError('canonical source FP16 decoder required: ' + role)
            header, _ = read_header(file)
            rows, identity = checkpoint(file, {role + '.' + decoder_key(k): k for k in header if k != '__metadata__'}, decoder_layout)
            m['models'][role] = {'config': {'latentChannels': 32, 'channels': config['model_channels'],
                'numBlocks': config['num_blocks'], 'resolution': m['meshResolution'] // 16, 'mode': mode},
                'identity': identity, 'siluTable': silu_name,
                'tensors': {k[len(role) + 1:]: v for k, v in rows.items()}}
        m['phase'] = 'package-admission'
        # Use the actual browser contract, including every model's tensor shape.
        candidate = a.out / 'candidate.json'
        candidate.write_text(json.dumps({**m, 'status': 'succeeded', 'phase': None}) + '\n')
        command = ['node', '--input-type=module', '-e',
                   "import fs from 'node:fs';import {pathToFileURL} from 'node:url';"
                   "const {validateGenerationCheckpoints}=await import(pathToFileURL(process.argv[1]));"
                   "validateGenerationCheckpoints(JSON.parse(fs.readFileSync(process.argv[2])));",
                   str(a.repo_root / 'models/trellis2/generation-inputs.js'), str(candidate)]
        subprocess.run(command, check=True, capture_output=True, text=True)
        source(a.repo_root, a.expected_commit); source(a.source_root, a.expected_source_commit)
        m.update(status='succeeded', phase=None)
    except Exception as error:
        m['error'] = {'class': type(error).__name__, 'message': str(error),
                      **({'stderr': error.stderr} if isinstance(error, subprocess.CalledProcessError) else {})}
        print(json.dumps(m['error']), file=sys.stderr)
    finally:
        (a.out / 'manifest.json').write_text(json.dumps(m, indent=2) + '\n')
    if m['status'] != 'succeeded':
        raise SystemExit(1)
    print(json.dumps({'status': m['status'], 'manifest': str(a.out / 'manifest.json'),
                      'tensorCount': len(m['tensors']), 'modelCalls': 0}))
