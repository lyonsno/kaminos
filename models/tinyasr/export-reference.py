#!/usr/bin/env python3
"""Native references for the TinyASR Zipformer port, computed with TinyASR's own model code.

The model code is not vendored. Pass --code-dir pointing at `train/zipformer_v9a` from
https://huggingface.co/TelegramMessenger/TinyASR (Apache-2.0). It needs torch and torchaudio; the full mode also
needs soundfile and safetensors.

  tiny:  a small random-weight model of the same architecture, written as one JSON fixture
         (weights, input features, per-stage outputs, greedy TDT tokens) for the committed tests.
  full:  the published float32 checkpoint on a 16 kHz mono wav, written as per-tensor .bin files
         plus manifest.json for local parity runs.

  python3 export-reference.py tiny --code-dir <zipformer_v9a> --out tests/fixtures/tinyasr-zipformer-tiny.json
  python3 export-reference.py full --code-dir <zipformer_v9a> --checkpoint model.safetensors \
      --tokens tokens.json --wav clip.wav --out <dir> [--lang 0] [--chunk -1] [--left-context-chunks -1]
"""
import argparse, base64, hashlib, json, math, os, sys, types

import numpy as np
import torch
import torch.nn as nn


def load_model_code(code_dir):
    """Imports their modules with the two training-only dependencies replaced by their closed forms."""
    k2 = types.ModuleType("k2")
    zero = lambda x: torch.zeros((), dtype=x.dtype)
    k2.swoosh_l_forward = lambda x: torch.logaddexp(zero(x), x - 4.0) - 0.08 * x - 0.035
    k2.swoosh_r_forward = lambda x: torch.logaddexp(zero(x), x - 1.0) - 0.08 * x - 0.313261687
    k2.swoosh_l, k2.swoosh_r = k2.swoosh_l_forward, k2.swoosh_r_forward
    icefall, utils = types.ModuleType("icefall"), types.ModuleType("icefall.utils")
    utils.torch_autocast = lambda device_type="cuda", **kw: torch.amp.autocast(device_type=device_type, **kw)
    icefall.utils = utils
    sys.modules.update({"k2": k2, "icefall": icefall, "icefall.utils": utils})
    sys.path.append(code_dir)  # appended, so the standard library wins a name clash
    from decoder import Decoder
    from joiner import Joiner
    from subsampling import Conv2dSubsampling
    from zipformer import Zipformer2
    return Conv2dSubsampling, Zipformer2, Decoder, Joiner


def build(code, cfg):
    Conv2dSubsampling, Zipformer2, Decoder, Joiner = code
    dims = cfg["encoder_dim"]
    embed = Conv2dSubsampling(in_channels=cfg["feature_dim"], out_channels=dims[0], dropout=0.0,
                              layer1_channels=cfg["embed_channels"][0], layer2_channels=cfg["embed_channels"][1],
                              layer3_channels=cfg["embed_channels"][2])
    encoder = Zipformer2(
        output_downsampling_factor=2, downsampling_factor=tuple(cfg["downsampling_factor"]),
        num_encoder_layers=tuple(cfg["num_encoder_layers"]), encoder_dim=tuple(dims),
        encoder_unmasked_dim=tuple(min(d, dims[0]) for d in dims), query_head_dim=(cfg["query_head_dim"],),
        pos_head_dim=(cfg["pos_head_dim"],), value_head_dim=(cfg["value_head_dim"],), pos_dim=cfg["pos_dim"],
        num_heads=tuple(cfg["num_heads"]), feedforward_dim=tuple(cfg["feedforward_dim"]),
        cnn_module_kernel=tuple(cfg["cnn_module_kernel"]), dropout=0.0, warmup_batches=4000.0, causal=True,
        chunk_size=(16, 32, 64, -1), left_context_frames=(64, 128, 256, -1))
    decoder = Decoder(vocab_size=cfg["vocab"], decoder_dim=cfg["decoder_dim"], blank_id=0, context_size=cfg["context"],
                      lstm_hidden=cfg["lstm_hidden"])
    joiner = Joiner(encoder_dim=max(dims), decoder_dim=cfg["decoder_dim"], joiner_dim=cfg["joiner_dim"],
                    vocab_size=cfg["vocab"], num_durations=len(cfg["durations"]))
    lang_embed = nn.Embedding(16, dims[0])
    parts = {"encoder_embed": embed, "encoder": encoder, "decoder": decoder, "joiner": joiner, "lang_embed": lang_embed}
    for m in parts.values():
        m.eval()
    return parts


