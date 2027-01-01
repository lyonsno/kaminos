"""Fit matched spatial neural materials on the directory created by blue-labels.mjs."""
from pathlib import Path
import hashlib
import json
import sys

import numpy as np


# The coordinate of each edge vertex denotes the center of its texture texel.
def taps(x, width, height):
    uv = np.clip((x[:, 16:18] + 1) * .5, 0, 1)
    u, v = (uv * np.array([width-1, height-1], dtype=np.float32)).T
    i, j = np.minimum(u.astype(int), width-2), np.minimum(v.astype(int), height-2)
    a, b = u-i, v-j
    index = (i + width*j)[:, None] + [0, 1, width, width+1]
    weight = np.stack([(1-a)*(1-b), a*(1-b), (1-a)*b, a*b], axis=1).astype(np.float32)
    return index, weight


sizes = [(16, 13), (48, 39)]


def inspect_line(values, band):
    size, radius, start = (band[k] for k in ("length", "radius", "start"))
    count = size * (2*radius+1)
    pixels = values[start:start+count].reshape(2*radius+1, size, 3)
    # Store the complete unfiltered measurement, including the rise along
    # the line and its cross section. RGB means alone bury the event.
    luma = pixels @ [.2126, .7152, .0722]
    return dict(angles=band["angles"], profile=luma.mean(1).tolist(),
                contrast=(luma[radius]-.5*(luma[radius-4]+luma[radius+4])).tolist())


