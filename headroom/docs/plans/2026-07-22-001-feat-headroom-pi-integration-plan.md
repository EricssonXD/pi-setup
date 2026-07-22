---
title: feat: Integrate Headroom with pi native provider flows
type: feat
status: active
date: 2026-07-22
---

# feat: Integrate Headroom with pi native provider flows

**Target project:** the package in this directory. It will integrate the local Headroom CLI with the user's pi installation; it will not modify either upstream project.

## Overview

Add a small pi package that starts or reuses a loopback Headroom proxy for a pi session and overrides only the provider endpoints needed to route DeepSeek, Anthropic, and OpenAI Codex traffic through it.

The package must preserve pi's existing provider catalogs, credentials, OAuth implementation, `/login`, `/logout`, `/model`, model cycling, and user model configuration. Headroom remains a local transport layer; the package must not introduce a Headroom Cloud login or duplicate provider authentication.

The implementation should use pi's provider-composition seam rather than editing `~/.pi/agent/models.json`, `~/.pi/agent/models-store.json`, or `~/.pi/agent/auth.json`. Headroom's `x-headroom-base-url` routing header is the explicit per-provider upstream mapping for DeepSeek and Anthropic. Codex uses the proxy's `/v1/codex/responses` route, where Headroom recognizes the native ChatGPT OAuth JWT and forwards to the ChatGPT backend.

---

## Problem Frame

The current pi setup already knows how to authenticate and select models across multiple providers. The missing capability is transparent context compression across all three active provider paths without replacing pi's credential UX or maintaining a second model registry.

A persistent configuration edit would be fragile: it could overwrite user changes, break native OAuth, and make rollback harder. A provider-neutral proxy target is also insufficient because DeepSeek, Anthropic, and ChatGPT Codex use different upstream routes. The integration therefore needs a thin adapter that knows the three supported provider mappings while leaving provider identity, model metadata, and authentication owned by pi.

---

## Requirements Trace

- **R1. Local operation without Headroom-specific authentication:** A local loopback proxy must work without `HEADROOM_API_KEY` or a separate Headroom login. Existing provider credentials remain the only upstream credentials.
- **R2. Route all three active provider families through Headroom:** DeepSeek Chat Completions, Anthropic Messages, and OpenAI Codex Responses must all be supported.
- **R3. Preserve native pi authentication:** `/login` and `/logout` must continue to use pi's built-in API-key and OAuth flows, including Codex OAuth refresh and stored credentials.
- **R4. Preserve native pi model selection:** `/model`, Ctrl+L, model cycling, `enabledModels`, model catalogs, model IDs, thinking settings, and provider-specific compatibility metadata must continue to work.
- **R5. Avoid persistent user-config mutation:** Do not rewrite `models.json`, `models-store.json`, `auth.json`, or global pi settings as part of normal startup.
- **R6. Make startup and failure behavior predictable:** Reuse a healthy local proxy, start one when absent, bound readiness waits, avoid duplicate proxy processes, and surface actionable failures.
- **R7. Keep credentials out of the integration:** The adapter may add routing metadata, but it must not read, persist, print, or transform provider API keys or OAuth tokens.
- **R8. Provide a reversible, testable installation:** Installing or removing the pi package must not require manual restoration of user configuration. The integration must have automated unit coverage plus a manual provider smoke-test matrix.

---

## Scope Boundaries

- Support only the current provider IDs and API paths: `deepseek`, `anthropic`, and `openai-codex`.
- Do not add a new model selector, model alias registry, OAuth implementation, or credential store.
- Do not modify Headroom source code or pi source code.
- Do not auto-discover arbitrary future custom providers or infer upstreams from model names alone.
- Do not use Headroom's `wrap omp` as the primary integration; that wrapper targets the Oh My Pi `models.yml` path and does not provide the required three-provider native-pi behavior.
- Do not configure a global `OPENAI_TARGET_API_URL` for DeepSeek; a global target would make unrelated OpenAI-style requests ambiguous.
- Do not silently bypass Headroom after a proxy has been enabled for a session. Startup fallback may leave pi in direct mode, but a mid-session proxy failure must remain visible.
- Treat endpoint overrides for these three provider IDs as package-owned. Detect or document conflicts with another extension that also overrides the same provider; do not silently compose two competing proxy mappings.
- Do not add a dashboard, team deployment, remote proxy, system service, or Headroom Cloud integration.

