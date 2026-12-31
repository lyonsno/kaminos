# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "scipy"]
# ///
"""Minimum material for static holds on two equal planar links.

Run `uv run tools/hector_hold.py --out study.json` with a new output path.
Angles are in degrees on disk. The middle and distal links turn relative to
their parent. A fixed rail extends back from the first joint. Paths may
shorten by a common fraction of their maximum sampled length. Inside that
range a path of area A can pull with any tension in [0, A], independently for
each hold. Material costs A times peak length. There is no gravity, learned
control, packing limit, friction, passive force or cost for ideal guides.

The hand world uses eight unit forces. Shuffle and reverse keep each joint's
demands but re-pair them. Disk variants cover all directions analytically
and retain the same eight example recruitments. Each variant fits freely,
then forbids positive distal-only action, then allows only single-joint
action, starting over each time. All paths and areas use the same indices.
Tension columns correspond to the listed active indices. The allocation is
one optimum. Neither its support size nor the placement of equivalent paths
is generally unique. A complete study can include infeasible alternatives.
A failed study identifies the failure phase and retains earlier verified fits.
"""
import argparse
from itertools import product
import json
from pathlib import Path
from typing import NamedTuple

import numpy as np


RADIUS = .06
STROKE = .45
TRAIN = list(product([20, 50, 80], [25, 55, 85]))
INTERIOR = list(product([35, 65], [40, 70]))


class Route(NamedTuple):
    span: str
    x: float  # inward distance from the first crossed joint to the near anchor
    y: float  # outward distance from the last crossed joint to the far anchor
    z: float = 0.  # for a guide, position along the middle link
    s: int = 0  # side at joint 1
    t: int = 0  # side at joint 2


def routes(count, edge=.2):
    """One unit of rail per segment. Both signs at each crossing of a guide."""
    if count < 2 or not RADIUS < edge < .5:
        raise ValueError("need at least two sites with clearance inside the rails")
    sites = np.linspace(edge, 1 - edge, count).tolist()
    candidates = []
    for x, y in product(sites, repeat=2):
        for sign in (-1, 1):
            candidates.append(Route("first", x, y, s=sign))
            candidates.append(Route("second", x, y, t=sign))
        # In a positive bend only the inner rails admit an unobstructed shortcut.
        candidates.append(Route("direct", x, y, s=1, t=1))
        for z, s, t in product(sites, (-1, 1), (-1, 1)):
            candidates.append(Route("guided", x, y, z, s, t))
    return candidates


def crossing(angle, x, y, side):
    """Straight inside chord or outside tangent, circular arc and tangent."""
    r = side * RADIUS
    if np.all(side * angle < 0):
        return x + y - r * angle, np.full_like(angle, r)
    if not np.all(side * angle > 0) or min(x, y) <= RADIUS:
        raise ValueError("crossing outside supported bend or clearance")
    dx = y * np.cos(angle) - r * np.sin(angle)
    dy = y * np.sin(angle) + r * np.cos(angle)
    length = np.hypot(dx + x, dy - r)
    return length, (dx * r + dy * x) / length


