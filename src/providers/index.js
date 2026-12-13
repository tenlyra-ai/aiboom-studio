import { AiboomMcpProvider, DEFAULT_MCP_ENDPOINT } from './aiboomMcp.js';
import { CustomByokProvider } from './customByok.js';

export { ProviderAdapter, ProviderError, normalizeCatalog } from './base.js';
export { AiboomMcpProvider, DEFAULT_MCP_ENDPOINT, SIGNUP_URL, PREVIEW_CATALOG } from './aiboomMcp.js';
export { CustomByokProvider } from './customByok.js';

/**
 * Provider registry. To add a provider, implement ProviderAdapter (see base.js)
 * and register a factory here.
 */
export const PROVIDERS = Object.freeze({
  aiboom: {
    id: 'aiboom',
    label: 'aiboom.ai',
    create: (config, opts = {}) =>
      new AiboomMcpProvider({
        token: config.aiboomToken,
        endpoint: opts.mcpEndpoint || DEFAULT_MCP_ENDPOINT,
        fetchImpl: opts.fetchImpl,
      }),
  },
  custom: {
    id: 'custom',
    label: 'Custom BYOK',
    create: (config, opts = {}) =>
      new CustomByokProvider({
        endpoint: config.customEndpoint,
        token: config.customToken,
        fetchImpl: opts.fetchImpl,
      }),
  },
});

export function listProviders() {
  return Object.values(PROVIDERS).map(({ id, label }) => ({ id, label }));
}

/**
 * @param {{ provider: string, aiboomToken?: string, customEndpoint?: string, customToken?: string }} config
 * @param {{ mcpEndpoint?: string, fetchImpl?: typeof fetch }} [opts]
 */
export function createProvider(config, opts = {}) {
  const entry = Object.hasOwn(PROVIDERS, config?.provider) ? PROVIDERS[config.provider] : PROVIDERS.aiboom;
  return entry.create(config || {}, opts);
}
