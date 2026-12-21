import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';

/**
 * Calls `onChange` after `file` is saved. Watches the directory, because many
 * editors save by writing a new file and renaming it over the old one, and
 * debounces bursts of events into one call.
 */
export function watchConfig(file: string, onChange: () => void, debounceMs = 300): () => void {
  const name = basename(file);
  return watchDirectory(dirname(file), onChange, debounceMs, (changed) => changed === name);
}

/**
 * Calls `onChange` after files in `dir` change (all files, or those `accept` lets through),
 * and with `recursive`, files in the folders inside it too.
 */
export function watchDirectory(
  dir: string,
  onChange: () => void,
  debounceMs = 300,
  accept: (name: string) => boolean = () => true,
  recursive = false,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: ReturnType<typeof watch>;
  try {
    watcher = watch(dir, { recursive }, (_event, changed) => {
      if (changed !== null && !accept(changed.toString())) return;
      clearTimeout(timer);
      timer = setTimeout(onChange, debounceMs);
    });
  } catch {
    // The directory may not exist or may not support watching; `R` still reloads.
    return () => {};
  }
  watcher.on('error', () => watcher.close());
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}
