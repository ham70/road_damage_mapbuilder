import Papa from 'papaparse';
import { isLat, isLong, isTime } from './csv';

/** A selected file and where it sits relative to what was picked ("Ap drive/Location.csv"). */
export interface PickedFile {
  file: File;
  path: string;
}

/** What grouping needs to know about one file. */
export interface FileInfo {
  path: string;
  /** Trimmed header cells (first row). */
  header: string[];
}

export interface DriveGroup {
  name: string;
  /** Indexes into the `FileInfo[]` passed to `groupDrives`; exactly one is a GPS file. */
  files: number[];
}

export interface Grouping {
  drives: DriveGroup[];
  /** Files that don't start with "Time (s)" (e.g. phyphox meta/ exports). */
  ignored: string[];
  /** Time-series files that could not be paired with a GPS file. */
  unpaired: string[];
}

/** First row of a CSV file, without reading the whole file. */
export async function readHeader(file: File): Promise<string[]> {
  const head = await file.slice(0, 4096).text();
  const firstLine = head.split(/\r?\n/, 1)[0] ?? '';
  return (Papa.parse<string[]>(firstLine).data[0] ?? []).map((h) => h.trim());
}

const isGps = (header: string[]) => isTime(header[0]) && isLat(header[1]) && isLong(header[2]);

function splitPath(path: string): { dir: string[]; stem: string } {
  const parts = path.replace(/^\/+/, '').split('/');
  const base = parts.pop() ?? '';
  return { dir: parts, stem: base.replace(/\.[^.]*$/, '') };
}

/** Trailing number of a file name, used to pair Accelerometer2.csv with Location2.csv. */
const suffixOf = (stem: string) => /(\d+)\s*$/.exec(stem)?.[1] ?? '';

/**
 * Split selected files into drives. Each folder is one drive: its single GPS file (time, lat,
 * long) plus every other "Time (s)" file in it. A folder with several GPS files is split by the
 * trailing number in the file names. Drives are named after their folder.
 */
export function groupDrives(files: FileInfo[]): Grouping {
  const ignored: string[] = [];
  const unpaired: string[] = [];
  const byDir = new Map<string, number[]>();
  files.forEach((f, i) => {
    if (!isTime(f.header[0])) return void ignored.push(f.path);
    const key = splitPath(f.path).dir.join('/');
    byDir.set(key, [...(byDir.get(key) ?? []), i]);
  });

  // Name drives by the part of their folder path that differs between drives.
  const dirs = [...byDir.keys()].map((d) => (d === '' ? [] : d.split('/')));
  let common = 0;
  while (dirs.length > 1 && dirs.every((d) => d.length > common && d[common] === dirs[0]?.[common])) common++;
  const label = (dir: string) => {
    const parts = dir === '' ? [] : dir.split('/');
    return parts.slice(common).join('/') || parts[parts.length - 1] || '';
  };

  const drives: DriveGroup[] = [];
  for (const [dir, members] of byDir) {
    const stemOf = (i: number) => splitPath((files[i] as FileInfo).path).stem;
    const gps = members.filter((i) => isGps((files[i] as FileInfo).header));
    if (gps.length === 0) {
      unpaired.push(...members.map((i) => (files[i] as FileInfo).path));
      continue;
    }
    const dirName = label(dir);
    if (gps.length === 1) {
      drives.push({ name: dirName || stemOf(gps[0] as number), files: members });
      continue;
    }
    const assigned = new Set<number>();
    for (const g of gps) {
      const suffix = suffixOf(stemOf(g));
      const group = members.filter(
        (i) => i === g || (!gps.includes(i) && !assigned.has(i) && suffixOf(stemOf(i)) === suffix),
      );
      group.forEach((i) => assigned.add(i));
      drives.push({ name: dirName ? `${dirName} · ${stemOf(g)}` : stemOf(g), files: group });
    }
    unpaired.push(...members.filter((i) => !assigned.has(i)).map((i) => (files[i] as FileInfo).path));
  }
  return { drives, ignored, unpaired };
}
