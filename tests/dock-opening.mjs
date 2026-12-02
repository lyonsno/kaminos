// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {initialPlace, planPlace} from '../stockroom-place-state.mjs';
import {createDockOpening, openingRect} from '../dock-opening.mjs';

const base = {...initialPlace(), realization: 'deck'};
const between = [-.65, .11, .55, .59];
const across = [-.65, -.24, .55, .24];
const beam = item => item.id.startsWith('beam:');

test('moving one footprint into framing adds a beam cut while leaving its board count unchanged', () => {
  const opening = createDockOpening(base);
  const first = opening.preview(between, 'frame');
  const second = opening.preview(across, 'frame');
  assert.equal(first.removed.boards.length, 3);
  assert.equal(second.removed.boards.length, 3);
  assert.equal(first.removed.beams.length, 0);
  assert.equal(second.removed.beams.length, 1);
  assert.ok(Math.abs(second.removed.beams[0].size[0] - 1.2) < 1e-7);
  assert.ok(Math.abs(second.removed.beams[0].position[0] + .05) < 1e-7);
  assert.equal(first.plan.frame.filter(beam).length, 5);
  assert.equal(second.plan.frame.filter(beam).length, 6);
  assert.ok(first.removed.supports.length > 0, 'A footing can move even with the beam intact');
  assert.ok(first.added.supports.length > 0);
});

test('board-depth preview retains all framing, insert and the source allocation', () => {
  const original = structuredClone(base);
  const opening = createDockOpening(original);
  const baseline = planPlace(base);
  const cut = opening.preview(across, 'boards');
  assert.deepEqual(cut.plan.frame, baseline.frame);
  assert.deepEqual(cut.plan.insert, baseline.insert);
  assert.deepEqual(cut.removed.beams, []);
  assert.deepEqual(cut.removed.supports, []);
  assert.deepEqual(cut.added.supports, []);
  assert.deepEqual(original, base);
  assert.notDeepEqual(cut.plan.boards, baseline.boards);
});

test('candidate geometry comes from Stockroom with prior space and edited outline intact', () => {
  const place = structuredClone(base);
  place.regions[0].west = [[-1, 0], [-.4, -.5], [.25, -.5], [1, 0]];
  place.regions.push({id: 'opening', role: 'space', shape: 'box', center: [-1.7, 0], half: [.3, .3]});
  const copy = structuredClone(place);
  const opening = createDockOpening(place);
  const cut = opening.preview(across, 'frame');
  assert.deepEqual(cut.plan, planPlace({...copy, regions: [...copy.regions, cut.space]}));
  assert.deepEqual(place, copy);
  assert.deepEqual(opening.preview([6, 6, 7, 7], 'frame').removed,
    {boards: [], beams: [], supports: []});
  assert.deepEqual(openingRect([2, -1], [-1, 1]), [-1, -1, 2, 1]);
  assert.equal(opening.preview([1, 1, 1.02, 1.02], 'frame'), null);
});

test('overlapping openings combine board cuts while only deep outlines change framing', () => {
  const planner = createDockOpening(base);
  const extra = [-1.25, -.2, -.25, .22];
  const deep = planner.preview(across, 'frame');
  const pair = planner.previewMany([{rect: across, depth: 'frame'}, {rect: extra, depth: 'boards'}]);
  assert.deepEqual(pair.plan.frame, deep.plan.frame);
  assert.deepEqual(pair.plan.boards, planPlace({...base, regions: [...base.regions, ...pair.spaces]}).boards);
  assert.equal(pair.spaces.length, 2);
  assert.notDeepEqual(pair.plan.boards, deep.plan.boards);
  assert.equal(planner.previewMany([]), null);
});
