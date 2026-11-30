import { bearing, haversine } from './geo';

/** Points of different drives closer than this (m) are treated as the same spot on the road. */
export const OVERLAP_METERS = 15;
/** Max heading difference (°) for two points to count as the same road, in either direction of travel. */
const MAX_HEADING_DIFF = 35;
/** Neighbours closer than this (m) give no usable heading (e.g. stopped at a light). */
const MIN_HEADING_SPAN = 3;
const METERS_PER_DEGREE = 111_320;

export interface Path {
  lat: number[];
  lon: number[];
}

/** The nearest point of another drive that covers the same stretch of road. */
export interface OverlapMatch {
  drive: number;
  point: number;
  /** The other drive was travelling the opposite way. */
  opposite: boolean;
}

/** Heading at each point from its previous to its next neighbour, or null where it barely moved. */
function headings({ lat, lon }: Path): (number | null)[] {
  return lat.map((_, i) => {
    const a = Math.max(0, i - 1);
    const b = Math.min(lat.length - 1, i + 1);
    const [la1, lo1, la2, lo2] = [lat[a], lon[a], lat[b], lon[b]] as number[];
    return haversine(la1, lo1, la2, lo2) < MIN_HEADING_SPAN ? null : bearing(la1, lo1, la2, lo2);
  });
}

/** Unsigned difference between two headings, 0..180. */
function headingDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * For every point of every drive, the nearest point of each *other* drive within `radius` meters
 * whose heading is parallel (same or opposite direction), so a cross street at an intersection is
 * not counted. Result is indexed [drive][point].
 */
export function findOverlaps(paths: Path[], radius = OVERLAP_METERS): OverlapMatch[][][] {
  const heads = paths.map(headings);
  // Grid cells at least `radius` wide, so a 3×3 neighbourhood covers every candidate. Sizing
  // longitude cells for the most poleward point keeps them wide enough everywhere.
  const maxAbsLat = Math.max(0, ...paths.flatMap((p) => p.lat.map(Math.abs)));
  const cellLat = radius / METERS_PER_DEGREE;
  const cellLon = radius / (METERS_PER_DEGREE * Math.max(0.01, Math.cos((maxAbsLat * Math.PI) / 180)));
  const cellOf = (la: number, lo: number): [number, number] => [Math.floor(la / cellLat), Math.floor(lo / cellLon)];

  const grid = new Map<string, { drive: number; point: number }[]>();
  paths.forEach((p, drive) =>
    p.lat.forEach((la, point) => {
      const key = cellOf(la, p.lon[point] as number).join(',');
      const cell = grid.get(key);
      if (cell) cell.push({ drive, point });
      else grid.set(key, [{ drive, point }]);
    }),
  );

  return paths.map((p, drive) =>
    p.lat.map((la, point) => {
      const lo = p.lon[point] as number;
      const h = heads[drive]?.[point] ?? null;
      const [cy, cx] = cellOf(la, lo);
      const nearest = new Map<number, OverlapMatch & { dist: number }>();
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          for (const ref of grid.get(`${cy + dy},${cx + dx}`) ?? []) {
            if (ref.drive === drive) continue;
            const other = paths[ref.drive] as Path;
            const dist = haversine(la, lo, other.lat[ref.point] as number, other.lon[ref.point] as number);
            if (dist > radius) continue;
            const oh = heads[ref.drive]?.[ref.point] ?? null;
            const diff = h === null || oh === null ? null : headingDiff(h, oh);
            if (diff !== null && diff > MAX_HEADING_DIFF && diff < 180 - MAX_HEADING_DIFF) continue;
            const best = nearest.get(ref.drive);
            if (!best || dist < best.dist) nearest.set(ref.drive, { ...ref, opposite: diff !== null && diff > 90, dist });
          }
        }
      }
      return [...nearest.values()].map(({ drive: d, point: i, opposite }) => ({ drive: d, point: i, opposite }));
    }),
  );
}

/**
 * Lane for drawing overlapping drives side by side: 0 where a drive is alone, otherwise its slot
 * among the k overlapping drives, centred on the road (-0.5/+0.5 for two, -1/0/+1 for three).
 * Offsets are relative to each drive's own direction of travel, so a drive going the opposite
 * way to the lowest-numbered overlapping drive has its sign flipped to land on the same side.
 */
export function laneOffsets(overlaps: OverlapMatch[][][]): number[][] {
  return overlaps.map((points, drive) =>
    points.map((matches) => {
      if (matches.length === 0) return 0;
      const drives = [drive, ...matches.map((m) => m.drive)].sort((a, b) => a - b);
      const lane = drives.indexOf(drive) - (drives.length - 1) / 2;
      const reference = matches.find((m) => m.drive === drives[0]);
      return reference?.opposite ? -lane : lane;
    }),
  );
}
