/**
 * ProviderAdapter: the open contract every generation backend implements.
 *
 * aiboom-studio talks to providers only through these four async methods, so
 * any gateway (aiboom.ai MCP, a local generation service, your own API) can be
 * plugged in without touching the UI or the server.
 *
 * catalog() -> {
 *   models: {
 *     recommended: Model[], all: Model[], dubbing: Model[], tools: Model[],
 *     counts: { video, image, audio, available }
 *   },
 *   note?: string
 * }
 *
 *   Model (common):  { id, name, kind: 'video'|'image'|'audio', tier?, featured?, available }
 *   Video:           { creditsPer5s, durations?: number[], durationRange?: { min, max, step },
 *                      aspects: string[], quality?, maxRefs?, resolutions?: string[],
 *                      defaultResolution?, resolutionCredits?: { [resolution]: number } }
 *   Image:           { credits, aspects, quality?, maxRefs? }
 *   Audio:           { credits, tracksPerRun?, variants?, badge? }
 *   Tool:            any of the above plus { needsImage: true }
 *
 * quote({ modelId, seconds?, aspect?, resolution? }) -> {
 *   credits, kind, modelId, name, seconds, aspect, quality, resolution?,
 *   quoteId, quoteToken, expiresInSec, confirmRequired: true
 * }
 *
 * start({ quoteToken, prompt, imageUrls?, audioUrls? }) -> { jobId, status, modelId, creditsSpent }
 *   A start call MUST be backed by a server-issued quoteToken. Adapters must never
 *   start paid work without one.
 *
 * status(jobId) -> {
 *   jobId, kind, modelId, status: 'queued'|'processing'|'done'|'failed',
 *   credits, refunded, refundPending?, urls?, resultUrls?,
 *   tracks?: [{ audioUrl, streamAudioUrl, imageUrl, title?, modelName }],
 *   resolution?, stage?, error?, errorCode?, createdAt
 * }
 *
 * Errors: throw ProviderError with a human-readable message, a stable `code`
 * and the HTTP `status` aiboom-studio should answer the browser with.
 */

export class ProviderError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string|number, status?: number, details?: unknown }} [opts]
   */
  constructor(message, { code = 'PROVIDER_ERROR', status = 502, details } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

// A provider can echo its Authorization header in any JSON value or field name.
export function containsCredential(payload, tokens) {
  const secrets = tokens.filter(Boolean);
  if (!secrets.length) return false;
  const pending = [payload];
  while (pending.length) {
    const item = pending.pop();
    if (item && typeof item === 'object') {
      for (const [key, value] of Object.entries(item)) pending.push(key, value);
    } else if (item != null && secrets.some((token) => String(item).includes(token))) {
      return true;
    }
  }
  return false;
}

export function checkProviderPayload(payload, token) {
  if (containsCredential(payload, [token])) {
    throw new ProviderError('Provider returned a credential in its response', { code: 'UNSAFE_RESPONSE' });
  }
}

export async function readProviderText(response) {
  if (!response.body) return '';
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 4 * 1024 * 1024) throw new ProviderError('Provider response is too large', { code: 'BAD_RESPONSE' });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class ProviderAdapter {
  /** @param {{ id: string, label: string }} meta */
  constructor({ id, label } = {}) {
    this.id = id || 'base';
    this.label = label || this.id;
  }

  /** Whether this adapter is ready to make paid calls. */
  isConfigured() {
    return false;
  }

  describe() {
    return { id: this.id, label: this.label, configured: this.isConfigured() };
  }

  async catalog() {
    throw notImplemented(this, 'catalog');
  }

  // eslint-disable-next-line no-unused-vars
  async quote(params) {
    throw notImplemented(this, 'quote');
  }

  // eslint-disable-next-line no-unused-vars
  async start(params) {
    throw notImplemented(this, 'start');
  }

  // eslint-disable-next-line no-unused-vars
  async status(jobId) {
    throw notImplemented(this, 'status');
  }
}

function notImplemented(adapter, method) {
  return new ProviderError(`Provider "${adapter.id}" does not implement ${method}()`, {
    code: 'NOT_IMPLEMENTED',
    status: 501,
  });
}

const KINDS = new Set(['video', 'image', 'audio']);

function asModelList(value) {
  return Array.isArray(value) ? value.filter((m) => m && typeof m === 'object' && typeof m.id === 'string') : [];
}

/**
 * Normalizes whatever a provider returned into the catalog shape described above.
 * Accepts `{ models: { all, ... } }`, `{ models: [...] }` or a bare array.
 */
export function normalizeCatalog(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const models = Array.isArray(src) ? { all: src } : Array.isArray(src.models) ? { all: src.models } : src.models || {};
  const all = asModelList(models.all);
  const tools = asModelList(models.tools);
  const dubbing = asModelList(models.dubbing);
  const recommended = asModelList(models.recommended);
  const counted = all.filter((m) => KINDS.has(m.kind));
  const computed = {
    video: counted.filter((m) => m.kind === 'video').length,
    image: counted.filter((m) => m.kind === 'image').length,
    audio: counted.filter((m) => m.kind === 'audio').length,
    available: [...all, ...tools].filter((m) => m.available !== false).length,
  };
  const counts = { ...computed };
  if (models.counts && typeof models.counts === 'object') {
    for (const key of Object.keys(computed)) {
      if (Number.isFinite(models.counts[key])) counts[key] = models.counts[key];
    }
  }
  return {
    models: { recommended, all, dubbing, tools, counts },
    note: typeof src.note === 'string' ? src.note : '',
  };
}
