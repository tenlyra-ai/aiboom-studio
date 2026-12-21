import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { Storage, maskSecret, validateDownloadUrl, sanitizeBaseName, StorageError } from '../src/storage.js';
import { createStudioServer, parseHostHeader, isAllowedHost, parseRange, SECURITY_HEADERS } from '../src/server.js';
import { AiboomMcpProvider, unwrapRpcResponse, parseRpcPayload, PREVIEW_CATALOG } from '../src/providers/aiboomMcp.js';
import { CustomByokProvider } from '../src/providers/customByok.js';
import { ProviderAdapter, ProviderError, normalizeCatalog } from '../src/providers/base.js';
import { createProvider, listProviders } from '../src/providers/index.js';
import { parseCliArgs, openBrowser } from '../src/cli.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = path.join(ROOT, 'bin', 'aiboom-studio.js');
const TOKEN = 'mcp_test_token_1234567890abcdef';
const MEDIA_BYTES = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
const silentLogger = { error() {}, log() {}, warn() {} };

// ------------------------------------------------------------------ helpers

async function tmpDir(prefix = 'aiboom-studio-test-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Raw HTTP request so tests can control the Host header. */
function request(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const h = { host: `127.0.0.1:${port}`, ...headers };
    if (payload !== undefined && !Object.keys(h).some((k) => k.toLowerCase() === 'content-type')) h['content-type'] = 'application/json';
    if (payload !== undefined) h['content-length'] = Buffer.byteLength(payload);
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: buf,
          text: () => buf.toString('utf8'),
          json: () => JSON.parse(buf.toString('utf8')),
        });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const MOCK_CATALOG = {
  models: {
    recommended: [{ id: 'vid-1', name: 'Mock Video', kind: 'video' }],
    all: [
      {
        id: 'vid-1',
        name: 'Mock Video',
        kind: 'video',
        tier: 'standard',
        featured: true,
        available: true,
        creditsPer5s: 25,
        durations: [5, 10],
        aspects: ['9:16', '16:9'],
        quality: 'hd',
        maxRefs: 1,
        resolutions: ['720p', '1080p'],
        defaultResolution: '720p',
        resolutionCredits: { '720p': 25, '1080p': 40 },
      },
      { id: 'img-1', name: 'Mock Image', kind: 'image', available: true, credits: 20, aspects: ['1:1'], maxRefs: 4 },
      { id: 'aud-1', name: 'Mock Music', kind: 'audio', available: true, credits: 15, tracksPerRun: 2 },
    ],
    dubbing: [],
    tools: [{ id: 'image_upscale', name: 'Upscale', kind: 'image', available: true, credits: 10, needsImage: true }],
    counts: { video: 1, image: 1, audio: 1, available: 4 },
  },
  note: 'mock',
};

/** Mock aiboom.ai/mcp JSON-RPC server that also serves media files. */
async function startMockMcp() {
  const state = { calls: [], statusCalls: 0, base: '' };
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/media/clip.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': MEDIA_BYTES.length });
      return res.end(MEDIA_BYTES);
    }
    if (req.method === 'GET' && req.url === '/media/page.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<html></html>');
    }
    if (req.method === 'GET' && req.url === '/media/big.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4' });
      return res.end(Buffer.alloc(10_000));
    }
    if (req.method === 'GET' && req.url === '/media/redirect-insecure') {
      res.writeHead(302, { location: 'http://example.com/clip.mp4' });
      return res.end();
    }
    if (req.method !== 'POST' || req.url !== '/mcp') {
      res.writeHead(404);
      return res.end();
    }
    const body = JSON.parse(await readBody(req));
    state.calls.push({ auth: req.headers.authorization, body });
    const reply = (obj, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...obj }));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return reply({ error: { code: -32001, message: 'Invalid or expired token' } }, 401);
    }
    if (body.jsonrpc !== '2.0' || body.method !== 'tools/call') {
      return reply({ error: { code: -32601, message: 'Method not found' } });
    }
    const { name, arguments: args } = body.params;
    switch (name) {
      case 'catalog':
        return reply({ result: { structuredContent: MOCK_CATALOG, content: [{ type: 'text', text: '...' }] } });
      case 'quote':
        if (args.modelId === 'broken') return reply({ error: { code: 4004, message: 'Unknown model broken' } });
        // Direct result (no structuredContent) to exercise both unwrap paths.
        return reply({
          result: {
            credits: args.resolution === '1080p' ? 40 : 25,
            kind: 'video',
            modelId: args.modelId,
            name: 'Mock Video',
            seconds: args.seconds ?? 5,
            aspect: args.aspect ?? '9:16',
            quality: 'hd',
            resolution: args.resolution,
            quoteId: 'q_1',
            quoteToken: 'qt_valid',
            expiresInSec: 300,
            confirmRequired: true,
          },
        });
      case 'start':
        if (args.quoteToken !== 'qt_valid') return reply({ error: { code: 'QUOTE_EXPIRED', message: 'Quote expired or invalid' } });
        return reply({ result: { structuredContent: { jobId: 'job_abc123', status: 'queued', modelId: 'vid-1', creditsSpent: 25 } } });
      case 'status': {
        state.statusCalls += 1;
        if (state.statusCalls === 1) {
          return reply({ result: { structuredContent: { jobId: args.jobId, kind: 'video', modelId: 'vid-1', status: 'processing', credits: 25, refunded: false, stage: 'rendering', createdAt: '2026-01-01T00:00:00Z' } } });
        }
        return reply({
          result: {
            structuredContent: {
              jobId: args.jobId,
              kind: 'video',
              modelId: 'vid-1',
              status: 'done',
              credits: 25,
              refunded: false,
              urls: [`${state.base}/media/clip.mp4`],
              resolution: '720p',
              createdAt: '2026-01-01T00:00:00Z',
            },
          },
        });
      }
      default:
        return reply({ result: { isError: true, content: [{ type: 'text', text: `Unknown tool ${name}` }] } });
    }
  });
  const port = await listen(server);
  state.base = `http://127.0.0.1:${port}`;
  return { server, state, port, endpoint: `${state.base}/mcp` };
}

