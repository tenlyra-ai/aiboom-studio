import { ProviderAdapter, ProviderError, normalizeCatalog, checkProviderPayload, readProviderText } from './base.js';
import { allowedEndpoint, requestUrl, tryParseUrl } from '../netUtil.js';

export const DEFAULT_MCP_ENDPOINT = 'https://aiboom.ai/mcp';
export const SIGNUP_URL = 'https://aiboom.ai/?utm_source=github&utm_campaign=aiboom_studio';

/**
 * Read-only preview catalog. It is shown only before a key is configured so the
 * UI is not empty on first launch. It is clearly flagged `preview: true`; real
 * prices always come from a server quote, and nothing can be started from it.
 */
export const PREVIEW_CATALOG = Object.freeze({
  note: 'Preview catalog. Connect an aiboom.ai key to load the live catalog of 56+ models and exact server prices.',
  models: {
    recommended: [],
    all: [
      {
        id: 'preview-video-fast',
        name: 'Vivix W1.2',
        kind: 'video',
        tier: 'standard',
        featured: true,
        available: true,
        creditsPer5s: 25,
        durations: [5, 10],
        aspects: ['9:16', '16:9', '1:1'],
        quality: 'hd',
        maxRefs: 1,
        resolutions: ['720p', '1080p'],
        defaultResolution: '720p',
        resolutionCredits: { '720p': 25, '1080p': 40 },
      },
      {
        id: 'preview-seedance25',
        name: 'Seedance 2.5',
        kind: 'video',
        tier: 'standard',
        featured: true,
        available: true,
        creditsPer5s: 40,
        durations: [5, 10],
        aspects: ['9:16', '16:9', '1:1'],
        quality: 'hd',
        maxRefs: 4,
        supportsAudio: true,
        maxAudioRefs: 1,
        resolutions: ['720p', '1080p'],
        defaultResolution: '720p',
        resolutionCredits: { '720p': 40, '1080p': 65 },
      },
      {
        id: 'preview-video-cinema',
        name: 'Kling 4.0',
        kind: 'video',
        tier: 'pro',
        featured: false,
        available: true,
        creditsPer5s: 55,
        durationRange: { min: 5, max: 10, step: 1 },
        aspects: ['16:9', '9:16', '1:1'],
        quality: 'pro',
        maxRefs: 2,
        resolutions: ['1080p'],
        defaultResolution: '1080p',
        resolutionCredits: { '1080p': 55 },
      },
      {
        id: 'preview-image-hero',
        name: 'Nano Banana 3',
        kind: 'image',
        tier: 'standard',
        featured: true,
        available: true,
        credits: 20,
        aspects: ['1:1', '4:5', '9:16', '16:9'],
        quality: '2k',
        maxRefs: 4,
      },
      {
        id: 'preview-image-pro',
        name: 'Nano Banana Pro',
        kind: 'image',
        tier: 'pro',
        featured: false,
        available: true,
        credits: 20,
        aspects: ['1:1', '3:4', '16:9'],
        quality: '2k',
        maxRefs: 8,
      },
      {
        id: 'preview-music',
        name: 'Suno V6',
        kind: 'audio',
        tier: 'standard',
        featured: true,
        available: true,
        credits: 20,
        tracksPerRun: 2,
        variants: 2,
        badge: 'vocals',
      },
    ],
    dubbing: [],
    tools: [
      {
        id: 'preview-image-upscale',
        name: 'Image Upscale 4K',
        kind: 'image',
        tier: 'tool',
        featured: false,
        available: true,
        credits: 10,
        aspects: [],
        quality: '4k',
        maxRefs: 1,
        needsImage: true,
      },
    ],
  },
});

