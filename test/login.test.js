import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Storage } from '../src/storage.js';
import { parseCliArgs } from '../src/cli.js';
import {
  createPkce, normalizeGateway, sameOriginEndpoint, openAuthUrl, startCallbackServer, runLogin, LoginError,
} from '../src/login.js';

const ACCESS = 'oauth_access_token_abcdef1234567890';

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
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
}

function getWithHost(url, host) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: { Host: host } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
}

/** Mock aiboom.ai OAuth server + MCP catalog endpoint, strictly enforcing PKCE S256. */
async function mockGateway({ badToken = false, wrongVerifier = false, badIssuer = false, issSupported = false, tokenType = 'Bearer' } = {}) {
  const seen = { registered: null, tokenBody: null, catalogAuth: null, codes: new Map() };
  const server = http.createServer(async (req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const json = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.url === '/.well-known/oauth-authorization-server') {
      return json(200, {
        issuer: badIssuer ? 'https://evil.example' : origin,
        ...(issSupported ? { authorization_response_iss_parameter_supported: true } : {}),
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (req.url === '/oauth/register' && req.method === 'POST') {
      seen.registered = JSON.parse(await readBody(req));
      return json(201, { client_id: 'client-abc' });
    }
    if (req.url === '/oauth/token' && req.method === 'POST') {
      const p = new URLSearchParams(await readBody(req));
      seen.tokenBody = p;
      const rec = seen.codes.get(p.get('code'));
      const expected = crypto.createHash('sha256').update(p.get('code_verifier') || '').digest('base64url');
      if (!rec || rec.challenge !== expected || wrongVerifier) return json(400, { error: 'invalid_grant' });
      return json(200, { access_token: ACCESS, token_type: tokenType ?? undefined });
    }
    if (req.url === '/mcp' && req.method === 'POST') {
      seen.catalogAuth = req.headers.authorization;
      await readBody(req);
      if (badToken || req.headers.authorization !== `Bearer ${ACCESS}`) return json(401, { error: 'unauthorized' });
      return json(200, { jsonrpc: '2.0', id: 1, result: { structuredContent: { models: { all: [] } } } });
    }
    res.writeHead(404).end();
  });
  const port = await listen(server);
  return { server, seen, origin: `http://127.0.0.1:${port}` };
}

/** Plays the browser: follows the authorization URL like the user approving it. */
function fakeBrowser(seen, { tamperState = false, iss } = {}) {
  return (url) => {
    const u = new URL(url);
    const code = 'code-' + crypto.randomBytes(4).toString('hex');
    seen.codes.set(code, { challenge: u.searchParams.get('code_challenge') });
    seen.authParams = Object.fromEntries(u.searchParams);
    const cb = new URL(u.searchParams.get('redirect_uri'));
    cb.searchParams.set('code', code);
    cb.searchParams.set('state', tamperState ? 'evil' : u.searchParams.get('state'));
    if (iss !== undefined) cb.searchParams.set('iss', iss === true ? u.origin : iss);
    setTimeout(() => get(cb.href).catch(() => {}), 20);
    return true;
  };
}

async function tmpStorage() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aiboom-login-'));
  const storage = new Storage(dir);
  await storage.init();
  return { dir, storage };
}

describe('login unit', () => {
  test('PKCE S256 challenge matches the verifier', () => {
    const { verifier, challenge } = createPkce();
    assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
    assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'));
    assert.notEqual(createPkce().verifier, verifier);
  });

  test('gateway must be an https origin (or loopback for development)', () => {
    assert.equal(normalizeGateway('https://aiboom.ai'), 'https://aiboom.ai');
    assert.equal(normalizeGateway('http://127.0.0.1:9'), 'http://127.0.0.1:9');
    for (const bad of ['http://aiboom.ai', 'https://10.0.0.1', 'https://u:p@aiboom.ai', 'https://aiboom.ai/x', 'https://aiboom.ai/?a=1', 'ftp://aiboom.ai', '', 'nope']) {
      assert.throws(() => normalizeGateway(bad), LoginError, bad);
    }
  });

  test('OAuth endpoints must stay on the gateway origin', () => {
    assert.ok(sameOriginEndpoint('https://aiboom.ai/oauth/token', 'https://aiboom.ai', 't'));
    assert.throws(() => sameOriginEndpoint('https://evil.example/oauth/token', 'https://aiboom.ai', 't'), LoginError);
    assert.throws(() => sameOriginEndpoint('http://aiboom.ai/oauth/token', 'https://aiboom.ai', 't'), LoginError);
    assert.throws(() => sameOriginEndpoint(undefined, 'https://aiboom.ai', 't'), LoginError);
  });

  test('browser opener only accepts https URLs on the gateway host, without a shell', () => {
    const calls = [];
    const exec = (cmd, args) => { calls.push([cmd, args]); return { on() {}, unref() {} }; };
    assert.equal(openAuthUrl('https://aiboom.ai/oauth/authorize?x=1', 'https://aiboom.ai', 'darwin', exec), true);
    assert.deepEqual(calls[0], ['open', ['https://aiboom.ai/oauth/authorize?x=1']]);
    for (const bad of ['http://aiboom.ai/a', 'https://evil.example/a', 'file:///etc/passwd', 'javascript:alert(1)', 'https://aiboom.ai.evil.example/a', 'https://u@aiboom.ai/a']) {
      assert.equal(openAuthUrl(bad, 'https://aiboom.ai', 'linux', exec), false, bad);
    }
    assert.equal(calls.length, 1);
  });

  test('callback server rejects wrong state, wrong path and wrong Host, then accepts the real one', async () => {
    const cb = startCallbackServer({ state: 'good-state', timeoutMs: 5000 });
    const port = await cb.ready;
    assert.equal(await getWithHost(`http://127.0.0.1:${port}/callback?code=evil&state=good-state`, `evil.example:${port}`), 404);
    assert.equal(await getWithHost(`http://127.0.0.1:${port}/callback?code=evil&state=good-state`, `localhost:${port}`), 404);
    assert.equal(await get(`http://127.0.0.1:${port}/callback?code=x&state=bad`), 400);
    assert.equal(await get(`http://127.0.0.1:${port}/other?code=x&state=good-state`), 404);
    assert.equal(await get(`http://127.0.0.1:${port}/callback?code=abc&state=good-state`), 200);
    assert.equal(await cb.result, 'abc');
    await cb.close();
  });

  test('callback server times out', async () => {
    const cb = startCallbackServer({ state: 's', timeoutMs: 30 });
    await cb.ready;
    await assert.rejects(cb.result, /Timed out/);
    await cb.close();
  });

  test('CLI parses login and --gateway', () => {
    const o = parseCliArgs(['login', '--gateway', 'https://aiboom.ai']);
    assert.equal(o.command, 'login');
    assert.equal(o.gateway, 'https://aiboom.ai');
    assert.equal(parseCliArgs([]).command, 'start');
  });
});

describe('login end-to-end (mock OAuth server)', () => {
  test('full PKCE flow saves the token at 0600 and never prints it', async () => {
    const gw = await mockGateway();
    const { dir, storage } = await tmpStorage();
    let output = '';
    try {
      await runLogin({
        storage, gateway: gw.origin, openUrl: fakeBrowser(gw.seen), out: (s) => { output += s; }, timeoutMs: 5000,
      });
      assert.equal(gw.seen.registered.token_endpoint_auth_method, 'none');
      assert.match(gw.seen.registered.redirect_uris[0], /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
      assert.equal(gw.seen.authParams.code_challenge_method, 'S256');
      assert.equal(gw.seen.authParams.response_type, 'code');
      assert.equal(gw.seen.tokenBody.get('grant_type'), 'authorization_code');
      assert.equal(gw.seen.catalogAuth, `Bearer ${ACCESS}`);
      assert.equal(gw.seen.authParams.resource, `${gw.origin}/mcp`);
      assert.equal(gw.seen.tokenBody.get('resource'), `${gw.origin}/mcp`);
      const saved = await storage.getConfig();
      // Mock gateway is non-default: it must be persisted as the custom endpoint.
      assert.equal(saved.provider, 'custom');
      assert.equal(saved.customEndpoint, `${gw.origin}/mcp`);
      assert.equal(saved.customToken, ACCESS);
      const mode = (await fsp.stat(path.join(dir, 'config.json'))).mode & 0o777;
      assert.equal(mode, 0o600);
      assert.ok(!output.includes(ACCESS));
      assert.match(output, /45 free credits/);
      assert.match(output, /npx aiboom-studio/);
    } finally {
      await closeServer(gw.server);
    }
  });

  test('state mismatch never exchanges a code or saves a token', async () => {
    const gw = await mockGateway();
    const { storage } = await tmpStorage();
    try {
      await assert.rejects(
        runLogin({ storage, gateway: gw.origin, openUrl: fakeBrowser(gw.seen, { tamperState: true }), out() {}, timeoutMs: 400 }),
        /Timed out/,
      );
      assert.equal(gw.seen.tokenBody, null);
      assert.equal((await storage.getConfig()).customToken, '');
    } finally {
      await closeServer(gw.server);
    }
  });

  test('a token rejected by the catalog is not saved', async () => {
    const gw = await mockGateway({ badToken: true });
    const { storage } = await tmpStorage();
    let output = '';
    try {
      await assert.rejects(
        runLogin({ storage, gateway: gw.origin, openUrl: fakeBrowser(gw.seen), out: (s) => { output += s; }, timeoutMs: 5000 }),
        /nothing was saved/,
      );
      assert.equal((await storage.getConfig()).customToken, '');
      assert.ok(!output.includes(ACCESS));
    } finally {
      await closeServer(gw.server);
    }
  });

  test('token endpoint failure (bad PKCE verifier) saves nothing', async () => {
    const gw = await mockGateway({ wrongVerifier: true });
    const { storage } = await tmpStorage();
    try {
      await assert.rejects(
        runLogin({ storage, gateway: gw.origin, openUrl: fakeBrowser(gw.seen), out() {}, timeoutMs: 5000 }),
        /valid access token/,
      );
      assert.equal((await storage.getConfig()).customToken, '');
    } finally {
      await closeServer(gw.server);
    }
  });

  test('issuer mismatch in metadata is refused before anything is registered', async () => {
    const gw = await mockGateway({ badIssuer: true });
    const { storage } = await tmpStorage();
    try {
      await assert.rejects(runLogin({ storage, gateway: gw.origin, openUrl: fakeBrowser(gw.seen), out() {}, timeoutMs: 500 }), /issuer/);
      assert.equal(gw.seen.registered, null);
    } finally {
      await closeServer(gw.server);
    }
  });

  test('RFC 9207: callback iss must match when the server advertises support', async () => {
    for (const iss of ['https://evil.example', undefined]) {
      const gw = await mockGateway({ issSupported: true });
      const { storage } = await tmpStorage();
      try {
        await assert.rejects(
          runLogin({ storage, gateway: gw.origin, openUrl: fakeBrowser(gw.seen, { iss }), out() {}, timeoutMs: 3000 }),
          /unexpected issuer/,
        );
        assert.equal(gw.seen.tokenBody, null);
        assert.equal((await storage.getConfig()).customToken, '');
      } finally {
        await closeServer(gw.server);
      }
    }
    const gw = await mockGateway({ issSupported: true });
    const { storage } = await tmpStorage();
    try {
      await runLogin({ storage, gateway: gw.origin, openUrl: fakeBrowser(gw.seen, { iss: true }), out() {}, timeoutMs: 5000 });
      assert.equal((await storage.getConfig()).customToken, ACCESS);
    } finally {
      await closeServer(gw.server);
    }
  });

  test('non-bearer token_type is rejected and nothing is saved', async () => {
    for (const tokenType of ['mac', null]) {
      const gw = await mockGateway({ tokenType });
      const { storage } = await tmpStorage();
      try {
        await assert.rejects(
          runLogin({ storage, gateway: gw.origin, openUrl: fakeBrowser(gw.seen), out() {}, timeoutMs: 5000 }),
          /unsupported token type/,
        );
        assert.equal((await storage.getConfig()).customToken, '');
      } finally {
        await closeServer(gw.server);
      }
    }
  });

  test('prints the URL as a fallback when the browser cannot be opened', async () => {
    const gw = await mockGateway();
    const { storage } = await tmpStorage();
    let output = '';
    const open = fakeBrowser(gw.seen);
    try {
      await runLogin({
        storage, gateway: gw.origin, openUrl: (u) => { open(u); return false; }, out: (s) => { output += s; }, timeoutMs: 5000,
      });
      assert.match(output, /Could not open a browser/);
      assert.match(output, /\/oauth\/authorize\?/);
    } finally {
      await closeServer(gw.server);
    }
  });
});