/** Mock custom BYOK REST provider. */
async function startMockByok({ token = 'byok_secret_token' } = {}) {
  const state = { requests: [] };
  const server = http.createServer(async (req, res) => {
    const body = req.method === 'POST' ? JSON.parse((await readBody(req)) || '{}') : undefined;
    state.requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    const send = (status, obj) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (token && req.headers.authorization !== `Bearer ${token}`) return send(401, { error: { message: 'bad bearer', code: 'AUTH' } });
    if (req.method === 'GET' && req.url === '/catalog') {
      return send(200, { models: [{ id: 'local-sdxl', name: 'Local SDXL', kind: 'image', credits: 0, aspects: ['1:1'], available: true }] });
    }
    if (req.method === 'POST' && req.url === '/quote') {
      if (body.modelId === 'nope') return send(422, { error: 'Unknown model nope' });
      return send(200, { credits: 0, kind: 'image', modelId: body.modelId, quoteToken: 'local_qt', expiresInSec: 60, confirmRequired: true });
    }
    if (req.method === 'POST' && req.url === '/start') return send(200, { jobId: 'local_1', status: 'queued', modelId: 'local-sdxl', creditsSpent: 0 });
    if (req.method === 'GET' && req.url.startsWith('/status/')) {
      return send(200, { jobId: decodeURIComponent(req.url.slice(8)), status: 'processing', kind: 'image', modelId: 'local-sdxl' });
    }
    if (req.method === 'GET' && req.url === '/boom') return send(500, { message: 'internal explosion' });
    return send(404, { message: 'not found' });
  });
  const port = await listen(server);
  return { server, state, endpoint: `http://127.0.0.1:${port}` };
}

async function startStudio({ mcpEndpoint, storageOptions = { allowHttpLoopback: true } } = {}) {
  const dir = await tmpDir();
  const storage = new Storage(path.join(dir, 'data'), storageOptions);
  await storage.init();
  const studio = createStudioServer({ storage, mcpEndpoint, logger: silentLogger });
  const { port } = await studio.listen(0, '127.0.0.1');
  const s = studio.sessionToken;
  const call = (method, p, body, extra = {}) =>
    request(port, { method, path: p, body, headers: { 'x-studio-session': s, ...extra } });
  return { dir, storage, studio, port, session: s, call };
}

// -------------------------------------------------------------------- tests

