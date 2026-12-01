// Where a journey's data may go. Real positions, and the results of a run that followed a journey, are never kept in
// a checkout (the repository is public: `train-lookahead-plan.md`, "What never goes in the repository"; SECURITY.md
// rule 6). A path is outside when neither it nor any folder above it holds a `.git` (a repository's own, or a
// worktree's file), and it is not inside this checkout. Symbolic links are followed first, so a link in a safe place
// that points into a checkout does not pass.
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** This checkout's root: the folder above `scripts/`. */
export const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The path with its links followed as far as it exists, the rest (not made yet) as written.
function realPath(path) {
  const tail = [];
  let here = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(here), ...tail.reverse());
    } catch {
      const up = dirname(here);
      if (up === here) return resolve(path);
      tail.push(basename(here));
      here = up;
    }
  }
}

function within(path, root) {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Whether `path` is in a checkout: this one, or any folder that holds a `.git`. */
export function inCheckout(path) {
  const real = realPath(path);
  if (within(real, realPath(CHECKOUT))) return true;
  for (let here = real; ; here = dirname(here)) {
    if (existsSync(join(here, '.git'))) return true;
    if (dirname(here) === here) return false;
  }
}

/** Throws, saying `what`, when `path` is in a checkout; returns the path made absolute otherwise. Never echoes it. */
export function assertOutsideCheckout(path, what) {
  if (typeof path !== 'string' || path === '' || path.includes('\0')) throw new Error(`${what} must be a path`);
  if (inCheckout(path)) {
    throw new Error(`${what} must be outside the checkout: what follows a journey is never kept in a repository`);
  }
  return resolve(path);
}
