import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkedLookup, isPrivateHostname } from '../src/netUtil.js';
import { Storage, validateDownloadUrl } from '../src/storage.js';
import { AiboomMcpProvider, CustomByokProvider, PREVIEW_CATALOG, createProvider } from '../src/providers/index.js';
import { createStudioServer } from '../src/server.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const storedKey = 'review-fixture-1234';
const publicEndpoint = 'https://gateway.example';

async function folder(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-review-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function fixture(t, options = {}) {
  const storage = await new Storage(await folder(t)).init();
  const studio = createStudioServer({ storage, ...options });
  const { port } = await studio.listen(0, options.host || '127.0.0.1');
  t.after(() => studio.close());
  const base = 'http://127.0.0.1:' + port;
  const call = (route, body, headers = {}) => fetch(base + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-studio-session': studio.sessionToken, 'content-type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  });
  return { storage, base, call };
}

test('loopback identities and private or special addresses have explicit destination policies', () => {
  const blocked = ['0.0.0.0', '168.63.129.16', '169.254.169.254', '100.64.0.1', '198.18.0.1', '[fc00::1]',
    '[fdff::1]', '[fe80::1]', '[febf::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]',
    '[0:0:0:0:0:ffff:a9fe:a9fe]', '[64:ff9b::7f00:1]', '[2002:7f00:1::1]', 'service.local.'];
  for (const host of blocked) {
    const endpoint = 'https://' + host;
    assert.throws(() => validateDownloadUrl(endpoint), /private/);
    assert.throws(() => validateDownloadUrl(endpoint, { allowHttpLoopback: true }), /private/);
    for (const Provider of [AiboomMcpProvider, CustomByokProvider]) {
      assert.throws(() => new Provider({ endpoint }), { code: 'BAD_ENDPOINT' });
    }
  }
  assert.equal(isPrivateHostname('2606:4700:4700::1111'), false);
  assert.equal(isPrivateHostname('1.1.1.1'), false);
  for (const Provider of [AiboomMcpProvider, CustomByokProvider]) {
    assert.throws(() => new Provider({ endpoint: 'http://gateway.example' }), { code: 'BAD_ENDPOINT' });
    assert.throws(() => new Provider({ endpoint: 'https://user:pass@gateway.example' }), { code: 'BAD_ENDPOINT' });
    assert.throws(() => new Provider({ endpoint: 'https://gateway.example/?key=example' }), { code: 'BAD_ENDPOINT' });
    assert.ok(new Provider({ endpoint: 'http://localhost:8188' }));
    assert.ok(new Provider({ endpoint: 'http://[::1]:8188' }));
  }
});

test('the socket resolver returns only the validated answers from one lookup', async () => {
  const good = { address: '1.1.1.1', family: 4 };
  const local = { address: '127.0.0.1', family: 4 };
  function lookup(records, localOnly, all) {
    let calls = 0;
    const fn = checkedLookup(localOnly, (name, options, cb) => {
      assert.deepEqual(options, { all: true });
      assert.equal(++calls, 1);
      cb(null, records);
    });
    return new Promise((resolve, reject) => fn('fixture.example', { all }, (err, result, family) => {
      if (err) reject(err);
      else resolve(all ? result : { address: result, family });
    }));
  }
  assert.deepEqual(await lookup([good], false, true), [good]);
  assert.deepEqual(await lookup([good], false, false), good);
  assert.deepEqual(await lookup([local], true, true), [local]);
  for (const records of [[], [local], [good, local], [{ address: '[invalid]', family: 6 }]]) {
    await assert.rejects(lookup(records, false, true), /not allowed/);
  }
  await assert.rejects(lookup([good, local], true, false), /not allowed/);
});

test('both default provider transports and the media transport validate DNS when connecting', async (t) => {
  const resolver = t.mock.method(dns, 'lookup', (_host, _options, cb) =>
    cb(null, [{ family: 4, address: '10.0.0.1' }]));
  for (const Provider of [AiboomMcpProvider, CustomByokProvider]) {
    const provider = new Provider({ endpoint: publicEndpoint, token: storedKey });
    await assert.rejects(provider.catalog(), { code: 'NETWORK_ERROR' });
  }
  const storage = await new Storage(await folder(t)).init();
  await assert.rejects(storage.downloadMedia(publicEndpoint + '/a.png', 'a'), { code: 'DOWNLOAD_FAILED' });
  assert.equal(resolver.mock.callCount(), 3);
});

