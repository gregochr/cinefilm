#!/usr/bin/env node
// Which files one shard of the weekly Stryker run mutates (docs/engineering/stryker-shards-plan.md).
//
//   node scripts/stryker/shard.mjs <shard> <count>
//
// Prints shard <shard> of <count>, the file paths (relative to frontend/) comma-separated, for `stryker run --mutate`.
// The files come from the `mutate` globs of frontend/stryker.config.mjs (one source of truth), are sorted by size
// largest first (ties by path) and dealt greedily to the shard with the fewest bytes so far (ties to the lowest
// number). Every file is in exactly one shard. Exit 2, with a message, on bad arguments or more shards than files.
// No dependencies: Node 22 or newer (fs.globSync).

import { globSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const FRONTEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../frontend');

/** Orders strings by UTF-16 code unit (the default order, made explicit; never locale-dependent). */
export function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * Expands a Stryker `mutate` list into the files it names. `glob(pattern, excludes)` returns the paths one pattern
 * matches, minus the paths matching any of `excludes`. A `!` entry is not a pattern of its own: it is stripped of
 * its `!` and handed to every glob as an exclusion (fs.globSync does not honour a `!` pattern in the pattern list).
 * @returns {string[]} unique paths, sorted
 */
export function expandMutate(mutate, glob) {
  const excludes = mutate.filter((p) => p.startsWith('!')).map((p) => p.slice(1));
  const found = new Set();
  for (const pattern of mutate.filter((p) => !p.startsWith('!'))) {
    for (const file of glob(pattern, excludes)) found.add(file);
  }
  return [...found].sort(compareCodeUnits);
}

/** The real lister: fs.globSync from `cwd`. */
export function fsGlob(cwd) {
  return (pattern, excludes) => globSync(pattern, { cwd, exclude: excludes });
}

function byPath(a, b) {
  return compareCodeUnits(a.path, b.path);
}

/**
 * Deals files to `count` shards: largest first (ties by path), each to the shard with the fewest bytes so far (ties
 * to the lowest number). A file bigger than a share simply gets a shard to itself.
 * @param {{path: string, size: number}[]} files
 * @returns {{files: string[], bytes: number}[]} one entry per shard, index 0 is shard 1
 */
export function dealFiles(files, count) {
  const shards = Array.from({ length: count }, () => ({ files: [], bytes: 0 }));
  const ordered = [...files].sort((a, b) => b.size - a.size || byPath(a, b));
  for (const file of ordered) {
    let target = shards[0];
    for (const shard of shards) {
      if (shard.bytes < target.bytes) target = shard;
    }
    target.files.push(file.path);
    target.bytes += file.size;
  }
  return shards;
}

/** Parses `<shard> <count>`; throws an Error with a message on anything but whole numbers with 1 <= shard <= count. */
export function parseArgs(argv) {
  if (argv.length !== 2) throw new Error('usage: shard.mjs <shard> <count>');
  const [rawShard, rawCount] = argv;
  for (const raw of [rawShard, rawCount]) {
    if (!/^\d+$/.test(raw)) throw new Error(`"${raw}" is not a whole number`);
  }
  const shard = Number(rawShard);
  const count = Number(rawCount);
  if (count < 1) throw new Error(`the shard count must be at least 1, got ${count}`);
  if (shard < 1 || shard > count) throw new Error(`shard ${shard} is not between 1 and ${count}`);
  return { shard, count };
}

/** Throws when there are more shards than files (an empty shard would run Stryker on nothing). */
export function assertEnoughFiles(fileCount, count) {
  if (count > fileCount) throw new Error(`${count} shards for ${fileCount} files: a shard would be empty`);
}

/** The files of the real mutate set with their sizes. */
export async function realFiles(dir = FRONTEND_DIR) {
  const config = (await import(pathToFileURL(resolve(dir, 'stryker.config.mjs')).href)).default;
  return expandMutate(config.mutate, fsGlob(dir)).map((path) => ({ path, size: statSync(resolve(dir, path)).size }));
}

/** The whole assignment: `count` shards of the real mutate set. Throws when there are too few files. */
export async function assignment(count, dir = FRONTEND_DIR) {
  const files = await realFiles(dir);
  assertEnoughFiles(files.length, count);
  return dealFiles(files, count);
}

export async function main(argv) {
  try {
    const { shard, count } = parseArgs(argv);
    const shards = await assignment(count);
    process.stdout.write(`${[...shards[shard - 1].files].sort(compareCodeUnits).join(',')}\n`);
  } catch (error) {
    process.stderr.write(`shard.mjs: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
