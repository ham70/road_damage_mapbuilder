import { describe, expect, test } from 'vitest';
import { findOverlaps, laneOffsets, type Path } from './overlap';

const M = 1 / 111_320; // ≈ one meter of latitude in degrees
/** A straight north-south path of `n` points 10 m apart, `east` meters east of the origin. */
const northbound = (n: number, east = 0, start = 0): Path => ({
  lat: Array.from({ length: n }, (_, i) => 42 + (start + i * 10) * M),
  lon: Array.from({ length: n }, () => -76 + (east * M) / Math.cos((42 * Math.PI) / 180)),
});
const reversed = (p: Path): Path => ({ lat: [...p.lat].reverse(), lon: [...p.lon].reverse() });

describe('findOverlaps', () => {
  test('matches the nearest point of each other drive on the same road', () => {
    const [a, b] = findOverlaps([northbound(5), northbound(7, 4, 2)]);
    expect(a?.[0]).toEqual([{ drive: 1, point: 0, opposite: false }]); // 2 m apart
    expect(a?.[2]).toEqual([{ drive: 1, point: 2, opposite: false }]);
    expect(b?.[4]).toEqual([{ drive: 0, point: 4, opposite: false }]); // ~4.5 m from drive 0's last point
    expect(b?.[6]).toEqual([]); // 22 m past drive 0's last point
  });

  test('ignores points farther than the radius and cross streets', () => {
    const far = findOverlaps([northbound(5), northbound(5, 30)]);
    expect(far.flat().every((m) => m.length === 0)).toBe(true);
    const cross: Path = {
      lat: Array.from({ length: 5 }, () => 42 + 20 * M),
      lon: Array.from({ length: 5 }, (_, i) => -76 + ((i - 2) * 10 * M) / Math.cos((42 * Math.PI) / 180)),
    };
    const [main] = findOverlaps([northbound(5), cross]);
    expect(main?.[2]).toEqual([]); // the intersection point: close, but perpendicular
  });

  test('flags drives travelling the opposite way', () => {
    const [a] = findOverlaps([northbound(5), reversed(northbound(5, 3))]);
    expect(a?.[1]).toEqual([{ drive: 1, point: 3, opposite: true }]);
  });
});

describe('laneOffsets', () => {
  test('alone is 0; two drives split to either side, flipped for opposite direction', () => {
    const same = laneOffsets(findOverlaps([northbound(3), northbound(3, 2)]));
    expect(same).toEqual([[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]]);
    const opposite = laneOffsets(findOverlaps([northbound(3), reversed(northbound(3, 2))]));
    expect(opposite).toEqual([[-0.5, -0.5, -0.5], [-0.5, -0.5, -0.5]]);
    expect(laneOffsets(findOverlaps([northbound(3), northbound(3, 50)]))).toEqual([[0, 0, 0], [0, 0, 0]]);
  });
});
