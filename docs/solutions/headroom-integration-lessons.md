---
title: Headroom pi integration — lessons learned
tags: [headroom, pi, integration, docker, routing]
date: 2026-07-23
---

# Headroom pi integration — lessons learned

## What was built

A pi extension (`extensions/headroom.ts`) that starts a local Headroom proxy Docker container and registers endpoint-only provider overrides for DeepSeek, Anthropic, and OpenAI Codex through `pi.registerProvider()`. Pi's native model catalogs, credentials, OAuth, `/login`, and `/model` remain unmodified.

## Issues encountered and fixes

### 1. Conflict detection was too aggressive

**Symptom:** `Warning: Headroom: provider "deepseek" already has a non-loopback baseUrl (https://api.deepseek.com). Another extension may own it. Skipping Headroom routing.`

**Root cause:** The extension checked `ctx.modelRegistry.getProvider(pid).baseUrl` to detect whether another extension had already overridden the provider. But providers in `~/.pi/agent/models.json` always have a non-loopback `baseUrl` — that's normal user config, not an extension conflict. The check could not distinguish `models.json` config from another extension's `registerProvider()` call.

**Fix:** Removed the conflict detection entirely. If two extensions try to override the same provider, the user can set `HEADROOM_DISABLE=1`.

### 2. Headroom Docker wrapper binds to 127.0.0.1 (invisible to Docker port mapping)

**Symptom:** `Headroom proxy exited (code 127)` followed by `Headroom proxy not ready after 15000ms`. The `/health` endpoint returned connection reset from the host, but `docker exec curl http://127.0.0.1:8787/readyz` returned healthy.

**Root cause:** The `headroom` CLI at `/home/ai001/.local/bin/headroom` is a bash script wrapping Docker. Its `proxy` subcommand passes `--host 127.0.0.1` inside the container. The proxy binds to the container's loopback interface, which is invisible to Docker port mapping (`-p 8787:8787`). The host can establish a TCP connection to the mapped port, but the container's kernel resets it because nothing is listening on `0.0.0.0:8787` inside the container.

**Fix:** Pass `--host 0.0.0.0` to the `headroom proxy` spawn command so the proxy binds to all interfaces inside the container, making it reachable through Docker port mapping.

**Detection:** Tested with separate `--host 127.0.0.1` vs `--host 0.0.0.0` runs. The container's internal `curl` worked with both; host `curl` only worked with `0.0.0.0`.

### 3. Docker daemon configured with missing nvidia runtime

**Symptom:** `headroom proxy` immediately failed with no visible error besides exit code 127. The stderr log showed: `exec: "nvidia-container-runtime": executable file not found in $PATH`.

**Root cause:** `/etc/docker/daemon.json` had `"default-runtime": "nvidia"` but `nvidia-container-runtime` was not installed. Every Docker container launch failed because the daemon tried to use the missing runtime.

**Fix:** Removed `"default-runtime"` from `/etc/docker/daemon.json`, keeping only the `runtimes.nvidia` entry (present but unused). Restarted Docker.

### 4. `x-headroom-base-url` per-request routing header does not exist in Headroom 0.9.x

**Symptom:** DeepSeek requests sent through Headroom with `x-headroom-base-url: https://api.deepseek.com` header still reached OpenAI's endpoint. The 401 error said `"Incorrect API key provided at https://platform.openai.com"`.

**Root cause:** The pi integration plan assumed Headroom supported a per-request `x-headroom-base-url` header to override the upstream target for individual requests. Headroom 0.9.1 (the current version) strips `x-headroom-*` headers before forwarding upstream but has no logic to read one and dynamically redirect the request. All `/v1/chat/completions` and `/v1/responses` traffic goes to a single `OPENAI_API_URL`.

**Fix:** Use `--openai-api-url https://api.deepseek.com` to set the global OpenAI target to DeepSeek. This works because:
- DeepSeek uses API key auth on `/v1/chat/completions` → goes to `api.deepseek.com` ✓
- Codex uses ChatGPT OAuth (JWT) auth on `/v1/responses` → Headroom detects JWT auth and routes to ChatGPT backend separately, regardless of `--openai-api-url` ✓
- Anthropic uses dedicated `/v1/messages` route → goes to `api.anthropic.com` ✓

**Verification:** Tested with:
- API key auth on `/v1/chat/completions` → got DeepSeek auth error (expected with fake key)
- JWT auth on `/v1/responses` → got ChatGPT auth error ("Could not parse your authentication token"), not DeepSeek
- Regular API key on `/v1/responses` → got DeepSeek auth error (Codex with API key auth would break, but pi uses JWT)

### 5. Codex auth inspection

**Symptom:** None (just verification).

**Finding:** Pi's `~/.pi/agent/auth.json` stores Codex credentials as:
```json
{
  "openai-codex": {
    "type": "radius",  // ChatGPT OAuth
    "access": "<JWT token>",
    "refresh": "<refresh token>",
    "expires": "<timestamp>",
    "accountId": "<user id>"
  }
}
```

These JWTs are recognized by Headroom's `_resolve_codex_routing_headers()` function which routes them to the ChatGPT backend. This is why `--openai-api-url` can point to DeepSeek without breaking Codex.

### 6. DeepSeek API rejects `developer` role

**Symptom:** `Error: 400: {"message":"Failed to deserialize the JSON body into the target type: messages[0].role: unknown variant 'developer', expected one of 'system', 'user', 'assistant', 'tool', 'latest_reminder'"}`

**Root cause:** DeepSeek's OpenAI-compatible endpoint does not support the `developer` role (an OpenAI-specific role for reasoning model prompts). Pi defaults to sending `developer` role for reasoning-enabled models (`reasoning: true`). This error also occurs when sending directly to DeepSeek (confirmed with curl without Headroom).

**Fix:** Added `"compat": { "supportsDeveloperRole": false }` at the provider level in `~/.pi/agent/models.json`. This tells pi to convert `developer` role messages to `system` before sending.

## Current architecture

```
pi ──session_start──▶ headroom.ts extension
                       ├── health check :8787/health
                       ├── spawn: headroom proxy --host 0.0.0.0 --port 8787 --no-telemetry --openai-api-url https://api.deepseek.com
                       ├── registerProvider("deepseek", { baseUrl: "http://127.0.0.1:8787/v1" })
                       ├── registerProvider("anthropic", { baseUrl: "http://127.0.0.1:8787/v1" })
                       └── registerProvider("openai-codex", { baseUrl: "http://127.0.0.1:8787/v1" })

DeepSeek request:
  pi → Headroom :8787/v1/chat/completions + API key
  Headroom → api.deepseek.com/v1/chat/completions (via --openai-api-url)

Anthropic request:
  pi → Headroom :8787/v1/messages + API key
  Headroom → api.anthropic.com/v1/messages (default Anthropic route)

Codex request:
  pi → Headroom :8787/v1/responses + ChatGPT OAuth JWT
  Headroom → ChatGPT backend (JWT auth detection, separate from --openai-api-url)
```

## Files changed

| File | Change |
|------|--------|
| `extensions/headroom.ts` | New — pi extension with proxy lifecycle + provider routing |
| `test/test.ts` | New — 6 unit tests for routing config |
| `README.md` | New — install/config/diagnostics docs |
| `docs/provider-matrix.md` | New — manual smoke test matrix |
| `~/.pi/agent/models.json` | Added `supportsDeveloperRole: false` for DeepSeek |
| `/etc/docker/daemon.json` | Removed `default-runtime: nvidia` |
