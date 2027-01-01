"""List the Workbench host capability modules and entry wiring files of an explicitly selected checkout.

The host is composed from every `*.host.mjs` under `src/workbench-host`, and
what happens around the experiment entry from every `*.wiring.mjs` under
`src/workbench-wiring`. A capability or a step is added by adding a file;
nothing lists them by hand.
"""

import argparse
import json
from pathlib import Path
from urllib.parse import quote


def _list(repo_root, directory, pattern, what):
    root = Path(repo_root).resolve(strict=True)
    directory = (root / directory).resolve()
    if not directory.is_relative_to(root):
        raise ValueError(f'{what} directory must be within the served checkout')
    if not directory.is_dir():
        return root, directory, None
    modules = []
    for path in sorted(directory.rglob(pattern)):
        if not path.resolve(strict=True).is_relative_to(root):
            raise ValueError(f'{what} module outside served checkout: {path}')
        if path.is_file():
            modules.append('/' + quote(path.relative_to(root).as_posix(), safe='/'))
    return root, directory, modules


def discover_host_modules(repo_root, directory='src/workbench-host'):
    root, directory, modules = _list(repo_root, directory, '*.host.mjs', 'Workbench host')
    if modules is None:
        raise ValueError('Workbench host directory is missing: ' + directory.relative_to(root).as_posix())
    if not modules:
        raise ValueError('Workbench host directory holds no *.host.mjs modules')
    return modules


def discover_wiring_modules(repo_root, directory='src/workbench-wiring'):
    """A checkout with no wiring files, or no directory for them, is an ordinary one."""
    return _list(repo_root, directory, '*.wiring.mjs', 'Workbench wiring')[2] or []


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo-root', required=True)
    parser.add_argument('--directory')
    parser.add_argument('--wiring', action='store_true', help='list the entry wiring files instead of the capability modules')
    args = parser.parse_args()
    discover = discover_wiring_modules if args.wiring else discover_host_modules
    print(json.dumps(discover(args.repo_root, args.directory) if args.directory else discover(args.repo_root)))
