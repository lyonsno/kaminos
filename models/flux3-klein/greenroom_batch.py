"""Run a mounted FLUX.3 experiment as a managed, checkpointable Greenroom job."""

import argparse
from dataclasses import replace
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4


RENDERER = Path(__file__).with_name('greenroom-renderer.mjs')
ROUTE = 'flux3-klein.reference.webgpu.greenroom.v1'


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def source_path(value):
    parsed = urlsplit(value)
    if parsed.scheme or parsed.netloc or parsed.path != '/api/read':
        raise ValueError(f'Expected a mounted local asset source: {value}')
    return value


def expand_units(plan):
    references = {}
    for ref in plan['referenceInputs']:
        source = source_path(ref['source'])
        if source in references or not re.fullmatch(r'[0-9a-f]{64}', ref['sha256']):
            raise ValueError(f'Ambiguous reference identity: {source}')
        references[source] = ref['sha256']

    units = []
    cells = set()
    for spec in plan['specs']:
        cell = spec['cell']
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]*', cell) or cell in cells:
            raise ValueError(f'Invalid or duplicate cell: {cell}')
        cells.add(cell)
        ref = spec.get('ref') or {}
        if ref.get('source') not in references:
            raise ValueError(f'{cell}: unverified reference')
        size = spec['size']
        if type(size) is not int or size < 16 or size % 16:
            raise ValueError(f'{cell}: size must be a positive multiple of 16')
        if not spec['seeds'] or not spec['finalPrompt'].strip():
            raise ValueError(f'{cell}: prompt and seeds are required')
        for index, seed in enumerate(spec['seeds'], 1):
            if type(seed) is not int or abs(seed) > 2**53 - 1:
                raise ValueError(f'{cell}: seed must be exactly representable in JavaScript')
            units.append({
                'id': f'{cell}-s{index}', 'name': f'{cell} · {spec["title"]}',
                'group': spec.get('group', 'Results'), 'size': size, 'seed': seed,
                'prompt': spec['finalPrompt'],
                'reference': {'source': ref['source'], 'name': ref['name'], 'sha256': references[ref['source']]},
            })
    if not units:
        raise ValueError('A FLUX batch needs at least one reference-conditioned image')
    return units


def resume_prefix(checkpoint, units, plan_sha):
    if checkpoint is None:
        return []
    saved = checkpoint.get('results')
    if (checkpoint.get('planSha256') != plan_sha or not isinstance(saved, list)
            or not 0 < len(saved) < len(units)
            or checkpoint.get('nextUnit') != units[len(saved)]
            or [r['id'] for r in saved] != [u['id'] for u in units[:len(saved)]]):
        raise ValueError('Checkpoint does not match this plan and its completed prefix')
    if len({r['source'] for r in saved}) != len(saved):
        raise ValueError('Checkpoint reused a native source')
    return saved.copy()


def verify_member(experiment, saved):
    matches = [m for m in experiment['members'] if m.get('source') == saved['source']]
    if len(matches) != 1 or matches[0].get('availability') != 'available' or matches[0].get('role') != 'result':
        raise ValueError(f'Expected one available native member for {saved["source"]}')
    return matches[0]


def write_report(path, report):
    with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(report, stream, indent=2)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


