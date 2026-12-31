# kaminos-test: python
"""The server lists Workbench host capability modules from the directory itself."""
import importlib.util
import pathlib
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE = ROOT / 'server/workbench_host.py'


def discover(root, **kwargs):
    spec = importlib.util.spec_from_file_location('workbench_host', MODULE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.discover_host_modules(root, **kwargs)


class HostDiscoveryTests(unittest.TestCase):
    def test_a_new_file_is_listed_without_any_other_edit(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            host = root / 'src' / 'workbench-host'
            host.mkdir(parents=True)
            (host / 'scene.host.mjs').write_text('export const group = "scene"')
            (host / 'compose.mjs').write_text('export {}')
            self.assertEqual(discover(root), ['/src/workbench-host/scene.host.mjs'])
            (host / 'scene.replace-selection.host.mjs').write_text('export const group = "scene"')
            (host / 'paint').mkdir()
            (host / 'paint' / 'fresh specimen.host.mjs').write_text('export const group = "controls"')
            self.assertEqual(discover(root), [
                '/src/workbench-host/paint/fresh%20specimen.host.mjs',
                '/src/workbench-host/scene.host.mjs',
                '/src/workbench-host/scene.replace-selection.host.mjs'])

    def test_a_missing_or_empty_directory_is_an_error_not_an_empty_host(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            with self.assertRaisesRegex(ValueError, 'missing'):
                discover(root)
            (root / 'src' / 'workbench-host').mkdir(parents=True)
            with self.assertRaisesRegex(ValueError, 'holds no'):
                discover(root)

    def test_modules_outside_the_checkout_are_refused(self):
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as other:
            root = pathlib.Path(directory)
            with self.assertRaisesRegex(ValueError, 'within'):
                discover(root, directory=other)
            target = pathlib.Path(other) / 'outside.host.mjs'
            target.write_text('export const group = "scene"')
            host = root / 'src' / 'workbench-host'
            host.mkdir(parents=True)
            (host / target.name).symlink_to(target)
            with self.assertRaisesRegex(ValueError, 'outside'):
                discover(root)

    def test_this_checkout_lists_the_groups_the_page_had(self):
        modules = discover(ROOT)
        for group in ('atmosphere', 'controls', 'fire', 'flame', 'fluid', 'rendering', 'scene', 'volume'):
            self.assertIn(f'/src/workbench-host/{group}.host.mjs', modules)


if __name__ == '__main__':
    unittest.main()