def fit(root):
    panels = json.loads((root / "panels.json").read_text())
    rows = root / "samples.jsonl"
    scope = panels["trainingScope"]
    directional = scope == "directional-peels"
    columns = 160 if directional else 96
    with rows.open() as stream:
        data = np.fromiter((json.loads(line) for line in stream), dtype=(np.float32, columns))
    assert data.shape[1] == columns and np.isfinite(data).all()
    cases = panels["counts"]
    assert sum(c["rows"] for c in cases) == len(data)
    assert all(c["rows"] == (data[:, 0] == i).sum() > 0 for i, c in enumerate(cases))
    held = [i for i, c in enumerate(cases) if c["held"]]
    if scope == "saved-spray-at-0.78":
        assert held == [1, 3, 5, 7] and all(c["peak"] == c["load"] == .78 for c in cases)
    else:
        assert (directional or scope == "crossed-peels") and [cases[i]["peak"] for i in held] == [.89, .95]
        assert all(c["held"] == (c["cut"] == "loop") for c in cases)
        poses = {(0, 0), (.68, .68), (.78, .78), (.92, .92), (.78, 1), (.55, .87)}
        if directional:
            poses.update((.78, p) for p in (.86, .92, .98))
            scuffs = {("scuff-"+str(i), .78, p) for i in range(4) for p in (.78, .86, .92, .98, 1)}
            assert {(c["cut"], c["load"], c["peak"]) for c in cases if c["cut"].startswith("scuff-")} == scuffs, (
                "Expected all four open scuff patterns. Replay the straight-only run with 6023614d3."
            )
            assert len(cases) == 3 * len(poses) + 2 + len(scuffs)
            assert all((c["transitionRows"] == 0) == c["held"] for c in cases)
            assert all(cases[i]["load"] == .78 for i in held)
        for cut in ("uncut", "slashes", "cross"):
            assert {(c["load"], c["peak"]) for c in cases if c["cut"] == cut} == poses
    training = np.flatnonzero(~np.isin(data[:, 0], held))
    x, field, rgb = data[:, 1:29], data[:, 29:-3], data[:, -3:]
    baseline = x[:, 24:27] * 5
    target = np.arcsinh(rgb / .035)
    y = np.hstack([target, target - baseline])
    networks = dict(schema="kaminos.blue-networks.v3", seed=panels["seed"], loop=panels["loop"],
                    trainingScope=scope, atlasDropout=0.5, atlasRate=0.25, dataset=hashlib.sha256(rows.read_bytes()).hexdigest(), trainCount=len(training),
                    held=[dict(**cases[i], count=cases[i]["bands"][0]["start"] if cases[i].get("bands") else cases[i]["rows"]) for i in held])
    lookup = [taps(x, *s) for s in sizes]

    def train(name, channels):
        # Same minibatches, spatial initialization and initial response in both fits.
        rng = np.random.default_rng(1701)
        w1 = rng.normal(0, .19, (36, 48))
        w2 = rng.normal(0, .19, (48, 48))
        w3 = rng.normal(0, .13, (48, 6))
        w = [np.pad(w1, ((0, channels), (0, 0))), w2, w3]
        b = [np.zeros(n) for n in [48, 48, 6]]
        grids = [np.zeros((width*height, 4)) for width, height in sizes]
        params = [p.astype(np.float32) for p in w+b+grids]
        w, b, grids = params[:3], params[3:6], params[6:]
        m, v = ([np.zeros_like(p) for p in params] for _ in range(2))

        def inputs(ids):
            features = [(grid[ind[ids]]*weights[ids, :, None]).sum(1)
                        for grid, (ind, weights) in zip(grids, lookup)]
            return np.hstack([x[ids], *features, field[ids, :channels]])

        def forward(a):
            h = np.maximum(a @ w[0] + b[0], 0)
            j = np.maximum(h @ w[1] + b[1], 0)
            return h, j, j @ w[2] + b[2]

        def loss():
            return float(np.abs(forward(inputs(training))[2]-y[training]).mean())

        mask_stream = np.random.default_rng(443)
        start, step = loss(), 0
        for epoch in range(52):
            order = rng.permutation(training)
            for i in range(0, len(order), 512):
                ids = order[i:i+512]
                a = inputs(ids)
                # Keep the local and pose signals useful even for sparsely sampled
                # texels. Drop both grids together, with the same mask in both fits.
                mask = 2.0 * mask_stream.integers(0, 2, (len(ids), 1)).astype(np.float32)
                a[:, 28:36] *= mask
                h, j, pred = forward(a)
                delta = pred - y[ids]
                e = delta / np.sqrt(.04 + delta*delta) / len(ids)
                f = (e @ w[2].T) * (j > 0)
                g = (f @ w[1].T) * (h > 0)
                grads = [a.T @ g, h.T @ f, j.T @ e, g.sum(0), f.sum(0), e.sum(0)]
                # Reverse bilinear lookup. Accumulate contributions even when many
                # samples share a texel, including coincident samples under two lights.
                spatial = (g @ w[0][28:36].T) * mask
                for level, (grid, (index, weights)) in enumerate(zip(grids, lookup)):
                    grad = np.zeros_like(grid)
                    diff = spatial[:, 4*level:4*level+4]
                    np.add.at(grad, index[ids], weights[ids, :, None]*diff[:, None, :])
                    grads.append(grad)
                step += 1
                lr = (.003 if epoch < 38 else .00065) * (1-.999**step)**.5 / (1-.9**step)
                for k, (p, ma, va, grad) in enumerate(zip(params, m, v, grads)):
                    ma *= .9
                    ma += .1 * grad
                    va *= .999
                    va += .001 * grad * grad
                    rate = networks["atlasRate"] if k >= len(w) + len(b) else 1.0
                    p -= rate * lr * ma / (np.sqrt(va) + 1e-8)
        end = loss()
        assert end < start and all(np.isfinite(p).all() for p in params)
        print(name, start, end, flush=True)
        networks[name] = dict(weights=[a.tolist() for a in w], bias=[a.tolist() for a in b],
                              grids=[dict(width=s[0], height=s[1], data=t.ravel().tolist()) for s,t in zip(sizes,grids)],
                              lossStart=start, lossEnd=end)
        witnesses = []
        for j, case in enumerate(held):
            mask = np.flatnonzero(data[:, 0] == case)
            features = inputs(mask)
            output = forward(features)[2]
            error = {}
            bands = cases[case].get("bands", [])
            if directional or scope == "crossed-peels":
                assert [band["angles"] for band in bands] == [[18,42],[18,45],[18,48]]
                error["bands"] = {"teacher": [inspect_line(rgb[mask], band) for band in bands]}
            contacts = bands[0]["start"] if bands else len(mask)
            assert contacts > 0
            for selector in [0, 1]:
                z = output[:, 3*selector:3*selector+3] + selector*baseline[mask]
                pred = .035 * np.sinh(np.maximum(z, 0))
                key = ["whole", "corrected"][selector]
                error[key] = float(np.abs(pred[:contacts] - rgb[mask][:contacts]).mean())
                if bands:
                    error["bands"][key] = [inspect_line(pred, band) for band in bands]
            networks["held"][j][name] = error
            witnesses.append(dict(x=features[0].tolist(), y=output[0].tolist()))
        networks[name]["checks"] = witnesses

    if directional:
        networks.update(training=[c for c in cases if not c["held"]], transition=panels["transition"],
                        stations=panels["stations"], spacing=panels["spacing"])
        train("directional", 128)
        # Train the broad-field control with the very same labels and batches.
        # Keep it in the run directory, outside the live material.
        (root / "directional-network.json").write_text(json.dumps(networks, separators=(",", ":"), allow_nan=False)+"\n")
        del networks["directional"]
        for case in networks["held"]:
            del case["directional"]
        train("matchedBend", 64)
        output = "matched-bend.json"
    else:
        train("local", 0)
        train("deformation", 64)
        output = "paint-networks.json"
    (root / output).write_text(json.dumps(networks, separators=(",", ":"), allow_nan=False)+"\n")


if __name__ == "__main__":
    fit(Path(sys.argv[1]))
