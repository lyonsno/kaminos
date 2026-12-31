"""Light-independent directional address fit. Run with numpy and scikit-learn.

    python tools/secondary_fit.py CAPTURE OUTPUT

All targets are measured on hardware by assay-secondary.mjs. Never train on
radiance. The geometry-dependent output is a source triangle and two weights,
or a miss. Convert to BVH order only when exporting for optical evaluation.
"""
import hashlib
import json
from pathlib import Path
import sys
if __name__ == '__main__':
    source_dir, output_dir = map(Path, sys.argv[1:])
    output_dir.mkdir()
    startup = output_dir / 'report.json'
    startup.write_text(json.dumps(dict(phase='dependencies', kind='fit')))

try:
    import numpy as np
    import sklearn
    from sklearn.tree import DecisionTreeRegressor
except Exception as e:
    if __name__ == '__main__':
        startup.write_text(json.dumps(dict(phase='failed', kind='fit',
                                          failedAt='dependencies', failure=repr(e))))
    raise


def digest(a):
    return hashlib.sha256(a.tobytes()).hexdigest()


def checked(a, expected):
    if digest(a) != expected:
        raise ValueError('input digest mismatch')
    return a


def validate(report):
    if report.get('phase') != 'complete':
        raise ValueError('incomplete capture')
    if report.get('adapter', {}).get('authority') != 'hardware-execution':
        raise ValueError('requires hardware capture')
    if report.get('kind') != 'capture' or set(report['scenes']) != {'chair', 'kiln', 'start', 'release', 'after'}:
        raise ValueError('requires all five original captures')
    for name, scene in report['scenes'].items():
        angles = [27,39,48] if name in ('chair','kiln') else [27,33,39,42,48]
        if (scene.get('angles') != angles or scene.get('azimuth') != 18
                or set(scene.get('checks', {})) != set(map(str, angles))):
            raise ValueError('incomplete lighting sweep')
        for angle in angles:
            result = scene['checks'][str(angle)]
            if result['mismatches'] or not 0 <= result['relativeL1'] <= .001:
                raise ValueError('unverified reconstruction')


def receivers(path, meta):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != meta.get('receiverDigest'):
        raise ValueError('ordered receiver digest mismatch')
    return json.loads(raw)


