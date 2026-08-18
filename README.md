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

## Azure Foundry model discovery

The optional `azure-foundry` provider reads deployments from a Microsoft Foundry OpenAI v1 endpoint and adds them to Pi's native `/model` selector. It is always available through `/login azure-foundry`.

Supported base URL forms:

```text
https://<resource>.openai.azure.com/openai/v1
https://<resource>.services.ai.azure.com/openai/v1
```

Start Pi and let `/login` store both the base URL and API key:

```text
/login azure-foundry
/model
```

Alternatively, provide both values through the environment:

```bash
export AZURE_FOUNDRY_BASE_URL="https://<resource>.services.ai.azure.com/openai/v1"
export AZURE_FOUNDRY_API_KEY="<api-key>"
pi
```

Azure does not provide a supported deployment-list endpoint, so configure the deployment names you use in Pi’s global `~/.pi/agent/settings.json`:

```json
{
  "azureFoundry": {
    "models": ["gpt-4o-production", "o3-mini"]
  }
}
```

They appear under `[azure-foundry]` in `/model`. Exact matches from Pi's Azure/OpenAI catalog use Azure's Responses API; aliases and unknown deployment names use Chat Completions. Run `/azure-foundry` to add or remove deployments and configure image input, reasoning, context window, and maximum output interactively; it updates Pi's native settings and model overrides, then reloads Pi.

### Model metadata

Deployment names that exactly match a model in Pi's built-in Azure/OpenAI catalogs automatically reuse its name, reasoning, image input, pricing, context window, maximum output, and thinking-level metadata. Aliases and unknown deployment names fall back to text input with OpenAI-compatible reasoning enabled, zero cost metadata, a 128K context window, and 16K maximum output. `/azure-foundry` writes the common overrides below; edit `~/.pi/agent/models.json` directly only for advanced fields such as pricing, thinking levels, or compatibility:

```json
{
  "providers": {
    "azure-foundry": {
      "modelOverrides": {
        "<deployment-name>": {
          "reasoning": true,
          "input": ["text", "image"],
          "contextWindow": 200000,
          "maxTokens": 32000
        }
      }
    }
  }
}
```

Only text-generation transports are configured. Deployments for embeddings, images, or audio may appear in `/model` but will fail when selected.

### Diagnostics

| Symptom | Likely cause |
|---------|--------------|
| Azure provider does not appear | Restart Pi after installation and verify `azure-foundry.ts` is listed under Extensions |
| Invalid Azure Foundry base URL | Use HTTPS, an Azure Foundry host above, and exactly the `/openai/v1` path |
| Azure provider has no models | Add deployment names with `/azure-foundry` or `azureFoundry.models` in settings.json |
| Selected deployment returns unsupported-model errors | The deployment name is an unrecognized alias using Chat Completions; set its `api` to `azure-openai-responses` in `modelOverrides` when it requires Responses |

Pi stores values entered through `/login` in `~/.pi/agent/auth.json`. The extension never logs the API key and rejects redirects and non-Azure endpoint hosts before sending credentials.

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
