import { describe, expect, test } from 'vitest';
import { bumpSource, DEFAULT_BUMP_OPTIONS, detectBumpEvents, findBumps, type AccelerationSample, type GpsSample } from './bumps';

/** 4 s of resting gravity at `hz`, with a +8 m/s² jolt on Z lasting `bumpSeconds` from `at` s. */
function recording(hz: number, bumpSeconds: number, at = 2): AccelerationSample[] {
  return Array.from({ length: 4 * hz + 1 }, (_, i) => {
    const time = i / hz;
    const inBump = time >= at && time < at + bumpSeconds - 1e-9;
    return { time, x: 0, y: 0, z: 9.81 + (inBump ? 8 : 0) };
  });
}
const gps: GpsSample[] = [0, 1, 2, 3, 4].map((t) => ({ time: t, latitude: 42 + t * 1e-4, longitude: -76 }));

describe('detectBumpEvents', () => {
  test('flags the same 0.2 s jolt at 10 Hz and at 100 Hz', () => {
    for (const hz of [10, 100]) {
      const events = detectBumpEvents(recording(hz, 0.2), gps);
      expect(events, `${hz} Hz`).toHaveLength(1);
      expect(events[0]?.time).toBeGreaterThanOrEqual(2);
      expect(events[0]?.time).toBeLessThan(2.2);
      expect(events[0]?.excess).toBeCloseTo(8);
      expect(events[0]?.gpsTime).toBe(2);
    }
  });

  test('ignores a rise that lasts longer than half the baseline window', () => {
    expect(detectBumpEvents(recording(100, 0.7), gps)).toEqual([]);
  });

  test('handles samples given out of time order', () => {
    expect(detectBumpEvents(recording(100, 0.2).reverse(), gps)).toHaveLength(1);
  });

  test('places the spike between the GPS samples either side, in proportion to its time', () => {
    const [event] = detectBumpEvents(recording(100, 0.02, 2.3), gps);
    expect(event?.time).toBeCloseTo(2.3);
    expect(event?.latitude).toBeCloseTo(42 + 2.3e-4, 9);
    expect(event?.interpolated).toBe(true);
    expect(event?.gpsTime).toBe(2);
    expect(event?.gpsDelta).toBeCloseTo(0.3);
  });

  test('snaps to the nearest sample past the last GPS fix, and skips spikes too far from any', () => {
    const early = gps.slice(0, 3); // GPS ends at t = 2
    const [after] = detectBumpEvents(recording(100, 0.02, 3), early);
    expect(after?.interpolated).toBe(false);
    expect(after?.latitude).toBe(42 + 2e-4);
    expect(detectBumpEvents(recording(100, 0.02, 3.6), early)).toEqual([]); // 1.6 s > 1.5 s
  });

  test('does not interpolate across a GPS dropout', () => {
    const dropout: GpsSample[] = [
      { time: 0, latitude: 42, longitude: -76 },
      { time: 3.2, latitude: 42.01, longitude: -76 },
    ];
    // 3.2 s gap: a spike within 1.5 s of one end snaps to it; one in the middle is not placed.
    expect(detectBumpEvents(recording(100, 0.02, 1.4), dropout)[0]).toMatchObject({ latitude: 42, interpolated: false });
    expect(detectBumpEvents(recording(100, 0.02, 1.6), dropout)).toEqual([]);
  });

  test('one measurement can be re-thresholded: an 8 m/s² jolt counts at 5 and 8 but not at 9', () => {
    const source = bumpSource(recording(100, 0.2), gps);
    const at = (threshold: number) => findBumps(source, { ...DEFAULT_BUMP_OPTIONS, threshold }).length;
    expect([at(5), at(8), at(9)]).toEqual([1, 1, 0]);
  });
});