### Deferred to Follow-Up Work

- Generalized routing for providers added later through arbitrary `models.json` entries.
- A published npm/git release workflow and versioned compatibility matrix.
- Persistent systemd/launchd service management for Headroom.
- Multi-proxy routing where several providers expose incompatible custom path prefixes.

---

## Context & Research

### Relevant Code and Patterns

- The target directory is currently empty apart from the parent repository context; no existing implementation or local `docs/solutions/` learning applies.
- Installed pi documentation in `docs/models.md` documents provider-level `baseUrl` overrides that retain built-in models and existing authentication, plus provider-level custom headers.
- Installed pi documentation in `docs/packages.md` supports local package installation and package manifests that expose an `extensions` directory.
- Installed pi documentation in `docs/extensions.md` requires long-lived child processes to start from `session_start` and be closed from `session_shutdown`, not from the extension factory.
- Installed pi provider-composer behavior merges an extension `baseUrl` and headers over the existing provider while retaining the base provider's models and OAuth registration when the extension does not redefine models or auth.
- The current local pi configuration already contains DeepSeek custom models and native OpenAI Codex OAuth state. The integration must treat those files as user-owned inputs, not generated outputs.
- Headroom's proxy has dedicated Anthropic, OpenAI Chat Completions, OpenAI Responses, and Codex Responses/WebSocket routes.
- Headroom's OpenAI and Anthropic handlers accept `x-headroom-base-url`, reconstruct the provider path, and remove internal `x-headroom-*` headers before forwarding upstream.
- Headroom's Codex routing recognizes a ChatGPT OAuth JWT or `chatgpt-account-id`, and pi's Codex API implementation derives `/codex/responses` from a base URL. A proxy base ending in `/v1` therefore reaches Headroom's `/v1/codex/responses` route.

### Institutional Learnings

- None found in the target repository. The plan relies on current pi and Headroom source/documentation rather than undocumented local conventions.

### External References

- Headroom repository and quick-start documentation: `https://github.com/headroomlabs-ai/headroom`
- Headroom proxy documentation: `https://headroom-docs.vercel.app/docs/proxy`
- pi custom model/provider documentation: `https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/models.md`
- pi extension documentation: `https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/extensions.md`
- pi package documentation: `https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/packages.md`

---

## Key Technical Decisions

1. **Use a pi package extension, not generated config edits.**
   Provider registration can override endpoint and routing headers while preserving pi's existing model list and auth implementation. This is the smallest integration that satisfies native `/login` and `/model`.

2. **Start the proxy from `session_start`; clean up from `session_shutdown`.**
   This follows pi's extension lifecycle rules and avoids starting background processes during package discovery. A healthy proxy on the configured loopback port is reused; only a child process created by this extension is terminated.

3. **Use explicit provider-to-upstream routing metadata.**
   - DeepSeek: pi sends OpenAI Chat Completions to the proxy's `/v1` base; the extension adds `x-headroom-base-url: https://api.deepseek.com`.
   - Anthropic: pi sends Messages API traffic to the proxy; the extension adds `x-headroom-base-url: https://api.anthropic.com`.
   - OpenAI Codex: pi sends Responses API traffic to the proxy's `/v1` base. No custom upstream header is needed; Headroom's Codex auth detection routes the native OAuth request to ChatGPT.

   This avoids relying on model-name heuristics and avoids changing Headroom's global OpenAI target.