def forward(parts, cfg, feats, lang, chunk, left_chunks, save, allowed=None):
    embed, encoder, decoder, joiner = parts["encoder_embed"], parts["encoder"], parts["decoder"], parts["joiner"]
    hooks = []

    def hook(name):
        def fn(_m, _inp, out):
            save(name, out[0] if isinstance(out, tuple) else out)
        return fn

    for idx in (3, 6, 9):
        hooks.append(embed.conv[idx].register_forward_hook(hook(f"embed.conv{idx}")))
    hooks.append(embed.convnext.register_forward_hook(hook("embed.convnext")))
    for i, stack in enumerate(encoder.encoders):
        hooks.append(stack.register_forward_hook(hook(f"stack{i}")))
        inner = stack.encoder if hasattr(stack, "encoder") else stack
        if hasattr(stack, "downsample"):
            hooks.append(stack.downsample.register_forward_hook(hook(f"stack{i}.downsample")))
        hooks.append(inner.encoder_pos.register_forward_hook(hook(f"stack{i}.pos_emb")))
        for j, layer in enumerate(inner.layers):
            hooks.append(layer.register_forward_hook(hook(f"stack{i}.layer{j}")))
            if j == 0:
                for sub in ("self_attn_weights", "feed_forward1", "nonlin_attention", "self_attn1", "conv_module1",
                            "feed_forward2", "bypass_mid", "self_attn2", "conv_module2", "feed_forward3", "norm", "bypass"):
                    hooks.append(getattr(layer, sub).register_forward_hook(hook(f"stack{i}.layer0.{sub}")))
    save("features", feats)
    x, x_lens = embed(feats.unsqueeze(0), torch.tensor([feats.shape[0]]))
    save("embed", x[0])
    x = x + parts["lang_embed"](torch.tensor([lang])).unsqueeze(1)
    save("encoder_in", x[0])
    encoder._force_chunk = (chunk, left_chunks)
    enc, _ = encoder(x.permute(1, 0, 2), x_lens, None)
    enc = enc.permute(1, 0, 2)[0]
    save("encoder_out", enc)
    for h in hooks:
        h.remove()

    # Greedy TDT search as in TinyASR's runtime (greedy_tdt in src/model.rs): a blank advances by the best
    # duration of at least one frame; a token by the best duration, and after five zero-duration tokens in a
    # row by one frame.
    durations, ctx_size = cfg["durations"], cfg["context"]
    hyp, hist, t, run, steps = [], [0], 0, 0, []
    enc_proj = joiner.encoder_proj(enc)
    save("joiner.encoder_proj", enc_proj)
    while t < enc.shape[0]:
        ctx = ([-1] * (ctx_size - 1) + [0] + hyp)[-ctx_size:]
        d_out = decoder(torch.tensor([ctx]), need_pad=False, hist=[hist])[0, 0]
        h = torch.tanh(enc_proj[t] + joiner.decoder_proj(d_out))
        logits, dl = joiner.output_linear(h), joiner.duration_linear(h)
        if not steps:
            save("decode.first.decoder_out", d_out)
            save("decode.first.logits", logits)
            save("decode.first.duration_logits", dl)
        if allowed is not None:
            logits = logits.masked_fill(~allowed, -1e9)
        y = int(logits.argmax())
        if y == 0:
            d, run = durations[1 + int(dl[1:].argmax())], 0
        else:
            d = durations[int(dl.argmax())]
            hyp.append(y)
            hist.append(y)
            run = run + 1 if d == 0 else 0
            if run >= 5:
                d, run = 1, 0
        steps.append([t, y, d])
        t += d
    # The prediction network's output after the last emitted token pins the LSTM path numerically.
    ctx = ([-1] * (ctx_size - 1) + [0] + hyp)[-ctx_size:]
    save("decode.last.decoder_out", decoder(torch.tensor([ctx]), need_pad=False, hist=[hist])[0, 0])
    return hyp, steps


