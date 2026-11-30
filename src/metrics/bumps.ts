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
  /** Max time (s) between a spike and the GPS sample it is placed at. */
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

function nearestGps(
  time: number,
  samples: GpsSample[],
  maxDelta: number,
): { sample: GpsSample; delta: number } | null {
  let nearest: GpsSample | undefined;
  let delta = Infinity;
  for (const sample of samples) {
    const candidateDelta = Math.abs(sample.time - time);
    if (candidateDelta < delta) {
      nearest = sample;
      delta = candidateDelta;
    }
  }
  return nearest && delta <= maxDelta ? { sample: nearest, delta } : null;
}

/** Find transient magnitude rises and attach each event to a sufficiently close GPS sample. */
export function detectBumpEvents(
  acceleration: AccelerationSample[],
  gps: GpsSample[],
  options: BumpDetectionOptions = DEFAULT_BUMP_OPTIONS,
): BumpEvent[] {
  const half = Math.max(0, options.baselineSeconds) / 2;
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
    const match = nearestGps(peak.time, gps, options.maxGpsDelta);
    if (match) {
      events.push({
        time: peak.time,
        magnitude: peak.magnitude,
        excess: excess[groupPeak] as number,
        latitude: match.sample.latitude,
        longitude: match.sample.longitude,
        gpsTime: match.sample.time,
        gpsDelta: match.delta,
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