4. **Do not redefine provider models or auth in the extension.**
   The extension must call the provider override API with only endpoint/header changes. It must not supply `models`, `apiKey`, `oauth`, or a replacement stream implementation. This keeps native provider catalogs, `/login`, token refresh, and model metadata intact.

5. **Keep the proxy loopback-only.**
   Bind to `127.0.0.1` by default. The proxy is a local transport, not a shared network service. Do not expose credentials or compressed context over a LAN bind as part of this project.

6. **Fail closed after activation, but fail open at startup.**
   If no proxy is available at session startup, notify the user and leave provider endpoints unchanged so pi remains usable directly. Once the extension successfully enables Headroom for a session, proxy loss must be visible as an error rather than silently switching between compressed and uncompressed traffic.

7. **Use only standard runtime dependencies.**
   The pi package should not add an npm dependency. Process, filesystem, HTTP health checks, and timers should use Node's built-ins. Headroom itself remains an external Python/uv installation prerequisite.

---

## Open Questions

### Resolved During Planning

- **Does DeepSeek being built into pi solve the upstream routing problem?** No. Pi owns the provider/model/auth definition; Headroom still needs the original DeepSeek upstream. The extension supplies that mapping through Headroom's supported custom-base header.
- **Does Headroom need its own login?** No for this local design. Provider credentials are resolved by pi and forwarded through Headroom; no Headroom Cloud key is configured.
- **Can one proxy serve all three providers?** Yes, using separate request paths and provider-specific upstream routing. A global OpenAI target is deliberately not used.
- **Will `/model` still be native?** Yes, provided the extension does not replace model arrays. It only overrides provider transport settings.
- **Will `/login` still be native?** Yes, provided the extension does not replace `apiKey` or `oauth` configuration. The Codex OAuth token remains managed by pi.

### Deferred to Implementation

- Confirm the exact minimum Headroom release that contains the required `x-headroom-base-url` and Codex WebSocket routes; record the tested version in the package documentation.
- Confirm current pi behavior for provider registration performed after `session_start` in interactive, print, JSON, and RPC modes. If a non-interactive mode does not apply the override before requests, document that mode as unsupported or add a pre-launch path rather than mutating user config.
- Confirm whether pi's default Codex transport chooses WebSocket through the local proxy on the target runtime. Test both WebSocket and SSE; do not force SSE unless the proxy/client combination requires it.
- Decide the final readiness timeout and log-file location after observing normal Headroom cold-start time with the selected extras.
- Confirm whether the existing DeepSeek `models.json` entry or native `/login deepseek` should be the documented credential path; support both without changing either one.

---

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

```mermaid
sequenceDiagram
    participant P as pi
    participant E as Headroom pi extension
    participant H as Headroom loopback proxy
    participant D as DeepSeek
    participant A as Anthropic
    participant C as ChatGPT Codex

    P->>E: session_start
    E->>H: health probe on loopback port
    alt proxy absent
        E->>H: start local headroom proxy
        E->>H: bounded readiness probes
    else proxy healthy
        E->>H: reuse existing proxy
    end
    E->>P: register endpoint/header-only provider overrides

    P->>H: DeepSeek /v1/chat/completions + provider base header
    H->>D: compressed request + original DeepSeek auth
    D-->>H: streamed response
    H-->>P: streamed response

    P->>H: Anthropic /v1/messages + provider base header
    H->>A: compressed request + original Anthropic auth
    A-->>H: streamed response
    H-->>P: streamed response

    P->>H: Codex /v1/codex/responses + native OAuth headers
    H->>C: Codex-routed request; HTTP or WebSocket
    C-->>H: streamed response
    H-->>P: streamed response

    P->>E: session_shutdown
    E->>H: stop only an extension-owned child process
```

The extension owns lifecycle and endpoint composition. Pi owns model selection and auth. Headroom owns compression, CCR, upstream forwarding, and provider-specific protocol handling. The proxy must strip integration-only routing headers before each upstream request and must never log authorization values.

