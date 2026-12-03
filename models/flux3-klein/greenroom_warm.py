"""Keep one FLUX renderer resident across Greenroom external lease admissions."""

from contextlib import contextmanager
import os
import signal
import subprocess
from threading import Event, Thread
from uuid import uuid4

from greenroom_batch import RENDERER, ROUTE, expand_units, sha256, write_report


def require_resident(original, observed, phase):
    if (not original.get('residentId') or observed.get('residentId') != original['residentId']
            or observed.get('pid') != original.get('pid') or observed.get('phase') != phase):
        raise ValueError(f'Expected the same resident FLUX.3 pipeline in phase {phase}')


@contextmanager
def stop_flag():
    stop = Event()
    previous = signal.signal(signal.SIGTERM, lambda *_: stop.set())
    try:
        yield stop
    finally:
        signal.signal(signal.SIGTERM, previous)


class WarmLease:
    def __init__(self, queue, admission, owner, renderer, stop):
        self.queue = queue
        self.admission = admission
        self.owner = owner
        self.renderer = renderer
        self.stop = stop
        self.held = None
        self.renewal = None
        self.stop_renewal = Event()

    def check(self):
        if self.stop.is_set():
            raise InterruptedError('Warm FLUX batch stopped')
        if self.renderer.poll() is not None:
            raise RuntimeError('Resident FLUX renderer process exited')

    def acquire(self, report, save, *, check_resident=None):
        lease_id = uuid4().hex
        report.update(phase='waiting', leaseId=lease_id, jobId=f'external-{lease_id}', queuePosition=None)
        save()
        attempted = False
        try:
            while True:
                self.check()
                if check_resident is not None:
                    check_resident()
                attempted = True
                result = self.admission.queued_claim(
                    self.queue, lease_id=lease_id, warm_pause=True,
                    owner=self.owner, agent_id=self.owner, repo_root=str(RENDERER.parents[2]),
                    effective_route=ROUTE, backend='webgpu', device='browser WebGPU',
                    profile='flux3-resident-batch', supports_checkpoints=True, interruptible=False,
                    pid=self.renderer.pid, process_group=os.getpgid(self.renderer.pid),
                )
                if result['status'] == 'held' and result.get('leaseId') == lease_id:
                    break
                if result['status'] != 'waiting':
                    raise RuntimeError(f'Greenroom admission ended in {result["status"]}')
                if report['queuePosition'] != result.get('position'):
                    report['queuePosition'] = result.get('position')
                    save()
                self.stop.wait(1)
        except BaseException as error:
            if attempted:
                try:
                    self.admission.withdraw(self.queue, lease_id=lease_id)
                except Exception as cleanup_error:
                    report['withdrawalError'] = str(cleanup_error)
                    error.add_note(f'Queued admission withdrawal failed: {cleanup_error}')
            raise

        self.held = lease_id
        self.renewal_error = None
        self.stop_renewal = Event()
        interval = result['ttlSeconds'] / 4

        def renew():
            while not self.stop_renewal.wait(interval):
                try:
                    self.queue.renew_lease(lease_id)
                except Exception as error:
                    self.renewal_error = error
                    return

        self.renewal = Thread(target=renew, name='warm-flux-lease', daemon=True)
        self.renewal.start()
        report.update(jobId=result['jobId'], queuePosition=None)
        report['admissions'].append({'jobId': result['jobId'], 'leaseId': lease_id})
        self.assert_active()

    def assert_active(self):
        self.check()
        if self.renewal_error is not None:
            raise RuntimeError(f'Greenroom lease renewal failed: {self.renewal_error}')
        lease = self.queue.lease_status()
        if (lease is None or lease.lease_id != self.held
                or lease.lifecycle_state.value != 'active' or lease.pid != self.renderer.pid):
            raise RuntimeError('Warm FLUX no longer holds Greenroom execution authority')

    def end_renewal(self):
        self.stop_renewal.set()
        if self.renewal is not None and self.renewal.ident is not None:
            self.renewal.join()

    def release(self, reason):
        self.end_renewal()
        self.queue.release_lease(self.held, released_by=self.owner, reason=reason)
        self.held = None


