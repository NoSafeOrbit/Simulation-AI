/**
 * Hex grid, facing, sector geometry, and hex-flower velocity math.
 *
 * Flat-top axial coordinates (q, r) are used throughout:
 *   0: Н  (0, -1)
 *   1: НП (1, -1)
 *   2: КП (1,  0)
 *   3: К  (0,  1)
 *   4: КЛ (-1, 1)
 *   5: НЛ (-1, 0)
 */

export type HexCoord = [number, number];

export const SECTOR_NAMES = ["Н", "НП", "КП", "К", "КЛ", "НЛ"] as const;

export const SECTOR_TO_ARMOR_ZONE: Record<string, string> = {
  "Н": "Н",
  "НП": "ПБ",
  "КП": "ПБ",
  "К": "К",
  "КЛ": "ЛБ",
  "НЛ": "ЛБ",
};

export const ARMOR_ZONE_LABELS: Record<string, string> = {
  "Н": "Нос",
  "ПБ": "Правый борт",
  "ЛБ": "Левый борт",
  "К": "Корма",
};

export const HEX_DIRS: readonly HexCoord[] = [
  [0, -1],  // 0: Н
  [1, -1],  // 1: НП
  [1, 0],   // 2: КП
  [0, 1],   // 3: К
  [-1, 1],  // 4: КЛ
  [-1, 0],  // 5: НЛ
];

export const SQRT3 = Math.sqrt(3.0);

export function mod(a: number, n: number): number {
  return ((a % n) + n) % n;
}

export function hexKey(c: HexCoord): string {
  return `${c[0]},${c[1]}`;
}

export function parseHexKey(k: string): HexCoord {
  const [q, r] = k.split(",").map(Number);
  return [q, r];
}

export function hexEq(a: HexCoord, b: HexCoord): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

export function hexAdd(a: HexCoord, b: HexCoord): HexCoord {
  return [a[0] + b[0], a[1] + b[1]];
}

export function hexSub(a: HexCoord, b: HexCoord): HexCoord {
  return [a[0] - b[0], a[1] - b[1]];
}

export function hexDistance(a: HexCoord, b: HexCoord): number {
  const dq = a[0] - b[0];
  const dr = a[1] - b[1];
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}

export function hexNeighbors(c: HexCoord): HexCoord[] {
  return HEX_DIRS.map((d) => hexAdd(c, d));
}

export function hexToPixel(c: HexCoord, size = 1.0): [number, number] {
  const [q, r] = c;
  const x = size * 1.5 * q;
  const y = size * SQRT3 * (r + q * 0.5);
  return [x, y];
}

export function hexRound(qf: number, rf: number): HexCoord {
  const xf = qf;
  const zf = rf;
  const yf = -xf - zf;

  let rx = Math.round(xf);
  let ry = Math.round(yf);
  let rz = Math.round(zf);

  const xDiff = Math.abs(rx - xf);
  const yDiff = Math.abs(ry - yf);
  const zDiff = Math.abs(rz - zf);

  if (xDiff > yDiff && xDiff > zDiff) {
    rx = -ry - rz;
  } else if (yDiff > zDiff) {
    ry = -rx - rz;
  } else {
    rz = -rx - ry;
  }

  return [rx === 0 ? 0 : rx, rz === 0 ? 0 : rz];
}

export function hexLine(a: HexCoord, b: HexCoord): HexCoord[] {
  const n = hexDistance(a, b);
  if (n === 0) {
    return [a];
  }
  const results: HexCoord[] = [];
  const aq = a[0] + 1e-6;
  const ar = a[1] + 2e-6;
  const bq = b[0] + 1e-6;
  const br = b[1] + 2e-6;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    results.push(hexRound(aq + (bq - aq) * t, ar + (br - ar) * t));
  }
  return results;
}

