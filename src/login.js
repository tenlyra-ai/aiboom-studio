import crypto from 'node:crypto';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { requestUrl, tryParseUrl, allowedEndpoint, isLoopbackHostname } from './netUtil.js';
import { ProviderError, readProviderText } from './providers/base.js';
import { AiboomMcpProvider } from './providers/aiboomMcp.js';

export const DEFAULT_GATEWAY = 'https://aiboom.ai';
export const LOGIN_TIMEOUT_MS = 180_000;
const TOKEN_RE = /^[\x21-\x7E]{8,512}$/;

export class LoginError extends Error {}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** RFC 7636 S256 verifier + challenge. */
export function createPkce(randomBytes = crypto.randomBytes) {
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

/** Validates the gateway origin: https (or loopback http for local development), no credentials/path/query. */
export function normalizeGateway(raw) {
  const u = tryParseUrl(typeof raw === 'string' ? raw.trim() : '');
  if (!u || !allowedEndpoint(u) || (u.pathname !== '/' && u.pathname !== '')) {
    throw new LoginError('Invalid --gateway: expected an https:// origin such as https://aiboom.ai');
  }
  return u.origin;
}

/** An OAuth endpoint is accepted only on the same origin as the validated gateway. */
export function sameOriginEndpoint(raw, gatewayOrigin, label) {
  const u = tryParseUrl(typeof raw === 'string' ? raw : '');
  if (!u || u.origin !== gatewayOrigin || u.username || u.password || u.hash) {
    throw new LoginError(`Gateway returned an unexpected ${label}; refusing to continue.`);
  }
  return u.href;
}

/** Opens an authorization URL in the default browser. Only https on the gateway host (or loopback dev http). */
export function openAuthUrl(url, gatewayOrigin, platform = process.platform, exec = execFile) {
  const u = tryParseUrl(url);
  if (!u || u.origin !== gatewayOrigin || u.username || u.password) return false;
  const ok = u.protocol === 'https:' || (u.protocol === 'http:' && isLoopbackHostname(u.hostname));
  if (!ok) return false;
  let cmd;
  let args;
  if (platform === 'darwin') [cmd, args] = ['open', [u.href]];
  else if (platform === 'win32') [cmd, args] = ['rundll32', ['url.dll,FileProtocolHandler', u.href]];
  else [cmd, args] = ['xdg-open', [u.href]];
  try {
    const child = exec(cmd, args, { windowsHide: true }, () => {});
    child.on?.('error', () => {});
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}

async function jsonRequest(url, { method = 'GET', headers = {}, body, fetchImpl, timeoutMs = 20_000 }) {
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { Accept: 'application/json', ...headers },
      body,
      redirect: 'error',
      allowLoopback: true,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new LoginError('Cannot reach the aiboom.ai gateway. Check your connection and try again.');
  }
  let text;
  try {
    text = await readProviderText(res);
  } catch {
    throw new LoginError('The gateway sent an unreadable response.');
  }
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

export async function discoverOAuth(gateway, fetchImpl) {
  const { status, json } = await jsonRequest(`${gateway}/.well-known/oauth-authorization-server`, { fetchImpl });
  if (status !== 200 || !json || typeof json !== 'object') {
    throw new LoginError('The gateway does not expose OAuth sign-in. Paste a key in the studio instead.');
  }
  const methods = json.code_challenge_methods_supported;
  if (Array.isArray(methods) && !methods.includes('S256')) {
    throw new LoginError('The gateway does not support PKCE S256; refusing to sign in.');
  }
  // RFC 8414 S3.3: the issuer in the metadata must be identical to the origin it was fetched from.
  if (json.issuer !== gateway) {
    throw new LoginError('The gateway reported an unexpected OAuth issuer; refusing to sign in.');
  }
  return {
    issuer: json.issuer,
    issParamSupported: json.authorization_response_iss_parameter_supported === true,
    authorization: sameOriginEndpoint(json.authorization_endpoint, gateway, 'authorization endpoint'),
    token: sameOriginEndpoint(json.token_endpoint, gateway, 'token endpoint'),
    registration: sameOriginEndpoint(json.registration_endpoint, gateway, 'registration endpoint'),
  };
}

/**
 * Starts the ephemeral loopback callback listener. Resolves `result` with the
 * authorization code only when `state` matches; everything else is rejected.
 */
export function startCallbackServer({ state, expectedIss = null, timeoutMs = LOGIN_TIMEOUT_MS }) {
  let settle;
  let fail;
  const result = new Promise((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  result.catch(() => {});
  let done = false;
  const page = (title, body) =>
    `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;margin:12vh auto;max-width:420px;text-align:center"><h2>${title}</h2><p>${body}</p>`;

  const server = http.createServer((req, res) => {
    const send = (code, title, body) => {
      res.writeHead(code, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
        'X-Content-Type-Options': 'nosniff',
        Connection: 'close',
      });
      res.end(page(title, body));
    };
    let u;
    try {
      u = new URL(req.url, 'http://127.0.0.1');
    } catch {
      return send(400, 'Bad request', 'You can close this tab.');
    }
    const port = server.address()?.port;
    const hostOk = req.headers.host === `127.0.0.1:${port}`;
    if (req.method !== 'GET' || u.pathname !== '/callback' || !hostOk) {
      return send(404, 'Not found', 'You can close this tab.');
    }
    if (done) return send(409, 'Already handled', 'You can close this tab.');
    const got = u.searchParams.get('state') || '';
    const a = Buffer.from(got);
    const b = Buffer.from(state);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      // Do not abort the flow: a stray request must not be able to cancel a real sign-in.
      return send(400, 'Sign-in rejected', 'State mismatch. Return to the terminal and try again.');
    }
    done = true;
    // RFC 9207: when the server advertises `iss` support it must be present and exact (mix-up defence).
    if (expectedIss !== null && u.searchParams.get('iss') !== expectedIss) {
      send(400, 'Sign-in rejected', 'Issuer mismatch. Return to the terminal and try again.');
      fail(new LoginError('The sign-in response came from an unexpected issuer; refusing to continue.'));
      return;
    }
    const err = u.searchParams.get('error');
    const code = u.searchParams.get('code');
    if (err || !code) {
      send(400, 'Sign-in was not completed', 'Return to the terminal.');
      fail(new LoginError('Sign-in was cancelled or denied.'));
      return;
    }
    send(200, 'Signed in to aiboom-studio', 'You can close this tab and return to the terminal.');
    settle(code);
  });

  const timer = setTimeout(() => {
    done = true;
    fail(new LoginError(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for the browser sign-in.`));
  }, timeoutMs);
  timer.unref?.();

  const ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  const close = () => {
    clearTimeout(timer);
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  };
  return { ready, result, close };
}

/**
 * Full OAuth 2.1 Authorization Code + PKCE(S256) flow with Dynamic Client Registration.
 * The raw token is only ever written to storage; it is never printed.
 */
export async function runLogin({
  storage,
  gateway = DEFAULT_GATEWAY,
  mcpEndpoint,
  fetchImpl = requestUrl,
  openUrl = openAuthUrl,
  out = (s) => process.stdout.write(s),
  timeoutMs = LOGIN_TIMEOUT_MS,
}) {
  const origin = normalizeGateway(gateway);
  const mcp = mcpEndpoint || `${origin}/mcp`;
  const ep = await discoverOAuth(origin, fetchImpl);

  const state = b64url(crypto.randomBytes(24));
  const pkce = createPkce();
  const cb = startCallbackServer({ state, expectedIss: ep.issParamSupported ? ep.issuer : null, timeoutMs });
  try {
    const port = await cb.ready;
    const redirectUri = `http://127.0.0.1:${port}/callback`;

    const reg = await jsonRequest(ep.registration, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'aiboom-studio (local CLI)',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
      fetchImpl,
    });
    const clientId = reg.json?.client_id;
    if (![200, 201].includes(reg.status) || typeof clientId !== 'string' || !clientId || clientId.length > 512) {
      throw new LoginError('The gateway refused to register this CLI as an OAuth client.');
    }

    const authUrl = new URL(ep.authorization);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', pkce.challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('resource', mcp);

    const opened = openUrl(authUrl.href, origin);
    out(
      (opened ? '\n  Opening your browser to sign in to aiboom.ai...\n' : '\n  Could not open a browser automatically.\n') +
        `  If nothing opens, visit this URL:\n\n  ${authUrl.href}\n\n  Waiting for sign-in (up to ${Math.round(timeoutMs / 1000)}s)...\n`,
    );

    const code = await cb.result;

    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: pkce.verifier,
      resource: mcp,
    });
    const tok = await jsonRequest(ep.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      fetchImpl,
    });
    const accessToken = tok.json?.access_token;
    if (tok.status !== 200 || typeof accessToken !== 'string' || !TOKEN_RE.test(accessToken)) {
      throw new LoginError('The gateway did not return a valid access token.');
    }
    const type = tok.json?.token_type;
    if (typeof type !== 'string' || type.toLowerCase() !== 'bearer') {
      throw new LoginError('The gateway returned an unsupported token type.');
    }

    // Verify against the MCP catalog before saving anything.
    try {
      const provider = new AiboomMcpProvider({ token: accessToken, endpoint: mcp, fetchImpl });
      await provider.callTool('catalog', {});
    } catch (err) {
      if (err instanceof ProviderError && err.code !== 'NETWORK_ERROR') {
        throw new LoginError('The new token was rejected by the aiboom.ai catalog; nothing was saved.');
      }
      throw new LoginError('Could not verify the new token against the aiboom.ai catalog; nothing was saved.');
    }

    if (origin === DEFAULT_GATEWAY) {
      await storage.saveConfig({ provider: 'aiboom', aiboomToken: accessToken });
    } else {
      // A non-default gateway is only reachable through the custom provider, so Studio picks it up on restart.
      await storage.saveConfig({ provider: 'custom', customEndpoint: mcp, customToken: accessToken });
    }
    out(
      '\n  Signed in to aiboom.ai. Your key is saved locally (mode 0600).\n' +
        '  Run npx aiboom-studio to start creating (45 free credits included on sign-in).\n\n',
    );
    return true;
  } finally {
    await cb.close();
  }
}
