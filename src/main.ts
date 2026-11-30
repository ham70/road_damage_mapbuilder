import { initMap } from './map/map';
import {
  fitToTracks,
  segmentsToGeoJSON,
  setBumpEvents,
  setBumpsVisible,
  setSegments,
  type DrawnSegment,
} from './map/trackLayer';
import { createColorFn, DEFAULT_PALETTE } from './color/scale';
import { dataRange, percentileDomain, rollingMedian } from './metrics/stats';
import { findOverlaps, laneOffsets } from './metrics/overlap';
import { buildSegments } from './data_model/segments';
import { ParseError, type MetricColumn, type Track } from './data_model/track';
import { DEFAULT_BUMP_OPTIONS, MIN_BUMP_THRESHOLD, findBumps, type BumpSource } from './metrics/bumps';
import { renderLegend } from './ui/legend';
import { parseCsvFiles } from './parse/csv';
import { groupDrives, readHeader, type PickedFile } from './parse/drives';
import { setStatus, setupFileInput, setupMetricControls, type ControlState } from './ui/controls';
import { computeScores } from './scoring/registry';

const container = document.getElementById('map');
const fileInput = document.getElementById('file-input') as HTMLInputElement | null;
const folderInput = document.getElementById('folder-input') as HTMLInputElement | null;
const status = document.getElementById('status');
if (!container || !fileInput || !folderInput || !status) throw new Error('Missing required page elements');

const legend = document.getElementById('legend');
if (!legend) throw new Error('Missing #legend element');
const map = initMap(container);

/** One recorded drive: its own track, scores and raw columns (looked up by name), and bump data. */
interface Drive {
  name: string;
  track: Track;
  layers: Map<string, MetricColumn>;
  bumps: BumpSource | null;
}

/**
 * Everything loaded. `metricNames` is what the "Color by" menu offers: scores first, then raw
 * columns. `lanes` places drives that cover the same road side by side ([drive][point]).
 */
interface Loaded {
  drives: Drive[];
  metricNames: string[];
  lanes: number[][];
}

let current: Loaded | null = null;
let state: ControlState = { metricIndex: 0, smoothing: false, window: 5 };

/**
 * Each drive is smoothed separately; all drives share one color scale. Smoothing affects color
 * only; geometry always uses the raw tracks.
 */
function render({ drives, metricNames, lanes }: Loaded, { metricIndex, smoothing, window }: ControlState): void {
  const name = metricNames[metricIndex];
  if (name === undefined) return;
  const values = drives.map((d) => {
    const metric = d.layers.get(name);
    if (!metric) return d.track.lat.map(() => null);
    return smoothing ? rollingMedian(metric.values, window) : metric.values;
  });
  const all = values.flat();
  const domain = percentileDomain(all);
  if (!domain) {
    throw new ParseError(`Column "${name}" has no values to color.`);
  }
  const opts = { palette: DEFAULT_PALETTE, domain, invert: false };
  // Each drive gets its own segments, so no line joins the end of one drive to the start of the next.
  const segments: DrawnSegment[] = drives.flatMap((d, k) =>
    buildSegments(d.track, values[k] as (number | null)[]).map((s) => ({
      ...s,
      lane: lanes[k]?.[s.index] ?? 0,
    })),
  );
  setSegments(map, segmentsToGeoJSON(segments, createColorFn(opts)));
  const description = drives.map((d) => d.layers.get(name)?.description).find((s) => s !== undefined);
  renderLegend(legend as HTMLElement, name, opts.palette, opts.invert, domain, dataRange(all), description);
}

const controls = setupMetricControls(
  document.getElementById('metric') as HTMLSelectElement,
  document.getElementById('smooth') as HTMLInputElement,
  document.getElementById('window') as HTMLInputElement,
  (next) => {
    state = next;
    if (!current) return;
    try {
      render(current, state);
    } catch (e) {
      setStatus(status as HTMLElement, e instanceof Error ? e.message : String(e), true);
    }
  },
);

const showBumps = document.getElementById('show-bumps') as HTMLInputElement;
const bumpThreshold = document.getElementById('bump-threshold') as HTMLInputElement;
const bumpCount = document.getElementById('bump-count') as HTMLElement;
const MAX_BUMP_THRESHOLD = 20;
bumpThreshold.min = String(MIN_BUMP_THRESHOLD);
bumpThreshold.max = String(MAX_BUMP_THRESHOLD);
bumpThreshold.value = String(DEFAULT_BUMP_OPTIONS.threshold);

/** The threshold input as a number in range, written back so the box shows what is used. */
function readThreshold(): number {
  let t = Number(bumpThreshold.value);
  if (bumpThreshold.value.trim() === '' || !Number.isFinite(t)) t = DEFAULT_BUMP_OPTIONS.threshold;
  t = Math.min(MAX_BUMP_THRESHOLD, Math.max(MIN_BUMP_THRESHOLD, t));
  bumpThreshold.value = String(t);
  return t;
}

