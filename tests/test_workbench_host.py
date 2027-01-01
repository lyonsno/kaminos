# kaminos-test: python
"""The server lists Workbench host capability modules, entry wiring files and scene step files from the directories themselves."""
import importlib.util
import io
import json
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE = ROOT / 'server/workbench_host.py'


def load():
    spec = importlib.util.spec_from_file_location('workbench_host', MODULE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def discover(root, **kwargs):
    return load().discover_host_modules(root, **kwargs)


def discover_wiring(root, **kwargs):
    return load().discover_wiring_modules(root, **kwargs)


def discover_steps(root, **kwargs):
    return load().discover_scene_steps(root, **kwargs)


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


class WiringDiscoveryTests(unittest.TestCase):
    def test_a_new_wiring_file_is_listed_without_any_other_edit(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            wiring = root / 'src' / 'workbench-wiring'
            wiring.mkdir(parents=True)
            (wiring / 'compose.mjs').write_text('export {}')
            (wiring / 'paint.wiring.mjs').write_text('export const hooks = []')
            self.assertEqual(discover_wiring(root), ['/src/workbench-wiring/paint.wiring.mjs'])
            (wiring / 'library').mkdir()
            (wiring / 'library' / 'material library.wiring.mjs').write_text('export const hooks = []')
            (wiring / 'admission.wiring.mjs').write_text('export const hooks = []')
            self.assertEqual(discover_wiring(root), [
                '/src/workbench-wiring/admission.wiring.mjs',
                '/src/workbench-wiring/library/material%20library.wiring.mjs',
                '/src/workbench-wiring/paint.wiring.mjs'])

    def test_no_directory_and_no_files_are_an_ordinary_checkout(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            self.assertEqual(discover_wiring(root), [])
            wiring = root / 'src' / 'workbench-wiring'
            wiring.mkdir(parents=True)
            (wiring / 'compose.mjs').write_text('export {}')
            self.assertEqual(discover_wiring(root), [])

    def test_wiring_files_outside_the_checkout_are_refused(self):
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as other:
            root = pathlib.Path(directory)
            with self.assertRaisesRegex(ValueError, 'within'):
                discover_wiring(root, directory=other)
            target = pathlib.Path(other) / 'outside.wiring.mjs'
            target.write_text('export const hooks = []')
            wiring = root / 'src' / 'workbench-wiring'
            wiring.mkdir(parents=True)
            (wiring / target.name).symlink_to(target)
            with self.assertRaisesRegex(ValueError, 'outside'):
                discover_wiring(root)

    def test_this_checkout_lists_only_wiring_files(self):
        for module in discover_wiring(ROOT):
            self.assertRegex(module, r'^/src/workbench-wiring/.+\.wiring\.mjs$')


class HostRouteTests(unittest.TestCase):
    """GET /api/workbench-host and /api/workbench-wiring through the server's own request handler."""

    def get(self, root, path='/api/workbench-host'):
        sys.path.insert(0, str(ROOT))
        import serve
        handler = serve.KaminosHandler.__new__(serve.KaminosHandler)
        handler.path = path
        handler.command, handler.request_version, handler.requestline = 'GET', 'HTTP/1.1', f'GET {path} HTTP/1.1'
        handler.client_address = ('127.0.0.1', 50000)
        handler.headers = {}
        handler.wfile = io.BytesIO()
        handler.log_message = lambda *args: None
        with mock.patch.object(serve, 'ROOT', pathlib.Path(root)):
            handler.do_GET()
        head, _, body = handler.wfile.getvalue().partition(b'\r\n\r\n')
        return int(head.split()[1]), body

    def test_the_route_answers_with_this_checkouts_capability_files(self):
        status, body = self.get(ROOT)
        self.assertEqual(status, 200)
        modules = json.loads(body)['modules']
        self.assertEqual(modules, discover(ROOT))
        self.assertIn('/src/workbench-host/scene.host.mjs', modules)

    def test_the_route_answers_500_when_there_is_nothing_to_list(self):
        with tempfile.TemporaryDirectory() as directory:
            status, body = self.get(directory)
            self.assertEqual(status, 500)
            self.assertIn(b'workbench-host', body)
            host = pathlib.Path(directory) / 'src' / 'workbench-host'
            host.mkdir(parents=True)
            status, body = self.get(directory)
            self.assertEqual(status, 500)
            (host / 'paint.host.mjs').write_text('export const group = "paint"')
            status, body = self.get(directory)
            self.assertEqual((status, json.loads(body)), (200, {'modules': ['/src/workbench-host/paint.host.mjs']}))

    def test_the_wiring_route_answers_with_the_wiring_files_and_with_none(self):
        status, body = self.get(ROOT, '/api/workbench-wiring')
        self.assertEqual((status, json.loads(body)), (200, {'modules': discover_wiring(ROOT)}))
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as other:
            status, body = self.get(directory, '/api/workbench-wiring')
            self.assertEqual((status, json.loads(body)), (200, {'modules': []}))
            wiring = pathlib.Path(directory) / 'src' / 'workbench-wiring'
            wiring.mkdir(parents=True)
            (wiring / 'paint.wiring.mjs').write_text('export const hooks = []')
            status, body = self.get(directory, '/api/workbench-wiring')
            self.assertEqual((status, json.loads(body)), (200, {'modules': ['/src/workbench-wiring/paint.wiring.mjs']}))
            target = pathlib.Path(other) / 'outside.wiring.mjs'
            target.write_text('export const hooks = []')
            (wiring / target.name).symlink_to(target)
            status, body = self.get(directory, '/api/workbench-wiring')
            self.assertEqual(status, 500)
            self.assertIn(b'outside', body)

    def test_the_scene_step_route_answers_with_the_step_files_and_with_none(self):
        status, body = self.get(ROOT, '/api/scene-steps')
        self.assertEqual((status, json.loads(body)), (200, {'modules': discover_steps(ROOT)}))
        for module in discover_steps(ROOT):
            self.assertRegex(module, r'^/src/scene-steps/.+\.step\.mjs$')
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as other:
            status, body = self.get(directory, '/api/scene-steps')
            self.assertEqual((status, json.loads(body)), (200, {'modules': []}))
            steps = pathlib.Path(directory) / 'src' / 'scene-steps'
            (steps / 'paint').mkdir(parents=True)
            (steps / 'compose.mjs').write_text('export {}')
            (steps / 'paint' / 'drag.step.mjs').write_text('export const hooks = []')
            status, body = self.get(directory, '/api/scene-steps')
            self.assertEqual((status, json.loads(body)), (200, {'modules': ['/src/scene-steps/paint/drag.step.mjs']}))
            target = pathlib.Path(other) / 'outside.step.mjs'
            target.write_text('export const hooks = []')
            (steps / target.name).symlink_to(target)
            status, body = self.get(directory, '/api/scene-steps')
            self.assertEqual(status, 500)
            self.assertIn(b'outside', body)


if __name__ == '__main__':
    unittest.main()
