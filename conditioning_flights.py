"""Run authored conditioning poses through the FLUX.3 Greenroom producer."""
import fcntl
import hashlib
import json
import os
import subprocess
import threading
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import UUID


def run_key(value):
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise ValueError('Expected a conditioning flight UUID')
    return value


def store(path, value):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False))
    os.replace(temporary, path)


def status(directory, key):
    folder = directory / run_key(key)
    request = json.loads((folder / 'request.json').read_text())
    report_file = folder / 'greenroom-batch.json'
    report = json.loads(report_file.read_text()) if report_file.is_file() else {}
    terminal = folder / 'terminal.json'
    phase = report.get('phase', 'starting')
    error = report.get('error')
    if terminal.is_file():
        result = json.loads(terminal.read_text())
        if result.get('error') or (result.get('code') != 0 and phase not in ('failed', 'cancelled')):
            phase, error = 'failed', result.get('error') or f"Producer exited with code {result['code']}"
    return {'id': key, 'phase': phase, 'error': error, 'current': report.get('current'),
            'queuePosition': report.get('queuePosition'), 'results': report.get('results', []),
            'poses': request['poses'], 'prompt': request['prompt'], 'seed': request['seed'], 'size': request['size']}


def make_plan(payload, folder, source, resolve):
    prompt, seed, size = (payload.get(k) for k in ('prompt', 'seed', 'size'))
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError('Write a shared prompt before generating')
    if type(seed) is not int or not 0 <= seed <= 2**53-1 or type(size) is not int or size not in (256,384,512,768,1024):
        raise ValueError('Choose a supported square size and a nonnegative integer seed')
    poses = payload.get('poses')
    if not isinstance(poses, list) or not poses:
        raise ValueError('Capture at least one pose')
    refs, specs, members = {}, [], []
    for number, pose in enumerate(poses, 1):
        if not isinstance(pose, dict) or not isinstance(pose.get('recipe'), dict) or not isinstance(pose['recipe'].get('grammar'), dict):
            raise ValueError('An editable study is required for every pose')
        url = pose.get('source')
        if not isinstance(url, str): raise ValueError('Missing pose image')
        address = urlsplit(url)
        if address.scheme or address.netloc or address.path != '/api/read' or parse_qs(address.query).get('root') != ['image-inbox']:
            raise ValueError('Use a captured local conditioning image')
        data = resolve(url).read_bytes()
        if not data.startswith(b'\x89PNG\r\n\x1a\n'): raise ValueError('Expected a PNG conditioning plate')
        refs[url] = {'source':url,'sha256':hashlib.sha256(data).hexdigest()}
        title = f'Pose {number}'
        specs.append({'cell':f'pose-{number}', 'title':title, 'group':'Generated poses',
                      'size':size,'seeds':[seed],'finalPrompt':prompt,'ref':{'name':title,'source':url}})
        members.append({'name':title,'source':url,'role':'reference','group':'Authored poses'})
    validator = Path(__file__).parent / 'experiments/mothergrammar/validate-poses.mjs'
    checked = subprocess.run(['node', str(validator)], input=json.dumps([p['recipe'] for p in poses]),
                             text=True, capture_output=True)
    if checked.returncode:
        raise ValueError(checked.stderr.strip() or 'The captured study cannot be reopened')
    return {'sourceRepo':source['repoRoot'],'sourceRevision':source['commit'],'outputDir':str(folder),
            'experiment':{'id':payload['id']},'referenceInputs':list(refs.values()),'specs':specs}, members


def start(directory, payload, *, source, resolve, experiments, queue, python, chrome, origin, author):
    if not isinstance(payload, dict): raise ValueError('Expected a conditioning flight')
    key = run_key(payload.get('id'))
    folder = directory / key
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / '.start.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        receipt = folder / 'request.json'
        if receipt.exists():
            if json.loads(receipt.read_text()) != payload: raise ValueError('This submission ID already has a different recipe')
            return status(directory, key)
        plan, members = make_plan(payload, folder, source, resolve)
        plan['author'] = author
        if source.get('dirty') is not False: raise ValueError('The FLUX producer requires a clean mounted Kaminos revision')
        if not queue or not python or not chrome or not Path(chrome).is_file() or not Path(python).is_file():
            raise ValueError('Configure the Greenroom Python and independent Chromium executable on this Kaminos server')
        experiments.apply({'action':'create','id':key,'title':f'Conditioning study · {len(members)} '+('pose' if len(members)==1 else 'poses'),
                           'description':payload['prompt'],'members':members})
        store(receipt, payload)
        store(folder / 'plan.json', plan)
        cmd = [str(python), str(Path(source['repoRoot'])/'models/flux3-klein/greenroom_batch.py'), str(folder/'plan.json'),
               '--origin', origin, '--chrome', chrome, '--steps', '4','--warm-pause',
               '--queue-dir', queue['queueDir'],'--agent-id', 'kaminos-conditioning-'+key]
        try:
            with (folder / 'producer.log').open('ab') as log:
                proc = subprocess.Popen(cmd, cwd=source['repoRoot'], stdin=subprocess.DEVNULL, stdout=log,
                                        stderr=subprocess.STDOUT, start_new_session=True)
            store(folder / 'start.json', {'pid':proc.pid,'argv':cmd,'receiver':key,'report':str(folder/'greenroom-batch.json')})
            def receive():
                store(folder/'terminal.json', {'code':proc.wait()})
            threading.Thread(target=receive, daemon=True).start()
        except OSError as error:
            store(folder/'terminal.json', {'error':str(error)})
        return status(directory, key)