---

## Implementation Units

- [ ] U1. **Create the pi package and provider-routing core**

**Goal:** Create the minimal package manifest and extension entry point, with a small internal configuration/mapping layer that describes the three provider overrides without redefining models or credentials.

**Requirements:** R1, R2, R3, R4, R5, R7

**Dependencies:** None

**Files:**
- Create: `package.json`
- Create: `extensions/headroom.ts`
- Test: `test/headroom-routing.test.ts`

**Approach:**
- Expose the extension through a pi package manifest and the conventional `extensions` directory.
- Keep provider IDs and upstream URLs in one immutable mapping.
- Derive the loopback proxy URL from a single port setting; validate that the port is numeric, in range, and local-only.
- Produce endpoint-only provider overrides: DeepSeek and Anthropic receive the Headroom custom-base header; Codex receives the `/v1` proxy base and no replacement auth.
- Keep an explicit disabled mode for rollback/debugging that returns no overrides and does not start a process.
- Do not read or write pi credential files from the extension.

**Patterns to follow:**
- pi package manifest and local package rules from `docs/packages.md`.
- pi provider-level `baseUrl` and `headers` override semantics from `docs/models.md`.
- Existing provider IDs and model metadata from the installed pi catalog; do not copy those definitions into this package.

**Test scenarios:**
- Happy path: default configuration produces a loopback proxy base and exactly three provider override records.
- Happy path: DeepSeek and Anthropic mappings include their expected upstream routing metadata; Codex mapping uses the `/v1` proxy prefix and no provider API key.
- Edge case: custom port and disabled mode produce deterministic configuration without touching user files.
- Error path: invalid port or unsafe non-loopback proxy URL is rejected before process startup.
- Security: generated configuration contains no value from `auth.json`, API-key environment variables, or OAuth tokens.

**Verification:**
- The package is discoverable by pi from its local path.
- The extension can be imported by pi's extension loader without third-party runtime dependencies.
- Unit tests prove the mapping is provider-specific and credential-free.

---

- [ ] U2. **Add bounded proxy lifecycle management**

**Goal:** Start or reuse a local Headroom proxy for a pi session and clean up only processes owned by the extension.

**Requirements:** R1, R5, R6, R8

**Dependencies:** U1

**Files:**
- Modify: `extensions/headroom.ts`
- Test: `test/headroom-lifecycle.test.ts`

**Approach:**
- Defer process startup until `session_start`, following pi lifecycle guidance.
- Probe the configured loopback `/health` endpoint first. Reuse a healthy listener rather than spawning a second process.
- If no healthy listener exists, resolve the `headroom` executable, spawn the proxy with loopback host and configured port, inherit provider environment variables without printing them, and wait with bounded backoff for health readiness.
- Write proxy stdout/stderr to a user-owned Headroom log directory, not the pi transcript and not a project file.
- Use a small exclusive startup lock or equivalent ownership guard so two simultaneous pi sessions do not both claim the same port. Stale-lock handling must be bounded and must never kill an unrelated process solely because a lock is old.
- Track whether the process was reused or extension-owned. On `session_shutdown`, terminate only the owned child and release the lock; leave reused proxies running.
- If startup fails, notify the user with the missing binary, port, and log location, then do not register the proxy overrides. If a prior session in the same pi process activated the package, first remove only the package's own endpoint overrides (or require a restart when pi cannot provide ownership-safe removal) so a failed new session cannot retain stale proxy URLs.
- On normal `session_shutdown`, remove the package's provider overrides before releasing an extension-owned proxy process. Re-registering or reload behavior must be idempotent and must not leave stale proxy endpoints attached to direct-mode sessions.
- If the proxy later dies after activation, surface the provider error rather than silently reverting.

**Execution note:** Start with lifecycle characterization tests around healthy reuse, failed readiness, and shutdown ownership before wiring provider registration to the lifecycle.

