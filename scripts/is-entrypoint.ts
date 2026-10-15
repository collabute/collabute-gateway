import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Whether the module that owns `meta` was run directly, as opposed to imported.
 *
 * Don't use `import.meta.main` on its own: it only exists under Bun and Node
 * 24.2+ ESM. The package scripts run these files with tsx, and this package is
 * CommonJS, so it is undefined there and the script body silently never runs.
 */
export function isEntrypoint(meta: { main?: boolean; url?: string }): boolean {
  if (meta.main === true) return true;
  const entry = process.argv[1];
  if (!entry || !meta.url) return false;
  try {
    // realpath: macOS reports /tmp as /private/tmp in module URLs.
    return realpath(entry) === realpath(fileURLToPath(meta.url));
  } catch {
    return false;
  }
}

function realpath(file: string): string {
  return fs.realpathSync(path.resolve(file));
}
