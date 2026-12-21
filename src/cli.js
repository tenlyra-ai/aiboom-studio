import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Storage, defaultDataDir } from './storage.js';
import { createStudioServer } from './server.js';
import { DEFAULT_MCP_ENDPOINT } from './providers/aiboomMcp.js';
import { runLogin, LoginError, DEFAULT_GATEWAY } from './login.js';

export const DEFAULT_PORT = 4310;

export function readVersion() {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return pkg.version;
}

export const USAGE = `aiboom-studio - open-source local AI studio (MIT)

Usage:
  npx aiboom-studio [options]
  npx aiboom-studio login [--gateway <https-url>]   1-click browser sign-in (OAuth + PKCE)

Options:
  --port <number>      Port to listen on (default ${DEFAULT_PORT})
  --data-dir <path>    Data directory for config, history and renders
                       (default ~/.aiboom-studio)
  --gateway <url>      Gateway origin for login (default ${DEFAULT_GATEWAY})
  --no-open            Do not open the browser automatically
  -v, --version        Print the version and exit
  -h, --help           Show this help and exit

Environment:
  AIBOOM_STUDIO_PORT   Default port (overridden by --port)
  AIBOOM_DATA_DIR      Default data directory (overridden by --data-dir)
  AIBOOM_MCP_URL       Override the gateway endpoint (default ${DEFAULT_MCP_ENDPOINT})
  AIBOOM_ALLOW_LAN=1   Bind 0.0.0.0 instead of 127.0.0.1 (for Docker only)

By default the studio listens on 127.0.0.1. Your keys stay in the data directory
(mode 0600) and are never sent to the browser.
`;

export class CliError extends Error {}

function parsePort(value) {
  if (!/^\d{1,5}$/.test(String(value))) throw new CliError('Invalid port: expected an integer from 0 to 65535');
  const port = Number(value);
  if (port > 65535) throw new CliError('Invalid port: expected an integer from 0 to 65535');
  return port;
}

/**
 * Parses CLI arguments without dependencies.
 * @param {string[]} argv
 * @param {Record<string, string|undefined>} [env]
 */
export function parseCliArgs(argv, env = {}) {
  const opts = {
    port: env.AIBOOM_STUDIO_PORT ? parsePort(env.AIBOOM_STUDIO_PORT) : DEFAULT_PORT,
    dataDir: env.AIBOOM_DATA_DIR || defaultDataDir(),
    open: env.AIBOOM_NO_OPEN !== '1',
    help: false,
    version: false,
    command: 'start',
    gateway: DEFAULT_GATEWAY,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (i === 0 && arg === 'login') {
      opts.command = 'login';
      continue;
    }
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const takeValue = () => {
      if (inline !== undefined) return inline;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new CliError(`Missing value for ${flag}`);
      i += 1;
      return next;
    };
    switch (flag) {
      case '--port':
      case '-p':
        opts.port = parsePort(takeValue());
        break;
      case '--data-dir':
        opts.dataDir = takeValue();
        if (!opts.dataDir) throw new CliError('Missing value for --data-dir');
        break;
      case '--gateway':
        opts.gateway = takeValue();
        break;
      case '--no-open':
        opts.open = false;
        break;
      case '--open':
        opts.open = true;
        break;
      case '--version':
      case '-v':
        opts.version = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        throw new CliError('Unknown option. See --help.');
    }
  }
  return opts;
}

/** Opens a local URL in the default browser without going through a shell. */
export function openBrowser(url, platform = process.platform) {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/$/.test(url)) return false;
  let cmd;
  let args;
  if (platform === 'darwin') {
    cmd = 'open';
    args = [url];
  } else if (platform === 'win32') {
    cmd = 'rundll32';
    args = ['url.dll,FileProtocolHandler', url];
  } else {
    cmd = 'xdg-open';
    args = [url];
  }
  try {
    const child = execFile(cmd, args, { windowsHide: true }, () => {});
    child.on('error', () => {});
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try {
    opts = parseCliArgs(argv, env);
  } catch (err) {
    if (err instanceof CliError) {
      process.stderr.write(`aiboom-studio: ${err.message}\n\n${USAGE}`);
      return 1;
    }
    throw err;
  }
  const version = readVersion();
  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (opts.version) {
    process.stdout.write(`${version}\n`);
    return 0;
  }

  if (opts.command === 'login') {
    const loginStorage = new Storage(opts.dataDir);
    await loginStorage.init();
    try {
      await runLogin({ storage: loginStorage, gateway: opts.gateway, mcpEndpoint: opts.gateway === DEFAULT_GATEWAY ? env.AIBOOM_MCP_URL : undefined });
      return 0;
    } catch (err) {
      if (err instanceof LoginError) {
        process.stderr.write(`aiboom-studio: ${err.message}\n`);
        return 1;
      }
      throw err;
    }
  }

  const allowLan = env.AIBOOM_ALLOW_LAN === '1';
  const host = allowLan ? '0.0.0.0' : '127.0.0.1';
  if (allowLan) {
    process.stderr.write(
      'WARNING: AIBOOM_ALLOW_LAN=1 binds aiboom-studio to 0.0.0.0. Use this only inside Docker with the port\n' +
        '         published to 127.0.0.1 on the host. Host header and session checks remain enforced.\n',
    );
  }

  const storage = new Storage(opts.dataDir);
  await storage.init();
  const studio = createStudioServer({
    storage,
    mcpEndpoint: env.AIBOOM_MCP_URL || DEFAULT_MCP_ENDPOINT,
    version,
  });

  let addr;
  try {
    addr = await studio.listen(opts.port, host);
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      process.stderr.write(`aiboom-studio: port ${opts.port} is already in use. Try --port ${opts.port + 1}\n`);
      return 1;
    }
    throw err;
  }

  const url = `http://127.0.0.1:${addr.port}/`;
  process.stdout.write(
    `\n  aiboom-studio ${version}\n` +
      `  Local:     ${url}\n` +
      `  Data dir:  ${storage.dir}\n` +
      '\n' +
      '  Press Ctrl+C to stop.\n\n',
  );

  const cfg = await storage.getConfig();
  if (cfg.provider === 'aiboom' && !cfg.aiboomToken) {
    process.stdout.write('  Tip: run npx aiboom-studio login for 1-click sign-in (45 free credits, no card).\n\n');
  }

  if (opts.open && !allowLan) openBrowser(url);

  const shutdown = async () => {
    await studio.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return null;
}