**Patterns to follow:**
- pi `session_start`/`session_shutdown` extension lifecycle and long-lived resource guidance from `docs/extensions.md`.
- Node standard-library process, HTTP, filesystem, and signal APIs; no process-manager dependency.

**Test scenarios:**
- Happy path: a healthy existing proxy is reused, no child process is spawned, and shutdown does not terminate it.
- Happy path: an absent proxy is spawned, becomes healthy before the timeout, and is terminated on session shutdown.
- Error path: `headroom` is unavailable; the extension reports an actionable error and leaves direct provider configuration active.
- Error path: proxy exits before readiness; the extension reports the captured log path and does not register Headroom overrides.
- Edge case: readiness timeout is honored and does not leave an orphan child process.
- Edge case: two concurrent startups contend for one port; only one process becomes owner and the other reuses the healthy proxy.
- Edge case: a disabled integration never probes, spawns, or terminates a process.

**Verification:**
- Repeated pi sessions do not create an unbounded number of proxy processes.
- A failed Headroom installation does not make pi unusable in direct mode.
- An extension-owned process cannot survive normal session shutdown unless the operating system prevents termination, which must be reported.

---

- [ ] U3. **Register native-preserving provider overrides**

**Goal:** Apply the provider routing overrides only after the proxy is ready, while retaining pi's native models, auth, OAuth, and selection commands.

**Requirements:** R2, R3, R4, R5, R7

**Dependencies:** U1, U2

**Files:**
- Modify: `extensions/headroom.ts`
- Test: `test/headroom-provider-integration.test.ts`

**Approach:**
- Register only provider-level endpoint/header overrides for `deepseek`, `anthropic`, and `openai-codex`; never pass replacement model arrays or authentication handlers.
- Before activation, establish whether another extension already owns an endpoint override for one of these provider IDs. If ownership cannot be determined safely, fail with an explicit conflict notice rather than overwriting it.
- Keep the existing DeepSeek `models.json` API configuration and environment interpolation intact. If pi's `/login` stores a DeepSeek key in `auth.json`, pi's normal credential precedence must continue to decide which key is used.
- Keep Anthropic's existing API-key/subscription auth behavior intact.
- Keep OpenAI Codex's built-in OAuth provider and `openai-codex-responses` API intact. The proxy base must end in `/v1` so pi resolves its Codex response path to Headroom's supported `/v1/codex/responses` endpoint.
- Keep Codex WebSocket behavior enabled for the first implementation; add a controlled SSE fallback only if the integration test demonstrates a transport incompatibility.
- Make registration idempotent across reloads and session transitions so `/reload`, `/new`, `/resume`, and `/fork` do not accumulate conflicting overrides.

**Patterns to follow:**
- pi provider composition in `provider-composer.js`: base models/auth are inherited when an extension supplies only transport overrides.
- pi custom provider documentation: provider-level overrides preserve built-in models and native authentication.
- Headroom handler behavior: custom base headers are internal routing hints and must not be sent to upstream providers.

**Test scenarios:**
- Happy path: after registration, existing DeepSeek, Anthropic, and Codex model IDs remain available with their original model metadata.
- Happy path: `/model` can select a model from each provider without the extension maintaining a second catalog.
- Happy path: `/login`/`/logout` continue to target the native provider entries; Codex OAuth refresh still supplies the access token to the request layer.
- Integration: a DeepSeek request reaches the proxy's OpenAI Chat Completions route with the DeepSeek upstream hint while retaining the original authorization header.
- Integration: an Anthropic request reaches the proxy's Messages route with the Anthropic upstream hint while retaining the original authorization header.
- Integration: a synthetic Codex JWT request reaches the proxy's `/v1/codex/responses` path and preserves the native account-routing headers needed by Headroom.
- Error path: a missing credential still produces pi's normal provider-auth error rather than a package-specific login prompt.
- Lifecycle: after an activated session ends, provider base URLs return to their direct/native values; after a failed subsequent startup, no stale Headroom endpoint remains.
- Conflict path: a deliberately pre-registered competing provider override is detected or rejected according to the documented ownership policy; the package must not silently win.
- Security: upstream-bound requests do not contain `x-headroom-base-url` or other internal routing headers after Headroom forwarding.

