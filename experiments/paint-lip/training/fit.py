"""Fit a two-axis neural pigment field to native teacher RGB; NumPy, one CPU thread.

Run sample.mjs first, then fit.py DATASET MODEL.bin REPORT.json. The supervised
readout sees every training texel. Validation samples are halfway between
training sites on both axes and are used only after the parameters are frozen.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path

for name in ("OPENBLAS_NUM_THREADS", "VECLIB_MAXIMUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[name] = "1"
import numpy as np


def fit_face(colors, factors):
    # Decorrelate the observed RGB, then learn the most energetic separable
    # material-coordinate factors across those directions. Both axes and the
    # RGB projection are fit independently for each face.
    flat = colors.reshape(-1, 3).astype(np.float64)
    centered = flat - flat.mean(0)
    _, axes = np.linalg.eigh(centered.T @ centered)
    modes = []
    for axis in axes.T:
        field = (centered @ axis).reshape(colors.shape[:2])
        left, scales, right = np.linalg.svd(field, full_matrices=False)
        for k, scale in enumerate(scales[:factors]):
            modes.append((scale, left[:, k], right[k]))
    modes.sort(key=lambda mode: mode[0], reverse=True)
    # Signed pairs allow positive and negative parts separate output weights.
    u = np.stack([x * np.sqrt(s) for s, x, _ in modes[:factors]], axis=-1)
    v = np.stack([y * np.sqrt(s) for s, _, y in modes[:factors]], axis=-1)
    product = (u[:, None, :] * v[None, :, :]).reshape(-1, factors)
    h = np.maximum(0., np.concatenate((product, -product), axis=-1))
    design = np.column_stack((h, np.ones(len(h))))
    gram = design.T @ design
    gram.flat[::len(gram)+1] += 1e-7
    readout = np.linalg.solve(gram, design.T @ flat)
    return u, v, readout


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fit(dataset, model, report):
    source = json.loads((dataset / 'samples.json').read_text())
    if source['phase'] != 'complete':
        raise ValueError('Incomplete native teacher observations')
    def load(name):
        entry = source['sets'][name]
        data = (dataset / (name+'.rgb32')).read_bytes()
        if digest(data) != entry['sha256']:
            raise ValueError(name+' samples changed')
        n = entry['axisSamples']
        return np.frombuffer(data, dtype='<f4').reshape(3, n, n, 3)
    samples = load('training')
    n, groups = source['resolution'], source['groups']
    if samples.shape != (3, n, n, 3) or not np.isfinite(samples).all():
        raise ValueError('Invalid training set')
    rows = groups*2+1
    texture = np.zeros((3, rows, n, 4), '<f4')
    predictions = []
    for face, colors in enumerate(samples):
        u, v, head = fit_face(colors, groups*4)
        for g in range(groups):
            slab = slice(4*g, 4*g+4)
            texture[face, g] = u[:, slab]
            texture[face, g+groups] = v[:, slab]
        for g in range(groups*2):
            texture[face, -1, 3*g:3*g+3] = head[4*g:4*g+4].T
        texture[face, -1, 6*groups, :3] = head[-1]
        # Re-evaluate the packed weights at held-out UV centers.
        a = texture[face, :groups].transpose(1, 0, 2).reshape(n,-1)
        b = texture[face, groups:2*groups].transpose(1,0,2).reshape(n,-1)
        product = (a[1:]+a[:-1])[:,None,:] * (b[1:]+b[:-1])[None,:,:] * .25
        h = np.maximum(0., np.concatenate((product, -product), axis=-1))
        rgb_weights = texture[face,-1,:6*groups].reshape(groups*2,3,4).transpose(0,2,1).reshape(groups*8,3)
        predictions.append(np.clip(h @ rgb_weights + texture[face,-1,6*groups,:3],0.,1.))
    validation = load('validation')
    raw = texture.tobytes()
    report.update(model='8 learned separable UV factors, signed ReLU pairs, fitted linear RGB head per face',
                  numpy=np.__version__, source=source, modelBytes=len(raw), modelSha256=digest(raw))
    report['validation'] = []
    for truth, pred in zip(validation, predictions):
        diff = np.abs(truth-pred)
        # All three light marks have linear red > .5 and all their substrates < .5.
        actual, inferred = truth[...,0] > .5, pred[...,0] > .5
        report['validation'].append(dict(rgbMAE=float(diff.mean()), markIoU=float((actual & inferred).sum()/(actual | inferred).sum()),
                                         teacherMarkSites=int(actual.sum()), learnedMarkSites=int(inferred.sum())))
    if not np.isfinite(texture).all():
        raise ValueError('Nonfinite weight payload')
    model.write_bytes(raw)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('dataset', 'model', 'report'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    report = dict(phase='fit')
    try:
        fit(args.dataset, args.model, report)
        report['phase'] = 'complete'
    except Exception as exc:
        report['failure'] = str(exc)
        raise
    finally:
        args.report.write_text(json.dumps(report, indent=2)+'\n')