export function segmentHexHitT(
  a: HexCoord,
  b: HexCoord,
  h: HexCoord,
  eps = 1e-9,
): number | null {
  if (hexEq(a, b)) {
    return hexEq(h, a) ? 0.0 : null;
  }
  const [ax, ay] = hexToPixel(a, 1.0);
  const [bx, by] = hexToPixel(b, 1.0);
  const [cx, cy] = hexToPixel(h, 1.0);
  const dx = bx - ax;
  const dy = by - ay;
  const ox = ax - cx;
  const oy = ay - cy;

  const slabs: Array<[number, number, number]> = [
    [oy, dy, SQRT3 * 0.5],
    [SQRT3 * ox + oy, SQRT3 * dx + dy, SQRT3],
    [SQRT3 * ox - oy, SQRT3 * dx - dy, SQRT3],
  ];

  let t0 = 0.0;
  let t1 = 1.0;
  for (const [p0, dp, bound] of slabs) {
    if (Math.abs(dp) <= 1e-12) {
      if (Math.abs(p0) > bound + eps) {
        return null;
      }
    } else {
      let s0 = (-bound - eps - p0) / dp;
      let s1 = (bound + eps - p0) / dp;
      if (s0 > s1) {
        const tmp = s0;
        s0 = s1;
        s1 = tmp;
      }
      if (s0 > t0) t0 = s0;
      if (s1 < t1) t1 = s1;
      if (t0 > t1) {
        return null;
      }
    }
  }
  return t0;
}

export function firstBlockerOnSegment(
  a: HexCoord,
  b: HexCoord,
  blockers: Set<string>,
): HexCoord | null {
  if (blockers.size === 0 || hexEq(a, b)) {
    return null;
  }
  const dAb = hexDistance(a, b);
  let bestT: number | null = null;
  let bestH: HexCoord | null = null;

  for (const key of blockers) {
    const blk = parseHexKey(key);
    if (hexEq(blk, a)) continue;
    if (hexDistance(a, blk) > dAb + 1 || hexDistance(b, blk) > dAb + 1) continue;
    const t = segmentHexHitT(a, b, blk);
    if (t !== null && (bestT === null || t < bestT)) {
      bestT = t;
      bestH = blk;
    }
  }
  return bestH;
}

export function hasLineOfSight(
  a: HexCoord,
  b: HexCoord,
  blockers: Set<string>,
): boolean {
  if (blockers.size === 0 || hexEq(a, b)) {
    return true;
  }
  const dAb = hexDistance(a, b);
  for (const key of blockers) {
    const blk = parseHexKey(key);
    if (hexEq(blk, a) || hexEq(blk, b)) continue;
    if (hexDistance(a, blk) >= dAb + 1 || hexDistance(b, blk) >= dAb + 1) continue;
    if (segmentHexHitT(a, b, blk) !== null) {
      return false;
    }
  }
  return true;
}

export function relativeSectors(
  origin: HexCoord,
  facing: number,
  target: HexCoord,
): string[] {
  if (hexEq(origin, target)) {
    return [SECTOR_NAMES[0]];
  }
  const [dq, dr] = hexSub(target, origin);
  const [px, py] = hexToPixel([dq, dr], 1.0);
  const angleDeg = mod((Math.atan2(px, -py) * 180.0) / Math.PI, 360.0);
  const rel = mod(angleDeg - mod(facing, 6) * 60.0, 360.0);
  const shifted = mod(rel + 30.0, 360.0);

  const rem = shifted % 60.0;
  const eps = 1e-5;
  if (rem < eps || 60.0 - rem < eps) {
    const boundaryIdx = mod(Math.round(shifted / 60.0), 6);
    const secA = SECTOR_NAMES[mod(boundaryIdx - 1, 6)];
    const secB = SECTOR_NAMES[boundaryIdx];
    return [secA, secB];
  }

  const idx = mod(Math.floor(shifted / 60.0), 6);
  return [SECTOR_NAMES[idx]];
}

export function facingDiff(a: number, b: number): number {
  const d = Math.abs(mod(a - b, 6));
  return Math.min(d, 6 - d);
}

export function generateHexDisk(center: HexCoord, radius: number): HexCoord[] {
  const out: HexCoord[] = [];
  for (let dq = -radius; dq <= radius; dq++) {
    const r1 = Math.max(-radius, -dq - radius);
    const r2 = Math.min(radius, -dq + radius);
    for (let dr = r1; dr <= r2; dr++) {
      out.push([center[0] + dq, center[1] + dr]);
    }
  }
  return out;
}

export function isInBounds(c: HexCoord, mapRadius: number | null): boolean {
  if (mapRadius === null) {
    return true;
  }
  return hexDistance([0, 0], c) <= mapRadius;
}

export function clampToBounds(c: HexCoord, mapRadius: number | null): HexCoord {
  if (mapRadius === null || hexDistance([0, 0], c) <= mapRadius) {
    return c;
  }
  const line = hexLine([0, 0], c);
  const valid = line.filter((h) => hexDistance([0, 0], h) <= mapRadius);
  return valid.length > 0 ? valid[valid.length - 1] : [0, 0];
}
