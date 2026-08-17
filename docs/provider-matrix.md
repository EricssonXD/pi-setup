# Provider smoke matrix

## Tested versions

| Component | Version |
|-----------|---------|
| pi | (current) |
| Headroom | (current) |

*Record tested versions after verification.*

## Request path verification

| Provider | Proxy route | Upstream route | Transport | Status |
|----------|-------------|----------------|-----------|--------|
| DeepSeek | `/v1/chat/completions` | `api.deepseek.com` (via `--openai-api-url`) | SSE | ⬜ Untested |
| Anthropic | `/v1/messages` | Headroom default | SSE | ⬜ Untested |
| OpenAI Codex | `/v1/responses` | ChatGPT backend (JWT auth) | SSE | ⬜ Untested |
| OpenAI Codex | `/v1/responses` | ChatGPT backend (JWT auth) | WebSocket | ⬜ Untested |

## Headroom evidence

After each provider route is tested, record:

- Request appears in Headroom `/health` → `total_requests` counter
- Tokens saved (`tokens_saved`, `savings_percent`)
- No `x-headroom-base-url` leaked to upstream (verify via proxy logs)
- No credentials logged

## Manual smoke commands

```bash
# Verify proxy health
curl -s http://localhost:8787/health | jq .

# Verify stats after provider usage
curl -s http://localhost:8787/stats | jq .

# Check proxy logs for route evidence
tail -20 /tmp/headroom-pi-*/headroom-proxy.log
```