**Verification:**
- No user-owned pi config file changes during extension startup, model selection, login, logout, or reload.
- The selected model and thinking level shown by pi remain the native values.
- The extension adds no Headroom-specific authentication prompt.

---

- [ ] U4. **Add routing and provider smoke validation**

**Goal:** Prove the cross-process request paths and preserve a repeatable validation matrix without requiring real credentials in automated tests.

**Requirements:** R1, R2, R3, R4, R6, R7, R8

**Dependencies:** U2, U3

**Files:**
- Create: `test/headroom-smoke.test.ts`
- Create: `docs/provider-matrix.md`

**Approach:**
- Use disposable local HTTP/WebSocket fixtures and synthetic credentials for automated tests. Never place real API keys or OAuth tokens in fixtures, snapshots, logs, or repository files.
- Validate the extension-to-proxy contract separately from Headroom's own upstream implementation. The tests should assert request path, model ID, stream mode, tools, routing headers, and authorization-header preservation.
- Where Headroom source behavior is already covered upstream, avoid duplicating its compression algorithm tests. Instead verify the integration contract and use the installed Headroom proxy for an opt-in local smoke run.
- Document a manual matrix for one authenticated request per provider, including a tool-result-heavy request that exercises the compression path and a streaming response.
- Include both Codex SSE and WebSocket transports in the matrix. Record whether each transport is supported by the tested pi/Headroom versions.

**Test scenarios:**
- Happy path: DeepSeek Chat Completions request is compressed/forwarded and the fake upstream receives `/v1/chat/completions`, the original model, tools, and authorization header.
- Happy path: Anthropic Messages request is compressed/forwarded and the fake upstream receives `/v1/messages`, the original model, tools, and authorization header.
- Happy path: Codex Responses HTTP request is routed by synthetic ChatGPT OAuth claims and the fake/mocked Codex upstream receives the expected Codex path and account header.
- Happy path: Codex WebSocket handshake and response stream use the proxy path and close cleanly.
- Edge case: malformed or non-JWT bearer tokens are not misclassified as Codex subscription auth.
- Error path: fake upstream 401, 429, 5xx, timeout, and malformed stream responses surface as provider errors without leaking credentials.
- Error path: proxy health failure before activation leaves direct pi behavior available and emits a clear notification.
- Integration: a real local Headroom instance increments request/savings metrics for all three provider families during opt-in smoke testing.
- Regression: after stopping Headroom mid-session, pi does not silently send the same request directly to the provider.

**Verification:**
- Automated tests run without external provider access.
- The manual matrix has explicit expected evidence for route, model, provider, stream completion, and Headroom savings.
- The validation notes record tested Headroom and pi versions so future upgrades can detect contract drift.

---

- [ ] U5. **Document installation, operation, and rollback**

**Goal:** Make the integration installable and understandable without requiring users to edit provider configuration by hand.

**Requirements:** R1, R3, R4, R5, R6, R8

**Dependencies:** U1, U2, U3, U4

**Files:**
- Create: `README.md`
- Modify: `docs/provider-matrix.md`

**Approach:**
- Document the prerequisite Headroom CLI installation, the local pi package installation, and the first-run behavior in conceptual steps rather than requiring manual edits to `models.json`.
- State clearly that Headroom local mode does not need a Headroom login; pi's `/login` remains the credential entry point.
- Document `/model`, Ctrl+L, model cycling, `/logout`, and the supported provider IDs.
- Document the small runtime configuration surface: loopback port, startup timeout, log directory, and an explicit disable switch. Avoid adding unrelated configuration knobs.
- Explain that the extension uses provider-specific routing hints and that arbitrary future providers are outside v1.
- Document diagnostics: missing `headroom` executable, port conflict, proxy readiness failure, upstream auth failure, and Codex transport failure.
- Document rollback as package removal or disablement; because no pi config files are rewritten, rollback must not require restoring backups.
- Include a security note covering loopback binding, credential pass-through, internal-header stripping, log redaction, and optional Headroom telemetry settings.