describe('storage', () => {
  test('creates data dir with 0700 and config with 0600 permissions', { skip: process.platform === 'win32' }, async () => {
    const dir = await tmpDir();
    const storage = new Storage(path.join(dir, 'studio'));
    await storage.init();
    assert.equal((await fsp.stat(storage.dir)).mode & 0o777, 0o700);
    assert.equal((await fsp.stat(storage.rendersDir)).mode & 0o777, 0o700);
    await storage.saveConfig({ aiboomToken: TOKEN });
    assert.equal((await fsp.stat(storage.configPath)).mode & 0o777, 0o600);
    await storage.upsertHistory({ jobId: 'j1', status: 'queued' });
    assert.equal((await fsp.stat(storage.historyPath)).mode & 0o777, 0o600);
  });

  test('getPublicConfig never leaks the raw token', async () => {
    const dir = await tmpDir();
    const storage = new Storage(dir);
    await storage.init();
    await storage.saveConfig({ aiboomToken: TOKEN, customToken: 'custom_secret_value_987654', customEndpoint: 'http://127.0.0.1:9000' });
    const pub = await storage.getPublicConfig();
    const serialized = JSON.stringify(pub);
    assert.ok(!serialized.includes(TOKEN));
    assert.ok(!serialized.includes('custom_secret_value_987654'));
    assert.equal(pub.hasAiboomToken, true);
    assert.equal(pub.aiboomTokenHint, `••••${TOKEN.slice(-4)}`);
    assert.equal(pub.hasCustomToken, true);
    assert.equal(maskSecret('short'), '••••');
    assert.equal(maskSecret(''), null);
  });

  test('clearToken removes only the requested token', async () => {
    const storage = await new Storage(await tmpDir()).init();
    await storage.saveConfig({ aiboomToken: TOKEN, customToken: 'custom_secret_value_987654' });
    await storage.clearToken('aiboom');
    let cfg = await storage.getConfig();
    assert.equal(cfg.aiboomToken, '');
    assert.equal(cfg.customToken, 'custom_secret_value_987654');
    await storage.clearToken('custom');
    cfg = await storage.getConfig();
    assert.equal(cfg.customToken, '');
  });

  test('history writes are atomic and serialized', async () => {
    const storage = await new Storage(await tmpDir()).init();
    await Promise.all(
      Array.from({ length: 25 }, (_, i) => storage.upsertHistory({ jobId: `job_${i}`, status: 'queued', createdAt: new Date(2026, 0, 1, 0, 0, i).toISOString() })),
    );
    const list = await storage.getHistory();
    assert.equal(list.length, 25);
    assert.equal(list[0].jobId, 'job_24');
    const leftovers = (await fsp.readdir(storage.dir)).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
    await storage.upsertHistory({ jobId: 'job_3', status: 'done' });
    assert.equal((await storage.getHistoryEntry('job_3')).status, 'done');
    assert.equal(await storage.removeHistory('job_3'), true);
    assert.equal(await storage.removeHistory('job_3'), false);
  });

  test('corrupt history file is backed up instead of crashing', async () => {
    const storage = await new Storage(await tmpDir()).init();
    await fsp.writeFile(storage.historyPath, '{not json', { mode: 0o600 });
    assert.deepEqual(await storage.getHistory(), []);
  });

  test('resolveRenderPath blocks path traversal and non-whitelisted extensions', async () => {
    const storage = await new Storage(await tmpDir()).init();
    const bad = ['../config.json', '..%2Fconfig.json', 'a/b.mp4', 'a\\b.mp4', '.hidden.mp4', 'x.exe', 'x.mp4.sh', '', 'x', '/etc/passwd', 'clip.MP4', 'c:..\\x.mp4', 'x.svg', 'x.html'];
    for (const name of bad) {
      assert.throws(() => storage.resolveRenderPath(name), StorageError, `should reject ${name}`);
    }
    const ok = storage.resolveRenderPath('job_1-1.mp4');
    assert.equal(path.dirname(ok), storage.rendersDir);
    for (const ext of ['mp4', 'webm', 'png', 'jpg', 'jpeg', 'webp', 'mp3', 'wav']) {
      assert.ok(storage.resolveRenderPath(`a.${ext}`));
    }
  });

  test('download URL validation is HTTPS-only and blocks private hosts', () => {
    assert.throws(() => validateDownloadUrl('http://cdn.example.com/a.mp4'), /HTTPS/);
    assert.throws(() => validateDownloadUrl('ftp://cdn.example.com/a.mp4'), /HTTPS/);
    assert.throws(() => validateDownloadUrl('file:///etc/passwd'), /HTTPS/);
    assert.throws(() => validateDownloadUrl('https://user:pw@cdn.example.com/a.mp4'), /credentials/);
    assert.throws(() => validateDownloadUrl('https://127.0.0.1/a.mp4'), /private/);
    assert.throws(() => validateDownloadUrl('https://192.168.1.4/a.mp4'), /private/);
    assert.throws(() => validateDownloadUrl('https://[::1]/a.mp4'), /private/);
    assert.throws(() => validateDownloadUrl('https://localhost/a.mp4'), /private/);
    assert.throws(() => validateDownloadUrl('not a url'), /Invalid/);
    assert.throws(() => validateDownloadUrl('http://127.0.0.1/a.mp4'), /HTTPS/);
    assert.equal(validateDownloadUrl('https://media.example.com/a.mp4').hostname, 'media.example.com');
    assert.equal(validateDownloadUrl('http://127.0.0.1:9/a.mp4', { allowHttpLoopback: true }).port, '9');
    assert.equal(sanitizeBaseName('../../evil:job'), 'r______evil_job');
  });

  test('downloadMedia enforces type, size and redirect rules', async () => {
    const mock = await startMockMcp();
    try {
      const storage = await new Storage(await tmpDir(), { allowHttpLoopback: true, maxDownloadBytes: 5000 }).init();
      const saved = await storage.downloadMedia(`${mock.state.base}/media/clip.mp4`, 'job:1');
      assert.equal(saved.filename, 'job_1.mp4');
      assert.deepEqual(await fsp.readFile(path.join(storage.rendersDir, saved.filename)), MEDIA_BYTES);
      if (process.platform !== 'win32') {
        assert.equal((await fsp.stat(path.join(storage.rendersDir, saved.filename))).mode & 0o777, 0o600);
      }
      await assert.rejects(storage.downloadMedia(`${mock.state.base}/media/page.html`, 'x'), /Unsupported media/);
      await assert.rejects(storage.downloadMedia(`${mock.state.base}/media/big.mp4`, 'big'), /maximum download size/);
      await assert.rejects(storage.downloadMedia(`${mock.state.base}/media/redirect-insecure`, 'r'), /HTTPS/);
      const files = await fsp.readdir(storage.rendersDir);
      assert.deepEqual(files.sort(), ['job_1.mp4']);
    } finally {
      await closeServer(mock.server);
    }
  });

  test('default storage refuses plain HTTP downloads', async () => {
    const storage = await new Storage(await tmpDir()).init();
    await assert.rejects(storage.downloadMedia('http://127.0.0.1:1/clip.mp4', 'x'), /HTTPS/);
  });
});

