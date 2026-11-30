import { describe, expect, test } from 'vitest';
import { groupDrives, type FileInfo } from './drives';

const GPS = ['Time (s)', 'Latitude (°)', 'Longitude (°)', 'Velocity (m/s)'];
const ACC = ['Time (s)', 'X (m/s^2)', 'Y (m/s^2)', 'Z (m/s^2)'];
const META = ['event', 'experiment time'];
const named = (files: FileInfo[], r: ReturnType<typeof groupDrives>) =>
  r.drives.map((d) => ({ name: d.name, files: d.files.map((i) => files[i]?.path) }));

describe('groupDrives', () => {
  test('one drive per folder, named by the differing part of the path, meta files ignored', () => {
    const files: FileInfo[] = [
      { path: 'Drives/Ap drive/Accelerometer.csv', header: ACC },
      { path: 'Drives/Ap drive/Location.csv', header: GPS },
      { path: 'Drives/Ap drive/meta/time.csv', header: META },
      { path: 'Drives/201 south/Location1.csv', header: GPS },
      { path: 'Drives/201 south/Accelerometer1.csv', header: ACC },
    ];
    const r = groupDrives(files);
    expect(named(files, r)).toEqual([
      { name: 'Ap drive', files: ['Drives/Ap drive/Accelerometer.csv', 'Drives/Ap drive/Location.csv'] },
      { name: '201 south', files: ['Drives/201 south/Location1.csv', 'Drives/201 south/Accelerometer1.csv'] },
    ]);
    expect(r.ignored).toEqual(['Drives/Ap drive/meta/time.csv']);
    expect(r.unpaired).toEqual([]);
  });

  test('a single folder or loose files keep working as one drive', () => {
    const inFolder: FileInfo[] = [
      { path: 'Ap drive/Location.csv', header: GPS },
      { path: 'Ap drive/Accelerometer.csv', header: ACC },
    ];
    expect(named(inFolder, groupDrives(inFolder))).toEqual([{ name: 'Ap drive', files: ['Ap drive/Location.csv', 'Ap drive/Accelerometer.csv'] }]);
    const loose: FileInfo[] = [
      { path: 'Location.csv', header: GPS },
      { path: 'Accelerometer.csv', header: ACC },
    ];
    expect(named(loose, groupDrives(loose))).toEqual([{ name: 'Location', files: ['Location.csv', 'Accelerometer.csv'] }]);
  });

  test('several GPS files in one folder are paired by trailing number', () => {
    const files: FileInfo[] = [
      { path: 'Location1.csv', header: GPS },
      { path: 'Accelerometer1.csv', header: ACC },
      { path: 'Location2.csv', header: GPS },
      { path: 'Accelerometer2.csv', header: ACC },
      { path: 'Accelerometer3.csv', header: ACC },
    ];
    const r = groupDrives(files);
    expect(named(files, r)).toEqual([
      { name: 'Location1', files: ['Location1.csv', 'Accelerometer1.csv'] },
      { name: 'Location2', files: ['Location2.csv', 'Accelerometer2.csv'] },
    ]);
    expect(r.unpaired).toEqual(['Accelerometer3.csv']);
  });

  test('a folder without a GPS file is reported, not loaded', () => {
    const files: FileInfo[] = [
      { path: 'a/Location.csv', header: GPS },
      { path: 'b/Accelerometer.csv', header: ACC },
    ];
    const r = groupDrives(files);
    expect(r.drives.map((d) => d.name)).toEqual(['a']);
    expect(r.unpaired).toEqual(['b/Accelerometer.csv']);
  });
});
