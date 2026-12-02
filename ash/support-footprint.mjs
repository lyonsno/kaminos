const cardinal = [[-1,0],[1,0],[0,-1],[0,1]];
const directions = [...cardinal,[-1,-1],[1,-1],[-1,1],[1,1]];
export const ashRepose = .85;

export function pipeFootprintDepth(axialClearance, radius, angle) {
  // The projected width left before the ash reaches the side of the pipe.
  return ashRepose * Math.max(0, Math.min(axialClearance, radius * (1 - Math.abs(Math.sin(angle)))));
}

export function createFootprintSurface({id, pitch, minX, minZ, width, depth, sample}) {
  if (typeof id !== 'string' || !id || !Number.isFinite(pitch) || pitch <= 0 ||
      ![minX,minZ].every(Number.isFinite) || ![width,depth].every(n => Number.isSafeInteger(n) && n > 0) ||
      typeof sample !== 'function') throw Error('Invalid ash receiving footprint');
  const cells = new Array(width * depth);
  const occupied = new Set();
  const neighbors = (i, j) => i >= 0 && i < width && j >= 0 && j < depth ? cells[i + j * width] : undefined;
  const area = pitch * pitch;
  const queues = [];
  let dirty = false;

  for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
    const x = minX + (i + .5) * pitch, z = minZ + (j + .5) * pitch;
    const y = sample(x, z);
    if (Number.isFinite(y)) cells[i + j * width] = {i, j, x, z, y, thickness:0, distance:Infinity, next:null};
  }

  function canTraverse(from, to, di, dj) {
    return to && to.y - from.y <= ashRepose * pitch * Math.hypot(di,dj) &&
      (!di || !dj || (neighbors(from.i + di, from.j) && neighbors(from.i, from.j + dj)));
  }

  // Trace shortest routes back from spill edges. Diagonal moves cost one grid
  // step too, which makes the distance a conservative estimate of radius.
  for (const cell of cells) {
    if (!cell) continue;
    const opening = cardinal.find(([di,dj]) => !neighbors(cell.i+di,cell.j+dj));
    if (!opening) continue;
    const [di,dj] = opening;
    cell.distance = .5 * pitch;
    cell.next = {x:cell.x + di * pitch,z:cell.z + dj * pitch};
    queues.push(cell);
  }
  for (let index = 0; index < queues.length; index++) {
    const next = queues[index];
    for (const [di,dj] of directions) {
      const cell = neighbors(next.i + di, next.j + dj);
      if (cell?.distance === Infinity && canTraverse(cell, next, -di, -dj)) {
        const drop = cell.y - next.y > ashRepose * pitch * Math.hypot(di,dj);
        cell.distance = drop ? .5 * pitch : next.distance + pitch;
        cell.drop = drop;
        cell.next = next;
        queues.push(cell);
      }
    }
  }

  // An enclosed pocket can fill to its lip before runoff crosses it.
  // The second pass connects pockets to the same acyclic outlet graph.
  for (let index = 0; index < queues.length; index++) {
    const next = queues[index];
    for (const [di,dj] of directions) {
      const cell = neighbors(next.i + di, next.j + dj);
      if (cell?.distance !== Infinity) continue;
      cell.distance = next.distance + pitch;
      cell.spillY = Math.max(next.y, next.spillY ?? -Infinity);
      cell.next = next;
      queues.push(cell);
    }
  }

  function land(cell, volume) {
    let limit = ashRepose * cell.distance;
    if (cell.next.i !== undefined && !cell.drop) {
      const neighborTop = cell.next.y + cell.next.thickness;
      const stride = Math.hypot(cell.next.x - cell.x, cell.next.z - cell.z);
      limit = Math.min(limit, Math.max(0, neighborTop + ashRepose * stride - cell.y));
    }
    limit = Math.max(limit, (cell.spillY ?? cell.y) - cell.y);
    const retained = Math.min(volume, Math.max(0, (limit - cell.thickness) * area));
    if (retained > 0) {
      cell.thickness += retained / area;
      occupied.add(cell);
      dirty = true;
    }
    return retained;
  }

  return {
    id, pitch, area, neighbors, land,
    locate(x,z) {return neighbors(Math.floor((x - minX) / pitch), Math.floor((z - minZ) / pitch));},
    crown(minY) {
      let best;
      for (const cell of cells) {
        if (!cell || cell.y < minY || cell.spillY !== undefined) continue;
        if (!best || cell.distance > best.distance || (cell.distance === best.distance && cell.y > best.y)) best = cell;
      }
      return best;
    },
    occupied: () => [...occupied],
    get count() {return occupied.size;},
    get changed() {return dirty;},
    acknowledge() {dirty = false;},
  };
}