def kaldi_fbank(wave):
    """The training front end: lhotse Fbank defaults, i.e. Kaldi fbank on unscaled float samples."""
    import torchaudio
    return torchaudio.compliance.kaldi.fbank(
        wave, num_mel_bins=80, sample_frequency=16000.0, dither=0.0, snip_edges=False, frame_length=25.0,
        frame_shift=10.0, low_freq=20.0, high_freq=-400.0, preemphasis_coefficient=0.97, window_type="povey",
        remove_dc_offset=True, round_to_power_of_two=True, use_energy=False, energy_floor=1e-10)


def b64(a):
    return base64.b64encode(np.ascontiguousarray(a, dtype="<f4").tobytes()).decode("ascii")


def tiny(args):
    torch.manual_seed(args.seed)
    cfg = {"feature_dim": 16, "embed_channels": [2, 4, 8], "encoder_dim": [8, 16, 12], "downsampling_factor": [1, 2, 4],
           "num_encoder_layers": [1, 2, 1], "feedforward_dim": [16, 24, 16], "num_heads": [2, 2, 2], "query_head_dim": 4,
           "value_head_dim": 4, "pos_head_dim": 2, "pos_dim": 8, "cnn_module_kernel": [7, 7, 5], "vocab": 40,
           "decoder_dim": 8, "joiner_dim": 8, "context": 2, "lstm_hidden": 8, "durations": [0, 1, 2, 3, 4]}
    parts = build(load_model_code(args.code_dir), cfg)
    weights = {}
    for prefix, module in parts.items():
        for name, p in module.named_parameters():
            # Move every parameter off its initial value, so zero-initialised gates, scales and
            # embeddings cannot hide a missing term.
            p.add_(0.25 * torch.randn_like(p) if p.ndim else torch.tensor(0.3))
            weights[f"{prefix}.{name}"] = p
    # Random weights almost never choose blank or a zero duration, so favour both enough that the search
    # meets blanks, zero-duration tokens and the forced advance after a run of them.
    parts["joiner"].output_linear.bias[0] += args.blank_bias
    parts["joiner"].duration_linear.bias[0] += args.zero_duration_bias
    feats = torch.randn(args.frames, cfg["feature_dim"]) * 2.0 - 4.0
    cases = {}
    for label, chunk, left in (("full", -1, -1), ("chunk8", 8, 2)):
        stages = {}
        hyp, steps = forward(parts, cfg, feats, args.lang, chunk, left, lambda n, t: stages.__setitem__(n, t.detach().clone()))
        cases[label] = {"chunk": chunk, "left_context_chunks": left, "tokens": hyp, "steps": steps,
                        "stages": {n: {"shape": list(t.shape), "data": b64(t.numpy())} for n, t in stages.items()}}
    # A short synthetic waveform through the training front end, for the CPU feature extractor.
    n = 5607
    t = torch.arange(n) / 16000.0
    wave = (0.3 * torch.sin(2 * math.pi * 440 * t) + 0.1 * torch.sin(2 * math.pi * 3100 * t + 0.5)
            + 0.05 * torch.randn(n, generator=torch.Generator().manual_seed(args.seed + 1)))
    fb = kaldi_fbank(wave.unsqueeze(0))
    fbank = {"wave": b64(wave.numpy()), "frames": int(fb.shape[0]), "bins": int(fb.shape[1]), "data": b64(fb.numpy()),
             "source": "torchaudio.compliance.kaldi.fbank"}
    fixture = {
        "schema": "kaminos.tinyasr-zipformer-reference.v1",
        "source": {"model_code": "TelegramMessenger/TinyASR train/zipformer_v9a", "model_code_revision": args.code_revision,
                   "torch": torch.__version__, "seed": args.seed, "weights": "random, every parameter perturbed"},
        "config": cfg, "lang": args.lang,
        "weights": {n: {"shape": list(p.shape), "data": b64(p.detach().numpy())} for n, p in weights.items()},
        "cases": cases, "fbank": fbank,
    }
    with open(args.out, "w") as f:
        json.dump(fixture, f)
    print("wrote", args.out, os.path.getsize(args.out), "bytes;", len(weights), "tensors;",
          {k: (len(v["tokens"]), len(v["steps"])) for k, v in cases.items()})


