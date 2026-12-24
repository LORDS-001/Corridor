// Records on disk. A write replaces the whole file in one step, so a crash or a
// failing disk leaves the old file or the new one, never half of each.
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export function writeJson(path: string, value: unknown, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  const fd = openSync(temp, "w", mode);
  try {
    writeSync(fd, JSON.stringify(value, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}

/** A disk that turned read-only. Nothing will be saved until the process restarts. */
export const isReadOnly = (e: unknown) =>
  (e as NodeJS.ErrnoException | undefined)?.code === "EROFS";
