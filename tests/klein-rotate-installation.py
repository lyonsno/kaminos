# kaminos-test: python
"""The rotation transformer is installed beside the ordinary Klein package and told apart by its adapter record."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'tests' / 'helpers'))
import serve
from installed_model_fixture import image_package
from server.model_installations import ModelInstallations


class RotateInstallation(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.klein = image_package(self.home / 'klein', 'flux2')
        self.package = self.home / 'rotate'
        self.package.mkdir()
        (self.klein / 'dit').rename(self.package / 'dit-rotate')
        image_package(self.klein, 'flux2')
        self.manifest = self.package / 'dit-rotate' / 'manifest.json'
        self.write(source={'lora': {'file': 'rot8.safetensors', 'sha256': 'a' * 64}})

    def write(self, **fields):
        self.manifest.write_text(json.dumps({**json.loads(self.manifest.read_text()), **fields}))

    def config(self, root=None):
        env = {'KAMINOS_KLEIN_WEIGHTS_ROOT': str(self.klein), 'KAMINOS_KLEIN_ROTATE_WEIGHTS_ROOT': str(root or self.package)}
        return ModelInstallations(environ=env, config_path=self.home / 'none.json').browser_config()

    def test_a_transformer_only_package_mounts_beside_the_ordinary_one(self):
        config = self.config()
        self.assertEqual(config['kleinRotate'], {'weightsUrl': '/klein-rotate-weights', 'modelRoot': str(self.package), 'mounted': True}, config['modelAvailability'])
        self.assertTrue(config['klein']['mounted'])
        self.assertEqual(serve.MOUNTED_PACKAGES['/klein-rotate-weights/'], 'kleinRotate')

    def test_ordinary_weights_are_not_accepted_as_rotation_weights(self):
        self.write(source={})
        report = self.config()['modelAvailability']['kleinRotate']
        self.assertEqual(report['status'], 'unavailable')
        self.assertIn('adapter', report['reason'])

    def test_an_empty_adapter_record_passes_as_neither_package(self):
        ordinary = self.klein / 'dit' / 'manifest.json'
        original = json.loads(ordinary.read_text())
        for lora in ({}, {'sha256': ''}, {'sha256': 7}, 'rot8'):
            with self.subTest(lora=lora):
                self.write(source={'lora': lora})
                ordinary.write_text(json.dumps({**original, 'source': {'lora': lora}}))
                report = self.config()['modelAvailability']
                self.assertIn('adapter', report['kleinRotate'].get('reason') or '')
                self.assertIn('adapter', report['klein'].get('reason') or '')

    def test_rotation_weights_are_not_accepted_as_the_ordinary_package(self):
        (self.klein / 'dit' / 'manifest.json').write_text(self.manifest.read_text())
        report = self.config()['modelAvailability']['klein']
        self.assertEqual(report['status'], 'unavailable')
        self.assertIn('adapter', report['reason'])

    def test_a_truncated_bundle_is_named(self):
        (self.package / 'dit-rotate' / 'weights.bin').write_bytes(b'short')
        self.assertIn('dit-rotate/weights.bin', self.config()['modelAvailability']['kleinRotate']['reason'])


if __name__ == '__main__':
    unittest.main()
