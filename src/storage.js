import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { checkDirectory, openRegularFile } from './localFiles.js';
import { isLoopbackHostname, isPrivateHostname, requestUrl, tryParseUrl } from './netUtil.js';

/**
 * Local data directory management for aiboom-studio.
 *
 * Layout (default ~/.aiboom-studio, mode 0700):
 *   config.json   provider settings and tokens (mode 0600, never served raw)
 *   history.json  local job history (atomic writes, mode 0600)
 *   renders/      downloaded media (mode 0700 directory, 0600 files)
 */

export const ALLOWED_EXTENSIONS = Object.freeze(['.mp4', '.webm', '.png', '.jpg', '.jpeg', '.webp', '.mp3', '.wav']);
export const MAX_DOWNLOAD_BYTES = 250 * 1024 * 1024;
export const MAX_HISTORY_ENTRIES = 1000;

export const MIME_BY_EXT = Object.freeze({
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
});

const EXT_BY_CONTENT_TYPE = Object.freeze({
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/wave': '.wav',
  'audio/x-wav': '.wav',
});

const RENDER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\.(mp4|webm|png|jpg|jpeg|webp|mp3|wav)$/;

export const DEFAULT_CONFIG = Object.freeze({
  provider: 'aiboom',
  aiboomToken: '',
  customEndpoint: '',
  customToken: '',
});

export class StorageError extends Error {
  constructor(message, code = 'STORAGE_ERROR', status = 400) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    this.status = status;
  }
}

export function defaultDataDir() {
  return path.join(os.homedir(), '.aiboom-studio');
}