class Batch:
    def __init__(self, args, plan):
        self.args = args
        self.plan = plan
        self.output = Path(plan['outputDir']).resolve()
        self.origin = args.origin.rstrip('/')
        self.renderer = None

    def validate_target(self):
        origin = urlsplit(self.origin)
        if origin.scheme != 'http' or origin.hostname not in ('127.0.0.1', 'localhost', '::1') or origin.path or origin.query or origin.fragment or origin.username:
            raise ValueError('Point the batch at a loopback Kaminos experiment server')
        experiment = self.plan.get('experiment')
        if not isinstance(experiment, dict) or not isinstance(experiment.get('id'), str) or not experiment['id'].strip():
            raise ValueError('A native experiment id is required')
        self.experiment_url = '/api/image-experiments?' + urlencode({'id': experiment['id']})

    def fetch(self, path, payload=None):
        data = None if payload is None else json.dumps(payload).encode()
        headers = {'Content-Type': 'application/json'} if data is not None else {}
        with urlopen(Request(self.origin + path, data=data, headers=headers)) as response:
            if response.geturl() != self.origin + path:
                raise ValueError(f'Mounted route redirected: {path}')
            return response.read()

    def native_experiment(self):
        experiment = json.loads(self.fetch(self.experiment_url))
        if experiment.get('schema') != 'kaminos.image-experiment.v1' or experiment.get('id') != self.plan['experiment']['id']:
            raise ValueError('The mounted server did not return the requested native experiment')
        return experiment

    def preflight(self):
        config = json.loads(self.fetch('/api/runtime-config'))
        source = config['source']
        if (source.get('repoRoot') != self.plan['sourceRepo'] or source.get('commit') != self.plan['sourceRevision']
                or source.get('dirty') is not False):
            raise ValueError(f'Mounted source differs from the plan: {source}')
        flux = config.get('flux3') or {}
        weights = flux.get('weightsUrl')
        if flux.get('mounted') is not True or weights != '/flux3-weights':
            raise ValueError(f'Expected installed local FLUX.3 weights, found {flux}')
        manifests = {part: sha256(self.fetch(f'{weights}/{part}/manifest.json'))
                     for part in ('te', 'dit', 'vae', 'encoder')}
        return {'source': source, 'weights': weights, 'manifests': manifests,
                'residency': self.args.residency, 'steps': self.args.steps}

    def send(self, command):
        self.renderer.stdin.write(json.dumps(command) + '\n')
        self.renderer.stdin.flush()
        line = self.renderer.stdout.readline()
        if not line:
            raise RuntimeError(f'FLUX.3 renderer exited before responding to {command["action"]}')
        response = json.loads(line)
        if 'error' in response:
            raise RuntimeError(response['error'])
        return response

    def open_renderer(self, *, start_new_session=False):
        self.renderer = subprocess.Popen(
            [self.args.node, str(RENDERER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            text=True, start_new_session=start_new_session,
        )

    def start(self, mount):
        if self.renderer is None:
            self.open_renderer()
        return self.send({'action': 'start', 'origin': self.origin, 'chrome': self.args.chrome, 'mount': mount})

    def quiesce(self):
        if self.renderer is not None:
            renderer, self.renderer = self.renderer, None
            if renderer.poll() is None:
                renderer.stdin.close()
            renderer.wait()
            renderer.stdout.close()
            if renderer.returncode:
                raise RuntimeError(f'FLUX.3 renderer exited with status {renderer.returncode}')
        return True

    def render(self, unit, receipt):
        image = self.send({
            'action': 'render', 'unit': unit, 'experiment': self.plan['experiment'],
            'author': self.plan.get('author') or {'kind': 'agent', 'id': receipt['owner'], 'label': receipt['owner']},
            'planSha256': receipt['planSha256'],
        })
        source = source_path(image['source'])
        image_bytes = self.fetch(source)
        if sha256(image_bytes) != image['sha256']:
            raise ValueError(f'{unit["id"]}: native PNG bytes differ from generated bytes')
        output = self.output / (unit['id'] + '.png')
        with output.open('xb') as stream:
            stream.write(image_bytes)
            stream.flush()
            os.fsync(stream.fileno())
        self.fetch('/api/image-experiments', {
            'action': 'add', 'id': self.plan['experiment']['id'],
            'members': [{'source': source, 'name': unit['name'], 'group': unit['group'], 'role': 'result'}],
        })
        verify_member(self.native_experiment(), image)
        return {'id': unit['id'], 'jobId': receipt['jobId'], 'file': output.name, **image}

    def verify_prefix(self, results, experiment):
        for row in results:
            verify_member(experiment, row)
            local = self.output / (row['id'] + '.png')
            if sha256(local.read_bytes()) != row['sha256'] or sha256(self.fetch(source_path(row['source']))) != row['sha256']:
                raise ValueError(f'{row["id"]}: previously registered PNG changed')


def run(batch, plan_sha):
    report_path = batch.output / 'greenroom-batch.json'
    report = {'schema': 'kaminos.flux3-greenroom-batch.v1', 'route': ROUTE,
              'planSha256': plan_sha, 'origin': batch.origin,
              'phase': 'admission', 'results': []}
    owns_report = not report_path.exists()
    save = lambda: write_report(report_path, report)
    try:
        context = json.loads(Path(os.environ['GPU_GREENROOM_CONTEXT']).read_text())
        job_id = context['job_id']
        if not re.fullmatch(r'[A-Za-z0-9_-]+', job_id):
            raise ValueError('Invalid managed job identity')
        report['jobId'] = job_id
        previous = json.loads(report_path.read_text()) if not owns_report else None
        if previous is not None:
            report['lastTrustworthy'] = {key: previous.get(key) for key in ('jobId', 'phase', 'results')}
        batch.validate_target()
        report['experiment'] = batch.plan['experiment']['id']
        from gpu_queue.cancellation import cancellation
        from gpu_queue.cooperative import load_checkpoint, yield_if_requested
        from gpu_queue.models import JobRequest

        checkpoint = load_checkpoint()
        request_file = Path(context['queue_dir']) / 'running' / job_id / 'request.json'
        request = JobRequest.from_json(request_file.read_text())
        if request.route_identity != ROUTE:
            raise ValueError(f'Submit this producer using the route {ROUTE}')
        units = expand_units(batch.plan)
        results = resume_prefix(checkpoint, units, plan_sha)
        if ((checkpoint is None and previous is not None) or
                (checkpoint is not None and (not previous or previous['results'] != results or previous['nextJob'] != job_id))):
            raise ValueError('Output directory already belongs to another batch or continuation')

        revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=RENDERER.parent, text=True).strip()
        if checkpoint is not None and checkpoint['producerRevision'] != revision:
            raise ValueError('Producer source revision changed since the checkpoint')
        owns_report = True
        report.update(owner=request.agent_id, phase='preflight', results=results, producerRevision=revision)
        report.pop('lastTrustworthy', None)
        save()
        mount = batch.preflight()
        if checkpoint is not None and checkpoint.get('mount') != mount:
            raise ValueError('The mounted source or model manifests changed since the checkpoint')
        report['mount'] = mount
        batch.verify_prefix(results, batch.native_experiment())
        with cancellation() as stop:
            stop.checkpoint()
            report['phase'] = 'loading'
            save()
            report['browser'] = batch.start(mount)
            for index in range(len(results), len(units)):
                unit = units[index]
                stop.checkpoint()
                report.update(phase='generating', current=unit['id'])
                save()
                image = batch.render(unit, report)
                if any(row['source'] == image['source'] for row in results):
                    raise ValueError(f'{unit["id"]}: reused a native result source')
                results.append(image)
                report.update(phase='registered', current=None)
                save()
                stop.checkpoint()
                if index + 1 < len(units):
                    def register_successor(successor):
                        report.update(phase='yielding', nextJob=successor.job_id)
                        save()

                    yield_if_requested(
                        save_checkpoint=lambda _: {'planSha256': plan_sha, 'mount': mount,
                                                   'producerRevision': revision,
                                                   'results': results, 'nextUnit': units[index + 1]},
                        quiesce=batch.quiesce,
                        continuation=lambda _: replace(request, job_id=uuid4().hex[:12], submitted_at=time.time()),
                        on_submitted=register_successor,
                    )
        batch.quiesce()
        report['phase'] = 'complete'
        save()
    except (Exception, KeyboardInterrupt, SystemExit) as error:
        if isinstance(error, SystemExit) and error.code == 0:
            raise  # The registered Greenroom handoff ends the predecessor normally.
        status = 'cancelled' if isinstance(error, SystemExit) and error.code == 130 else 'failed'
        report.update(failurePhase=report['phase'], phase=status, error=str(error))
        failure_path = report_path
        if not owns_report:
            failure_path = batch.output / f'greenroom-batch.{report.get("jobId", "unidentified")}.failure.json'
        write_report(failure_path, report)
        try:
            batch.quiesce()
        except Exception as cleanup_error:
            report['cleanupError'] = str(cleanup_error)
            write_report(failure_path, report)
        raise
    finally:
        batch.quiesce()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('plan', type=Path)
    parser.add_argument('--origin', required=True, help='Loopback Kaminos native experiment server')
    parser.add_argument('--chrome', required=True, help='Independent Chrome for Testing or Chromium executable')
    parser.add_argument('--node', default='node')
    parser.add_argument('--steps', type=int, required=True, help='Expected full sampling steps of the mounted model')
    parser.add_argument('--residency', choices=('lean', 'all'))
    parser.add_argument('--warm-pause', action='store_true', help='Keep FLUX resident across explicit Greenroom leases')
    parser.add_argument('--queue-dir', type=Path, help='Explicit Greenroom queue for warm pause')
    parser.add_argument('--agent-id', help='Owner recorded on each warm lease')
    args = parser.parse_args()
    managed = bool(os.environ.get('GPU_GREENROOM_CONTEXT'))
    if args.warm_pause:
        if managed or args.queue_dir is None or not (args.agent_id or '').strip():
            parser.error('Warm pause joins an explicit Greenroom queue directly and requires --queue-dir and --agent-id')
        args.queue_dir = args.queue_dir.resolve()
    elif not managed:
        parser.error('Submit this producer to GPU Greenroom using --cooperative-checkpoint')
    elif args.queue_dir is not None or args.agent_id is not None:
        parser.error('The managed Greenroom request owns queue and owner identity')
    args.residency = args.residency or ('all' if args.warm_pause else 'lean')
    plan_bytes = args.plan.read_bytes()
    batch = Batch(args, json.loads(plan_bytes))
    batch.output.mkdir(parents=True, exist_ok=True)
    with (batch.output / '.greenroom-batch.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.warm_pause:
            from greenroom_warm import run_warm
            run_warm(batch, sha256(plan_bytes))
        else:
            run(batch, sha256(plan_bytes))


if __name__ == '__main__':
    main()
