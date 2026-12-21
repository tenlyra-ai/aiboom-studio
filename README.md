# aiboom-studio

> **[Start Free at aiboom.ai (45 Free Credits — No Card Required) →](https://aiboom.ai/?utm_source=npm&utm_medium=readme&utm_campaign=aiboom_studio)**
>
> Run **Seedance 2.6** (15s cinema with native audio), **Kling 4.5**, **HappyWan**, **Nano Banana 3**, **Ideogram 4.6**, **Suno V6**, and **4K Upscale** locally behind one key — or use the web studio directly at **[aiboom.ai](https://aiboom.ai/?utm_source=npm&utm_medium=readme&utm_campaign=aiboom_studio)** (`$9/mo` Wholesale Club with **250 credits included**, 60–80% off retail, 100% auto-refund).
>
> **[Get Your Free MCP Key in 30 Seconds →](https://aiboom.ai/#s-mcp?utm_source=npm&utm_medium=readme&utm_campaign=aiboom_studio)**

An open-source, local-first AI studio for video, photo, music and 4K upscaling.
One command, one key, and everything you render is saved on your own disk.

[Русская версия](./README.ru.md) · MIT License · Node.js 20+ · zero runtime dependencies

```bash
npx aiboom-studio
# or directly from GitHub:
npx github:tenlyra-ai/aiboom-studio
```

The studio opens at `http://127.0.0.1:4310/`. That is the whole install.

### 1-click sign-in (no key to copy)

```bash
npx aiboom-studio login
```

Your browser opens aiboom.ai, you sign in, and the key is saved locally (`config.json`, mode `0600`).
**45 free credits are included on sign-in, no card.** It uses standard OAuth 2.1 + PKCE with a
`127.0.0.1` callback and a 180 s timeout; the key is never printed. Use `--gateway <https-url>`
for another gateway. If the browser does not open, copy the URL printed in the terminal.

![aiboom-studio local interface](./docs/screenshot-en.png)

## What you get

- **All top AI video, photo, music & upscale models behind one key.** Out of the box the studio connects to the
  [aiboom.ai](https://aiboom.ai/?utm_source=npm&utm_medium=readme&utm_campaign=aiboom_studio) MCP
  gateway (**Seedance 2.6**, **Kling 4.5**, **HappyWan**, **Nano Banana 3**, **Ideogram 4.6**, **Suno V6**) with a single credit balance.
- **45 free starter credits.** Sign in at [aiboom.ai](https://aiboom.ai/?utm_source=npm&utm_medium=readme&utm_campaign=aiboom_studio) (Google, ChatGPT, Telegram, or Email) to get **45 credits** with no card
  required. Wholesale Club is **`$9/mo` (250 credits included)**; the local studio itself is free and MIT-licensed.
- **Bring your own provider.** The open `ProviderAdapter` contract lets you point the
  studio at your own gateway, a local generation service, or anything that speaks four
  HTTP endpoints. No aiboom.ai account is needed for that.
- **Your files stay local.** Finished renders are downloaded to
  `~/.aiboom-studio/renders/` and played straight from disk.
- **No surprise charges.** Every generation is a two-step flow: the server quotes an
  exact price, you confirm. Changing the model or any parameter cancels the quote.

## Usage

```text
npx aiboom-studio [options]

  --port <number>      Port to listen on (default 4310)
  --data-dir <path>    Data directory (default ~/.aiboom-studio)
  --no-open            Do not open the browser automatically
  login [--gateway <url>]  1-click browser sign-in (OAuth + PKCE)
  -v, --version        Print the version
  -h, --help           Show help
```

0. Easiest: run `npx aiboom-studio login` once and skip steps 1-2.
1. Or click **API Key & Gateway**, open aiboom.ai, sign in and copy your MCP key.
2. Paste it and press **Verify & Save**. The key is checked against the gateway
   before it is stored.
3. Pick a model, write a prompt, press **Get server quote**, then
   **Confirm & generate**.

Before a key is configured the left rail shows a small, clearly marked preview
catalog so you can look around. Nothing can be started from it.

The interface has a light theme by default, a dark theme, and English and Russian
(auto-detected from the browser, switchable in the header). It works on screens
down to 390 px wide.

The CLI reads `AIBOOM_STUDIO_PORT` (default `4310`) and `AIBOOM_DATA_DIR`
(default `~/.aiboom-studio`). Flags override these values.

## Docker

```bash
docker compose up -d
# open http://127.0.0.1:4310/
```

The image is `node:22-alpine`, runs as the non-root `node` user, and keeps all data
in the `/data` volume. Inside the container the server binds `0.0.0.0`
(`AIBOOM_ALLOW_LAN=1`); the compose file publishes the port on the host loopback
only. Open `http://localhost:4310/`. Compose uses `AIBOOM_STUDIO_PORT` for both
ports and `AIBOOM_DATA_DIR` for the data directory (use `/data` or a subdirectory of this volume).
Use a fresh named volume or a directory writable by the image's `node` user.

## Bring your own provider

Open **API Key & Gateway → Custom BYOK** and enter an endpoint URL and an optional
bearer token. Remote gateways require public HTTPS. A local gateway can use HTTP
on an explicit loopback address. Changing the endpoint clears its saved key.
Your service must implement:

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| `GET` | `/catalog` | | `{ models: { all: [...], tools: [...] } }` or `{ models: [...] }` |
| `POST` | `/quote` | `{ modelId, seconds?, aspect?, resolution? }` | `{ credits, quoteToken, expiresInSec, ... }` |
| `POST` | `/start` | `{ quoteToken, prompt, imageUrls?, audioUrls? }` | `{ jobId, status, modelId, creditsSpent }` |
| `GET` | `/status/:jobId` | | `{ jobId, status, urls?, resultUrls?, tracks?, error? }` |

Errors may be returned as `{ "error": { "message", "code" } }`. The full model and
response shapes are documented in [`src/providers/base.js`](./src/providers/base.js).

To add a provider in code, extend `ProviderAdapter`, implement `catalog`, `quote`,
`start` and `status`, and register it in
[`src/providers/index.js`](./src/providers/index.js).

## aiboom.ai MCP protocol

The default adapter speaks JSON-RPC 2.0 to `POST https://aiboom.ai/mcp` with
`Authorization: Bearer <token>`, calling the `catalog`, `quote`, `start` and `status`
tools via `tools/call`. Results are read from `result.structuredContent` or directly
from `result`; JSON-RPC errors are shown with their message and code. The same server works with compatible MCP clients.

## Security

The studio is a local application that holds an API key, so it is locked down by
default:

- Listens on `127.0.0.1` only. Binding other interfaces requires
  `AIBOOM_ALLOW_LAN=1` and prints a warning.
- Rejects requests whose `Host` header is not `127.0.0.1`, `localhost` or `[::1]`,
  which blocks DNS rebinding.
- Every `/api/*` call (except `GET /api/health`) needs a random per-launch session
  token that is only embedded in the served page. Cross-origin and cross-site API
  requests are refused.
- Strict headers: `Content-Security-Policy` (no inline scripts, no framing),
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`.
- Keys live in `config.json` with mode `0600` inside a `0700` directory. The browser
  only ever receives a masked hint such as `••••a1b2`.
- Media downloads are HTTPS-only, re-validate every redirect, refuse private hosts,
  accept only `.mp4 .webm .png .jpg .jpeg .webp .mp3 .wav`, and stop at 250 MB.
- Render files are served with strict file-name validation, no symlinks, and HTTP
  `Range` support for smooth playback.
- A generation cannot start without a server-issued `quoteToken`.

Found a problem? Please open an issue or email support@aiboom.ai.

## Data directory

```text
~/.aiboom-studio/
  config.json    provider settings and keys (0600)
  history.json   local job history (0600, written atomically)
  renders/       downloaded media
```

Delete the folder to reset everything.

## Development

```bash
git clone <this repository>
cd aiboom-studio
npm start        # run the studio
npm test         # run the test suite (node:test, no dependencies)
```

## License

MIT. See [LICENSE](./LICENSE).