describe('server security', () => {
  let ctx;
  before(async () => {
    ctx = await startStudio({ mcpEndpoint: 'http://127.0.0.1:9/mcp' });
  });
  after(async () => {
    await ctx.studio.close();
  });

  test('host header parsing', () => {
    assert.equal(parseHostHeader('127.0.0.1:4310'), '127.0.0.1');
    assert.equal(parseHostHeader('LOCALHOST'), 'localhost');
    assert.equal(parseHostHeader('[::1]:4310'), '[::1]');
    assert.equal(parseHostHeader('evil.com:4310'), 'evil.com');
    assert.equal(parseHostHeader('a@b'), null);
    assert.equal(isAllowedHost('localhost:4310'), true);
    assert.equal(isAllowedHost('[::1]'), true);
    assert.equal(isAllowedHost('127.0.0.1.nip.io'), false);
    assert.equal(isAllowedHost('localhost.evil.com'), false);
    assert.equal(isAllowedHost(undefined), false);
  });

  test('rejects foreign Host headers (DNS rebinding)', async () => {
    for (const host of ['evil.com', 'attacker.example:4310', '127.0.0.1.nip.io', '192.168.0.10:4310']) {
      const res = await request(ctx.port, { path: '/', headers: { host } });
      assert.equal(res.status, 403, host);
      assert.equal(res.json().error.code, 'BAD_HOST');
    }
    for (const host of [`127.0.0.1:${ctx.port}`, `localhost:${ctx.port}`, `[::1]:${ctx.port}`]) {
      const res = await request(ctx.port, { path: '/api/health', headers: { host } });
      assert.equal(res.status, 200, host);
    }
  });

  test('index.html carries the per-launch session token', async () => {
    const res = await request(ctx.port, { path: '/' });
    assert.equal(res.status, 200);
    const html = res.text();
    assert.ok(html.includes(`content="${ctx.session}"`));
    assert.ok(!html.includes('__STUDIO_SESSION__'));
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.match(ctx.session, /^[0-9a-f]{64}$/);
  });

  test('requires X-Studio-Session on /api/* except health', async () => {
    const health = await request(ctx.port, { path: '/api/health' });
    assert.equal(health.status, 200);
    assert.equal(health.json().ok, true);
    for (const [method, p] of [
      ['GET', '/api/config'],
      ['GET', '/api/catalog'],
      ['GET', '/api/history'],
      ['POST', '/api/quote'],
      ['POST', '/api/start'],
      ['DELETE', '/api/config/token'],
    ]) {
      const none = await request(ctx.port, { method, path: p, body: method === 'POST' ? {} : undefined });
      assert.equal(none.status, 403, `${method} ${p}`);
      assert.equal(none.json().error.code, 'BAD_SESSION');
      const wrong = await request(ctx.port, { method, path: p, headers: { 'x-studio-session': 'f'.repeat(64) } });
      assert.equal(wrong.status, 403);
    }
    const ok = await ctx.call('GET', '/api/config');
    assert.equal(ok.status, 200);
  });

  test('rejects cross-origin and cross-site API calls', async () => {
    const res = await ctx.call('GET', '/api/config', undefined, { origin: 'https://evil.com' });
    assert.equal(res.status, 403);
    const res2 = await ctx.call('GET', '/api/config', undefined, { 'sec-fetch-site': 'cross-site' });
    assert.equal(res2.status, 403);
    const same = await ctx.call('GET', '/api/config', undefined, { origin: `http://127.0.0.1:${ctx.port}` });
    assert.equal(same.status, 200);
  });

  test('sends strict security headers on every response', async () => {
    for (const p of ['/', '/api/health', '/assets/app.js', '/assets/styles.css', '/nope']) {
      const res = await request(ctx.port, { path: p });
      assert.equal(res.headers['x-content-type-options'], 'nosniff', p);
      assert.equal(res.headers['x-frame-options'], 'DENY', p);
      assert.equal(res.headers['referrer-policy'], 'no-referrer', p);
      assert.equal(res.headers['content-security-policy'], SECURITY_HEADERS['Content-Security-Policy'], p);
      assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
      assert.match(res.headers['content-security-policy'], /script-src 'self'/);
    }
  });

  test('serves static assets with correct types', async () => {
    const js = await request(ctx.port, { path: '/assets/app.js' });
    assert.equal(js.status, 200);
    assert.match(js.headers['content-type'], /javascript/);
    const css = await request(ctx.port, { path: '/assets/styles.css' });
    assert.match(css.headers['content-type'], /text\/css/);
    const icon = await request(ctx.port, { path: '/favicon.svg' });
    assert.equal(icon.status, 200);
  });

  test('render route blocks traversal attempts', async () => {
    await fsp.writeFile(path.join(ctx.storage.dir, 'secret.mp4'), 'secret');
    for (const p of [
      '/renders/..%2Fconfig.json',
      '/renders/%2e%2e%2fconfig.json',
      '/renders/..%2Fsecret.mp4',
      '/renders/%2e%2e/secret.mp4',
      '/renders/..%5Csecret.mp4',
      '/renders/sub%2Fx.mp4',
      '/renders/x.exe',
      '/renders/%00.mp4',
      '/renders/%E0%A4%A.mp4',
    ]) {
      const res = await request(ctx.port, { path: p });
      assert.ok(res.status === 400 || res.status === 404, `${p} -> ${res.status}`);
      assert.ok(!res.text().includes('secret'));
    }
    const missing = await request(ctx.port, { path: '/renders/missing.mp4' });
    assert.equal(missing.status, 404);
  });

  test('render route refuses symlinks', { skip: process.platform === 'win32' }, async () => {
    await fsp.writeFile(path.join(ctx.storage.dir, 'outside.png'), 'outside');
    await fsp.symlink(path.join(ctx.storage.dir, 'outside.png'), path.join(ctx.storage.rendersDir, 'link.png'));
    const res = await request(ctx.port, { path: '/renders/link.png' });
    assert.equal(res.status, 404);
  });

  test('rejects malformed and oversized JSON bodies', async () => {
    const bad = await request(ctx.port, { method: 'POST', path: '/api/quote', headers: { 'x-studio-session': ctx.session }, body: '{oops' });
    assert.equal(bad.status, 400);
    const wrongType = await request(ctx.port, {
      method: 'POST',
      path: '/api/quote',
      headers: { 'x-studio-session': ctx.session, 'content-type': 'text/plain' },
      body: '{}',
    });
    assert.equal(wrongType.status, 415);
    const big = await ctx.call('POST', '/api/quote', { modelId: 'x', pad: 'a'.repeat(70 * 1024) });
    assert.equal(big.status, 413);
  });

  test('parseRange handles standard, suffix and invalid ranges', () => {
    assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
    assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 });
    assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
    assert.deepEqual(parseRange('bytes=50-500', 100), { start: 50, end: 99 });
    assert.equal(parseRange('bytes=100-', 100), 'invalid');
    assert.equal(parseRange('bytes=9-1', 100), 'invalid');
    assert.equal(parseRange('bytes=-', 100), 'invalid');
    assert.equal(parseRange('bytes=0-1,5-6', 100), null);
    assert.equal(parseRange('items=0-1', 100), null);
  });
});

