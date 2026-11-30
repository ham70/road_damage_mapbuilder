import { Marker, Popup, type GeoJSONSource, type Map as MapLibreMap } from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString } from 'geojson';
import { trackBounds, type BumpEvent, type Track } from '../data_model/track';
import type { Segment } from '../data_model/segments';

const SOURCE = 'track';
const CASING = 'track-casing';
const LINE = 'track-line';
const FIT_PADDING = 48;
/** Casing width relative to the colored line. */
const CASING_SCALE = 1.6;
let bumpMarkers: Marker[] = [];
let bumpsVisible = true;

/**
 * A segment to draw. `lane` shifts it sideways by that many line widths (positive = right of the
 * direction of travel) so overlapping drives can sit side by side; 0 draws it on the road.
 */
export type DrawnSegment = Segment & { lane?: number };

/** One LineString feature per segment, colored via the precomputed `color` property. */
export function segmentsToGeoJSON(
  segments: DrawnSegment[],
  colorFn: (value: number | null) => string,
): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = segments.map((s) => ({
    type: 'Feature',
    properties: { index: s.index, value: s.value, color: colorFn(s.value), lane: s.lane ?? 0 },
    geometry: { type: 'LineString', coordinates: [s.from, s.to] },
  }));
  return { type: 'FeatureCollection', features };
}

function widthByZoom(scale: number): never {
  // MapLibre's expression types are not worth modelling here.
  return ['interpolate', ['linear'], ['zoom'], 8, 1.5 * scale, 14, 4 * scale, 18, 8 * scale] as never;
}

/** Sideways shift of `lane` casing widths, so side-by-side strands touch without overlapping. */
function laneOffset(): never {
  const at = (width: number) => ['*', ['get', 'lane'], width * CASING_SCALE];
  return ['interpolate', ['linear'], ['zoom'], 8, at(1.5), 14, at(4), 18, at(8)] as never;
}

function addLayers(map: MapLibreMap, data: FeatureCollection<LineString>): void {
  // Every segment is its own tiny feature. With the default tolerance, geojson-vt drops any line
  // shorter than the tolerance at low zooms, which punches holes in the track when zoomed out.
  map.addSource(SOURCE, { type: 'geojson', data, tolerance: 0 });
  map.addLayer({
    id: CASING,
    type: 'line',
    source: SOURCE,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#000000',
      'line-opacity': 0.35,
      'line-width': widthByZoom(CASING_SCALE),
      'line-offset': laneOffset(),
    },
  });
  map.addLayer({
    id: LINE,
    type: 'line',
    source: SOURCE,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': widthByZoom(1), 'line-offset': laneOffset() },
  });
}

/** Draw the segments (replacing any previous ones). */
export function setSegments(map: MapLibreMap, data: FeatureCollection<LineString>): void {
  const apply = () => {
    const source = map.getSource(SOURCE) as GeoJSONSource | undefined;
    if (source) source.setData(data);
    else addLayers(map, data);
  };
  if (map.isStyleLoaded()) apply();
  else map.once('load', apply);
}

/** Show clickable DOM markers at the GPS points associated with candidate spikes. */
export function setBumpEvents(map: MapLibreMap, events: BumpEvent[]): void {
  bumpMarkers.forEach((marker) => marker.remove());
  bumpMarkers = events.map((event) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.setAttribute('aria-label', `Candidate spike at ${event.time.toFixed(2)} seconds`);
    element.title = `Candidate spike at ${event.time.toFixed(2)} s`;
    Object.assign(element.style, {
      width: '30px',
      height: '30px',
      padding: '0',
      border: '4px solid #ffea00',
      borderRadius: '50%',
      background: '#e03131',
      boxShadow: '0 0 0 2px #ffffff, 0 2px 6px rgba(0, 0, 0, 0.75)',
      cursor: 'pointer',
    });
    const details = document.createElement('div');
    details.textContent =
      (event.drive ? `${event.drive}: ` : '') +
      `Candidate spike at ${event.time.toFixed(2)} s ` +
      `(excess ${event.excess.toFixed(2)} m/s²); ` +
      (event.interpolated
        ? `position estimated between GPS samples (nearest ${event.gpsDelta.toFixed(2)} s away).`
        : `placed at the nearest GPS sample, ${event.gpsDelta.toFixed(2)} s away.`);
    const marker = new Marker({ element, anchor: 'center' })
      .setLngLat([event.longitude, event.latitude])
      .setPopup(new Popup().setDOMContent(details));
    if (bumpsVisible) marker.addTo(map);
    return marker;
  });
}

/** Show or hide the bump markers. The markers are kept, so they come back without re-parsing. */
export function setBumpsVisible(map: MapLibreMap, visible: boolean): void {
  bumpsVisible = visible;
  for (const marker of bumpMarkers) {
    if (visible) marker.addTo(map);
    else marker.remove(); // also closes any open popup
  }
}

/** Zoom to show every track. */
export function fitToTracks(map: MapLibreMap, tracks: Track[]): void {
  const boxes = tracks.map(trackBounds);
  const [[w, s], [e, n]] = [
    [Math.min(...boxes.map((b) => b[0][0])), Math.min(...boxes.map((b) => b[0][1]))],
    [Math.max(...boxes.map((b) => b[1][0])), Math.max(...boxes.map((b) => b[1][1]))],
  ];
  map.fitBounds([[w, s], [e, n]] as [[number, number], [number, number]], { padding: FIT_PADDING, duration: 600 });
}