/** Re-find every drive's bumps at the current threshold (fast: the baseline work is done at load). */
function updateBumps(): void {
  const drives = current?.drives ?? [];
  const threshold = readThreshold();
  const multi = drives.length > 1;
  const events = drives.flatMap((d) =>
    d.bumps ? findBumps(d.bumps, { ...DEFAULT_BUMP_OPTIONS, threshold }).map((b) => (multi ? { ...b, drive: d.name } : b)) : [],
  );
  setBumpEvents(map, events);
  bumpCount.textContent = `(${events.length})`;
}

showBumps.addEventListener('change', () => {
  setBumpsVisible(map, showBumps.checked);
  bumpThreshold.disabled = !showBumps.checked;
});
bumpThreshold.addEventListener('change', updateBumps);

/** Names in first-seen order across drives. */
const unionNames = (lists: string[][]) => [...new Set(lists.flat())];

async function loadFiles(picked: PickedFile[]): Promise<void> {
  const label = picked.length === 1 ? (picked[0] as PickedFile).path : `${picked.length} files`;
  setStatus(status as HTMLElement, `Loading ${label}…`);
  try {
    const headers = await Promise.all(picked.map((p) => readHeader(p.file)));
    const { drives: groups, ignored, unpaired } = groupDrives(picked.map((p, i) => ({ path: p.path, header: headers[i] ?? [] })));
    if (groups.length === 0) {
      const why = ignored.length
        ? `${ignored.join(', ')} ${ignored.length === 1 ? "doesn't" : "don't"} start with a "Time (s)" column.`
        : 'No file has "Time (s)", latitude and longitude as its first three columns.';
      throw new ParseError(`Nothing to map: ${why}`);
    }

    const notes: string[] = [];
    const parsed = await Promise.allSettled(groups.map((g) => parseCsvFiles(g.files.map((i) => (picked[i] as PickedFile).file))));
    const drives: Drive[] = [];
    const scoreNames: string[][] = [];
    const multi = groups.length > 1;
    parsed.forEach((result, k) => {
      const name = (groups[k] as (typeof groups)[number]).name;
      const prefix = multi ? `${name}: ` : '';
      if (result.status === 'rejected') {
        const e = result.reason;
        notes.push(`${prefix}${e instanceof ParseError ? e.message : `could not load (${String(e)})`}`);
        return;
      }
      const { track, dropped, skipped, bumps, series } = result.value;
      const { scores, unavailable, failed } = computeScores(track, series);
      drives.push({ name, track, layers: new Map([...scores, ...track.metrics].map((m) => [m.name, m])), bumps });
      scoreNames.push(scores.map((m) => m.name));

      if (failed.length) notes.push(`${prefix}score errors: ${failed.map((f) => `${f.label} (${f.reason})`).join('; ')}`);
      failed.forEach((f) => console.error(`${prefix}Score "${f.label}" failed: ${f.reason}`));
      if (unavailable.length) {
        console.info(`${prefix}Unavailable scores:`, unavailable.map((u) => `${u.label}: ${u.reason}`).join('\n'));
      }
      if (dropped.length) {
        const first = dropped[0];
        notes.push(`${prefix}${dropped.length} rows dropped (first: line ${first?.row}, ${first?.reason})`);
      }
      if (skipped.length) notes.push(`${prefix}skipped columns: ${skipped.map((s) => s.name).join(', ')}`);
    });
    if (drives.length === 0) throw new ParseError(notes.join(' · '));

    const scoreList = unionNames(scoreNames);
    const rawList = unionNames(drives.map((d) => d.track.metrics.map((m) => m.name))).filter((n) => !scoreList.includes(n));
    const overlaps = findOverlaps(drives.map((d) => d.track));
    current = { drives, metricNames: [...scoreList, ...rawList], lanes: laneOffsets(overlaps) };
    controls.setMetrics([
      { label: 'Scores', names: scoreList },
      { label: 'Raw columns', names: rawList },
    ]);
    state = { metricIndex: 0, smoothing: false, window: 5 };
    (document.getElementById('controls') as HTMLElement).hidden = false;
    render(current, state);
    updateBumps();
    fitToTracks(map, drives.map((d) => d.track));

    const points = drives.reduce((n, d) => n + d.track.lat.length, 0);
    const summary = [`${points} points`, `${scoreList.length} scores`];
    if (drives.length > 1) {
      const shared = overlaps.flat().filter((m) => m.length > 0).length;
      summary.unshift(`${drives.length} drives`);
      summary.push(`${Math.round((100 * shared) / points)}% of points overlap another drive`);
    }
    if (unpaired.length) summary.push(`no GPS file for: ${unpaired.join(', ')}`);
    if (ignored.length) console.info('Ignored (no "Time (s)" column):', ignored.join(', '));
    setStatus(status as HTMLElement, [...summary, ...notes].join(' · '));
  } catch (e) {
    const msg = e instanceof ParseError ? e.message : `Could not load ${label}: ${String(e)}`;
    setStatus(status as HTMLElement, msg, true);
  }
}

setupFileInput(container, [fileInput, folderInput], (fs) => void loadFiles(fs));