/** Parses an MCP HTTP response body that may be plain JSON or an SSE stream. */
export function parseRpcPayload(text, contentType = '') {
  if (typeof text !== 'string' || text.trim() === '') return null;
  if (String(contentType).includes('text/event-stream')) {
    let last = null;
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      try {
        const parsed = JSON.parse(data);
        if (parsed && typeof parsed === 'object' && ('result' in parsed || 'error' in parsed)) last = parsed;
      } catch {
        // ignore keep-alive or partial lines
      }
    }
    return last;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isAuthCode(code) {
  return code === 401 || code === 403 || code === -32001 || code === 'UNAUTHORIZED' || code === 'unauthorized';
}

/**
 * Unwraps a JSON-RPC 2.0 response from aiboom.ai/mcp.
 * Handles `result.structuredContent`, a direct `result`, MCP text content, and `error`.
 */
export function unwrapRpcResponse(json, httpStatus = 200) {
  if (!json || typeof json !== 'object') {
    throw new ProviderError('Invalid response from aiboom.ai MCP gateway', { code: 'BAD_RESPONSE' });
  }
  if (json.error) {
    const err = json.error;
    const message = typeof err === 'string' ? err : err.message || 'Unknown aiboom.ai MCP error';
    const code = typeof err === 'object' && err.code !== undefined ? err.code : 'MCP_ERROR';
    const status = httpStatus === 401 || httpStatus === 403 || isAuthCode(code) ? 401 : httpStatus >= 400 && httpStatus < 500 ? 400 : 502;
    throw new ProviderError(message, { code, status, details: typeof err === 'object' ? err.data : undefined });
  }
  if (!('result' in json)) {
    if (httpStatus === 401 || httpStatus === 403) {
      throw new ProviderError('aiboom.ai rejected the token. Check your key in API Key & Gateway.', { code: 'UNAUTHORIZED', status: 401 });
    }
    throw new ProviderError('Invalid response from aiboom.ai MCP gateway', { code: 'BAD_RESPONSE' });
  }
  const result = json.result;
  if (result && typeof result === 'object') {
    const structured = result.structuredContent;
    const textItem = Array.isArray(result.content) ? result.content.find((c) => c && c.type === 'text') : null;
    if (result.isError) {
      let message = 'aiboom.ai tool call failed';
      let code = 'TOOL_ERROR';
      if (structured && typeof structured === 'object') {
        message = structured.error || structured.message || message;
        code = structured.errorCode || structured.code || code;
      } else if (textItem?.text) {
        message = textItem.text;
      }
      throw new ProviderError(String(message), { code, status: isAuthCode(code) ? 401 : 400 });
    }
    if (structured !== undefined && structured !== null) return structured;
    const keys = Object.keys(result).filter((k) => k !== '_meta');
    if (textItem && keys.every((k) => k === 'content' || k === 'isError')) {
      try {
        return JSON.parse(textItem.text);
      } catch {
        return { text: textItem.text };
      }
    }
  }
  return result;
}

export class AiboomMcpProvider extends ProviderAdapter {
  /**
   * @param {{ token?: string, endpoint?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
   */
  constructor({ token = '', endpoint = DEFAULT_MCP_ENDPOINT, fetchImpl = requestUrl, timeoutMs = 60_000 } = {}) {
    super({ id: 'aiboom', label: 'aiboom.ai/mcp' });
    const u = tryParseUrl(endpoint);
    if (!allowedEndpoint(u)) {
      throw new ProviderError('aiboom MCP endpoint must be an HTTPS URL', { code: 'BAD_ENDPOINT', status: 500 });
    }
    this.endpoint = u.href;
    this.token = typeof token === 'string' ? token.trim() : '';
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this._nextId = 1;
  }

  isConfigured() {
    return this.token.length > 0;
  }

  async callTool(name, args = {}) {
    if (!this.isConfigured()) {
      throw new ProviderError('No aiboom.ai key configured. Open API Key & Gateway to connect.', { code: 'NO_TOKEN', status: 401 });
    }
    const body = {
      jsonrpc: '2.0',
      id: this._nextId++,
      method: 'tools/call',
      params: { name, arguments: args },
    };
    let res;
    try {
      res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify(body),
        redirect: 'error',
        allowLoopback: true,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const reason = err?.name === 'TimeoutError' ? 'request timed out' : 'network error';
      throw new ProviderError(`Cannot reach aiboom.ai MCP gateway: ${reason}`, { code: 'NETWORK_ERROR', status: 502 });
    }
    const text = await readProviderText(res);
    const json = parseRpcPayload(text, res.headers.get('content-type') || '');
    if (!json) {
      if (res.status === 401 || res.status === 403) {
        throw new ProviderError('aiboom.ai rejected the token. Check your key in API Key & Gateway.', { code: 'UNAUTHORIZED', status: 401 });
      }
      throw new ProviderError(`aiboom.ai MCP gateway returned HTTP ${res.status}`, { code: 'BAD_RESPONSE', status: 502 });
    }
    checkProviderPayload(json, this.token);
    const result = unwrapRpcResponse(json, res.status);
    checkProviderPayload(result, this.token);
    return result;
  }

  async catalog() {
    if (!this.isConfigured()) {
      return { ...normalizeCatalog(PREVIEW_CATALOG), preview: true };
    }
    return { ...normalizeCatalog(await this.callTool('catalog', {})), preview: false };
  }

  async quote({ modelId, seconds, aspect, resolution } = {}) {
    const args = { modelId };
    if (seconds !== undefined) args.seconds = seconds;
    if (aspect !== undefined) args.aspect = aspect;
    if (resolution !== undefined) args.resolution = resolution;
    return this.callTool('quote', args);
  }

  async start({ quoteToken, prompt, imageUrls, audioUrls } = {}) {
    if (typeof quoteToken !== 'string' || !quoteToken) {
      throw new ProviderError('A server quote is required before starting a generation', { code: 'QUOTE_REQUIRED', status: 400 });
    }
    const args = { quoteToken, prompt: typeof prompt === 'string' ? prompt : '' };
    if (Array.isArray(imageUrls) && imageUrls.length) args.imageUrls = imageUrls;
    if (Array.isArray(audioUrls) && audioUrls.length) args.audioUrls = audioUrls;
    return this.callTool('start', args);
  }

  async status(jobId) {
    return this.callTool('status', { jobId });
  }
}