describe('end-to-end with mock aiboom.ai MCP', () => {
  let mock;
  let ctx;
  before(async () => {
    mock = await startMockMcp();
    ctx = await startStudio({ mcpEndpoint: mock.endpoint });
  });
  after(async () => {
    await ctx.studio.close();
    await closeServer(mock.server);
  });

  test('preview catalog is served read-only before a key exists', async () => {
    const res = await ctx.call('GET', '/api/catalog');
    assert.equal(res.status, 200);
    const data = res.json();
    assert.equal(data.preview, true);
    assert.ok(data.models.all.length > 0);
    assert.equal(mock.state.calls.length, 0, 'no gateway call without a key');
    const quote = await ctx.call('POST', '/api/quote', { modelId: 'preview-video-fast' });
    assert.equal(quote.status, 401);
    assert.equal(quote.json().error.code, 'NO_TOKEN');
  });

  test('verify & save rejects a bad key and keeps nothing', async () => {
    const res = await ctx.call('POST', '/api/config', { provider: 'aiboom', aiboomToken: 'mcp_wrong_token_000000' });
    assert.equal(res.status, 400);
    assert.match(res.json().error.message, /Verification failed: Invalid or expired token/);
    const cfg = await ctx.storage.getConfig();
    assert.equal(cfg.aiboomToken, '');
  });

  test('verify & save stores the key and returns only a masked hint', async () => {
    const res = await ctx.call('POST', '/api/config', { provider: 'aiboom', aiboomToken: TOKEN });
    assert.equal(res.status, 200);
    const body = res.text();
    assert.ok(!body.includes(TOKEN));
    const data = JSON.parse(body);
    assert.equal(data.verified, true);
    assert.equal(data.config.hasAiboomToken, true);
    const get = await ctx.call('GET', '/api/config');
    assert.ok(!get.text().includes(TOKEN));
    assert.equal(get.json().signupUrl, 'https://aiboom.ai/?utm_source=github&utm_campaign=aiboom_studio');
  });

  test('catalog is loaded live via JSON-RPC tools/call with bearer auth', async () => {
    const res = await ctx.call('GET', '/api/catalog');
    assert.equal(res.status, 200);
    const data = res.json();
    assert.equal(data.preview, false);
    assert.equal(data.models.all.length, 3);
    assert.equal(data.models.tools[0].needsImage, true);
    assert.equal(data.models.counts.available, 4);
    const last = mock.state.calls.at(-1);
    assert.equal(last.auth, `Bearer ${TOKEN}`);
    assert.equal(last.body.jsonrpc, '2.0');
    assert.equal(last.body.method, 'tools/call');
    assert.equal(last.body.params.name, 'catalog');
    assert.deepEqual(last.body.params.arguments, {});
  });

  test('start strictly requires a quoteToken', async () => {
    const before = mock.state.calls.length;
    for (const body of [{ prompt: 'hello' }, { prompt: 'hello', quoteToken: '' }, { prompt: 'hello', quoteToken: 42 }]) {
      const res = await ctx.call('POST', '/api/start', body);
      assert.equal(res.status, 400);
      assert.equal(res.json().error.code, 'QUOTE_REQUIRED');
    }
    assert.equal(mock.state.calls.length, before, 'gateway never called without a quote');
  });

  test('validates quote and start inputs', async () => {
    assert.equal((await ctx.call('POST', '/api/quote', { modelId: '' })).status, 400);
    assert.equal((await ctx.call('POST', '/api/quote', { modelId: 'vid-1', seconds: -5 })).status, 400);
    assert.equal((await ctx.call('POST', '/api/quote', { modelId: 'vid-1', aspect: '<script>' })).status, 400);
    const insecure = await ctx.call('POST', '/api/start', { quoteToken: 'qt_valid', prompt: 'x', imageUrls: ['http://example.com/a.png'] });
    assert.equal(insecure.status, 400);
    assert.equal(insecure.json().error.code, 'BAD_URL');
    const empty = await ctx.call('POST', '/api/start', { quoteToken: 'qt_valid', prompt: '   ' });
    assert.equal(empty.status, 400);
  });

  test('surfaces JSON-RPC errors with message and code', async () => {
    const res = await ctx.call('POST', '/api/quote', { modelId: 'broken' });
    assert.equal(res.status, 502);
    assert.deepEqual(res.json().error, { message: 'Unknown model broken', code: 4004 });
    const expired = await ctx.call('POST', '/api/start', { quoteToken: 'qt_stale', prompt: 'hello' });
    assert.equal(expired.json().error.code, 'QUOTE_EXPIRED');
    assert.match(expired.json().error.message, /Quote expired/);
  });

  test('catalog -> quote -> start -> status -> download -> range streaming', async () => {
    const quote = await ctx.call('POST', '/api/quote', { modelId: 'vid-1', seconds: 5, aspect: '9:16', resolution: '720p' });
    assert.equal(quote.status, 200);
    const q = quote.json();
    assert.equal(q.credits, 25);
    assert.equal(q.quoteToken, 'qt_valid');
    assert.equal(q.confirmRequired, true);
    assert.deepEqual(mock.state.calls.at(-1).body.params.arguments, { modelId: 'vid-1', seconds: 5, aspect: '9:16', resolution: '720p' });

    const start = await ctx.call('POST', '/api/start', {
      quoteToken: q.quoteToken,
      prompt: 'Slow dolly-in on a perfume bottle',
      imageUrls: ['https://cdn.example.com/ref.png'],
      meta: { modelName: 'Mock Video', aspect: '9:16', seconds: 5, resolution: '720p' },
    });
    assert.equal(start.status, 200);
    const s = start.json();
    assert.equal(s.job.jobId, 'job_abc123');
    assert.equal(s.entry.status, 'queued');
    assert.equal(s.entry.creditsSpent, 25);
    assert.deepEqual(mock.state.calls.at(-1).body.params.arguments, {
      quoteToken: 'qt_valid',
      prompt: 'Slow dolly-in on a perfume bottle',
      imageUrls: ['https://cdn.example.com/ref.png'],
    });

    const first = await ctx.call('GET', '/api/jobs/job_abc123');
    assert.equal(first.status, 200);
    assert.equal(first.json().entry.status, 'processing');
    assert.equal(first.json().entry.stage, 'rendering');
    assert.deepEqual(first.json().entry.files, []);

    const done = await ctx.call('GET', '/api/jobs/job_abc123');
    const entry = done.json().entry;
    assert.equal(entry.status, 'done');
    assert.equal(entry.files.length, 1);
    const file = entry.files[0];
    assert.equal(file.filename, 'job_abc123-1.mp4');
    assert.equal(file.url, '/renders/job_abc123-1.mp4');
    assert.equal(file.kind, 'video');
    assert.equal(file.bytes, MEDIA_BYTES.length);
    assert.ok(fs.existsSync(path.join(ctx.storage.rendersDir, file.filename)));

    const statusCalls = mock.state.statusCalls;
    const cached = await ctx.call('GET', '/api/jobs/job_abc123');
    assert.equal(cached.json().cached, true);
    assert.equal(mock.state.statusCalls, statusCalls, 'finished jobs are served from local history');

    const full = await request(ctx.port, { path: file.url });
    assert.equal(full.status, 200);
    assert.equal(full.headers['content-type'], 'video/mp4');
    assert.equal(full.headers['accept-ranges'], 'bytes');
    assert.equal(full.headers['cross-origin-resource-policy'], 'same-origin');
    assert.deepEqual(full.body, MEDIA_BYTES);

    const partial = await request(ctx.port, { path: file.url, headers: { range: 'bytes=100-199' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers['content-range'], `bytes 100-199/${MEDIA_BYTES.length}`);
    assert.equal(partial.headers['content-length'], '100');
    assert.deepEqual(partial.body, MEDIA_BYTES.subarray(100, 200));

    const tail = await request(ctx.port, { path: file.url, headers: { range: 'bytes=-16' } });
    assert.equal(tail.status, 206);
    assert.deepEqual(tail.body, MEDIA_BYTES.subarray(MEDIA_BYTES.length - 16));

    const open = await request(ctx.port, { path: file.url, headers: { range: 'bytes=4000-' } });
    assert.equal(open.status, 206);
    assert.equal(open.body.length, MEDIA_BYTES.length - 4000);

    const bad = await request(ctx.port, { path: file.url, headers: { range: `bytes=${MEDIA_BYTES.length}-` } });
    assert.equal(bad.status, 416);
    assert.equal(bad.headers['content-range'], `bytes */${MEDIA_BYTES.length}`);

    const head = await request(ctx.port, { method: 'HEAD', path: file.url });
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-length'], String(MEDIA_BYTES.length));

    const history = await ctx.call('GET', '/api/history');
    const items = history.json().items;
    assert.equal(items.length, 1);
    assert.equal(items[0].prompt, 'Slow dolly-in on a perfume bottle');
    assert.equal(items[0].modelName, 'Mock Video');

    const del = await ctx.call('DELETE', '/api/history/job_abc123');
    assert.equal(del.status, 200);
    assert.ok(!fs.existsSync(path.join(ctx.storage.rendersDir, file.filename)));
    assert.equal((await request(ctx.port, { path: file.url })).status, 404);
    assert.equal((await ctx.call('DELETE', '/api/history/job_abc123')).status, 404);
    assert.equal((await ctx.call('GET', '/api/jobs/..%2F..%2Fetc')).status, 400);
  });

  test('disconnect removes the key and falls back to the preview catalog', async () => {
    const res = await ctx.call('DELETE', '/api/config/token');
    assert.equal(res.status, 200);
    assert.equal(res.json().config.hasAiboomToken, false);
    const cat = await ctx.call('GET', '/api/catalog');
    assert.equal(cat.json().preview, true);
  });
});

describe('aiboom MCP adapter', () => {
  test('unwraps structuredContent, direct results, text content and errors', () => {
    assert.deepEqual(unwrapRpcResponse({ jsonrpc: '2.0', id: 1, result: { structuredContent: { a: 1 } } }), { a: 1 });
    assert.deepEqual(unwrapRpcResponse({ jsonrpc: '2.0', id: 1, result: { credits: 5, quoteToken: 't' } }), { credits: 5, quoteToken: 't' });
    assert.deepEqual(unwrapRpcResponse({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"b":2}' }] } }), { b: 2 });
    assert.throws(
      () => unwrapRpcResponse({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Bad params' } }),
      (err) => err instanceof ProviderError && err.message === 'Bad params' && err.code === -32602,
    );
    assert.throws(
      () => unwrapRpcResponse({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'Not enough credits' }] } }),
      /Not enough credits/,
    );
    assert.throws(() => unwrapRpcResponse({ jsonrpc: '2.0', id: 1 }, 401), (err) => err.status === 401);
  });

  test('parses SSE-framed responses', () => {
    const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"ok":true}}}\n\n';
    assert.deepEqual(parseRpcPayload(sse, 'text/event-stream'), { jsonrpc: '2.0', id: 1, result: { structuredContent: { ok: true } } });
    assert.equal(parseRpcPayload('', 'application/json'), null);
  });

  test('requires HTTPS endpoints (loopback HTTP allowed for local development)', () => {
    assert.throws(() => new AiboomMcpProvider({ token: 'x', endpoint: 'http://aiboom.ai/mcp' }), /HTTPS/);
    assert.ok(new AiboomMcpProvider({ token: 'x', endpoint: 'https://aiboom.ai/mcp' }));
    assert.ok(new AiboomMcpProvider({ token: 'x', endpoint: 'http://127.0.0.1:9/mcp' }));
  });

  test('reports network failures cleanly', async () => {
    const p = new AiboomMcpProvider({ token: 'x'.repeat(20), endpoint: 'http://127.0.0.1:9/mcp', timeoutMs: 2000 });
    await assert.rejects(p.status('job_1'), (err) => err instanceof ProviderError && err.code === 'NETWORK_ERROR' && /Cannot reach/.test(err.message));
  });

  test('preview catalog is flagged and start never runs without a key', async () => {
    const p = new AiboomMcpProvider({});
    const cat = await p.catalog();
    assert.equal(cat.preview, true);
    assert.equal(cat.models.all.length, PREVIEW_CATALOG.models.all.length);
    await assert.rejects(p.start({ quoteToken: 'x', prompt: 'y' }), /No aiboom.ai key/);
    const keyed = new AiboomMcpProvider({ token: 'x'.repeat(20), endpoint: 'http://127.0.0.1:9/mcp' });
    await assert.rejects(keyed.start({ prompt: 'y' }), (err) => err.code === 'QUOTE_REQUIRED');
  });
});