test('media rechecks redirect destinations, credentials and malformed locations', async (t) => {
  let location;
  let calls = 0;
  const storage = await new Storage(await folder(t), { fetchImpl: async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location } });
  } }).init();
  for (location of ['https://[::ffff:7f00:1]/file', 'https://user:pass@cdn.example/f', 'http://[']) {
    calls = 0;
    await assert.rejects(storage.downloadMedia('https://media.example/a', 'item'));
    assert.equal(calls, 1);
  }
  location = '/next';
  calls = 0;
  await assert.rejects(storage.downloadMedia('https://media.example/a', 'item'), /Too many redirects/);
  assert.equal(calls, 6);
});

test('credentialed providers refuse redirects before sending a second request', async (t) => {
  let requests = 0;
  const server = http.createServer((_req, res) => {
    requests++;
    res.writeHead(307, { location: '/next' }).end();
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => new Promise((done) => server.close(done)));
  for (const Provider of [AiboomMcpProvider, CustomByokProvider]) {
    const provider = new Provider({ endpoint: 'http://127.0.0.1:' + server.address().port, token: storedKey });
    await assert.rejects(provider.catalog(), { code: 'NETWORK_ERROR' });
  }
  assert.equal(requests, 2);
});

test('provider credentials in nested data, error fields and network exceptions stay server-side', async () => {
  for (const Provider of [AiboomMcpProvider, CustomByokProvider]) {
    for (const payload of [{ error: { message: 'Bearer ' + storedKey } }, { error: { code: storedKey } },
      { result: { structuredContent: { [storedKey]: true } } }, { result: { tracks: [{ title: storedKey }] } }]) {
      const provider = new Provider({ endpoint: publicEndpoint, token: storedKey, fetchImpl: async () => Response.json(payload) });
      await assert.rejects(provider.catalog(), (e) => e.code === 'UNSAFE_RESPONSE' && !e.message.includes(storedKey));
    }
    const failed = new Provider({ endpoint: publicEndpoint, token: storedKey, fetchImpl: () => { throw Error(storedKey); } });
    await assert.rejects(failed.catalog(), (e) => e.code === 'NETWORK_ERROR' && !e.message.includes(storedKey));
    const large = new Provider({ endpoint: publicEndpoint, token: storedKey, fetchImpl: () => new Response('a'.repeat(4 * 1024 * 1024 + 1)) });
    await assert.rejects(large.catalog(), { code: 'BAD_RESPONSE' });
  }
});

test('provider verification filters an unsaved key and unexpected exceptions never reach error logs', async (t) => {
  const logs = [];
  const { call } = await fixture(t, {
    fetchImpl: async () => Response.json({ error: { message: storedKey } }),
    logger: { error: (...args) => logs.push(args) },
    providerFactory: (config, opts) => {
      if (config.provider === 'custom') throw Error(storedKey);
      return createProvider(config, opts);
    },
  });
  const rejected = await call('/api/config', { aiboomToken: storedKey });
  assert.equal(rejected.status, 400);
  assert.ok(!(await rejected.text()).includes(storedKey));
  await call('/api/config', { provider: 'custom', verify: false });
  const failed = await call('/api/catalog');
  assert.equal(failed.status, 500);
  assert.ok(!(await failed.text()).includes(storedKey));
  assert.equal(logs.length, 1);
  assert.ok(!JSON.stringify(logs).includes(storedKey));
});

test('legacy history and CLI diagnostics cannot echo configured or accidentally supplied credentials', async (t) => {
  const { call, storage } = await fixture(t);
  await storage.saveConfig({ aiboomToken: storedKey });
  await storage.upsertHistory({ jobId: 'previous', status: 'done', error: storedKey, files: [{ filename: 'sample.png' }] });
  for (const route of ['/api/history', '/api/jobs/previous']) {
    const response = await call(route);
    assert.equal(response.status, 502);
    assert.ok(!(await response.text()).includes(storedKey));
  }
  const run = (args) => execFileSync(process.execPath, [path.join(root, 'bin/aiboom-studio.js'), ...args], { stdio: 'pipe' });
  for (const args of [['--port', storedKey], ['--' + storedKey]]) {
    assert.throws(() => run(args), (err) => err.status === 1 && !err.stderr.toString().includes(storedKey));
  }
});

test('saving a different endpoint drops the previous bearer before verification and on disk', async (t) => {
  const auth = [];
  const { call, storage } = await fixture(t, { fetchImpl: async (_url, opts) => {
    auth.push(opts.headers.Authorization);
    return Response.json({ models: [] });
  } });
  assert.equal((await call('/api/config', { provider: 'custom', customEndpoint: publicEndpoint, customToken: storedKey })).status, 200);
  const old = await storage.getConfig();
  await call('/api/config', { provider: 'custom', customEndpoint: publicEndpoint });
  const switched = await call('/api/config', { provider: 'custom', customEndpoint: 'https://second.example' });
  assert.equal(switched.status, 200);
  assert.deepEqual(auth, ['Bearer ' + storedKey, 'Bearer ' + storedKey, undefined]);
  assert.equal((await storage.getConfig()).customToken, '');
  await assert.rejects(storage.saveConfig({ customToken: storedKey }, old), { code: 'CONFIG_CHANGED' });
  const bad = { customEndpoint: publicEndpoint + '/' + storedKey, customToken: storedKey };
  assert.equal((await call('/api/config', bad)).status, 400);
  await storage.saveConfig(bad);
  assert.ok(!JSON.stringify(await storage.getPublicConfig()).includes(storedKey));
});

test('wildcard binding preserves the localhost session and requires the exact browser origin', async (t) => {
  const { base, call } = await fixture(t, { host: '0.0.0.0' });
  const port = new URL(base).port;
  const host = 'localhost:' + port;
  // Raw Host is required here: browser fetch implementations may set it themselves.
  const check = (host, origin) => new Promise((resolve, reject) => {
    const req = http.get(base + '/api/health', { headers: { host, ...(origin && { origin }) } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
  });
  assert.equal(await check(host, 'http://' + host), 200);
  assert.equal(await check('localhost:4310', 'http://localhost:4310'), 200);
  for (const origin of [base, 'null', 'http://localhost:4311', 'https://' + host]) {
    assert.equal(await check(host, origin), 403);
  }
  for (const bad of ['localhost:99999', 'studio.example', '0.0.0.0']) assert.equal(await check(bad), 403);
  assert.equal((await call('/api/config', undefined, { 'x-studio-session': '' })).status, 403);
  assert.equal((await call('/api/quote', {}, { 'content-type': 'application/jsonp' })).status, 415);
  assert.throws(() => createStudioServer({ storage: {}, sessionToken: '' }), /session/);
  const index = await fetch(base);
  assert.match(await index.text(), /<meta name="studio-session" content="[a-f0-9]{64}">/);
  assert.ok(!index.headers.get('content-security-policy').includes('unsafe-inline'));
});

test('reference URLs reject private literals before either provider starts work', async (t) => {
  const { call } = await fixture(t);
  for (const field of ['audioUrls', 'imageUrls']) {
    const res = await call('/api/start', { quoteToken: 'fixture', prompt: 'hello', [field]: ['https://[::ffff:7f00:1]/ref'] });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, 'BAD_URL');
  }
});

test('linked directories and local files cannot supply renders, configuration or static assets', async (t) => {
  const { call, storage } = await fixture(t);
  const outside = await folder(t);
  await fs.writeFile(path.join(outside, 'sample.png'), 'fixture');
  await fs.rename(storage.rendersDir, storage.rendersDir + '-saved');
  await fs.symlink(outside, storage.rendersDir, 'dir');
  assert.equal((await call('/renders/sample.png')).status, 404);
  await assert.rejects(storage.downloadMedia('https://cdn.example/a.png', 'a'), { code: 'ELOOP' });
  await fs.symlink(path.join(outside, 'sample.png'), storage.configPath);
  const mode = (await fs.stat(path.join(outside, 'sample.png'))).mode;
  await assert.rejects(storage.init());
  await assert.rejects(storage.getConfig(), { code: 'ELOOP' });
  assert.equal((await fs.stat(path.join(outside, 'sample.png'))).mode, mode);

  const app = await folder(t);
  await fs.cp(path.join(root, 'src'), path.join(app, 'src'), { recursive: true });
  await fs.copyFile(path.join(root, 'package.json'), path.join(app, 'package.json'));
  await fs.mkdir(path.join(app, 'public'));
  await fs.symlink(path.join(outside, 'sample.png'), path.join(app, 'public', 'app.js'));
  const { createStudioServer: isolatedServer } = await import(new URL('src/server.js', pathToFileURL(app + '/')));
  const isolated = isolatedServer({ storage });
  const { port } = await isolated.listen(0);
  t.after(() => isolated.close());
  assert.equal((await fetch('http://127.0.0.1:' + port + '/assets/app.js')).status, 404);
});

test('Suno preview quotes the two-track package at 20 credits', () => {
  const model = PREVIEW_CATALOG.models.all.find((m) => m.name === 'Suno V6');
  assert.equal(model.tracksPerRun, 2);
  assert.equal(model.credits, 20);
});

test('audio references and gallery links use model capabilities and validated filenames', async () => {
  const app = await fs.readFile(path.join(root, 'public/app.js'), 'utf8');
  const elements = new Map();
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.dataset = {}; }
    setAttribute(key, value) { this.attrs[key] = value; }
    addEventListener() {}
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
  }
  const document = { addEventListener() {}, querySelector: () => null, createElement: (tag) => new Element(tag),
    getElementById(id) { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); } };
  const context = vm.createContext({ document, navigator: { language: 'en' }, URL, Node: Element });
  vm.runInContext(app, context);
  for (const model of [{ id: 'seedance25' }, { id: 'seedance25_flash' }, { id: 'Seedance-2.5-pro' },
    { id: 'seedance_25' }, { supportsAudio: true }, { maxAudioRefs: 2 }, { acceptsAudio: true }, { id: 'seedance20' }]) {
    context.model = model;
    vm.runInContext('state.model = model; renderComposer()', context);
    assert.equal(elements.get('audioBox').hidden, model.id === 'seedance20');
  }
  const entry = { status: 'done', kind: 'image', prompt: '<angle brackets & quotes>', files: [
    { filename: 'sample.png', url: 'https://external.example/image' },
    { filename: '../other.png', url: 'https://external.example/other' },
  ] };
  const tile = context.renderTile(entry);
  const image = tile.children[0].children.find((e) => e.tag === 'img');
  const [caption, controls] = tile.children[1].children;
  assert.equal(image.attrs.src, '/renders/sample.png');
  assert.equal(caption.textContent, entry.prompt);
  assert.deepEqual(controls.children.filter((e) => e.tag === 'a').map((e) => e.attrs.href), ['/renders/sample.png']);
  assert.equal(context.isHttpsUrl('https://user:pass@cdn.example/f'), false);
});

