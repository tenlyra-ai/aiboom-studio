import http from 'node:http';
import { openRegularFile } from './localFiles.js';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createProvider, listProviders, SIGNUP_URL } from './providers/index.js';
import { containsCredential, ProviderError } from './providers/base.js';
import { validateCustomEndpoint } from './providers/customByok.js';
import { StorageError, MIME_BY_EXT } from './storage.js';
import { isPrivateHostname, tryParseUrl } from './netUtil.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const SESSION_PLACEHOLDER = '__STUDIO_SESSION__';
const MAX_BODY_BYTES = 64 * 1024;
const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const ASPECT_RE = /^[A-Za-z0-9:.]{1,16}$/;
const RESOLUTION_RE = /^[A-Za-z0-9]{1,16}$/;
const SECRET_RE = /^[\x21-\x7E]{8,512}$/;
const MAX_PROMPT = 8000;

export const ALLOWED_HOSTNAMES = Object.freeze(['127.0.0.1', 'localhost', '[::1]']);

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "media-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
});

const STATIC_ASSETS = Object.freeze({
  '/assets/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/assets/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/favicon.svg': { file: 'favicon.svg', type: 'image/svg+xml' },
});

export class HttpError extends Error {
  constructor(status, message, code = 'HTTP_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Extracts the lowercase hostname from a Host header, or null when malformed. */
export function parseHostHeader(host) {
  if (typeof host !== 'string') return null;
  const m = /^(\[[0-9A-Fa-f:.]+\]|[^:[\]\s/@]+)(?::(\d{1,5}))?$/.exec(host.trim());
  return m && (!m[2] || Number(m[2]) <= 65535) ? m[1].toLowerCase() : null;
}

export function isAllowedHost(host) {
  const h = parseHostHeader(host);
  return h !== null && ALLOWED_HOSTNAMES.includes(h);
}



/**
 * Parses a single HTTP byte range.
 * @returns {{start:number,end:number} | null | 'invalid'} null means "ignore, send full body".
 */
export function parseRange(header, size) {
  if (typeof header !== 'string' || header.includes(',')) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  if (size <= 0) return 'invalid';
  if (m[1] === '' && m[2] === '') return 'invalid';
  let start;
  let end;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!Number.isSafeInteger(suffix) || suffix === 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return 'invalid';
  return { start, end };
}

async function openServedFile(file, dir) {
  try {
    return await openRegularFile(file, dir);
  } catch (err) {
    if (['ENOENT', 'ELOOP', 'ENOTDIR'].includes(err.code)) throw new HttpError(404, 'File not found', 'NOT_FOUND');
    throw err;
  }
}

function applySecurityHeaders(res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
}

function sendJson(res, status, payload) {
  if (res.studioCredentials && containsCredential(payload, res.studioCredentials)) {
    status = 502;
    payload = { error: { message: 'Response contains a stored credential', code: 'UNSAFE_RESPONSE' } };
  }
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, err, logger) {
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Internal server error';
  if (err instanceof HttpError || err instanceof StorageError || err instanceof ProviderError) {
    status = Number.isInteger(err.status) && err.status >= 400 && err.status <= 599 ? err.status : 502;
    code = err.code ?? code;
    message = err.message;
  } else {
    logger?.error?.('[aiboom-studio] unexpected request error');
  }
  if (res.headersSent) {
    res.destroy();
    return;
  }
  sendJson(res, status, { error: { message, code } });
}

function readJsonBody(req) {
  const type = String(req.headers['content-type'] || '').toLowerCase();
  if (type.split(';', 1)[0].trim() !== 'application/json') {
    return Promise.reject(new HttpError(415, 'Content-Type must be application/json', 'UNSUPPORTED_MEDIA_TYPE'));
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        reject(new HttpError(413, 'Request body too large', 'BODY_TOO_LARGE'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'JSON body must be an object', 'BAD_JSON'));
        } else resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Malformed JSON body', 'BAD_JSON'));
      }
    });
    req.on('error', (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
  });
}

function decodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function requireJobId(raw) {
  const id = decodeParam(raw);
  if (!id || !JOB_ID_RE.test(id)) throw new HttpError(400, 'Invalid job id', 'BAD_JOB_ID');
  return id;
}

function optionalString(value, re, field) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !re.test(value)) throw new HttpError(400, `Invalid ${field}`, 'BAD_REQUEST');
  return value;
}