describe('custom BYOK adapter', () => {
  let byok;
  before(async () => {
    byok = await startMockByok();
  });
  after(async () => {
    await closeServer(byok.server);
  });

  test('implements catalog, quote, start and status over REST', async () => {
    const p = new CustomByokProvider({ endpoint: `${byok.endpoint}/`, token: 'byok_secret_token' });
    const cat = await p.catalog();
    assert.equal(cat.preview, false);
    assert.equal(cat.models.all[0].id, 'local-sdxl');
    assert.equal(cat.models.counts.image, 1);
    const q = await p.quote({ modelId: 'local-sdxl', aspect: '1:1' });
    assert.equal(q.quoteToken, 'local_qt');
    const job = await p.start({ quoteToken: q.quoteToken, prompt: 'cat' });
    assert.equal(job.jobId, 'local_1');
    const st = await p.status('local 1/x');
    assert.equal(st.jobId, 'local 1/x');
    const reqs = byok.state.requests;
    assert.ok(reqs.every((r) => r.auth === 'Bearer byok_secret_token'));
    assert.equal(reqs.at(-1).url, '/status/local%201%2Fx');
    assert.deepEqual(reqs.find((r) => r.url === '/start').body, { quoteToken: 'local_qt', prompt: 'cat' });
  });

  test('returns clean error messages', async () => {
    const p = new CustomByokProvider({ endpoint: byok.endpoint, token: 'byok_secret_token' });
    await assert.rejects(p.quote({ modelId: 'nope' }), (err) => err.message === 'Custom provider error (HTTP 422): Unknown model nope' && err.status === 400);
    await assert.rejects(p._request('GET', '/boom'), (err) => /HTTP 500\): internal explosion/.test(err.message) && err.status === 502);
    const unauth = new CustomByokProvider({ endpoint: byok.endpoint, token: 'wrong_token_value' });
    await assert.rejects(unauth.catalog(), (err) => /HTTP 401\): bad bearer/.test(err.message) && err.status === 401);
    const down = new CustomByokProvider({ endpoint: 'http://127.0.0.1:9', timeoutMs: 2000 });
    await assert.rejects(down.catalog(), /Cannot reach custom provider/);
    const empty = new CustomByokProvider({});
    await assert.rejects(empty.catalog(), (err) => err.code === 'NO_ENDPOINT');
    await assert.rejects(p.start({ prompt: 'x' }), (err) => err.code === 'QUOTE_REQUIRED');
    assert.throws(() => new CustomByokProvider({ endpoint: 'ftp://x' }), /http/);
    assert.throws(() => new CustomByokProvider({ endpoint: 'http://u:p@host' }), /credentials/);
  });

  test('works end-to-end through the studio server', async () => {
    const ctx = await startStudio({ mcpEndpoint: 'http://127.0.0.1:9/mcp' });
    try {
      const bad = await ctx.call('POST', '/api/config', { provider: 'custom', customEndpoint: 'javascript:alert(1)' });
      assert.equal(bad.status, 400);
      const save = await ctx.call('POST', '/api/config', { provider: 'custom', customEndpoint: byok.endpoint, customToken: 'byok_secret_token' });
      assert.equal(save.status, 200);
      assert.ok(!save.text().includes('byok_secret_token'));
      assert.equal(save.json().config.provider, 'custom');
      const cat = await ctx.call('GET', '/api/catalog');
      assert.equal(cat.json().provider, 'custom');
      assert.equal(cat.json().models.all[0].id, 'local-sdxl');
      const q = await ctx.call('POST', '/api/quote', { modelId: 'local-sdxl' });
      assert.equal(q.json().quoteToken, 'local_qt');
      const start = await ctx.call('POST', '/api/start', { quoteToken: 'local_qt', prompt: 'a cat' });
      assert.equal(start.json().entry.provider, 'custom');
      const job = await ctx.call('GET', '/api/jobs/local_1');
      assert.equal(job.json().entry.status, 'processing');
      const err = await ctx.call('POST', '/api/quote', { modelId: 'nope' });
      assert.equal(err.status, 400);
      assert.match(err.json().error.message, /Unknown model nope/);
      const back = await ctx.call('POST', '/api/config', { provider: 'aiboom', verify: false });
      assert.equal(back.json().config.provider, 'aiboom');
    } finally {
      await ctx.studio.close();
    }
  });
});