test('npm packs exactly the allowlisted runtime even with stray files under public and src', async (t) => {
  const dir = await folder(t);
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const expected = ['package.json', ...pkg.files].sort();
  for (const file of expected) {
    await fs.mkdir(path.join(dir, path.dirname(file)), { recursive: true });
    await fs.copyFile(path.join(root, file), path.join(dir, file));
  }
  await fs.writeFile(path.join(dir, 'public', 'scratch.txt'), 'fixture');
  await fs.writeFile(path.join(dir, 'src', 'debug.log'), 'fixture');
  const args = ['pack', '--dry-run', '--json', '--ignore-scripts', '--offline', '--cache', path.join(dir, 'cache')];
  const npmCli = process.env.npm_execpath;
  const output = execFileSync(npmCli ? process.execPath : 'npm', npmCli ? [npmCli, ...args] : args, { cwd: dir });
  const [packed] = JSON.parse(output);
  assert.deepEqual(packed.files.map((file) => file.path).sort(), expected);
});

test('runtime allowlist, environment names and public copy match the shipping contract', async () => {
  const read = (name) => fs.readFile(path.join(root, name), 'utf8');
  const pkg = JSON.parse(await read('package.json'));
  const runtime = [];
  async function collect(dir) {
    for (const ent of await fs.readdir(path.join(root, dir), { withFileTypes: true })) {
      const name = dir + '/' + ent.name;
      if (ent.isDirectory()) await collect(name);
      else runtime.push(name);
    }
  }
  for (const dir of ['bin', 'src', 'public']) await collect(dir);
  const sources = runtime.filter((name) => /\.(js|css|html|svg)$/.test(name) && !path.basename(name).startsWith('.'));
  assert.deepEqual(pkg.files.slice().sort(), [...sources, 'LICENSE', 'README.md', 'README.ru.md'].sort());
  for (const name of ['src/cli.js', 'Dockerfile', 'docker-compose.yml', 'README.md', 'README.ru.md']) {
    const content = await read(name);
    for (const key of ['AIBOOM_STUDIO_PORT', 'AIBOOM_DATA_DIR', 'AIBOOM_ALLOW_LAN']) assert.ok(content.includes(key), name + ' ' + key);
  }
  for (const name of [...sources.filter((s) => s.startsWith('public/')), 'README.md', 'README.ru.md']) {
    assert.doesNotMatch(await read(name), /[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u20E3]|\b(?:Claude|Cursor(?!\s*:)|ComfyUI|Variant A)\b/iu);
  }
  assert.equal(createProvider({ provider: 'constructor' }).id, 'aiboom');
});