function httpsUrlList(value, field, max) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HttpError(400, `${field} must be an array of URLs`, 'BAD_REQUEST');
  if (value.length > max) throw new HttpError(400, `Too many ${field} (max ${max})`, 'BAD_REQUEST');
  return value.map((raw) => {
    const u = tryParseUrl(typeof raw === 'string' ? raw.trim() : '');
    if (!u || u.protocol !== 'https:' || u.username || u.password || isPrivateHostname(u.hostname)) {
      throw new HttpError(400, `${field} must contain only https:// URLs`, 'BAD_URL');
    }
    return u.href;
  });
}

function shortString(value, max = 80) {
  return typeof value === 'string' ? value.slice(0, max) : undefined;
}

function normalizeStatus(value) {
  const s = String(value || '').toLowerCase();
  if (['done', 'completed', 'complete', 'succeeded', 'success'].includes(s)) return 'done';
  if (['failed', 'error', 'cancelled', 'canceled'].includes(s)) return 'failed';
  if (['processing', 'running', 'in_progress', 'generating'].includes(s)) return 'processing';
  return 'queued';
}

function kindFromExt(filename) {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.mp4' || ext === '.webm') return 'video';
  if (ext === '.mp3' || ext === '.wav') return 'audio';
  return 'image';
}

function collectMediaUrls(st) {
  const urls = [];
  for (const list of [st?.urls, st?.resultUrls]) {
    if (Array.isArray(list)) for (const u of list) if (typeof u === 'string') urls.push(u);
  }
  if (Array.isArray(st?.tracks)) {
    for (const t of st.tracks) {
      const u = t?.audioUrl || t?.streamAudioUrl;
      if (typeof u === 'string') urls.push(u);
    }
  }
  return [...new Set(urls)].slice(0, 8);
}

/**
 * Creates the aiboom-studio HTTP server.
 * @param {object} opts
 * @param {import('./storage.js').Storage} opts.storage
 * @param {string} [opts.mcpEndpoint]
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {string} [opts.sessionToken]
 * @param {string} [opts.version]
 * @param {Function} [opts.providerFactory]
 * @param {Console} [opts.logger]
 */
