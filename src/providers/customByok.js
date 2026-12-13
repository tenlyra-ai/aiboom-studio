import { ProviderAdapter, ProviderError, normalizeCatalog, checkProviderPayload, readProviderText } from './base.js';
import { allowedEndpoint, requestUrl, tryParseUrl } from '../netUtil.js';

/**
 * Open BYOK HTTP adapter. Point it at any server that speaks this small REST contract:
 *
 *   GET  {endpoint}/catalog          -> catalog (see base.js)
 *   POST {endpoint}/quote            body { modelId, seconds?, aspect?, resolution? } -> quote
 *   POST {endpoint}/start            body { quoteToken, prompt, imageUrls?, audioUrls? } -> job
 *   GET  {endpoint}/status/:jobId    -> status
 *
 * An optional bearer token is sent as `Authorization: Bearer <token>`.
 * Errors may be returned as `{ error: { message, code } }`, `{ error: "..." }` or `{ message }`.
 */
export class CustomByokProvider extends ProviderAdapter {
  /**
   * @param {{ endpoint?: string, token?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
   */
  constructor({ endpoint = '', token = '', fetchImpl = requestUrl, timeoutMs = 60_000 } = {}) {
    super({ id: 'custom', label: 'Custom BYOK' });
    this.base = null;
    if (endpoint) {
      const u = validateCustomEndpoint(endpoint);
      this.base = u.href.replace(/\/+$/, '');
    }
    this.token = typeof token === 'string' ? token.trim() : '';
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  isConfigured() {
    return Boolean(this.base);
  }

  async _request(method, pathname, body) {
    if (!this.base) {
      throw new ProviderError('No custom provider endpoint configured. Open API Key & Gateway to add one.', {
        code: 'NO_ENDPOINT',
        status: 400,
      });
    }
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let res;
    try {
      res = await this.fetchImpl(`${this.base}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        allowLoopback: true,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const reason = err?.name === 'TimeoutError' ? 'request timed out' : 'network error';
      throw new ProviderError(`Cannot reach custom provider: ${reason}`, { code: 'NETWORK_ERROR', status: 502 });
    }
    const text = await readProviderText(res);
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    checkProviderPayload(json, this.token);
    if (!res.ok) {
      const errObj = json && typeof json === 'object' ? json.error : null;
      const detail =
        (errObj && typeof errObj === 'object' ? errObj.message : typeof errObj === 'string' ? errObj : null) ||
        (json && typeof json.message === 'string' ? json.message : null) ||
        'request failed';
      const code = (errObj && typeof errObj === 'object' && errObj.code) || (res.status === 401 || res.status === 403 ? 'UNAUTHORIZED' : 'CUSTOM_PROVIDER_ERROR');
      const status = res.status === 401 || res.status === 403 ? 401 : res.status >= 400 && res.status < 500 ? 400 : 502;
      throw new ProviderError(`Custom provider error (HTTP ${res.status}): ${detail}`, { code, status });
    }
    if (json === null || typeof json !== 'object') {
      throw new ProviderError('Custom provider returned a non-JSON response', { code: 'BAD_RESPONSE', status: 502 });
    }
    return json;
  }

  async catalog() {
    return { ...normalizeCatalog(await this._request('GET', '/catalog')), preview: false };
  }

  async quote({ modelId, seconds, aspect, resolution } = {}) {
    const body = { modelId };
    if (seconds !== undefined) body.seconds = seconds;
    if (aspect !== undefined) body.aspect = aspect;
    if (resolution !== undefined) body.resolution = resolution;
    return this._request('POST', '/quote', body);
  }

  async start({ quoteToken, prompt, imageUrls, audioUrls } = {}) {
    if (typeof quoteToken !== 'string' || !quoteToken) {
      throw new ProviderError('A server quote is required before starting a generation', { code: 'QUOTE_REQUIRED', status: 400 });
    }
    const body = { quoteToken, prompt: typeof prompt === 'string' ? prompt : '' };
    if (Array.isArray(imageUrls) && imageUrls.length) body.imageUrls = imageUrls;
    if (Array.isArray(audioUrls) && audioUrls.length) body.audioUrls = audioUrls;
    return this._request('POST', '/start', body);
  }

  async status(jobId) {
    return this._request('GET', `/status/${encodeURIComponent(jobId)}`);
  }
}

export function validateCustomEndpoint(raw) {
  const u = tryParseUrl(typeof raw === 'string' ? raw.trim() : '');
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) {
    throw new ProviderError('Custom endpoint must be an http:// or https:// URL', { code: 'BAD_ENDPOINT', status: 400 });
  }
  if (u.username || u.password) {
    throw new ProviderError('Put credentials in the bearer token field, not in the URL', { code: 'BAD_ENDPOINT', status: 400 });
  }
  if (u.search || u.hash) {
    throw new ProviderError('Custom endpoint must not contain a query string or fragment', { code: 'BAD_ENDPOINT', status: 400 });
  }
  if (!allowedEndpoint(u)) {
    throw new ProviderError('Use public HTTPS or an explicit loopback provider URL', { code: 'BAD_ENDPOINT', status: 400 });
  }
  return u;
}