**Test scenarios:**
- Documentation check: a new user can identify the prerequisite CLI, package install location, startup behavior, native login/model behavior, and rollback path without editing credentials or model catalogs.
- Documentation check: troubleshooting distinguishes Headroom startup failure, upstream authentication failure, and provider routing failure.
- Documentation check: the provider matrix names expected route/transport evidence and does not include real secrets.

**Verification:**
- README instructions match the implemented package manifest and runtime configuration names.
- The documented rollback leaves the user's pi auth/model files unchanged.
- Documentation does not promise support for providers or transports not covered by the smoke matrix.

---

## System-Wide Impact

- **Interaction graph:** pi extension lifecycle → local Headroom process → provider-specific proxy routes → DeepSeek, Anthropic, or ChatGPT Codex upstream. Pi's model selector and auth manager remain upstream of the transport override.
- **Error propagation:** missing CLI/readiness failure is handled by the extension before transport overrides are registered; upstream HTTP, stream, and WebSocket errors remain visible to pi after activation.
- **State lifecycle risks:** process ownership, port contention, stale startup locks, session reloads, and orphaned children are the main mutable state concerns. User credential/config files are intentionally outside the write set.
- **API surface parity:** interactive `/login`, `/logout`, `/model`, Ctrl+L, model cycling, `pi --list-models`, and non-interactive provider selection must be checked for parity. The integration must not require a custom command for routine model/auth actions.
- **Integration coverage:** fake upstreams prove request contracts; the manual matrix proves actual Headroom compression, streaming, and Codex transport behavior with the installed versions.
- **Unchanged invariants:** provider IDs, model IDs, model metadata, auth storage, OAuth refresh, thinking-level mapping, and direct pi behavior when disabled remain owned by pi. Headroom-specific headers are internal and must not reach upstream services.

```mermaid
flowchart TB
    U1[U1 Package and routing core]
    U2[U2 Proxy lifecycle]
    U3[U3 Native provider overrides]
    U4[U4 Smoke validation]
    U5[U5 Documentation and rollback]
    U1 --> U2
    U1 --> U3
    U2 --> U3
    U2 --> U4
    U3 --> U4
    U4 --> U5
```

---

## Risks & Dependencies

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| Headroom release changes custom-base or Codex routes | Medium | High | Verify and record a tested Headroom version; keep route-contract tests and a manual upgrade checklist. |
| pi provider-composer semantics change | Low/Medium | High | Test endpoint-only overrides against the installed pi version; do not redefine models/auth; pin/document the tested pi version. |
| Codex WebSocket transport differs through a local proxy | Medium | High | Test SSE and WebSocket separately; retain the native transport choice unless evidence requires a documented fallback. |
| DeepSeek or Anthropic custom-base header is lost or forwarded upstream | Low | High | Assert header injection at the pi boundary and header stripping at the Headroom boundary using fake upstreams. |
| Global OpenAI target misroutes providers | Avoided | High | Do not use `OPENAI_TARGET_API_URL`; use provider-specific `x-headroom-base-url` for DeepSeek and Anthropic and Codex auth routing for ChatGPT. |
| Two pi sessions spawn competing proxies | Medium | Medium | Health-first reuse plus an exclusive startup guard and explicit process ownership. |
| A session transition or reload retains stale provider overrides | Medium | High | Track package-owned activation, remove overrides during shutdown/teardown, and add a same-process failed-restart regression test. |
| Another extension already overrides one of the same providers | Low/Medium | High | Define provider-override ownership; detect conflicts where possible and otherwise fail loudly rather than composing ambiguous endpoint mappings. |
| Headroom cold start exceeds readiness timeout | Medium | Medium | Use a bounded configurable timeout, log the proxy startup output, and leave pi in direct mode on startup failure. |
| Credentials appear in logs or repository artifacts | Low | Critical | Never log auth headers or environment values; use synthetic credentials in tests; bind proxy to loopback. |
| Proxy dies after session activation and integration silently bypasses it | Medium | High | Do not implement mid-session direct fallback; surface transport failure and provide an explicit disable/restart path. |
| Current custom DeepSeek config conflicts with extension registration | Medium | Medium | Register only endpoint/header overrides and test both env-key and `/login` credential sources. |