export function expandHome(p) {
  if (typeof p !== 'string' || p.length === 0) return defaultDataDir();
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Masks a secret so that only the last four characters of long values are visible. */
export function maskSecret(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (value.length < 16) return '••••';
  return `••••${value.slice(-4)}`;
}

/** Turns an arbitrary id into a safe file base name. */
export function sanitizeBaseName(name) {
  let base = String(name ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
  if (!/^[A-Za-z0-9]/.test(base)) base = `r${base}`.slice(0, 100);
  return base || 'render';
}

/**
 * Validates a remote media URL. HTTPS only, no credentials, no private or loopback
 * hosts. `allowHttpLoopback` exists for the automated test suite only.
 */
export function validateDownloadUrl(raw, { allowHttpLoopback = false } = {}) {
  const u = tryParseUrl(raw);
  if (!u) throw new StorageError('Invalid media URL', 'INVALID_URL');
  if (u.username || u.password) throw new StorageError('Media URLs with credentials are not allowed', 'INVALID_URL');
  if (u.protocol === 'https:') {
    if (isPrivateHostname(u.hostname) && !(allowHttpLoopback && isLoopbackHostname(u.hostname))) {
      throw new StorageError('Media URLs pointing to private or local hosts are not allowed', 'PRIVATE_HOST');
    }
    return u;
  }
  if (u.protocol === 'http:' && allowHttpLoopback && isLoopbackHostname(u.hostname)) return u;
  throw new StorageError('Only HTTPS media URLs can be downloaded', 'INSECURE_URL');
}

function pickExtension(url, contentType) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (type.startsWith('text/') || type === 'application/json' || type === 'application/xml') return null;
  const fromPath = path.posix.extname(url.pathname).toLowerCase();
  if (ALLOWED_EXTENSIONS.includes(fromPath)) return fromPath;
  return Object.hasOwn(EXT_BY_CONTENT_TYPE, type) ? EXT_BY_CONTENT_TYPE[type] : null;
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export class Storage {
  /**
   * @param {string} [dataDir]
   * @param {object} [options]
   * @param {boolean} [options.allowHttpLoopback] test-only: allow http://127.0.0.1 media URLs
   * @param {number} [options.maxDownloadBytes]
   * @param {number} [options.downloadTimeoutMs]
   * @param {typeof fetch} [options.fetchImpl]
   */
  constructor(dataDir = defaultDataDir(), options = {}) {
    this.dir = path.resolve(expandHome(dataDir));
    this.rendersDir = path.join(this.dir, 'renders');
    this.configPath = path.join(this.dir, 'config.json');
    this.historyPath = path.join(this.dir, 'history.json');
    this.allowHttpLoopback = Boolean(options.allowHttpLoopback);
    this.maxDownloadBytes = Number.isFinite(options.maxDownloadBytes) ? options.maxDownloadBytes : MAX_DOWNLOAD_BYTES;
    this.downloadTimeoutMs = Number.isFinite(options.downloadTimeoutMs) ? options.downloadTimeoutMs : 10 * 60 * 1000;
    this.fetchImpl = options.fetchImpl ?? requestUrl;
    this._queue = Promise.resolve();
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await checkDirectory(this.dir);
    this.realDir = await fsp.realpath(this.dir);
    this.realRendersDir = path.join(this.realDir, 'renders');
    await fsp.chmod(this.dir, 0o700);
    await fsp.mkdir(this.rendersDir, { recursive: true, mode: 0o700 });
    await checkDirectory(this.rendersDir, this.realRendersDir);
    await fsp.chmod(this.rendersDir, 0o700);
    for (const file of [this.configPath, this.historyPath]) {
      try {
        const handle = await openRegularFile(file, this.realDir);
        try { await handle.chmod(0o600); } finally { await handle.close(); }
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    return this;
  }

  /** Serializes read-modify-write operations to avoid lost updates. */
  _enqueue(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.catch(() => {});
    return run;
  }

  async _readJson(file, fallback, retries = 2) {
    try {
      const handle = await openRegularFile(file, this.realDir);
      try { return JSON.parse(await handle.readFile('utf8')); } finally { await handle.close(); }
    } catch (err) {
      if (err.code === 'EAGAIN' && retries > 0) return this._readJson(file, fallback, retries - 1);
      if (err.code === 'ENOENT') return fallback;
      if (err instanceof SyntaxError) {
        const backup = `${file}.corrupt-${Date.now()}`;
        await fsp.rename(file, backup).catch(() => {});
        return fallback;
      }
      throw err;
    }
  }

  async _writeJsonAtomic(file, data) {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      await checkDirectory(this.dir, this.realDir);
      await fsp.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      await fsp.rename(tmp, file);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  // ----------------------------------------------------------------- config

  async getConfig() {
    const raw = await this._readJson(this.configPath, {});
    const cfg = { ...DEFAULT_CONFIG };
    if (isPlainObject(raw)) {
      for (const key of Object.keys(DEFAULT_CONFIG)) {
        if (typeof raw[key] === 'string') cfg[key] = raw[key];
      }
    }
    if (cfg.provider !== 'aiboom' && cfg.provider !== 'custom') cfg.provider = 'aiboom';
    return cfg;
  }

  saveConfig(patch, expected) {
    return this._enqueue(async () => {
      const current = await this.getConfig();
      if (expected && Object.keys(DEFAULT_CONFIG).some((key) => current[key] !== expected[key])) {
        throw new StorageError('Settings changed. Open the settings and try again.', 'CONFIG_CHANGED', 409);
      }
      const next = { ...current };
      for (const key of Object.keys(DEFAULT_CONFIG)) {
        if (patch && typeof patch[key] === 'string') next[key] = patch[key];
      }
      await this._writeJsonAtomic(this.configPath, next);
      return next;
    });
  }

  clearToken(provider = 'aiboom') {
    if (provider === 'custom') return this.saveConfig({ customToken: '' });
    return this.saveConfig({ aiboomToken: '' });
  }

  /** Config safe to send to the browser: tokens are never included, only masked hints. */
  async getPublicConfig() {
    const cfg = await this.getConfig();
    return {
      provider: cfg.provider,
      hasAiboomToken: cfg.aiboomToken.length > 0,
      aiboomTokenHint: maskSecret(cfg.aiboomToken),
      customEndpoint: [cfg.customToken, cfg.aiboomToken].some((token) => token && cfg.customEndpoint.includes(token))
        ? '' : cfg.customEndpoint,
      hasCustomToken: cfg.customToken.length > 0,
      customTokenHint: maskSecret(cfg.customToken),
      rendersDir: this.displayRendersDir(),
    };
  }

  displayRendersDir() {
    const home = os.homedir();
    const dir = this.rendersDir;
    return dir.startsWith(home + path.sep) ? `~${dir.slice(home.length)}${path.sep}` : `${dir}${path.sep}`;
  }

  // ---------------------------------------------------------------- history

  async getHistory() {
    const raw = await this._readJson(this.historyPath, []);
    const list = Array.isArray(raw) ? raw.filter((e) => isPlainObject(e) && typeof e.jobId === 'string') : [];
    return list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  async getHistoryEntry(jobId) {
    const list = await this.getHistory();
    return list.find((e) => e.jobId === jobId) ?? null;
  }

  upsertHistory(entry) {
    if (!isPlainObject(entry) || typeof entry.jobId !== 'string' || !entry.jobId) {
      return Promise.reject(new StorageError('History entry requires a jobId', 'INVALID_ENTRY'));
    }
    return this._enqueue(async () => {
      const list = await this.getHistory();
      const idx = list.findIndex((e) => e.jobId === entry.jobId);
      const merged = { ...(idx >= 0 ? list[idx] : {}), ...entry, updatedAt: new Date().toISOString() };
      if (!merged.createdAt) merged.createdAt = merged.updatedAt;
      if (idx >= 0) list[idx] = merged;
      else list.unshift(merged);
      list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      await this._writeJsonAtomic(this.historyPath, list.slice(0, MAX_HISTORY_ENTRIES));
      return merged;
    });
  }

  /** Removes a history entry and its local files. Returns true when an entry existed. */
  removeHistory(jobId) {
    return this._enqueue(async () => {
      const list = await this.getHistory();
      const entry = list.find((e) => e.jobId === jobId);
      if (!entry) return false;
      for (const file of Array.isArray(entry.files) ? entry.files : []) {
        try {
          const p = this.resolveRenderPath(file?.filename);
          await checkDirectory(this.rendersDir, this.realRendersDir);
          await fsp.rm(p, { force: true });
        } catch {
          // Ignore invalid or already-removed files.
        }
      }
      await this._writeJsonAtomic(
        this.historyPath,
        list.filter((e) => e.jobId !== jobId),
      );
      return true;
    });
  }

  // ---------------------------------------------------------------- renders

  /**
   * Resolves a render file name to an absolute path inside renders/.
   * Throws for anything that is not a plain whitelisted file name.
   */
  resolveRenderPath(filename) {
    if (typeof filename !== 'string' || !RENDER_NAME_RE.test(filename)) {
      throw new StorageError('Invalid render file name', 'INVALID_FILENAME', 400);
    }
    const resolved = path.resolve(this.rendersDir, filename);
    if (path.dirname(resolved) !== this.rendersDir || !resolved.startsWith(this.rendersDir + path.sep)) {
      throw new StorageError('Invalid render file name', 'INVALID_FILENAME', 400);
    }
    return resolved;
  }

  /**
   * Downloads a remote media file into renders/. HTTPS only, every redirect is
   * re-validated, size is capped, and the extension must be whitelisted.
   * @returns {Promise<{filename:string, bytes:number, ext:string, sourceUrl:string}>}
   */
  async downloadMedia(sourceUrl, baseName) {
    const opts = { allowHttpLoopback: this.allowHttpLoopback };
    await checkDirectory(this.rendersDir, this.realRendersDir);
    const safeBase = sanitizeBaseName(baseName);
    let current = validateDownloadUrl(sourceUrl, opts);
    const signal = AbortSignal.timeout(this.downloadTimeoutMs);
    let res;
    for (let hop = 0; ; hop += 1) {
      try {
        res = await this.fetchImpl(current.href, {
          redirect: 'manual',
          signal, allowLoopback: this.allowHttpLoopback,
          headers: { 'User-Agent': 'aiboom-studio' },
        });
      } catch (err) {
        throw new StorageError('Media download failed', 'DOWNLOAD_FAILED', 502);
      }
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel().catch(() => {});
        if (hop >= 5) throw new StorageError('Too many redirects while downloading media', 'DOWNLOAD_FAILED', 502);
        let target;
        try { target = new URL(location, current); } catch {
          throw new StorageError('Invalid media redirect', 'INVALID_URL');
        }
        current = validateDownloadUrl(target.href, opts);
        continue;
      }
      break;
    }

    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new StorageError(`Media download failed with HTTP ${res.status}`, 'DOWNLOAD_FAILED', 502);
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > this.maxDownloadBytes) {
      await res.body.cancel().catch(() => {});
      throw new StorageError('Media file exceeds the maximum download size', 'TOO_LARGE', 413);
    }
    const ext = pickExtension(current, res.headers.get('content-type'));
    if (!ext) {
      await res.body.cancel().catch(() => {});
      throw new StorageError('Unsupported media type', 'UNSUPPORTED_MEDIA', 415);
    }

    const filename = `${safeBase}${ext}`;
    const finalPath = this.resolveRenderPath(filename);
    const tmpPath = path.join(this.rendersDir, `.${safeBase}.${crypto.randomBytes(6).toString('hex')}.part`);
    const max = this.maxDownloadBytes;
    let received = 0;
    const limiter = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length;
        if (received > max) cb(new StorageError('Media file exceeds the maximum download size', 'TOO_LARGE', 413));
        else cb(null, chunk);
      },
    });

    try {
      await checkDirectory(this.rendersDir, this.realRendersDir);
      await pipeline(
        Readable.fromWeb(res.body),
        limiter,
        fs.createWriteStream(tmpPath, { mode: 0o600, flags: 'wx' }),
      );
      await checkDirectory(this.rendersDir, this.realRendersDir);
      await fsp.rename(tmpPath, finalPath);
    } catch (err) {
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      if (err instanceof StorageError) throw err;
      throw new StorageError('Media download failed', 'DOWNLOAD_FAILED', 502);
    }
    return { filename, bytes: received, ext, sourceUrl: current.href };
  }
}

export function createStorage(dataDir, options) {
  return new Storage(dataDir, options);
}