export function createStudioServer({
  storage,
  mcpEndpoint,
  fetchImpl,
  sessionToken = crypto.randomBytes(32).toString('hex'),
  version = '1.0.0',
  providerFactory = createProvider,
  logger = console,
} = {}) {
  if (!storage) throw new Error('createStudioServer requires a storage instance');
  if (typeof sessionToken !== 'string' || !/^[A-Za-z0-9_-]+$/.test(sessionToken)) throw new Error('Invalid studio session token');
  const sessionBuf = Buffer.from(sessionToken);
  const staticCache = new Map();
  const inflight = new Map();

  async function loadPublic(file) {
    if (!staticCache.has(file)) {
      const handle = await openServedFile(path.join(PUBLIC_DIR, file), PUBLIC_DIR);
      try { staticCache.set(file, await handle.readFile()); } finally { await handle.close(); }
    }
    return staticCache.get(file);
  }

  function providerFor(config) {
    return providerFactory(config, { mcpEndpoint, fetchImpl });
  }

  function currentProvider(config) {
    return { config, provider: providerFor(config) };
  }

  function requireSession(req) {
    const given = req.headers['x-studio-session'];
    const buf = Buffer.from(typeof given === 'string' ? given : '');
    if (buf.length !== sessionBuf.length || !crypto.timingSafeEqual(buf, sessionBuf)) {
      throw new HttpError(403, 'Missing or invalid studio session', 'BAD_SESSION');
    }
  }

  // --------------------------------------------------------------- handlers

  async function handleConfigPost(req, res) {
    const body = await readJsonBody(req);
    const current = req.studioConfig;
    const patch = {};

    if (body.provider !== undefined) {
      if (body.provider !== 'aiboom' && body.provider !== 'custom') throw new HttpError(400, 'Unknown provider', 'BAD_PROVIDER');
      patch.provider = body.provider;
    }
    if (body.aiboomToken !== undefined) {
      const token = typeof body.aiboomToken === 'string' ? body.aiboomToken.trim() : null;
      if (token === null || !SECRET_RE.test(token)) throw new HttpError(400, 'The aiboom.ai key looks malformed', 'BAD_TOKEN');
      patch.aiboomToken = token;
    }
    if (body.customEndpoint !== undefined) {
      const ep = typeof body.customEndpoint === 'string' ? body.customEndpoint.trim() : null;
      if (ep === null) throw new HttpError(400, 'Invalid custom endpoint', 'BAD_ENDPOINT');
      patch.customEndpoint = ep ? validateCustomEndpoint(ep).href.replace(/\/+$/, '') : '';
    }
    if (body.customToken !== undefined) {
      const token = typeof body.customToken === 'string' ? body.customToken.trim() : null;
      if (token === null || (token !== '' && !SECRET_RE.test(token))) throw new HttpError(400, 'The custom bearer token looks malformed', 'BAD_TOKEN');
      patch.customToken = token;
    }

    if (patch.customEndpoint !== undefined && patch.customEndpoint !== current.customEndpoint && patch.customToken === undefined) {
      patch.customToken = '';
    }
    const candidate = { ...current, ...patch };
    res.studioCredentials.push(candidate.aiboomToken, candidate.customToken);
    if ([candidate.customToken, candidate.aiboomToken].some((token) => token && candidate.customEndpoint.includes(token))) {
      throw new HttpError(400, 'Keep credentials out of the endpoint URL', 'BAD_ENDPOINT');
    }
    let verified = false;
    if (body.verify !== false) {
      if (candidate.provider === 'aiboom' && !candidate.aiboomToken) {
        throw new HttpError(400, 'Paste your aiboom.ai key first', 'NO_TOKEN');
      }
      if (candidate.provider === 'custom' && !candidate.customEndpoint) {
        throw new HttpError(400, 'Enter the custom provider endpoint first', 'NO_ENDPOINT');
      }
      try {
        await providerFor(candidate).catalog();
        verified = true;
      } catch (err) {
        const message = err instanceof ProviderError ? err.message : 'unexpected error';
        throw new HttpError(400, `Verification failed: ${message}`, err?.code || 'VERIFY_FAILED');
      }
    }
    await storage.saveConfig(patch, current);
    sendJson(res, 200, { config: await storage.getPublicConfig(), verified });
  }

  async function handleQuote(req, res) {
    const body = await readJsonBody(req);
    if (typeof body.modelId !== 'string' || !MODEL_ID_RE.test(body.modelId)) {
      throw new HttpError(400, 'Invalid modelId', 'BAD_REQUEST');
    }
    let seconds;
    if (body.seconds !== undefined && body.seconds !== null) {
      seconds = Number(body.seconds);
      if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 600) throw new HttpError(400, 'Invalid seconds', 'BAD_REQUEST');
    }
    const params = {
      modelId: body.modelId,
      seconds,
      aspect: optionalString(body.aspect, ASPECT_RE, 'aspect'),
      resolution: optionalString(body.resolution, RESOLUTION_RE, 'resolution'),
    };
    for (const k of Object.keys(params)) if (params[k] === undefined) delete params[k];
    const { provider } = currentProvider(req.studioConfig);
    sendJson(res, 200, await provider.quote(params));
  }

  async function handleStart(req, res) {
    const body = await readJsonBody(req);
    const quoteToken = typeof body.quoteToken === 'string' ? body.quoteToken.trim() : '';
    if (!quoteToken || quoteToken.length > 4096) {
      throw new HttpError(400, 'A server quote (quoteToken) is required before generating', 'QUOTE_REQUIRED');
    }
    if (body.prompt !== undefined && typeof body.prompt !== 'string') throw new HttpError(400, 'prompt must be a string', 'BAD_REQUEST');
    const prompt = (body.prompt || '').trim();
    if (prompt.length > MAX_PROMPT) throw new HttpError(400, `Prompt is too long (max ${MAX_PROMPT} characters)`, 'BAD_REQUEST');
    const imageUrls = httpsUrlList(body.imageUrls, 'imageUrls', 16);
    const audioUrls = httpsUrlList(body.audioUrls, 'audioUrls', 4);
    if (!prompt && imageUrls.length === 0) throw new HttpError(400, 'Enter a prompt or add a reference image', 'BAD_REQUEST');

    const { config, provider } = currentProvider(req.studioConfig);
    const job = await provider.start({ quoteToken, prompt, imageUrls, audioUrls });
    if (!job || typeof job.jobId !== 'string' || !JOB_ID_RE.test(job.jobId)) {
      throw new ProviderError('Provider did not return a valid jobId', { code: 'BAD_RESPONSE', status: 502 });
    }
    const meta = body.meta && typeof body.meta === 'object' ? body.meta : {};
    const entry = await storage.upsertHistory({
      jobId: job.jobId,
      provider: config.provider,
      modelId: typeof job.modelId === 'string' ? job.modelId : shortString(meta.modelId, 128),
      modelName: shortString(meta.modelName),
      kind: shortString(meta.kind, 16),
      aspect: shortString(meta.aspect, 16),
      seconds: Number.isFinite(meta.seconds) ? meta.seconds : undefined,
      resolution: shortString(meta.resolution, 16),
      prompt,
      status: normalizeStatus(job.status),
      creditsSpent: Number.isFinite(job.creditsSpent) ? job.creditsSpent : undefined,
      files: [],
      createdAt: new Date().toISOString(),
    });
    sendJson(res, 200, { job, entry });
  }

  async function downloadAll(entry, st) {
    const urls = collectMediaUrls(st);
    const files = [];
    const errors = [];
    for (let i = 0; i < urls.length; i += 1) {
      try {
        const saved = await storage.downloadMedia(urls[i], `${entry.jobId}-${i + 1}`);
        files.push({
          filename: saved.filename,
          url: `/renders/${saved.filename}`,
          bytes: saved.bytes,
          kind: kindFromExt(saved.filename),
        });
      } catch (err) {
        errors.push(err instanceof StorageError ? err.message : 'Media download failed');
      }
    }
    return {
      files,
      remoteUrls: urls.filter((raw) => {
        const u = tryParseUrl(raw);
        return u?.protocol === 'https:' && !u.username && !u.password && !isPrivateHostname(u.hostname);
      }),
      downloadError: errors.length ? errors[0] : undefined,
    };
  }

  async function handleJob(req, res, jobId) {
    const existing = await storage.getHistoryEntry(jobId);
    if (existing && existing.status === 'done' && Array.isArray(existing.files) && existing.files.length > 0) {
      return sendJson(res, 200, { job: { jobId, status: 'done' }, entry: existing, cached: true });
    }
    const { config, provider } = currentProvider(req.studioConfig);
    const st = await provider.status(jobId);
    if (!st || typeof st !== 'object') throw new ProviderError('Provider returned an invalid status', { code: 'BAD_RESPONSE' });
    const status = normalizeStatus(st.status);
    let entry = {
      ...(existing || { jobId, provider: config.provider, files: [], createdAt: st.createdAt || new Date().toISOString() }),
      jobId,
      status,
      modelId: typeof st.modelId === 'string' ? st.modelId : existing?.modelId,
      kind: typeof st.kind === 'string' ? st.kind : existing?.kind,
      credits: Number.isFinite(st.credits) ? st.credits : existing?.credits,
      refunded: st.refunded === true || Number(st.refunded) > 0 ? st.refunded : existing?.refunded,
      refundPending: st.refundPending === true ? true : undefined,
      stage: shortString(st.stage),
      error: shortString(st.error, 500),
      errorCode: st.errorCode !== undefined ? String(st.errorCode).slice(0, 64) : undefined,
      resolution: shortString(st.resolution, 16) || existing?.resolution,
    };
    if (Array.isArray(st.tracks)) {
      entry.tracks = st.tracks.slice(0, 8).map((t) => ({ title: shortString(t?.title, 120), modelName: shortString(t?.modelName) }));
    }
    if (status === 'done') {
      if (!inflight.has(jobId)) {
        inflight.set(
          jobId,
          downloadAll(entry, st).finally(() => inflight.delete(jobId)),
        );
      }
      Object.assign(entry, await inflight.get(jobId));
    }
    entry = await storage.upsertHistory(entry);
    sendJson(res, 200, { job: st, entry });
  }

  async function serveRender(req, res, rawName) {
    const name = decodeParam(rawName);
    if (name === null) throw new HttpError(400, 'Invalid render file name', 'INVALID_FILENAME');
    const filePath = storage.resolveRenderPath(name);
    const handle = await openServedFile(filePath, storage.realRendersDir);
    try {
      const stat = await handle.stat();
      const size = stat.size;
      const headers = {
        'Content-Type': MIME_BY_EXT[path.extname(name).toLowerCase()] || 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=3600',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Disposition': `inline; filename="${name}"`,
        'Last-Modified': stat.mtime.toUTCString(),
      };
      const range = req.headers.range ? parseRange(req.headers.range, size) : null;
      if (range === 'invalid') {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 });
        return res.end();
      }
      let status = 200;
      let start = 0;
      let end = size - 1;
      if (range) {
        status = 206;
        ({ start, end } = range);
        headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      }
      headers['Content-Length'] = size === 0 ? 0 : end - start + 1;
      res.writeHead(status, headers);
      if (req.method === 'HEAD' || size === 0) return res.end();
      await pipeline(handle.createReadStream({ start, end }), res);
    } finally {
      await handle.close();
    }
  }

  async function handleApi(req, res, pathname, url) {
    const method = req.method;
    if (pathname === '/api/health') {
      if (method !== 'GET') throw new HttpError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');
      return sendJson(res, 200, { ok: true, name: 'aiboom-studio', version });
    }
    requireSession(req);
    req.studioConfig = await storage.getConfig();
    res.studioCredentials = [req.studioConfig.aiboomToken, req.studioConfig.customToken];

    if (pathname === '/api/config') {
      if (method === 'GET') {
        return sendJson(res, 200, {
          config: await storage.getPublicConfig(),
          providers: listProviders(),
          signupUrl: SIGNUP_URL,
          version,
        });
      }
      if (method === 'POST') return handleConfigPost(req, res);
    }
    if (pathname === '/api/config/token' && method === 'DELETE') {
      const which = url.searchParams.get('provider') === 'custom' ? 'custom' : 'aiboom';
      await storage.clearToken(which);
      return sendJson(res, 200, { config: await storage.getPublicConfig() });
    }
    if (pathname === '/api/catalog' && method === 'GET') {
      const { config, provider } = currentProvider(req.studioConfig);
      const catalog = await provider.catalog();
      return sendJson(res, 200, { provider: config.provider, preview: Boolean(catalog.preview), models: catalog.models, note: catalog.note || '' });
    }
    if (pathname === '/api/quote' && method === 'POST') return handleQuote(req, res);
    if (pathname === '/api/start' && method === 'POST') return handleStart(req, res);
    if (pathname.startsWith('/api/jobs/') && method === 'GET') {
      return handleJob(req, res, requireJobId(pathname.slice('/api/jobs/'.length)));
    }
    if (pathname === '/api/history' && method === 'GET') {
      return sendJson(res, 200, { items: await storage.getHistory() });
    }
    if (pathname.startsWith('/api/history/') && method === 'DELETE') {
      const jobId = requireJobId(pathname.slice('/api/history/'.length));
      const removed = await storage.removeHistory(jobId);
      if (!removed) throw new HttpError(404, 'History entry not found', 'NOT_FOUND');
      return sendJson(res, 200, { removed: true, jobId });
    }
    throw new HttpError(404, 'Not found', 'NOT_FOUND');
  }

  async function handle(req, res) {
    applySecurityHeaders(res);
    if (req.headersDistinct.host?.length !== 1 || !isAllowedHost(req.headers.host)) throw new HttpError(403, 'Forbidden: invalid Host header', 'BAD_HOST');
    if (typeof req.url !== 'string' || !req.url.startsWith('/')) throw new HttpError(400, 'Bad request', 'BAD_REQUEST');
    const rawPath = decodeParam(req.url.split('?', 1)[0]);
    if (rawPath === null || rawPath.includes('\\') || rawPath.split('/').some((part) => part === '.' || part === '..')) {
      throw new HttpError(400, 'Invalid path', 'BAD_REQUEST');
    }
    const url = new URL(`http://127.0.0.1${req.url}`);
    const pathname = url.pathname;
    const method = req.method;

    const origin = req.headers.origin;
    if (origin !== undefined && origin !== new URL('http://' + req.headers.host).origin) {
      throw new HttpError(403, 'Forbidden origin', 'BAD_ORIGIN');
    }
    if (req.headers['sec-fetch-site'] === 'cross-site' && pathname.startsWith('/api/')) {
      throw new HttpError(403, 'Cross-site requests are not allowed', 'BAD_ORIGIN');
    }

    if (pathname.startsWith('/api/')) return handleApi(req, res, pathname, url);
    if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED');

    if (pathname === '/' || pathname === '/index.html') {
      const html = (await loadPublic('index.html')).toString('utf8').replaceAll(SESSION_PLACEHOLDER, sessionToken);
      const body = Buffer.from(html);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      return res.end(method === 'HEAD' ? undefined : body);
    }
    const asset = STATIC_ASSETS[pathname];
    if (asset) {
      const body = await loadPublic(asset.file);
      res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': body.length, 'Cache-Control': 'no-cache' });
      return res.end(method === 'HEAD' ? undefined : body);
    }
    if (pathname.startsWith('/renders/')) return serveRender(req, res, pathname.slice('/renders/'.length));
    throw new HttpError(404, 'Not found', 'NOT_FOUND');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => sendError(res, err, logger));
  });
  server.headersTimeout = 30_000;
  server.requestTimeout = 120_000;

  return {
    server,
    sessionToken,
    listen(port = 4310, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        const onError = (err) => reject(err);
        server.once('error', onError);
        server.listen(port, host, () => {
          server.off('error', onError);
          const addr = server.address();
          resolve({ host: addr.address, port: addr.port });
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
