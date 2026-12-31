# kaminos-test: python
"""Cold preparation failures must be durable before any weight/model work."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import numpy as np

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / 'models/trellis2'))
import checkpoint_package as package


class CheckpointPreparation(unittest.TestCase):
    def test_setup_math_tables_load_without_mlx_or_another_checkout(self):
        self.assertTrue(callable(getattr(package, 'load_math_tables', None)),
                        'Original-checkpoint setup must not require MLX for deterministic math tables')
        arrays, provenance = package.load_math_tables()
        self.assertNotIn('mlx.core', sys.modules)
        self.assertEqual(set(arrays), {'gelu', 'silu', 'phases'})
        self.assertEqual(arrays['phases'].shape, (4096, 64, 2))
        for key, array in arrays.items():
            self.assertEqual(package.hashlib.sha256(array.tobytes()).hexdigest(), provenance['tables'][key]['sha256'])
    def test_directory_names_are_not_model_revision_evidence(self):
        identity = package.image_encoder_identity({'path': '/downloads/dinov3/model.safetensors', 'sha256': 'a' * 64}, {})
        self.assertNotIn('revision', identity)
        self.assertEqual(identity['sha256'], 'a' * 64)

    def test_invalid_output_does_not_write_into_sources_even_when_checkpoints_are_missing(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / 'source'
            source.mkdir()
            command = [sys.executable, str(ROOT / 'models/trellis2/pack-generation.py'),
                       '--from-checkpoints', '--repo-root', str(source), '--expected-commit', '0' * 40,
                       '--trellis-snapshot', str(Path(folder) / 'missing'), '--dino-snapshot', str(Path(folder) / 'dino'),
                       '--occupancy-checkpoint', str(Path(folder) / 'missing.safetensors'), '--out', str(source)]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(list(source.iterdir()), [], 'Invalid output must not mutate the source tree')
            self.assertEqual(json.loads(result.stderr)['phase'], 'output-admission')

    def test_dino_mapping_covers_the_observed_checkpoint_except_explicit_unused_parameters(self):
        fixture = json.loads((ROOT / 'models/trellis2/tests/fixtures/dinov3-checkpoint-header.json').read_text())
        mapping = set(package.DINO_PREFIX.values()) | {
            f'layer.{i}.{key}' for i in range(24) for key in package.DINO_LAYER.values()}
        self.assertEqual(mapping | {'norm.weight', 'norm.bias', 'embeddings.mask_token'}, set(fixture['tensors']))
        self.assertEqual(fixture['tensors'][package.DINO_PREFIX['patchProjection']]['shape'], [1024, 3, 16, 16])

    def test_compact_files_reconstruct_the_logical_f32_bytes(self):
        with tempfile.TemporaryDirectory() as folder:
            for dtype, encoding in [('BF16', 'bf16-le'), ('F16', 'f16-le')]:
                original = np.array([0, 1, 0x8000, 0x3f80, 0x7f7f] if dtype == 'BF16' else [0, 1, 0x8000, 0x3c00, 0x7bff], dtype='<u2')
                values = package.decode(original.tobytes(), dtype, [5])
                row = package.write_tensor(Path(folder), dtype, values, encoding)
                stored = (Path(folder) / row['storage']['file']).read_bytes()
                self.assertEqual(package.decode(stored, dtype, [5]).tobytes(), values.tobytes())
                self.assertEqual(row['byteLength'], 20)
                self.assertEqual(row['storage']['byteLength'], 10)
            with self.assertRaisesRegex(ValueError, 'lossless'):
                package.write_tensor(Path(folder), 'rounded', np.array([1.00001], dtype='<f4'), 'f16-le')

    def test_decoder_uses_sparse_conv_layout_and_half_torso_only(self):
        x = np.arange(2 * 4 * 3**3, dtype=np.float32).reshape(2, 4, 3, 3, 3) / 3
        actual = package.decoder_layout('blocks.0.0.conv.weight', x)
        self.assertEqual(actual.shape, (2, 3, 3, 3, 4))
        np.testing.assert_array_equal(actual, x.transpose(0, 2, 3, 4, 1).astype('<f2').astype('<f4'))
        self.assertEqual(package.decoder_key('blocks.2.3.mlp.0.weight'), 'blocks.2.3.mlp_0.weight')
        np.testing.assert_array_equal(package.decoder_layout('input_layer.weight', x), x.transpose(0, 2, 3, 4, 1))

    def test_missing_original_checkpoint_writes_first_failure_without_inference(self):
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder) / 'package'
            command = [sys.executable, str(ROOT / 'models/trellis2/pack-generation.py'),
                       '--from-checkpoints', '--repo-root', str(ROOT), '--expected-commit', '0' * 40,
                       '--trellis-snapshot', str(Path(folder) / 'trellis'), '--dino-snapshot', str(Path(folder) / 'dino'),
                       '--occupancy-checkpoint', str(Path(folder) / 'occupancy/ss_dec_conv3d_16l8_fp16.safetensors'),
                       '--pipeline-type', '512', '--out', str(out)]
            result = subprocess.run(command, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertTrue((out / 'manifest.json').is_file(),
                            'Missing original checkpoints must leave a durable first-failure report')
            report = json.loads((out / 'manifest.json').read_text())
            self.assertEqual(report['status'], 'failed')
            self.assertEqual(report['phase'], 'checkpoint-admission')
            self.assertEqual(report['modelCalls'], 0)
            self.assertIn('pipeline.json', report['error']['message'])


if __name__ == '__main__':
    unittest.main()
