import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

function unsafePath() {
  return Object.assign(new Error('Invalid file path'), { code: 'ELOOP' });
}

function replaced() {
  return Object.assign(new Error('File changed during open'), { code: 'EAGAIN' });
}

export async function checkDirectory(dir, expected) {
  if (!(await fs.lstat(dir)).isDirectory() || (expected && await fs.realpath(dir) !== expected)) {
    throw unsafePath();
  }
}

// Work with the opened descriptor for metadata and content, including Range reads.
// Verify its identity under the trusted directory even on systems without O_NOFOLLOW.
export async function openRegularFile(file, expectedDir) {
  const dir = path.dirname(file);
  await checkDirectory(dir, expectedDir);
  const before = await fs.lstat(file, { bigint: true });
  if (!before.isFile()) throw unsafePath();
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) throw unsafePath();
    if (opened.dev !== before.dev || opened.ino !== before.ino) throw replaced();
    await checkDirectory(dir, expectedDir);
    const current = await fs.lstat(file, { bigint: true });
    if (opened.dev !== current.dev || opened.ino !== current.ino) throw replaced();
    return handle;
  } catch (err) {
    await handle.close();
    throw err;
  }
}
