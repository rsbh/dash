import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';

/**
 * Calls `onChange` after `file` is saved. Watches the directory, because many
 * editors save by writing a new file and renaming it over the old one, and
 * debounces bursts of events into one call.
 */
export function watchConfig(file: string, onChange: () => void, debounceMs = 300): () => void {
  const name = basename(file);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: ReturnType<typeof watch>;
  try {
    watcher = watch(dirname(file), (_event, changed) => {
      if (changed !== null && changed.toString() !== name) return;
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
