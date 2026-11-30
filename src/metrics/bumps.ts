import type { BumpEvent } from '../data_model/track';

export interface AccelerationSample {
  time: number;
  x: number;
  y: number;
  z: number;
}

export interface GpsSample {
  time: number;
  latitude: number;
  longitude: number;
}

export interface BumpDetectionOptions {
  /**
   * Width (s) of the centered rolling-median baseline. Set in seconds, not samples, so phones
   * with different accelerometer rates compare a spike against the same stretch of road.
   */
  baselineSeconds: number;
  /** Minimum rise (m/s²) of the acceleration magnitude above the baseline. */
  threshold: number;
  /** Spikes closer together than this (s) are one event. */
  groupingGap: number;
  /** Max time (s) between a spike and its nearest GPS sample; farther spikes are not placed. */
  maxGpsDelta: number;
}

export const DEFAULT_BUMP_OPTIONS: BumpDetectionOptions = {
  // ±0.55 s: the same 11 samples the baseline used to be for a ~10 Hz accelerometer
  // (samples every 0.1006 s), and ~111 samples at 100 Hz.
  baselineSeconds: 1.1,
  threshold: 5,
  groupingGap: 1.1,
  maxGpsDelta: 1.5,
};

/** Index of the first element of ascending `sorted` that is ≥ value. */
function lowerBound(sorted: number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((sorted[mid] as number) < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function medianOfSorted(sorted: number[]): number {
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

interface GpsMatch {
  latitude: number;
  longitude: number;
  /** The nearest GPS sample and how far (s) it is from the spike. */
  nearest: GpsSample;
  delta: number;
  interpolated: boolean;
}

/**
 * Where the car was at `time`. GPS is only sampled about once a second, which at highway speed
 * is ~27 m apart, so between two samples the position is interpolated along the line joining
 * them. A spike is placed only when its nearest sample is within `maxDelta` seconds; when the
 * samples either side are at most 2 × `maxDelta` apart that always holds, and the position is
 * interpolated. Otherwise (before the first or after the last sample, or next to a GPS
 * dropout) it snaps to the nearest sample. `gps` must be sorted by time.
 */
function locateAt(time: number, gps: GpsSample[], maxDelta: number): GpsMatch | null {
  let lo = 0;
  let hi = gps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((gps[mid] as GpsSample).time < time) lo = mid + 1;
    else hi = mid;
  }
  const before = gps[lo - 1];
  const after = gps[lo];
  const nearest =
    before && (!after || time - before.time <= after.time - time) ? before : after;
  if (!nearest) return null;
  const delta = Math.abs(nearest.time - time);
  if (delta > maxDelta) return null;
  if (before && after && after.time > before.time && after.time - before.time <= 2 * maxDelta) {
    const f = (time - before.time) / (after.time - before.time);
    return {
      latitude: before.latitude + (after.latitude - before.latitude) * f,
      longitude: before.longitude + (after.longitude - before.longitude) * f,
      nearest,
      delta,
      interpolated: true,
    };
  }
  return { latitude: nearest.latitude, longitude: nearest.longitude, nearest, delta, interpolated: false };
}

/** Find transient magnitude rises and attach each event to a sufficiently close GPS sample. */
export function detectBumpEvents(
  acceleration: AccelerationSample[],
  gps: GpsSample[],
  options: BumpDetectionOptions = DEFAULT_BUMP_OPTIONS,
): BumpEvent[] {
  const half = Math.max(0, options.baselineSeconds) / 2;
  const gpsByTime = [...gps].sort((a, b) => a.time - b.time);
  const samples = acceleration
    .map((sample) => ({ ...sample, magnitude: Math.hypot(sample.x, sample.y, sample.z) }))
    .sort((a, b) => a.time - b.time);
  // Baseline = median magnitude over [time - half, time + half]. Both edges only move forward,
  // so the window's magnitudes are kept sorted incrementally instead of re-sorted per sample.
  const window: number[] = [];
  let start = 0;
  let end = 0;
  const excess = samples.map((sample) => {
    for (; end < samples.length && (samples[end] as (typeof samples)[number]).time <= sample.time + half; end++) {
      const m = (samples[end] as (typeof samples)[number]).magnitude;
      window.splice(lowerBound(window, m), 0, m);
    }
    for (; (samples[start] as (typeof samples)[number]).time < sample.time - half; start++) {
      window.splice(lowerBound(window, (samples[start] as (typeof samples)[number]).magnitude), 1);
    }
    return sample.magnitude - medianOfSorted(window);
  });

  const events: BumpEvent[] = [];
  let groupLastTime = -Infinity;
  let groupPeak = -1;
  const finishGroup = () => {
    if (groupPeak < 0) return;
    const peak = samples[groupPeak] as (typeof samples)[number];
    const match = locateAt(peak.time, gpsByTime, options.maxGpsDelta);
    if (match) {
      events.push({
        time: peak.time,
        magnitude: peak.magnitude,
        excess: excess[groupPeak] as number,
        latitude: match.latitude,
        longitude: match.longitude,
        gpsTime: match.nearest.time,
        gpsDelta: match.delta,
        interpolated: match.interpolated,
      });
    }
  };

  for (let i = 0; i < samples.length; i++) {
    if ((excess[i] as number) < options.threshold) continue;
    const current = samples[i] as (typeof samples)[number];
    if (groupPeak < 0 || current.time - groupLastTime > options.groupingGap) {
      finishGroup();
      groupPeak = i;
    } else if (groupPeak < 0 || (excess[i] as number) > (excess[groupPeak] as number)) {
      groupPeak = i;
    }
    groupLastTime = current.time;
  }
  finishGroup();
  return events;
}
