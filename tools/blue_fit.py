"""Matched blue enamel networks. Run on the directory created by blue-labels.mjs."""
from pathlib import Path
import hashlib
import json
import sys

import numpy as np

root = Path(sys.argv[1])
panels = json.loads((root / "panels.json").read_text())
rows = root / "samples.jsonl"
data = np.array([json.loads(line) for line in rows.open()], dtype=np.float32)
assert data.shape[1] == 40 and np.isfinite(data).all()
cases = panels["counts"]
assert len(cases) == 8 and all(c["rows"] == (data[:, 0] == i).sum() > 0 for i, c in enumerate(cases))
held = [i for i, c in enumerate(cases) if c["held"]]
assert [cases[i]["peak"] for i in held] == [.89, .95]
training = np.flatnonzero(~np.isin(data[:, 0], held))
x = data[:, 1:37]
rgb = data[:, 37:]
baseline = x[:, 24:27] * 5
target = np.arcsinh(rgb / .035)
# Two three-channel heads in each fit. The left predicts the entire response.
# The right predicts signed correction to the unshadowed analytic strip.
y = np.hstack([target, target - baseline])
networks = dict(schema="kaminos.blue-networks.v1", seed=panels["seed"], loop=panels["loop"],
                dataset=hashlib.sha256(rows.read_bytes()).hexdigest(), trainCount=len(training),
                held=[dict(peak=cases[i]["peak"], count=cases[i]["rows"]) for i in held])


def train(name, size):
    rng = np.random.default_rng(1701)
    # Pair the initial functions and minibatches. The extra channels start
    # with zero weights and receive gradients in the very first update.
    w1 = rng.normal(0, .23, (28, 24))
    w2 = rng.normal(0, .26, (24, 24))
    w3 = rng.normal(0, .15, (24, 6))
    w = [np.pad(w1, ((0, size-28), (0, 0))), w2, w3]
    b = [np.zeros(n) for n in [24, 24, 6]]
    params = [p.astype(np.float32) for p in w+b]
    w, b = params[:3], params[3:]
    m, v = ([np.zeros_like(p) for p in params] for _ in range(2))
    inputs = np.ascontiguousarray(x[:, :size])

    def forward(a):
        h = np.maximum(a @ w[0] + b[0], 0)
        j = np.maximum(h @ w[1] + b[1], 0)
        return h, j, j @ w[2] + b[2]

    def loss():
        return float(np.abs(forward(inputs[training])[2]-y[training]).mean())

    start = loss()
    step = 0
    for epoch in range(52):
        order = rng.permutation(training)
        for i in range(0, len(order), 512):
            ids = order[i:i+512]
            a = inputs[ids]
            h, j, pred = forward(a)
            delta = pred - y[ids]
            # Smooth L1 keeps single bright Monte Carlo paths bounded in influence.
            e = delta / np.sqrt(.04 + delta*delta) / len(ids)
            f = (e @ w[2].T) * (j > 0)
            g = (f @ w[1].T) * (h > 0)
            grads = [a.T @ g, h.T @ f, j.T @ e, g.sum(0), f.sum(0), e.sum(0)]
            step += 1
            lr = (.003 if epoch < 38 else .00065) * (1-.999**step)**.5 / (1-.9**step)
            for p, ma, va, grad in zip(params, m, v, grads):
                ma *= .9
                ma += .1 * grad
                va *= .999
                va += .001 * grad * grad
                p -= lr * ma / (np.sqrt(va) + 1e-8)
    end = loss()
    assert end < start
    print(name, start, end, flush=True)
    networks[name] = dict(weights=[a.tolist() for a in w], bias=[a.tolist() for a in b],
                          lossStart=start, lossEnd=end)
    witnesses = []
    for j, case in enumerate(held):
        mask = data[:, 0] == case
        output = forward(inputs[mask])[2]
        error = {}
        for selector in [0, 1]:
            z = output[:, 3*selector:3*selector+3] + selector*baseline[mask]
            pred = .035 * np.sinh(np.maximum(z, 0))
            error[["whole", "corrected"][selector]] = float(np.abs(pred - rgb[mask]).mean())
        networks["held"][j][name] = error
        witnesses.append(dict(x=inputs[mask][0].tolist(), y=output[0].tolist()))
    networks[name]["checks"] = witnesses


for key, channels in [("local", 28), ("deformation", 36)]:
    train(key, channels)
print(networks["held"])
(root / "paint-networks.json").write_text(json.dumps(networks, separators=(",", ":"), allow_nan=False)+"\n")
