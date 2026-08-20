# headroom-pi

Transparent context compression for DeepSeek, Anthropic, and OpenAI Codex via Headroom's local loopback proxy.

No Headroom login required. No pi config files changed. Preserves native `/login`, `/model`, model cycling, OAuth, and credential storage.

## Prerequisites

- [Headroom CLI](https://github.com/headroomlabs-ai/headroom) installed: `pip install headroom-ai`
- Provider credentials configured through pi:
  - `pi login deepseek` / `pi login anthropic` / `pi login codex`
  - Or use existing env vars (`DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, etc.)

## Install

```bash
pi install git:github.com/EricssonXD/pi-setup
```

Pi will load the extension on next startup. Headroom starts automatically on `session_start`.

## Usage

Everything works as normal:
- `/model` — select any model from DeepSeek, Anthropic, or Codex
- `pi login` / `pi logout` — native credential flows
- `Ctrl+L` — model cycling
- All traffic routes through Headroom for context compression

### Verify

Check Headroom health:

```bash
curl http://localhost:8787/health
```

Check Headroom savings:

```bash
curl http://localhost:8787/stats
```

### Disable temporarily

```bash
HEADROOM_DISABLE=1 pi
```

Or permanently via package filter in settings (see rollback).

## Configuration

| Env var | Default | Description |
|---------|---------|-------------|
| `HEADROOM_PROXY_PORT` | `8787` | Loopback proxy port |
| `HEADROOM_PROXY_HOST` | `127.0.0.1` | Loopback proxy host |
| `HEADROOM_STARTUP_TIMEOUT_MS` | `15000` | Max ms to wait for proxy readiness |
| `HEADROOM_LOG_DIR` | `/tmp/headroom-pi-<user>` | Proxy log output directory |
| `HEADROOM_DISABLE` | — | Set to any value to disable the integration |
| `HEADROOM_ENABLED` | `true` | Set to `false` to disable |

## Azure Foundry

Azure Foundry is a separate Pi package:

```bash
pi install git:github.com/EricssonXD/pi-azure-foundry
```

See [pi-azure-foundry](https://github.com/EricssonXD/pi-azure-foundry) for setup and usage.

## Rollback

```bash
pi remove headroom-pi
```

No pi config files were modified — rollback is complete, no backup restoration needed.

## How it works

| Provider | Path at proxy | Upstream routing |
|----------|---------------|------------------|
| DeepSeek | `/v1/chat/completions` | `--openai-api-url https://api.deepseek.com` |
| Anthropic | `/v1/messages` | Default Headroom Anthropic route |
| OpenAI Codex | `/v1/responses` | ChatGPT OAuth JWT detection (separate from `--openai-api-url`) |

The extension registers only endpoint overrides via `pi.registerProvider()`. Pi's model catalogs, credential storage, OAuth, `/login`, `/model`, and model cycling remain unchanged.

## Provider smoke matrix

See [docs/provider-matrix.md](docs/provider-matrix.md) for the tested request/transport matrix.

## Security

- Proxy binds to `127.0.0.1` only — no network exposure
- Extension never reads, writes, logs, or transmits credentials
- `x-headroom-*` routing headers are stripped by Headroom before forwarding upstream
- Headroom telemetry is controlled by Headroom's own `HEADROOM_TELEMETRY` setting

## Diagnostics

| Symptom | Likely cause |
|---------|-------------|
| "headroom executable not found" | Install Headroom: `pip install headroom-ai` |
| "proxy not ready after Nms" | Check log at configured `HEADROOM_LOG_DIR` |
| Provider auth error after startup | Check pi's `/login` credentials for that provider |
| Providers unreachable after enabling Headroom | Another extension or models.json override conflicts — set `HEADROOM_DISABLE=1` |