def run_warm(batch, plan_sha):
    output = batch.output / 'greenroom-batch.json'
    attempt = uuid4().hex
    report = {'schema': 'kaminos.flux3-greenroom-warm-batch.v1', 'route': ROUTE,
              'planSha256': plan_sha, 'origin': batch.origin, 'phase': 'admission',
              'owner': batch.args.agent_id, 'results': [], 'admissions': [], 'pauses': []}
    owns_report = not output.exists()
    lease = None
    save = lambda: write_report(output, report)
    try:
        if not owns_report:
            raise ValueError('Output directory already belongs to another batch')
        batch.validate_target()
        report['experiment'] = batch.plan['experiment']['id']
        from gpu_queue import external_admission
        from gpu_queue.queue import GPUQueue

        units = expand_units(batch.plan)
        report['phase'] = 'preflight'
        mount = batch.preflight()
        batch.native_experiment()

        def verify_inputs():
            if sha256(batch.args.plan.read_bytes()) != plan_sha or batch.preflight() != mount:
                raise ValueError('The plan, mounted source or model manifests changed before execution')

        revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=RENDERER.parent, text=True).strip()
        report.update(mount=mount, producerRevision=revision, queueDir=str(batch.args.queue_dir))
        # Start an idle transport so the external lease is bound to the group that owns Chrome.
        batch.open_renderer(start_new_session=True)
        with stop_flag() as stop:
            lease = WarmLease(GPUQueue(batch.args.queue_dir), external_admission, report['owner'],
                              batch.renderer, stop)
            lease.acquire(report, save)
            verify_inputs()
            report['phase'] = 'loading'
            save()
            resident = batch.start(mount)
            report['browser'] = resident

            def check_parked():
                require_resident(resident, batch.send({'action': 'inspect-parked'}), 'parked')

            for index, unit in enumerate(units):
                lease.assert_active()
                report.update(phase='generating', current=unit['id'])
                save()
                image = batch.render(unit, report)
                if any(row['source'] == image['source'] for row in report['results']):
                    raise ValueError(f'{unit["id"]}: reused a native result source')
                report['results'].append(image)
                report.update(phase='registered', current=None)
                save()
                lease.check()
                if index + 1 == len(units):
                    break
                lease_id = lease.held
                operator_hold = external_admission.warm_pause_requested(lease.queue, lease_id)
                if not operator_hold and not lease.queue.is_paused():
                    continue

                lease.assert_active()
                park = batch.send({'action': 'park'})
                require_resident(resident, park, 'parked')
                pause = {'leaseId': lease_id, 'checkpoint': units[index + 1],
                         'completed': [row['id'] for row in report['results']], 'parked': park}
                report['pauses'].append(pause)
                report['phase'] = 'releasing'
                save()
                lease.release(external_admission.WARM_PAUSE_REASON)
                report['phase'] = 'paused'
                save()
                while (external_admission.warm_pause_requested(lease.queue, lease_id) or lease.queue.is_paused()):
                    lease.check()
                    check_parked()
                    stop.wait(1)

                lease.check()
                batch.verify_prefix(report['results'], batch.native_experiment())
                lease.acquire(report, save, check_resident=check_parked)
                verify_inputs()
                resumed = batch.send({'action': 'resume'})
                require_resident(resident, resumed, 'running')
                pause.update(resumed=resumed, nextLeaseId=lease.held)
                save()
            lease.assert_active()
            batch.send({'action': 'dispose'})
            lease.release('finished; owned browser exited')
            batch.quiesce()
            report['phase'] = 'complete'
            save()
    except (Exception, KeyboardInterrupt) as error:
        report.update(failurePhase=report['phase'], phase='failed', error=str(error))
        if isinstance(error, (InterruptedError, KeyboardInterrupt)):
            report['phase'] = 'cancelled'
        try:
            if lease is not None and lease.held is not None:
                # Chrome must settle while the lease holder process is still observable.
                batch.send({'action': 'dispose'})
                lease.release('failed or stopped; owned browser exited')
        except Exception as cleanup_error:
            report['cleanupError'] = str(cleanup_error)
        finally:
            if lease is not None and lease.held is not None:
                lease.end_renewal()
            try:
                batch.quiesce()
            except Exception as cleanup_error:
                report.setdefault('cleanupError', str(cleanup_error))
        write_report(output if owns_report else batch.output / f'warm-batch.{attempt}.failure.json', report)
        raise
