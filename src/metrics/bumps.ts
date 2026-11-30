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

/** Lowest threshold (m/s²) that can be chosen; samples rising less than this are not kept. */
export const MIN_BUMP_THRESHOLD = 1;

/**
 * Accelerometer samples that rise at least `MIN_BUMP_THRESHOLD` above their rolling-median
 * baseline, as parallel arrays sorted by time. This is the slow part of bump detection; it is
 * done once per drive so the threshold can be changed without recomputing it.
 */
export interface SpikeSamples {
  time: number[];
  magnitude: number[];
  /** Rise above the baseline (m/s²). */
  excess: number[];
}

/** Everything needed to (re)find a drive's bumps at any threshold. */
export interface BumpSource {
  spikes: SpikeSamples;
  /** GPS samples sorted by time, for placing bumps. */
  gps: GpsSample[];
}

/** Rise of each sample's acceleration magnitude above the median of the surrounding `baselineSeconds`. */
export function measureSpikes(
  acceleration: AccelerationSample[],
  baselineSeconds = DEFAULT_BUMP_OPTIONS.baselineSeconds,
): SpikeSamples {
  const half = Math.max(0, baselineSeconds) / 2;
  const samples = acceleration
    .map((sample) => ({ time: sample.time, magnitude: Math.hypot(sample.x, sample.y, sample.z) }))
    .sort((a, b) => a.time - b.time);
  const out: SpikeSamples = { time: [], magnitude: [], excess: [] };
  // Baseline = median magnitude over [time - half, time + half]. Both edges only move forward,
  // so the window's magnitudes are kept sorted incrementally instead of re-sorted per sample.
  const window: number[] = [];
  let start = 0;
  let end = 0;
  for (const sample of samples) {
    for (; end < samples.length && (samples[end] as (typeof samples)[number]).time <= sample.time + half; end++) {
      const m = (samples[end] as (typeof samples)[number]).magnitude;
      window.splice(lowerBound(window, m), 0, m);
    }
    for (; (samples[start] as (typeof samples)[number]).time < sample.time - half; start++) {
      window.splice(lowerBound(window, (samples[start] as (typeof samples)[number]).magnitude), 1);
    }
    const excess = sample.magnitude - medianOfSorted(window);
    // Grouping only ever looks at samples above the threshold, so dropping the rest loses nothing.
    if (excess >= MIN_BUMP_THRESHOLD) {
      out.time.push(sample.time);
      out.magnitude.push(sample.magnitude);
      out.excess.push(excess);
    }
  }
  return out;
}

/** The spikes and sorted GPS samples of one drive. */
export function bumpSource(acceleration: AccelerationSample[], gps: GpsSample[], baselineSeconds?: number): BumpSource {
  return { spikes: measureSpikes(acceleration, baselineSeconds), gps: [...gps].sort((a, b) => a.time - b.time) };
}

/**
 * Bumps at a threshold: samples rising at least `threshold` above their baseline, grouped while
 * less than `groupingGap` apart, each group reported at its biggest rise and placed on the map.
 * Fast (no baseline work), so it can run on every threshold change.
 */
export function findBumps(
  { spikes, gps }: BumpSource,
  { threshold, groupingGap, maxGpsDelta }: Omit<BumpDetectionOptions, 'baselineSeconds'> = DEFAULT_BUMP_OPTIONS,
): BumpEvent[] {
  const events: BumpEvent[] = [];
  let groupLastTime = -Infinity;
  let groupPeak = -1;
  const finishGroup = () => {
    if (groupPeak < 0) return;
    const time = spikes.time[groupPeak] as number;
    const match = locateAt(time, gps, maxGpsDelta);
    if (match) {
      events.push({
        time,
        magnitude: spikes.magnitude[groupPeak] as number,
        excess: spikes.excess[groupPeak] as number,
        latitude: match.latitude,
        longitude: match.longitude,
        gpsTime: match.nearest.time,
        gpsDelta: match.delta,
        interpolated: match.interpolated,
      });
    }
  };

  for (let i = 0; i < spikes.time.length; i++) {
    const excess = spikes.excess[i] as number;
    if (excess < threshold) continue;
    const time = spikes.time[i] as number;
    if (groupPeak < 0 || time - groupLastTime > groupingGap) {
      finishGroup();
      groupPeak = i;
    } else if (excess > (spikes.excess[groupPeak] as number)) {
      groupPeak = i;
    }
    groupLastTime = time;
  }
  finishGroup();
  return events;
}

/** Both steps at once: measure spikes, then find bumps at `options.threshold`. */
export function detectBumpEvents(
  acceleration: AccelerationSample[],
  gps: GpsSample[],
  options: BumpDetectionOptions = DEFAULT_BUMP_OPTIONS,
): BumpEvent[] {
  return findBumps(bumpSource(acceleration, gps, options.baselineSeconds), options);
}