describe('provider contract', () => {
  test('base adapter methods are explicitly unimplemented', async () => {
    const base = new ProviderAdapter({ id: 'x', label: 'X' });
    for (const m of ['catalog', 'quote', 'start', 'status']) {
      await assert.rejects(base[m](), (err) => err.code === 'NOT_IMPLEMENTED' && err.status === 501);
    }
    assert.deepEqual(base.describe(), { id: 'x', label: 'X', configured: false });
  });

  test('registry exposes aiboom and custom providers', () => {
    assert.deepEqual(listProviders().map((p) => p.id), ['aiboom', 'custom']);
    assert.ok(createProvider({ provider: 'aiboom' }) instanceof AiboomMcpProvider);
    assert.ok(createProvider({ provider: 'custom', customEndpoint: 'http://127.0.0.1:1' }) instanceof CustomByokProvider);
    assert.ok(createProvider({ provider: 'unknown' }) instanceof AiboomMcpProvider);
  });

  test('normalizeCatalog accepts several shapes', () => {
    assert.equal(normalizeCatalog([{ id: 'a', kind: 'video' }]).models.counts.video, 1);
    assert.equal(normalizeCatalog({ models: [{ id: 'a', kind: 'audio' }] }).models.counts.audio, 1);
    assert.deepEqual(normalizeCatalog(null).models.all, []);
    assert.equal(normalizeCatalog(MOCK_CATALOG).models.counts.available, 4);
  });
});