def pack(uv, ids, inverse=False):
    # Same chart table in both directions, including charts with no training hits.
    keys, cells = np.unique(ids, return_inverse=True)
    n = int(np.ceil(np.sqrt(len(keys))))
    xy = np.column_stack((cells % n, cells // n))
    return uv * n - xy if inverse else (uv + xy) / n


def learn(x, target, labels):
    # The joint target is (hit, hit * normalized position). A terminal
    # partition chooses an observed address near its conditional hit mean.
    # A centroid is not a valid label on two disconnected sheets.
    tree = DecisionTreeRegressor(min_samples_leaf=8, random_state=34).fit(x, target)
    leaf = tree.apply(x)
    mu = tree.tree_.value[:, :, 0]
    eligible = np.flatnonzero((target[:, 0] > 0) & (mu[leaf, 0] > .5))
    loc = leaf[eligible]
    centers = mu[loc, 1:] / mu[loc, :1]
    d2 = ((target[eligible, 1:] - centers) ** 2).sum(1)
    ranked = eligible[np.lexsort((d2, loc))]
    ids, first = np.unique(leaf[ranked], return_index=True)
    table = np.zeros((tree.tree_.node_count, 3), dtype=labels.dtype)
    table[:, 0] = -1
    table[ids] = labels[ranked[first]]
    return tree, table


def lookup(model, x):
    tree, table = model
    return table[tree.apply(x)]


def unit(p):
    return p / np.maximum(1.e-12, np.linalg.norm(p, axis=1, keepdims=True))


def local(r, n):
    helper = np.where((np.abs(n[:, 1]) > .99)[:, None], [1., 0., 0.], [0., 1., 0.])
    u = unit(np.cross(helper, n))
    return np.column_stack([(r * axis).sum(1) for axis in [u, np.cross(n, u), n]])


def mapped(tri, addresses):
    # Misses go to a dummy value masked out of all downstream measurements.
    face = tri[np.maximum(addresses[:, 0].astype(int), 0)]
    weights = np.column_stack([1 - addresses[:, 1:].sum(1), addresses[:, 1:]])
    return np.einsum('ij,ijk->ik', weights, face)


def rates(actual, pred):
    hit, reported = actual[:, 0] >= 0, pred[:, 0] >= 0
    both = (hit & reported).sum()
    return dict(n=int(len(hit)), hits=int(hit.sum()), predicted=int(reported.sum()),
                precision=float(both / reported.sum()) if reported.any() else None,
                recall=float(both / hit.sum()) if hit.any() else None,
                missRecall=float((~reported)[~hit].mean()) if not hit.all() else None)


def measure(data, mask, pred):
    labels = data.labels[mask]
    m = rates(labels, pred)
    both = (labels[:, 0] >= 0) & (pred[:, 0] >= 0)
    dist = np.linalg.norm(mapped(data.xyz, labels[both]) - mapped(data.xyz, pred[both]), axis=1)
    match = data.chart[labels[both, 0].astype(int)] == data.chart[pred[both, 0].astype(int)]
    return dict(m, medianHitDistance=float(np.median(dist)) if both.any() else None,
                recovered1pct=float((dist <= .01).sum() / m['hits']) if m['hits'] else None,
                recoveredChart=float(match.sum() / m['hits']) if m['hits'] else None)

class Dataset:
    def __init__(self, src, name, meta):
        def read(suffix, dtype='<f4'):
            return np.fromfile(src / (name + '-' + suffix), dtype=dtype)

        count, n = meta['count'], meta['samples']
        tri = checked(read('tri.f32'), meta['geometry']).reshape(meta['triangles'], 17)
        order = checked(read('index.u32','<u4'), meta['order'])
        p = checked(read('paths.f32'), meta['paths']).reshape(n * count, 12)
        if not np.array_equal(np.sort(order), np.arange(len(tri))):
            raise ValueError('invalid BVH permutation')
        self.inverse = np.argsort(order)
        self.layout = tri[:, :8]
        self.chart = tri[:, 0]
        uv = tri[:, 2:8].reshape(-1, 3, 2)
        xyz = tri[:, 8:].reshape(-1, 3, 3)
        corners = xyz.reshape(-1, 3)
        self.diagonal = float(np.linalg.norm(np.ptp(corners, axis=0)))
        self.xyz = (xyz - corners.mean(0)) / self.diagonal
        self.asset = 'asset' in meta
        a = receivers(src / (name + '-receivers.json'), meta)
        if len(a) != count or sum(bool(v) for v in a) != meta['receivers']:
            raise ValueError('missing receivers')
        self.active = np.flatnonzero(p[:, 3] >= -1)
        self.empty = np.zeros((len(p), 3), '<f4')
        self.empty[:, 0] = p[:, 3]
        draw, ray = np.divmod(self.active, count)
        fa = np.array([v['triangleIndex'] if v else -1 for v in a])
        if np.any(fa[ray] < 0):
            raise ValueError('invalid receiver')
        ab = np.array([v['barycentric'] if v else [0, 0, 0] for v in a])
        self.uv = np.einsum('ij,ijk->ik', ab, uv[fa])[ray]
        self.islands = self.chart[fa[ray]]
        self.local = local(p[self.active, :3], p[self.active, 8:11])
        self.x = np.column_stack((self.uv, self.local))
        self.labels = p[self.active][:, [3, 7, 11]]
        hit = self.labels[:, 0] >= 0
        self.labels[hit, 0] = order[self.labels[hit, 0].astype(int)]
        self.labels[~hit, 1:] = 0
        self.target = np.column_stack((hit, mapped(self.xyz, self.labels) * hit[:, None]))
        self.test = draw >= 3 * n // 4
        self.view = ray >= 3 * count // 4 if self.asset else np.zeros_like(self.test)
        self.train = ~(self.test | self.view)
        self.stats = dict(inputs=['u','v','dx_local','dy_local','dz_local'],
                          train=int(self.train.sum()), firstHeldDraw=3*n//4, diagonal=self.diagonal,
                          firstHeldCameraRay=3*count//4 if self.asset else None,
                          zeroAreaUV=int((np.linalg.det(uv[:,1:] - uv[:,:1]) == 0).sum()))

    def fit(self, x, mask):
        return learn(x[mask], self.target[mask], self.labels[mask])

    def export(self, dest, pred):
        positive = pred[:, 0] >= 0
        out = self.empty.copy()
        out[self.active] = pred
        out[self.active[positive], 0] = self.inverse[pred[positive, 0].astype(int)]
        out.tofile(dest)
        return digest(out)


def save(model, path):
    tree, table = model
    t = tree.tree_
    np.savez(path, address=table, feature=t.feature, threshold=t.threshold,
             left=t.children_left, right=t.children_right)
    return int(t.node_count)


def fit_mesh(data, stats, model, other):
    held = data.view
    pred = lookup(model, data.x)
    stats['heldCamera'] = measure(data, held, pred[held])
    stats['unseenAssetHitOnly'] = rates(data.labels, lookup(other, data.x))
    uv = pack(data.uv, data.islands)
    recovered = pack(uv, data.islands, True)
    stats['maxUVRoundtrip'] = float(np.max(abs(data.uv - recovered)))
    restored = lookup(model, np.column_stack((recovered, data.local)))
    if not np.array_equal(pred, restored):
        raise ValueError('chart roundtrip changed path lookup')
    x = np.column_stack((uv, data.local))
    stats['movedCharts'] = measure(data, held, lookup(model, x[held]))
    same = data.test & ~data.view
    stats['movedChartsHeldDraws'] = measure(data, same, lookup(model, x[same]))
    repacked = data.fit(x, data.train)
    stats['refitCharts'] = measure(data, held, lookup(repacked, x[held]))
    stats['refitChartsHeldDraws'] = measure(data, same, lookup(repacked, x[same]))
    stats['changedUnderPacking'] = float((pred != lookup(model, x)).any(1).mean())
    # A second model tests whether camera coverage limited the first model.
    covered = data.fit(data.x, ~data.test)
    stats['allCamerasHeldDraws'] = measure(data, data.test, lookup(covered, data.x[data.test]))
    return pred


def run(src, dest):
    report = dict(phase='inputs', kind='fit', numpy=np.__version__, sklearn=sklearn.__version__,
                  source=str(src.resolve()), scenes={})

    def stage(name):
        report['phase'] = name
        (dest / 'report.json').write_text(json.dumps(report, indent=2, allow_nan=False))

    stage('inputs')
    try:
        original = json.loads((src/'report.json').read_text())
        validate(original)
        report.update(adapter=original['adapter'], loop=original['loop'])
        models = {}
        for name in ['chair', 'kiln', 'start', 'release', 'after']:
            stage(name)
            meta = report['scenes'][name] = original['scenes'][name].copy()
            data = Dataset(src, name, meta)
            result = meta['lookup'] = data.stats
            if name == 'start':
                layout = data.layout
            if not data.asset and not np.array_equal(layout, data.layout):
                raise ValueError('source triangle identity changed')
            if name == 'release':
                result.update(train=0)
            if name != 'release':
                models[name] = data.fit(data.x, data.train)
                result['nodes'] = save(models[name], dest/(name+'.npz'))
            current = 'start' if name == 'release' else name
            result['model'] = current
            if data.asset:
                if name == 'chair':
                    chair = data
                    continue
                arms = [('chair', chair, 'kiln'), ('kiln', data, 'chair')]
                for tag, mesh, other in arms:
                    info = report['scenes'][tag]
                    pred = fit_mesh(mesh, info['lookup'], models[tag], models[other])
                    info['predicted'] = mesh.export(dest/(tag+'-predicted.f32'), pred)
                    test = mesh.test & ~mesh.view
                    info['lookup']['heldDraws'] = measure(mesh, test, pred[test])
                del arms, mesh, chair
            else:
                pred = lookup(models[current], data.x)
                result['heldDraws'] = measure(data, data.test, pred[data.test])
                meta['predicted'] = data.export(dest/(name+'-predicted.f32'), pred)
                if name == 'after':
                    frozen = lookup(models['start'], data.x)
                    result['frozen'] = measure(data, data.test, frozen[data.test])
                    result['frozenDigest'] = data.export(dest/'after-frozen.f32', frozen)
        stage('complete')
    except Exception as e:
        report.update(failedAt=report['phase'], failure=repr(e))
        stage('failed')
        raise


if __name__ == '__main__':
    run(source_dir, output_dir)
