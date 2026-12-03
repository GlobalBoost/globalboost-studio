// The workspace is the one folder a model may read and write through the studio's file
// tools, and where commands run. Nothing outside it can be reached: paths are checked
// both as text and, for links, by where they really lead.

import { spawn } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

const MAX_READ_BYTES = 256 * 1024;
const MAX_WRITE_BYTES = 1024 * 1024;
const MAX_LISTED = 400;
const MAX_DEPTH = 4;
const SKIPPED_FOLDERS = new Set(['node_modules', '.git']);
const COMMAND_TIMEOUT_MS = 60000;
const MAX_OUTPUT_CHARS = 20000;

export class WorkspaceError extends Error {}

/**
 * The nearest existing entry at or above a path. A link counts as existing even when
 * what it points to does not, so a broken link cannot be used to write somewhere else.
 */
async function existingAncestor(path) {
  let current = path;
  for (;;) {
    try {
      await lstat(current);
      return current;
    } catch {
      const parent = dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

/**
 * Turn a path given by a model into a real location inside the workspace, or refuse.
 * @param {string} root absolute workspace folder
 * @param {string} given path as the model wrote it
 */
export async function resolveInside(root, given) {
  const text = String(given ?? '').trim().replace(/\\/g, '/');
  if (text.includes('\0')) throw new WorkspaceError('That path is not valid.');
  if (isAbsolute(text) || /^[a-zA-Z]:/.test(text) || text.startsWith('~')) throw new WorkspaceError('Use a path inside the workspace folder, such as notes/todo.txt.');
  const cleaned = normalize(text || '.');
  if (cleaned.split(/[\\/]/).includes('..')) throw new WorkspaceError('Paths may not leave the workspace folder.');

  const target = resolve(root, cleaned);
  const inside = (base, path) => path === base || path.startsWith(base + sep);
  if (!inside(root, target)) throw new WorkspaceError('Paths may not leave the workspace folder.');

  // A link inside the workspace could point elsewhere. Check where the path really leads.
  let realRoot;
  try {
    realRoot = await realpath(root);
  } catch {
    return target; // the workspace does not exist yet, so there is nothing to follow
  }
  const anchor = await existingAncestor(target);
  if (inside(root, anchor)) {
    let real;
    try {
      real = await realpath(anchor);
    } catch {
      throw new WorkspaceError('That path goes through a broken link, so it cannot be used.');
    }
    if (!inside(realRoot, real)) throw new WorkspaceError('That path leads outside the workspace folder.');
  }
  return target;
}

/** List files and folders, a few levels deep. */
export async function listFiles(root, given = '') {
  const start = await resolveInside(root, given);
  const files = [];
  async function walk(folder, depth) {
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch (error) {
      if (depth === 0 && error.code === 'ENOENT' && folder === root) return; // an unused workspace is simply empty
      if (depth === 0) throw new WorkspaceError(error.code === 'ENOENT' ? 'That folder does not exist.' : 'That folder could not be read.');
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_LISTED) return;
      const full = join(folder, entry.name);
      const path = relative(root, full).split(sep).join('/');
      if (entry.isDirectory()) {
        files.push({ path, kind: 'folder' });
        if (depth + 1 < MAX_DEPTH && !SKIPPED_FOLDERS.has(entry.name)) await walk(full, depth + 1);
      } else if (entry.isFile()) {
        files.push({ path, kind: 'file', bytes: (await stat(full)).size });
      }
    }
  }
  await walk(start, 0);
  return { files, truncated: files.length >= MAX_LISTED };
}

/** Read a text file. */
export async function readTextFile(root, given) {
  if (!String(given ?? '').trim()) throw new WorkspaceError('Say which file to read.');
  const target = await resolveInside(root, given);
  let info;
  try {
    info = await stat(target);
  } catch {
    throw new WorkspaceError(`There is no file named ${given} in the workspace.`);
  }
  if (!info.isFile()) throw new WorkspaceError(`${given} is a folder, not a file.`);
  if (info.size > MAX_READ_BYTES) throw new WorkspaceError(`${given} is too large to read here (${info.size} bytes, the limit is ${MAX_READ_BYTES}).`);
  const data = await readFile(target);
  if (data.subarray(0, 8000).includes(0)) throw new WorkspaceError(`${given} does not look like a text file.`);
  return { path: relative(root, target).split(sep).join('/'), content: data.toString('utf8') };
}

/** Create or replace a text file. */
export async function writeTextFile(root, given, content) {
  if (!String(given ?? '').trim()) throw new WorkspaceError('Say which file to write.');
  if (typeof content !== 'string') throw new WorkspaceError('The file content must be text.');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_WRITE_BYTES) throw new WorkspaceError(`That is too much to write in one file (${bytes} bytes, the limit is ${MAX_WRITE_BYTES}).`);
  const target = await resolveInside(root, given);
  if (target === root) throw new WorkspaceError('Say which file to write.');
  await mkdir(dirname(target), { recursive: true });
  // The folder now exists, so check once more that it really is inside the workspace.
  await resolveInside(root, given);
  await writeFile(target, content, 'utf8');
  return { path: relative(root, target).split(sep).join('/'), bytes };
}

/**
 * Run a command in the workspace folder. The caller is responsible for having asked
 * the person first.
 */
export async function runCommand(root, command, { timeoutMs = COMMAND_TIMEOUT_MS, signal } = {}) {
  const line = String(command ?? '').trim();
  if (!line) throw new WorkspaceError('The command is empty.');
  if (line.length > 4000) throw new WorkspaceError('The command is too long.');
  await mkdir(root, { recursive: true });
  return new Promise((resolvePromise) => {
    const child = spawn(line, { shell: true, cwd: root, windowsHide: true, signal, env: process.env });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const collect = (current, chunk) => (current.length < MAX_OUTPUT_CHARS ? (current + chunk).slice(0, MAX_OUTPUT_CHARS) : current);
    child.stdout.on('data', (chunk) => (stdout = collect(stdout, chunk.toString('utf8'))));
    child.stderr.on('data', (chunk) => (stderr = collect(stderr, chunk.toString('utf8'))));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    const finish = (exitCode) => {
      clearTimeout(timer);
      resolvePromise({ exitCode, stdout, stderr, timedOut });
    };
    child.on('error', (error) => {
      stderr = collect(stderr, error.message);
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}
