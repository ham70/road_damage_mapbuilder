import { describe, expect, test } from 'vitest';
import { detectBumpEvents, type AccelerationSample, type GpsSample } from './bumps';

/** 4 s of resting gravity at `hz`, with a +8 m/s² jolt on Z lasting `bumpSeconds` from t = 2 s. */
function recording(hz: number, bumpSeconds: number): AccelerationSample[] {
  return Array.from({ length: 4 * hz + 1 }, (_, i) => {
    const time = i / hz;
    const inBump = time >= 2 && time < 2 + bumpSeconds - 1e-9;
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
});
