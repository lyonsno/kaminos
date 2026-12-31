"""List the Workbench host capability modules of an explicitly selected checkout.

The host is composed from every `*.host.mjs` under `src/workbench-host`, so a
capability is added by adding a file; nothing lists them by hand.
"""

import argparse
import json
from pathlib import Path
from urllib.parse import quote


def discover_host_modules(repo_root, directory='src/workbench-host'):
    root = Path(repo_root).resolve(strict=True)
    directory = (root / directory).resolve()
    if not directory.is_relative_to(root):
        raise ValueError('Workbench host directory must be within the served checkout')
    if not directory.is_dir():
        raise ValueError('Workbench host directory is missing: ' + directory.relative_to(root).as_posix())
    modules = []
    for path in sorted(directory.rglob('*.host.mjs')):
        if not path.resolve(strict=True).is_relative_to(root):
            raise ValueError(f'Workbench host module outside served checkout: {path}')
        if path.is_file():
            modules.append('/' + quote(path.relative_to(root).as_posix(), safe='/'))
    if not modules:
        raise ValueError('Workbench host directory holds no *.host.mjs modules')
    return modules


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo-root', required=True)
    parser.add_argument('--directory', default='src/workbench-host')
    args = parser.parse_args()
    print(json.dumps(discover_host_modules(args.repo_root, args.directory)))
