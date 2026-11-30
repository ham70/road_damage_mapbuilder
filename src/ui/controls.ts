import type { PickedFile } from '../parse/drives';

/** Skip dependency folders and hidden folders when walking a picked or dropped directory. */
const isWanted = (path: string) =>
  /\.csv$/i.test(path) && !path.split('/').some((part) => part === 'node_modules' || part.startsWith('.'));

const fileOf = (entry: FileSystemFileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject));

/** Every file under the dropped entries, with its path relative to what was dropped. */
async function walkEntries(entries: FileSystemEntry[]): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    const path = entry.fullPath.replace(/^\/+/, '');
    if (entry.isFile) {
      if (isWanted(path)) out.push({ file: await fileOf(entry as FileSystemFileEntry), path });
    } else if (entry.isDirectory && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      // readEntries returns results in batches; an empty batch means done.
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (batch.length === 0) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const entry of entries) await walk(entry);
  return out;
}

/**
 * File and folder pickers + drag-and-drop (files or whole folders). Calls `onFiles` with every
 * CSV chosen, each with its path relative to the picked/dropped folder so drives can be grouped.
 */
export function setupFileInput(
  dropTarget: HTMLElement,
  inputs: HTMLInputElement[],
  onFiles: (files: PickedFile[]) => void,
): void {
  for (const input of inputs) {
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? [])
        .map((file) => ({ file, path: file.webkitRelativePath || file.name }))
        .filter((f) => isWanted(f.path));
      input.value = '';
      if (files.length) onFiles(files);
    });
  }

  let depth = 0;
  dropTarget.addEventListener('dragenter', (e) => {
    e.preventDefault();
    depth++;
    dropTarget.classList.add('dragging');
  });
  dropTarget.addEventListener('dragover', (e) => e.preventDefault());
  dropTarget.addEventListener('dragleave', () => {
    if (--depth <= 0) {
      depth = 0;
      dropTarget.classList.remove('dragging');
    }
  });
  dropTarget.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    dropTarget.classList.remove('dragging');
    // Entries must be taken synchronously: the DataTransfer is emptied once this handler returns.
    const entries = Array.from(e.dataTransfer?.items ?? [])
      .map((item) => item.webkitGetAsEntry?.() ?? null)
      .filter((entry): entry is FileSystemEntry => entry !== null);
    const plain = Array.from(e.dataTransfer?.files ?? []).map((file) => ({ file, path: file.name }));
    void (entries.length ? walkEntries(entries) : Promise.resolve(plain.filter((f) => isWanted(f.path)))).then(
      (files) => {
        if (files.length) onFiles(files);
      },
    );
  });
}

/** Show a message in the status element; errors are styled and persist until replaced. */
export function setStatus(el: HTMLElement, message: string, isError = false): void {
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.hidden = message === '';
}

export interface ControlState {
  metricIndex: number;
  smoothing: boolean;
  window: number;
}

export const DEFAULT_SMOOTHING_WINDOW = 5;

export interface MetricGroup {
  label: string;
  names: string[];
}

export interface MetricControls {
  /**
   * Fill the dropdown (one <optgroup> per non-empty group) and reset to the first entry with
   * smoothing off. `metricIndex` counts entries across all groups in order.
   */
  setMetrics(groups: MetricGroup[]): void;
}

/** Metric dropdown + smoothing toggle/window. Calls `onChange` whenever any of them changes. */
export function setupMetricControls(
  select: HTMLSelectElement,
  smoothBox: HTMLInputElement,
  windowInput: HTMLInputElement,
  onChange: (state: ControlState) => void,
): MetricControls {
  const read = (): ControlState => {
    // Windows are centered, so force an odd integer ≥ 3.
    let w = Math.round(Number(windowInput.value));
    if (!Number.isFinite(w) || w < 3) w = 3;
    if (w % 2 === 0) w += 1;
    windowInput.value = String(w);
    return {
      metricIndex: select.selectedIndex,
      smoothing: smoothBox.checked,
      window: w,
    };
  };
  const changed = () => {
    windowInput.disabled = !smoothBox.checked;
    onChange(read());
  };
  select.addEventListener('change', changed);
  smoothBox.addEventListener('change', changed);
  windowInput.addEventListener('change', changed);

  return {
    setMetrics(groups) {
      let index = 0;
      select.replaceChildren(
        ...groups
          .filter((g) => g.names.length > 0)
          .map((g) => {
            const group = document.createElement('optgroup');
            group.label = g.label;
            group.append(
              ...g.names.map((name) => {
                const opt = document.createElement('option');
                opt.value = String(index++);
                opt.textContent = name;
                return opt;
              }),
            );
            return group;
          }),
      );
      select.selectedIndex = 0;
      smoothBox.checked = false;
      windowInput.value = String(DEFAULT_SMOOTHING_WINDOW);
      windowInput.disabled = true;
    },
  };
}
