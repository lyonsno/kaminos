"""Regenerate the small CPU reference with an unmodified Microsoft TRELLIS.3 checkout."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
import torch

REVISION = "273c0efb1f091cd15f986520f7030cc096a6493e"


def values(name, shape, amplitude=1.0, center=0.0):
    # Name-indexed so JS can replay inputs without checking in model weights.
    seed = 2166136261
    for byte in name.encode("ascii"):
        seed = (seed ^ byte) * 16777619 & 0xffffffff
    x = np.arange(np.prod(shape), dtype=np.uint32) + np.uint32(seed)
    x = (x ^ (x >> 16)) * np.uint32(0x7feb352d)
    x = (x ^ (x >> 15)) * np.uint32(0x846ca68b)
    x ^= x >> 16
    return torch.from_numpy((((x >> 8).astype(np.float64) / 8388608 - 1)
                             * amplitude + center).astype("<f4").reshape(shape))


@torch.no_grad()
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    cli = parser.parse_args()
    source = cli.source.resolve()
    git = ["git", "-C", str(source)]
    if subprocess.check_output(git + ["rev-parse", "HEAD"], text=True).strip() != REVISION:
        raise ValueError(f"expected TRELLIS.3 {REVISION}")
    if subprocess.check_output(git + ["status", "--porcelain", "--", "configs", "trellis3"]):
        raise ValueError("expected clean TRELLIS.3 code and config")
    sys.path.insert(0, str(source))
    from trellis3.models import VoxelFlowMMEncoderDecoderModel
    from trellis3.modules.sparse import SparseTensor
    from trellis3.pipelines._shape_sampling import _refine_coords, _sample_stage, _field_surface_endpoints

    torch.set_num_threads(1)
    spec = json.loads((source / "configs/shape.json").read_text())["models"]["denoiser"]
    args = spec["args"]
    with torch.device("meta"):
        full = VoxelFlowMMEncoderDecoderModel(**args).state_dict()
    assert (len(full), sum(p.numel() for p in full.values())) == (1168, 3884663072)
    published = {"model": json.loads(json.dumps(spec)),
                 "shapes": {k: list(p.shape) for k, p in full.items()}}
    args.update(model_channels=256, num_heads=2, num_blocks=2, voxel_channels=12,
                num_voxel_blocks=1, mm_encoder_num_heads=2, mm_encoder_num_blocks=1,
                internal_guidance_layer=1, mllm_cond_channels=16, dino_cond_channels=12,
                spatial_point_channels=12)
    model = VoxelFlowMMEncoderDecoderModel(**args, attn_backend="sdpa").eval()
    params = {}
    for name, p in model.named_parameters():
        if name.endswith(".gamma") or name.endswith("norm2.weight"):
            scale, center = 0.23, 1.0
        elif p.ndim == 2:
            scale, center = 1.25 / np.sqrt(p.shape[1]), 0.0
        else:
            scale, center = (0.45 if name.endswith("modulation") else 0.08), 0.0
        p.copy_(values(name, p.shape, scale, center))
        params[name] = [list(p.shape), scale, center]

    xyz = [[1, 0, 5], [3, 7, 2]]
    noise = SparseTensor(feats=values("noise", (len(xyz), 16**3 * 4)),
                         coords=torch.tensor([[0, *row] for row in xyz], dtype=torch.int32))
    condition = [{"mllm_context": values("mllm", (2, 16)),
                  "dino_context": values("dino", (3, 12)),
                  "dino_metadata": [{"grid_size": [1, 2], "prefix_tokens": 1}]}]
    final, mid = model(noise, torch.tensor([1000.]), condition, return_intermediate=True,
                       latent_resolution=[8])
    null = model(noise, torch.tensor([1000.]), [None], latent_resolution=[8])
    assert (final.feats - mid.feats).abs().max() > 0.01
    assert (final.feats - null.feats).abs().max() > 0.01
    text = [{"mllm_context": condition[0]["mllm_context"], "dino_context": torch.empty(0, 12),
             "dino_metadata": []}]
    text_only = model(noise, torch.tensor([1000.]), text, latent_resolution=[8])
    assert (final.feats - text_only.feats).abs().max() > 0.01
    with model.kv_cache():
        sample = _sample_stage(
            model, noise, condition, sigma_min=1e-5, pred_type="x_0", resolution=128,
            steps=3, rescale_t=2.0, guidance_strength=3.0, guidance_interval=(0.6, 1.0),
            internal_guidance_strength=2.5, internal_guidance_interval=(0.3, 1.0),
            guidance_rescale=0.0, low_vram=True, voxel_chunk_size=1024, guidance_chunk_size=1024,
            negative_condition=[None], verbose=False,
        )
    # Eleven context keys span multiple attention tiles. The final step at
    # t=0.25 is outside both guidance intervals.
    views = [{"mllm_context": condition[0]["mllm_context"], "dino_context": values("views", (9, 12)),
              "dino_metadata": [{"grid_size": [2, 4], "prefix_tokens": 1}]}]
    with model.kv_cache():
        tail = _sample_stage(
            model, noise, views, sigma_min=1e-5, pred_type="x_0", resolution=128,
            steps=4, rescale_t=1.0, guidance_strength=3.0, guidance_interval=(0.6, 1.0),
            internal_guidance_strength=2.5, internal_guidance_interval=(0.3, 1.0),
            guidance_rescale=0.0, low_vram=True, voxel_chunk_size=1, guidance_chunk_size=1,
            negative_condition=[None], verbose=False,
        )
    shifted = {"mean": [0.1, -0.1, 0.2, 0.05], "std": [1., 2., 3., 4.]}
    narrow = _refine_coords(sample, 256, 16, 32, 1, shifted, 8.)[:, 1:].tolist()
    normalization = {"mean": [0.] * 4, "std": [3.] * 4}
    def refine(truncation):
        return _refine_coords(sample, 128, 8, 16, 2, normalization, truncation)[:, 1:].tolist()
    # The nonzero random network rarely has smooth surface neighborhoods.
    # Exercise both the default nearest fallback and a populated surface mask.
    surface = _field_surface_endpoints(sample, 128, 8, normalization, 2., allow_empty_fallback=False)
    print("endpoints", len(surface), "refinement counts", len(refine(8.)), len(refine(2.)))
    out = cli.out
    out.mkdir(exist_ok=True, parents=True)
    meta = dict(source=REVISION, torch=torch.__version__, numpy=np.__version__,
                backend="cpu/sdpa", model=spec, parameters=params, xyz=xyz,
                shifted=shifted, narrow=narrow, normalization=normalization,
                refined=refine(8.), populated=refine(2.))
    predictions = torch.stack([final.feats, mid.feats, sample.feats, text_only.feats, tail.feats])
    assert torch.isfinite(predictions).all()
    (out / "architecture.json").write_text(json.dumps(published, indent=1) + "\n")
    (out / "reference.json").write_text(json.dumps(meta, indent=1) + "\n")
    predictions.numpy().astype("<f4").tofile(out / "predictions.f32")
    print(REVISION, meta["backend"], predictions.shape, len(params),
          "max |conditional - null|", (final.feats - null.feats).abs().max().item())


if __name__ == "__main__":
    main()