### Dependencies / Prerequisites

- A supported pi installation with provider registration and package loading.
- A supported Headroom CLI installation with proxy, OpenAI, Anthropic, and Codex route support.
- Node built-ins available to the pi extension runtime.
- Existing provider credentials configured through pi or the user's existing environment; the package does not provision them.
- A loopback port available for the local proxy.

---

## Phased Delivery

### Phase 1 — Contract and lifecycle foundation

- Land U1 and U2.
- Prove package loading, deterministic provider mapping, health-first reuse, bounded startup, ownership tracking, and rollback on startup failure.
- Do not enable provider overrides until lifecycle tests pass.

### Phase 2 — Native provider integration

- Land U3.
- Verify endpoint-only provider composition preserves models and auth.
- Confirm `/login` and `/model` behavior manually before enabling all three routes by default.

### Phase 3 — Cross-provider validation and documentation

- Land U4 and U5.
- Run fake-credential automated checks, then the opt-in real-provider smoke matrix.
- Record tested versions, transport results, and any known ceilings in the documentation.

---

## Success Metrics

- Starting pi with the package enabled requires no Headroom-specific login or credential entry.
- The existing `/login` and `/logout` flows continue to work for DeepSeek, Anthropic, and OpenAI Codex.
- The existing `/model` and model-cycling flows show and select the same provider/model entries as before installation.
- One local proxy handles all three provider families without a global upstream-target ambiguity.
- No normal session startup changes `~/.pi/agent/models.json`, `~/.pi/agent/models-store.json`, `~/.pi/agent/auth.json`, or pi settings.
- Automated tests cover routing metadata, lifecycle ownership, failure paths, and secret non-disclosure.
- Manual smoke testing shows Headroom request/savings evidence for DeepSeek, Anthropic, and Codex, including the supported Codex transports.
- Removing or disabling the package returns pi to its pre-integration direct-provider behavior without restoring backups.

---

## Documentation / Operational Notes

- The package should be installed at user scope so it is available across pi projects; project-local installation can be documented as an optional team-scoped alternative only if it does not alter the default global behavior.
- Headroom logs belong under a user-owned runtime directory and should be excluded from the repository.
- No secrets should be copied into the package, project files, test fixtures, screenshots, or documentation.
- The README should explain that Headroom's anonymous telemetry behavior is controlled by Headroom's own setting; this integration neither requires nor configures a Headroom Cloud key.
- The implementation should expose a clear disable path for debugging direct provider behavior without uninstalling the package.

---

## Sources & References

- Headroom repository: `https://github.com/headroomlabs-ai/headroom`
- Headroom proxy docs: `https://headroom-docs.vercel.app/docs/proxy`
- Headroom configuration docs: `https://headroom-docs.vercel.app/docs/configuration`
- pi custom models/providers docs: `https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/models.md`
- pi extension docs: `https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/extensions.md`
- pi package docs: `https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/packages.md`
- Installed pi provider composition reference: `@earendil-works/pi-coding-agent/dist/core/provider-composer.js`
- Relevant Headroom source references inspected during planning: provider proxy route registration, provider target resolution, OpenAI handler custom-base routing, Codex runtime routing, and pi/Oh My Pi wrapper helpers.