def mechanics(paths, poses):
    """Length and signed moment per unit tension in each pose, by virtual work."""
    a, b = poses.T
    if not (np.all(poses > 0) or np.all(poses < 0)) or np.any(abs(poses) > np.pi / 2):
        raise ValueError("require same-sense bends within a quarter turn")
    length = np.zeros((len(poses), len(paths)))
    m = np.zeros((len(poses), 2, len(paths)))
    for i, (span, x, y, z, s, t) in enumerate(paths):
        if span == "direct":
            # Frame on the middle link, hinge centers (0,0) and (1,0).
            r = s * RADIUS
            px = -x * np.cos(a) + r * np.sin(a)
            py = x * np.sin(a) + r * np.cos(a)
            dx = 1 + y * np.cos(b) - r * np.sin(b)
            dy = y * np.sin(b) + r * np.cos(b)
            gaps = [py, dy, dx * np.sin(a) + dy * np.cos(a),
                    (1 - px) * np.sin(b) + py * np.cos(b)]
            if s != t or np.min(s * np.array(gaps)) < RADIUS:
                raise ValueError("shortcut intersects a rail")
            length[:, i] = np.hypot(dx - px, dy - py)
            m[:, 0, i] = (dx * py - dy * px) / length[:, i]
            m[:, 1, i] = ((dx - 1) * py - dy * (px - 1)) / length[:, i]
        elif span == "guided":
            left, m[:, 0, i] = crossing(a, x, z, s)
            right, m[:, 1, i] = crossing(b, 1 - z, y, t)
            # A transverse bore between opposite faces adds fixed length.
            length[:, i] = left + right + abs(s - t) * RADIUS
        elif span == "first":
            length[:, i], m[:, 0, i] = crossing(a, x, y, s)
        elif span == "second":
            length[:, i], m[:, 1, i] = crossing(b, x, y, t)
        else:
            raise ValueError("unknown route")
    return length, m


def load_map(poses):
    """Torques balancing unit Cartesian hand loads, including both lever arms."""
    a, b = poses.T
    distal = np.stack((np.sin(a+b), -np.cos(a+b)), axis=1)
    proximal = np.stack((np.sin(a), -np.cos(a)), axis=1)
    return np.stack((proximal + distal, distal), axis=1)


def demands(poses):
    theta = np.arange(4) * np.pi / 4
    half = np.stack((np.cos(theta), np.sin(theta)))
    hand = (load_map(poses) @ np.c_[half, -half]).transpose(0, 2, 1)
    result = {"hand": hand}
    # Counterfactuals operate on joint demands. They need not be unit hand loads.
    for key, order in [("shuffle", [1, 6, 4, 3, 5, 2, 0, 7]),
                       ("reverse", [4, 5, 6, 7, 0, 1, 2, 3])]:
        result[key] = hand.copy()
        result[key][:, :, 1] = hand[:, order, 1]
    return result


def normals_of(arms):
    directions = np.vstack([np.eye(2), np.c_[-arms[1], arms[0]]])
    return np.unique(np.vstack([directions, -directions]), axis=0)


def capacity(moment, area, load):
    """Largest force disk contained in the attainable torque polygon, per pose.

    The polygon is the sum of the segments [0, area_i * moment_i]. Every edge
    is parallel to a generator, so testing both perpendiculars suffices.
    Include the axes for rank-deficient cases. The load ellipse has support
    ||n @ load|| in direction n.
    """
    result = []
    for arms, transform in zip(moment, load, strict=True):
        normals = normals_of(arms[:, area > 0])
        demand = np.linalg.norm(normals @ transform, axis=1)
        valid = demand > 0
        supply = np.maximum(normals[valid] @ arms, 0) @ area
        result.append(float(np.min(supply / demand[valid])))
    return result


class Infeasible(ValueError):
    """No allocation can cover these demands with the eligible paths."""