describe('ui', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const readmeEn = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const readmeRu = fs.readFileSync(path.join(ROOT, 'README.ru.md'), 'utf8');
  const emoji = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;

  test('contains no emojis in UI or READMEs', () => {
    for (const [name, text] of Object.entries({ html, css, js, readmeEn, readmeRu })) {
      assert.ok(!emoji.test(text), `${name} contains an emoji`);
    }
  });

  test('implements Variant A tokens, logo, toggles and the two-step quote', () => {
    for (const token of ['#FFFFFF', '#FAFAFB', '#0B0D12', '#E5E7EB', '#E11D48', '#0D0F14', '#151821', '#F3F4F6']) {
      assert.ok(css.includes(token), `missing ${token}`);
    }
    assert.match(html, /<rect[^>]+rx="7"/);
    assert.match(html, /<circle cx="21" cy="7" r="2.2" fill="#E11D48"/);
    for (const id of ['langToggle', 'themeToggle', 'openKey', 'btnQuote', 'btnStart', 'keyModal', 'search', 'catTabs', 'gallery', 'aspectChips', 'duration', 'resolution', 'imageUrls', 'audioUrl']) {
      assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
    }
    assert.ok(html.includes('https://aiboom.ai/?utm_source=github&amp;utm_campaign=aiboom_studio'));
    assert.ok(js.includes("navigator.language || '').toLowerCase().startsWith('ru')"));
    assert.ok(js.includes('localStorage'));
    assert.ok(!/\sstyle="/.test(html), 'no inline styles (strict CSP)');
    assert.ok(!/<script>/.test(html), 'no inline scripts (strict CSP)');
    assert.ok(!/innerHTML/.test(js), 'no innerHTML in app.js');
    assert.match(css, /min-height: 44px/);
    assert.match(css, /@media \(max-width: 960px\)/);
  });
});

describe('cli', () => {
  test('parses flags', () => {
    const o = parseCliArgs(['--port', '5000', '--data-dir', '/tmp/x', '--no-open'], {});
    assert.equal(o.port, 5000);
    assert.equal(o.dataDir, '/tmp/x');
    assert.equal(o.open, false);
    assert.equal(parseCliArgs(['--port=6000'], {}).port, 6000);
    assert.equal(parseCliArgs([], {}).port, 4310);
    assert.equal(parseCliArgs([], { AIBOOM_STUDIO_PORT: '7000' }).port, 7000);
    assert.throws(() => parseCliArgs(['--port', 'abc'], {}), /Invalid port/);
    assert.throws(() => parseCliArgs(['--port', '70000'], {}), /Invalid port/);
    assert.throws(() => parseCliArgs(['--bogus'], {}), /Unknown option/);
    assert.throws(() => parseCliArgs(['--data-dir'], {}), /Missing value/);
  });

  test('openBrowser refuses anything but a local studio URL', () => {
    assert.equal(openBrowser('http://evil.com/'), false);
    assert.equal(openBrowser('http://127.0.0.1:4310/; rm -rf ~'), false);
  });

  test('--help and --version work', async () => {
    const run = (args) =>
      new Promise((resolve) => execFile(process.execPath, [BIN, ...args], (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
    const help = await run(['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /Usage:/);
    assert.match(help.stdout, /--data-dir/);
    const version = await run(['--version']);
    assert.equal(version.stdout.trim(), '1.1.0');
    const bad = await run(['--wat']);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Unknown option/);
  });

  test('starts on 127.0.0.1 and serves health', async () => {
    const dataDir = await tmpDir();
    const child = spawn(process.execPath, [BIN, '--port', '0', '--no-open', '--data-dir', dataDir], {
      env: { ...process.env, AIBOOM_ALLOW_LAN: '' },
    });
    try {
      const url = await new Promise((resolve, reject) => {
        let out = '';
        const timer = setTimeout(() => reject(new Error(`timeout: ${out}`)), 10_000);
        child.stdout.on('data', (d) => {
          out += d;
          const m = /Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/.exec(out);
          if (m) {
            clearTimeout(timer);
            resolve(m[1]);
          }
        });
        child.on('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
      });
      const port = Number(new URL(url).port);
      const res = await request(port, { path: '/api/health' });
      assert.equal(res.status, 200);
      assert.equal(res.json().version, '1.1.0');
      if (process.platform !== 'win32') assert.equal((await fsp.stat(dataDir)).mode & 0o777, 0o700);
    } finally {
      child.kill('SIGTERM');
    }
  });
});