def full(args):
    import soundfile as sf
    from safetensors.torch import load_file
    cfg = {"feature_dim": 80, "embed_channels": [8, 32, 128], "encoder_dim": [192, 256, 384, 512, 384, 256],
           "downsampling_factor": [1, 2, 4, 8, 4, 2], "num_encoder_layers": [2, 2, 3, 3, 3, 2],
           "feedforward_dim": [512, 768, 1024, 1536, 1024, 768], "num_heads": [4, 4, 4, 8, 4, 4], "query_head_dim": 32,
           "value_head_dim": 12, "pos_head_dim": 4, "pos_dim": 48, "cnn_module_kernel": [31, 31, 15, 15, 15, 31],
           "vocab": 3104, "decoder_dim": 512, "joiner_dim": 512, "context": 2, "lstm_hidden": 512, "durations": [0, 1, 2, 3, 4]}
    parts = build(load_model_code(args.code_dir), cfg)
    state = load_file(args.checkpoint)
    for prefix, module in parts.items():
        sub = {k[len(prefix) + 1:]: v for k, v in state.items() if k.startswith(prefix + ".")}
        res = module.load_state_dict(sub, strict=False)
        if res.missing_keys or res.unexpected_keys:
            raise SystemExit(f"{prefix}: missing {res.missing_keys} unexpected {res.unexpected_keys}")
    wave, rate = sf.read(args.wav, dtype="float32", always_2d=True)
    if rate != 16000:
        raise SystemExit(f"expected 16 kHz audio, got {rate}")
    wave = torch.from_numpy(wave[:, 0]).unsqueeze(0)
    feats = kaldi_fbank(wave)
    os.makedirs(args.out, exist_ok=True)
    manifest = {"schema": "kaminos.tinyasr-zipformer-reference-dump.v1", "tensors": [], "wav": os.path.abspath(args.wav),
                "checkpoint_sha256": hashlib.sha256(open(args.checkpoint, "rb").read()).hexdigest(), "lang": args.lang,
                "chunk": args.chunk, "left_context_chunks": args.left_context_chunks, "torch": torch.__version__}

    def save(name, t):
        a = np.ascontiguousarray(t.detach().to(torch.float32).numpy())
        a.astype("<f4").tofile(os.path.join(args.out, name + ".bin"))
        manifest["tensors"].append({"name": name, "shape": list(a.shape), "sha256": hashlib.sha256(a.tobytes()).hexdigest()})

    save("wave", wave[0])
    allowed = torch.zeros(cfg["vocab"], dtype=torch.bool)
    allowed[:32] = True
    allowed[32 + args.lang * 1024: 32 + (args.lang + 1) * 1024] = True
    hyp, steps = forward(parts, cfg, feats, args.lang, args.chunk, args.left_context_chunks, save, allowed)
    tokens = json.load(open(args.tokens))
    text = "".join(tokens[i] for i in hyp).replace("\u2581", " ").strip()
    manifest.update({"tokens": hyp, "steps": steps, "text": text, "feature_frames": int(feats.shape[0])})
    json.dump(manifest, open(os.path.join(args.out, "manifest.json"), "w"), indent=1)
    print("feature frames", feats.shape[0], "tokens", len(hyp), "text:", text)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="mode", required=True)
    t = sub.add_parser("tiny")
    t.add_argument("--code-dir", required=True); t.add_argument("--code-revision", default="unrecorded")
    t.add_argument("--out", required=True); t.add_argument("--seed", type=int, default=7)
    t.add_argument("--frames", type=int, default=77); t.add_argument("--lang", type=int, default=1)
    t.add_argument("--blank-bias", type=float, default=1.0); t.add_argument("--zero-duration-bias", type=float, default=2.0)
    f = sub.add_parser("full")
    f.add_argument("--code-dir", required=True); f.add_argument("--checkpoint", required=True)
    f.add_argument("--tokens", required=True); f.add_argument("--wav", required=True); f.add_argument("--out", required=True)
    f.add_argument("--lang", type=int, default=0); f.add_argument("--chunk", type=int, default=-1)
    f.add_argument("--left-context-chunks", type=int, default=-1)
    args = ap.parse_args()
    torch.set_grad_enabled(False)
    torch.backends.mkldnn.enabled = False  # this torch build's oneDNN LSTM primitive fails on Apple silicon
    (tiny if args.mode == "tiny" else full)(args)