def fit(cost, moment, loads, disk=None):
    """Buy one set of areas and recruit independently for each required hold."""
    from scipy.optimize import linprog
    from scipy.sparse import block_diag, csr_matrix

    # Every polygon edge is parallel to a purchased generator. Start with
    # axis demands, add normals of newly bought paths, and solve again.
    # Each relaxation is a lower bound and keeps *all* paths eligible.
    # Once every active normal has been priced the polygon is sufficient.
    priced = np.zeros(len(cost), bool)
    while True:
        rows, required = [], []
        for j, arms in enumerate(moment):
            normals = normals_of(arms[:, priced])
            rows.append(np.maximum(normals @ arms, 0))
            if disk is None:
                required.append(np.max(normals @ loads[j].T, axis=1))
            else:
                required.append(np.linalg.norm(normals @ disk[j], axis=1))
        matrix, rhs = np.vstack(rows), np.concatenate(required)
        solution = linprog(cost, A_ub=-matrix, b_ub=-rhs, method="highs-ds")
        if solution.status == 2:
            raise Infeasible(f"area optimization infeasible: {solution.message}")
        if not solution.success:
            raise RuntimeError(f"area optimization failed: {solution.message}")
        area = solution.x
        if not np.isfinite(area).all() or (area < 0).any():
            raise ArithmeticError("invalid allocated area")
        active = area > 0
        if not np.any(active & ~priced):
            break
        priced |= active
    # Scale nonnegative shadow prices down, if needed, for a feasible dual.
    if not np.isfinite(solution.ineqlin.marginals).all():
        raise ArithmeticError("nonfinite dual prices")
    prices = np.maximum(0, -solution.ineqlin.marginals)
    prices /= max(1., np.max((prices @ matrix) / cost))
    bound = prices @ rhs
    if not np.isfinite(bound) or not np.isclose(cost @ area, bound, rtol=1e-8, atol=1e-8):
        raise ArithmeticError("material price has no matching dual bound")

    # Independently obtain actual bounded tensions, including on the last
    # load in each pose. This LP has no area or support-function variables.
    # Store only positive-area columns. All other forces are identically zero.
    forces = np.zeros((*loads.shape[:2], int(active.sum())))
    if active.any():
        steps = [csr_matrix(arms[:, active]) for arms in moment for _ in range(loads.shape[1])]
        ceiling = np.tile(area[active], len(steps))
        recruitment = linprog(np.ones(len(ceiling)), A_eq=block_diag(steps, format="csr"),
                              b_eq=loads.ravel(), bounds=np.c_[np.zeros_like(ceiling), ceiling],
                              method="highs-ds")
        if not recruitment.success:
            raise ArithmeticError(f"no recruitment witness: {recruitment.message}")
        forces = recruitment.x.reshape(*loads.shape[:2], -1)
    if not np.isfinite(forces).all():
        raise ArithmeticError("nonfinite recruitment witness")
    residual = np.max(abs(np.einsum("pjr,pfr->pfj", moment[:, :, active], forces) - loads))
    if not np.isfinite(residual) or residual > 1e-7:
        raise ArithmeticError("tension witness failed equilibrium")
    if np.any(forces < -1e-8) or np.any(forces > area[active] + 1e-8):
        raise ArithmeticError("tension witness failed capacity")
    return dict(status="optimal", cost=float(cost @ area), lower_bound=float(bound), area=area.tolist(),
                tension=forces.tolist(), peak_residual=float(residual))


