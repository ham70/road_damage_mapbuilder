Road Damage Heatmap
A browser based prototype for exploring road condition data collected during a drive. It combines GPS locations with accelerometer readings, identifies candidate acceleration spikes, and displays those candidates along the recorded route.

Currently A detected spike is only classified as a candidate event. Acceleration can also change because of braking, turning, vehicle motion, or sensor placement.

What the map shows
The route line follows the GPS coordinates from the location CSV.
The line color represents what is selected in the Color by menu: either a computed score (see Scoring functions below) or a raw CSV column.
The red Markers show candidate accelerometer spikes. GPS only records about once a second (about 27 m apart at 60 mph), so each spike is placed between the GPS samples before and after it, in proportion to its time. Click a marker for the spike time and GPS time difference.
The current road damage detector calculates acceleration magnitude from X/Y/Z, compares it with a rolling median baseline over the surrounding 1.1 seconds (a time span, so phones with different sample rates are treated alike), and only marks events with a GPS sample within 1.5 seconds. The Bump threshold box next to Show bumps sets how far (in m/s²) the acceleration must rise above that baseline to count; the default is 5. Lower finds more, smaller bumps; higher keeps only the hardest hits. The number of bumps shown is next to Show bumps.

Requirements

Node.js LTS
A browser
Internet access for the OpenFreeMap basemap tiles

How to clean environment
PS C:\Users\username\...\road_damage_mapbuilder> if (Test-Path .\node_modules) {
  Remove-Item -LiteralPath .\node_modules -Recurse -Force
}

How to Run locally
Make sure file path is something similar to 
PS C:\Users\username\...\road_damage_mapbuilder>
First install dependencies

Inside powershell
PS C:\Users\username\...\road_damage_mapbuilder> npm.cmd install

Then start the development server
PS C:\Users\username\...\road_damage_mapbuilder> npm.cmd run dev

Open the local URL printed in the terminal, usually something like http://localhost:5173/.

In the app, choose Open CSV(s) and select Accelerometer.csv and Location.csv together. The app needs both files to calculate and map candidate spikes. The status area reports how many GPS points and candidate spikes were loaded.

Loading several drives

To build a bigger map from several drives, choose Open folder and pick a folder that contains drive folders (for example one holding "Ap drive", "201 south", ...), or drag several drive folders onto the map. Each folder is one drive: its Location file plus the other CSVs next to it. Files that don't start with a "Time (s)" column, such as the meta/ folder, are skipped. If one folder holds several drives, number the files to pair them: Location1.csv with Accelerometer1.csv, Location2.csv with Accelerometer2.csv.

Each drive is scored on its own, then all drives share one color scale. Where drives cover the same road (points within 15 m travelling the same road in either direction), each drive is drawn as its own strand side by side with the others, so no data is hidden.

Scores from different phones are not always comparable: a phone sampling the accelerometer at 100 Hz gives much higher scores than one at 10 Hz on the same road, so compare colors across drives from different devices with care.


CSV expectations

Each file starts with a Time (s) column. 
The location file also needs latitude and longitude columns. 
The accelerometer file needs these columns for the current spike detector:

- X (m/s^2)
- Y (m/s^2)
- Z (m/s^2)

The two files time values must refer to the same time origin for the GPS matching to be meaningful. The location file supplies the route coordinates; accelerometer samples are analyzed at their original sampling rate, then each candidate spike is associated with the nearest GPS sample within the allowed time difference.


Scoring functions

Scores are derived values that color the route, such as vibration computed from X/Y/Z. Each score is one file in src/scoring/scorers/. Every file there is picked up automatically and listed under "Scores" in the Color by menu, ordered by file name (the number prefixes set the order).

To add one, create src/scoring/scorers/50-my-score.ts:

    import { defineScorer } from '../types';
    import { detrend, magnitude, reduce } from '../helpers';

    export default defineScorer({
      label: 'My score',
      description: 'One sentence shown under the legend title.',
      compute(ctx) {
        const total = magnitude(ctx.series('X (m/s^2)'), ctx.series('Y (m/s^2)'), ctx.series('Z (m/s^2)'));
        return ctx.perPoint(detrend(total, 1), reduce.rms);
      },
    });

compute(ctx) must return one number (or null) per GPS point. Higher means rougher. What ctx provides (src/scoring/types.ts):

- ctx.series('Y') is a raw column at its native sample rate (about 10 Hz for the accelerometer). Names ignore case, and the unit is optional ('Y' or 'Y (m/s^2)'). When two files share a header, prefix the start of the file name: 'Accelerometer: X'.
- ctx.perPoint(series, reducer) collapses a native-rate series to one value per GPS point. Each point gets the samples between it and halfway to its neighbours, so short spikes are kept.
- ctx.column('Velocity') is a column already resampled to one value per GPS point. Fine for GPS fields; avoid it for accelerometer data, because interpolating onto ~1 Hz GPS times drops spikes.
- ctx.has('name') checks for an optional input. ctx.time, ctx.lat and ctx.lon give the GPS points.

Helpers in src/scoring/helpers.ts:

- magnitude(...series): sqrt(x² + y² + ...) per sample
- derivative(series): change per second, e.g. jerk
- detrend(series, seconds): subtract a rolling median, removing gravity and slow changes
- combine(fn, ...series), map(series, fn): build any other per-sample formula
- reduce.max / min / maxAbs / mean / rms / std / range: reducers for perPoint

If a score asks for a column the loaded files don't have, it is quietly left out of the menu (the reason is logged in the browser console). If it throws an error or returns the wrong number of values, it is left out and the error appears in the status bar. Either way, the other scores still load.

Run the tests with npm test (npm.cmd test in PowerShell).