def compare(count, edge=.2, stroke=STROKE, *, report=None):
    """Pairing controls and ablations, re-optimizing from scratch each time."""
    if report is None:
        report = {}
    report.update(status="running", phase="configuration", worlds={})
    if not np.isfinite([edge, stroke]).all():
        raise ValueError("require finite rail and shortening parameters")
    report.update(sites=count, edge=edge, stroke=stroke, radius=RADIUS)
    if not 0 < stroke <= 1:
        raise ValueError("invalid fractional shortening limit")
    candidates = routes(count, edge)
    report["phase"] = "solver import"
    import scipy
    report.update(method="highs-ds", scipy=scipy.__version__, numpy=np.__version__,
                  poses=TRAIN, interior=INTERIOR, candidate_count=len(candidates), phase="geometry")
    train, interior = np.radians(TRAIN), np.radians(INTERIOR)
    lengths, full_moment = mechanics(candidates, train)
    if not np.isfinite(lengths).all() or not np.isfinite(full_moment).all():
        raise ArithmeticError("nonfinite path geometry")
    allowed = np.ptp(lengths, axis=0) <= stroke * lengths.max(axis=0)
    paths = [p for p, keep in zip(candidates, allowed) if keep]
    cost = lengths.max(axis=0)[allowed]
    moment = full_moment[:, :, allowed]
    extra_length, extra_moment = mechanics(paths, interior)
    if (extra_length > cost + 1e-10).any() or (extra_length < (1 - stroke) * cost - 1e-10).any():
        raise ArithmeticError("unseen pose outside available stroke")
    # Classify by measured action. The unrestricted fit sees no class labels.
    crosses = np.any(abs(moment) > 1e-12, axis=0)
    local = ~crosses[0] & (moment[:, 1] > 0).all(axis=0)
    masks = {"free": np.ones(len(paths), bool), "without_local": ~local,
             "single_only": crosses.sum(axis=0) == 1}
    report.update(paths=[p._asdict() for p in paths], length=lengths[:, allowed].tolist(),
                  moment=moment.tolist(), phase="demands")
    tasks = demands(train)
    for key in ("hand", "shuffle", "reverse", "hand_disk", "reverse_disk"):
        base = key.removesuffix("_disk")
        torque = tasks[base]
        report["phase"] = key
        world = report["worlds"][key] = {"torque": torque.tolist()}
        disk = None
        if base != "shuffle":
            transform, interior_map = load_map(train), load_map(interior)
            if base == "reverse":
                transform[:, 1] *= -1
                interior_map[:, 1] *= -1
            if key.endswith("_disk"):
                disk = transform
                world["disk_map"] = disk.tolist()
        for name, mask in masks.items():
            report["phase"] = f"{key}/{name}"
            if not mask.any():
                world[name] = dict(status="infeasible", reason="no eligible paths for nonzero loads")
                continue
            try:
                fitted = fit(cost[mask], moment[:, :, mask], torque, disk)
            except Infeasible as error:
                world[name] = dict(status="infeasible", reason=str(error))
                continue
            area = np.zeros(len(paths))
            area[mask] = fitted["area"]
            fitted.update(area=area.tolist(), active=np.flatnonzero(area > 0).tolist(),
                          local_cost=float(cost[local] @ area[local]))
            if base != "shuffle":
                fitted["train_disk"] = capacity(moment, area, transform)
                fitted["interior_disk"] = capacity(extra_moment, area, interior_map)
                if disk is not None and min(fitted["train_disk"]) < 1 - 1e-7:
                    raise ArithmeticError("all-direction hold has a gap")
            # Validate the complete witness, including derived capacity fields,
            # before making it part of the recoverable results.
            json.dumps(fitted, allow_nan=False)
            world[name] = fitted
    report.update(phase="finished", status="complete")
    return report


def price(design):
    return f"{design['cost']:.3f}" if design["status"] == "optimal" else design["status"]


def main(argv=None):
    parser = argparse.ArgumentParser(description="Optimize a two-link arm for static hand loads.")
    parser.add_argument("--sites", default=4, help="attachment stations per rail")
    parser.add_argument("--edge", default=.2, help="distance of end stations from hinges")
    parser.add_argument("--stroke", default=STROKE, help="fraction of peak path length")
    parser.add_argument("--out", type=Path, required=True, help="new JSON path for complete solutions")
    args = parser.parse_args(argv)
    result = dict(phase="configuration", requested={
        "sites": args.sites, "edge": args.edge, "stroke": args.stroke})
    with args.out.open("x") as destination:
        try:
            compare(int(args.sites), float(args.edge), float(args.stroke), report=result)
            payload = json.dumps(result, allow_nan=False)
        except Exception as error:
            result.update(status="failed", error=f"{type(error).__name__}: {error}")
            destination.write(json.dumps(result, allow_nan=False) + "\n")
            raise
        destination.write(payload + "\n")
    print("world                  free    remove local    single only    local share")
    for key, world in result["worlds"].items():
        free = world["free"]
        share = f"{free['local_cost'] / free['cost']:.1%}" if free["status"] == "optimal" else "n/a"
        print(f"{key:<13} {price(free):>13} {price(world['without_local']):>15}"
              f" {price(world['single_only']):>14} {share:>14}")
    for key in ("hand", "hand_disk"):
        baseline = result["worlds"][key]["free"]
        if baseline["status"] != "optimal":
            continue
        print(f"{key} all-direction load fraction, trained poses {min(baseline['train_disk']):.4f},"
              f" interior poses {min(baseline['interior_disk']):.4f}")


if __name__ == "__main__":
    main()
