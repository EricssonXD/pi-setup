---
title: "feat: Discover Azure Foundry models in Pi"
type: feat
status: completed
date: 2026-08-14
deepened: 2026-08-14
---

# feat: Discover Azure Foundry models in Pi

## Overview

Add an `azure-foundry` Pi provider extension that reads an Azure Foundry OpenAI v1 base URL, uses API-key authentication to refresh `GET /models`, and exposes the returned deployment IDs through Pi's existing `/model` selector. Selected deployments use the same v1 base URL through Pi's built-in OpenAI Chat Completions transport.

No second picker, credential store, SDK client, or extension-owned catalog will be built.

---

## Problem Frame

The user already has model deployments behind a Foundry/OpenAI v1 endpoint but must currently copy deployment names into Pi manually. The extension should make the endpoint's model catalog available in Pi while preserving Pi's native model selection, credential handling, catalog refresh, and cached-catalog behavior.

The selected endpoint contract is the OpenAI v1 data-plane endpoint ending in `/openai/v1`, not a Foundry project endpoint or Azure management endpoint.

---

## Requirements Trace

- **R1. Secure configuration:** Read the base URL from `AZURE_FOUNDRY_BASE_URL`; resolve the API key from `AZURE_FOUNDRY_API_KEY` or Pi's native `/login azure-foundry` credential flow. Never hardcode, persist, or log the key in extension-owned files.
- **R2. Dynamic discovery:** Request `GET <base-url>/models` with the resolved API key whenever Pi refreshes the provider catalog, honoring Pi's cancellation signal.
- **R3. Contract validation:** Reject unsafe or unsupported base URLs, non-success responses, and malformed top-level model-list payloads with actionable errors that do not include credentials or raw response bodies; never publish malformed or terminal-control-bearing model IDs.
- **R4. Native model selection:** Register each valid returned model ID under provider `azure-foundry` so it appears in Pi's built-in `/model` selector and can be selected without a custom command or UI.
- **R5. Usable inference:** Preserve the returned ID as the deployment name sent to the Foundry OpenAI v1 Chat Completions endpoint.
- **R6. Failure resilience:** Keep Pi and unrelated providers usable when Azure configuration is absent or refresh fails; reuse Pi's last-known catalog for the same configured endpoint rather than implementing another cache.
- **R7. Verification and guidance:** Leave one focused Node test file and document setup, selection, errors, and known metadata limitations.

---

## Scope Boundaries

- Support only API-key authentication in this iteration; Microsoft Entra ID and managed identity are out of scope.
- Support only Foundry/OpenAI v1 endpoints ending in `/openai/v1`; do not support project URLs, classic dated `api-version` routes, or Azure Resource Manager deployment enumeration.
- Do not create, update, or delete Azure deployments.
- Do not build a custom picker; `/model`, model cycling, and Pi settings remain the user interface.
- Do not probe deployments to infer capabilities. The v1 model-list schema exposes IDs and ownership, not context size, output limits, vision, reasoning, pricing, or Chat Completions support.
- Register generic text/Chat Completions metadata because the list endpoint does not expose capabilities. Users may refine individual deployments through Pi `models.json` `modelOverrides`.
- Do not modify the existing Headroom provider routes or lifecycle.

---

## Context & Research

### Relevant Code and Patterns

- `package.json` already exposes the `extensions/` directory as a Pi package, so a new extension file is auto-discovered without new package scaffolding.
- `extensions/headroom.ts` demonstrates this repository's provider-registration pattern and its rule of preserving Pi's native model and credential surfaces.
- `test/test.ts` establishes Node's built-in `node:test` and `node:assert` as the dependency-free test pattern.
- `docs/solutions/headroom-integration-lessons.md` reinforces using Pi's provider seam and native `/model` flow instead of maintaining a second catalog or selector.
- Pi 0.84.1 supports complete extension providers with native auth, dynamic model refresh, cancellation, and generation-safe cached catalog publication. Opening `/model` refreshes dynamic providers and falls back to cached models on timeout or refresh failure.

### Institutional Learnings

- Preserve native provider identity, credentials, and model selection whenever Pi already owns those concerns.
- Keep provider configuration isolated: this extension uses a new `azure-foundry` provider ID and must not override the Headroom-owned provider IDs.

### External References

- Microsoft Foundry's v1 OpenAPI defines `GET /models`, accepts API-key or authorization headers, and returns a standard `{ object, data }` model list whose entries contain `id`, `created`, `object`, and `owned_by`.
- Microsoft documents both `https://<resource>.openai.azure.com/openai/v1/` and `https://<resource>.services.ai.azure.com/openai/v1/` base URL formats and requires the deployment name in the request's `model` field.
- Microsoft recommends Chat Completions when a deployment does not support Responses, making Chat Completions the broadest single transport for discovered deployments.

---

## Key Technical Decisions

1. **Register a complete Pi provider, not a custom command.** Pi's provider abstraction already supplies API-key login, dynamic refresh, catalog persistence, request cancellation, `/model`, and model cycling. Reusing it removes custom state and UI.
2. **Require the base URL before registration, but let Pi own the key.** `AZURE_FOUNDRY_BASE_URL` identifies the resource and is read when the extension loads. The key may come from `AZURE_FOUNDRY_API_KEY` or `/login azure-foundry`, so the extension does not create a credential file or secret prompt.
3. **Validate the endpoint before sending a secret.** Accept HTTPS URLs on the documented Azure Foundry host forms with an exact `/openai/v1` path after trailing-slash normalization; reject embedded credentials, query strings, fragments, and other paths. Discovery requests must not follow redirects, preventing a credential-bearing request from crossing to another origin. This intentionally excludes proxies and sovereign-cloud variants until requested and tested.
4. **Use the v1 model list as the deployment catalog.** Treat each bounded, non-empty, printable `data[].id` as the selectable deployment identifier, preserve it exactly, deduplicate IDs, and skip malformed entries. Do not guess an underlying catalog model from an arbitrary deployment alias. A live smoke check is the release gate for the load-bearing Azure assumption that returned IDs are callable deployment names.
5. **Use OpenAI Chat Completions for inference.** It is Pi's broadest OpenAI-compatible transport and Microsoft's documented fallback for deployments unsupported by Responses. The same API key is sent as bearer authentication, which the v1 contract accepts.
6. **Use generic placeholder metadata and native overrides.** Discovered entries default to text input, no declared reasoning, zero local cost metadata, and Pi's standard context/output limits. These values are explicitly not capability claims and can understate or overstate a deployment. `models.json` `modelOverrides` is the existing escape hatch; heuristic name matching is deliberately avoided.
7. **Let Pi retain the last good catalog, scoped to the configured endpoint.** Dynamic provider publication already stores model metadata and leaves the prior list intact on refresh failure. Scope the provider's synchronous catalog itself—not only its availability filter—to models whose recorded base URL matches the current normalized endpoint, so model lookup and session restoration cannot reuse stale deployment IDs from a previous resource. No extension-owned cache, TTL, or file format is needed.

---

## Open Questions

### Resolved During Planning

- **Which Azure endpoint is in scope?** The user selected the Foundry/OpenAI v1 endpoint that supports `GET /models`.
- **How are models chosen?** Through Pi's built-in `/model` selector after provider refresh.
- **Which inference API should all discovered deployments use initially?** OpenAI Chat Completions, because the model-list payload does not expose per-deployment API capabilities and Microsoft identifies Chat Completions as the broader fallback.
- **Where should the API key live?** In an environment variable or Pi's native auth store via `/login`; never in repository configuration.

### Deferred to Implementation

- Exact user-facing wording for malformed payload and HTTP status errors may be adjusted while keeping errors actionable and secret-free.

---

## Implementation Units

- [x] U1. **Add the dynamic Azure Foundry provider**

**Goal:** Discover v1 model deployment IDs safely, publish them as a Pi provider catalog, and route selected deployments through the existing Chat Completions transport.

**Requirements:** R1, R2, R3, R4, R5, R6, R7

**Dependencies:** None

**Files:**
- Create: `extensions/azure-foundry.ts`
- Modify: `package.json`
- Test: `test/azure-foundry.test.ts`

**Approach:**
- Normalize and validate `AZURE_FOUNDRY_BASE_URL` before registering the provider. If the variable is absent, leave the extension inactive without affecting startup; if present but invalid, surface a configuration error before any request is made.
- Register provider ID `azure-foundry` using Pi's complete-provider API, standard API-key auth, and built-in OpenAI Chat Completions stream implementation. Add `@earendil-works/pi-ai` as a peer dependency because Pi supplies it at runtime.
- During network-enabled catalog refresh, use the resolved canonical API-key credential and Pi's abort signal to request the normalized `/models` URL.
- Accept only a model-list object with a `data` array. Publish only IDs that are non-empty, unchanged by trimming, bounded in length, and free of control characters; deduplicate them deterministically and map them to complete Pi model records with generic placeholder metadata.
- Disable redirect following and throw status-focused, secret-free errors for redirects, authentication, authorization, throttling, server, network, cancellation, and schema failures. Do not include the key, authorization header, or raw response body.
- Rely on Pi's provider catalog publication for last-good persistence, but scope the provider's synchronous model list to entries whose recorded base URL matches the current normalized endpoint. Use Pi's `/model` selector for refresh and selection.
- Leave a `ponytail:` comment beside the placeholder metadata naming its ceiling and `models.json` overrides/server-supplied capabilities as the upgrade path.

**Execution note:** Start with the URL, response, and secret-redaction tests because those guard the external trust boundary.

**Patterns to follow:**
- `extensions/headroom.ts` for package-local provider registration and non-interference with unrelated providers.
- `test/test.ts` for dependency-free Node test structure.
- Pi's complete-provider and dynamic `fetchModels` pattern rather than extension-owned cache or UI state.

**Test scenarios:**
- **Happy path:** Each documented host form, with or without a trailing slash, produces exactly the corresponding `/openai/v1/models` discovery URL.
- **Happy path:** A `200` payload containing two valid IDs publishes two `azure-foundry` text models using those exact IDs and the Chat Completions API.
- **Happy path:** A stored Pi API key and `AZURE_FOUNDRY_API_KEY` both resolve through the provider's standard auth path; the selected source is sent as bearer authentication without entering model metadata.
- **Integration:** Refreshing the registered provider updates Pi's model catalog so returned IDs are available under `azure-foundry`; a later failed refresh leaves the previous catalog available.
- **Edge case:** Duplicate IDs are collapsed deterministically, while entries with missing, blank, surrounding-whitespace, overlong, non-string, or control-character-bearing IDs do not become selectable models.
- **Edge case:** A valid empty `data` array yields an empty Azure catalog without affecting any other provider.
- **Error path:** Redirects and HTTP 401/403, 404, 429, and 5xx responses produce status-specific discovery errors and never include the configured key or raw response body; a redirect target receives no follow-up request.
- **Error path:** A non-object payload or missing/non-array `data` field is rejected as a malformed model-list response.
- **Error path:** A cancelled refresh aborts the fetch and does not replace the last known catalog.
- **State lifecycle:** The provider's synchronous model lookup and available-model list both hide a catalog cached for Azure resource A after configuration changes to resource B; a successful resource-B refresh replaces it with resource-B IDs.
- **Security:** HTTP URLs, non-Azure hosts, embedded URL credentials, query strings, fragments, and paths other than `/openai/v1` are rejected before fetch is called.
- **Isolation:** With `AZURE_FOUNDRY_BASE_URL` absent, no Azure provider is registered and existing Headroom provider registration remains unchanged.

**Verification:**
- Pi can load the package with no Azure configuration and behave exactly as before.
- With a valid base URL and key, refreshing `/model` exposes the returned IDs under `[azure-foundry]`.
- Selecting a discovered ID preserves it as the deployment identifier for the v1 Chat Completions request.
- Automated tests use fake credentials and mocked fetch responses only; no Azure access is required.
- Before release, one opt-in live smoke check confirms that an ID returned by the user's v1 `/models` endpoint succeeds as the `model` value for Chat Completions; a mismatch stops release and is reported as an unsupported Azure contract rather than patched with heuristics.

---

- [x] U2. **Document configuration, selection, and known limits**

**Goal:** Make setup and troubleshooting clear without encouraging users to place secrets in the repository.

**Requirements:** R1, R4, R6, R7

**Dependencies:** U1

**Files:**
- Modify: `README.md`

**Approach:**
- Add Azure Foundry setup alongside the existing Headroom documentation without renaming or changing Headroom behavior.
- Document the required v1 base URL environment variable and the two supported API-key paths: `AZURE_FOUNDRY_API_KEY` or `/login azure-foundry`.
- Explain that opening `/model` refreshes the catalog and that returned IDs are Azure deployment names.
- Include concise diagnostics for invalid endpoint shape, 401/403, 404, 429, malformed/empty catalogs, and Chat Completions-incompatible deployments.
- Document the generic placeholder metadata and point advanced users to Pi `models.json` `modelOverrides` for context windows, output limits, vision, reasoning, compatibility, and cost metadata.
- State the explicit non-goals: Entra ID, project/control-plane discovery, deployment management, and custom model-picker UI.

**Patterns to follow:**
- `README.md` configuration table and diagnostics style.
- Security guidance in `docs/solutions/headroom-integration-lessons.md`: credentials remain outside repository files and native Pi behavior stays authoritative.

**Test scenarios:**
- Test expectation: none -- this unit changes documentation only; U1 covers all executable behavior.

**Verification:**
- A user can identify the accepted endpoint shape, configure or log in with an API key, open `/model`, select a deployment, and understand the documented limitations without reading the source.
- No example contains a real resource name, key, tenant, subscription, or deployment secret.

---

## System-Wide Impact

- **Interaction graph:** Package load registers `azure-foundry` when its base URL is configured; `/model` triggers provider refresh; the provider calls Foundry `GET /models`; Pi publishes and renders the returned catalog; selection routes normal agent traffic through Chat Completions with the chosen ID.
- **Error propagation:** Configuration errors stop only Azure provider registration. Refresh errors flow through Pi's catalog-refresh status while cached Azure models and all unrelated providers remain available.
- **State lifecycle risks:** Pi's existing model store holds only discovered model metadata. Cached entries are exposed only for the same normalized base URL, preventing a resource change from reusing another resource's deployment IDs. API keys remain in environment/Pi auth storage and are never written to the model catalog or extension-owned state.
- **API surface parity:** Interactive `/model`, model cycling, session restoration, `enabledModels`, and `models.json` overrides should treat `azure-foundry/<deployment-id>` like any other provider/model pair.
- **Integration coverage:** Mocked discovery proves endpoint, auth, parsing, publication, cancellation, cache retention, and provider isolation. Pi's built-in picker and OpenAI transport are reused rather than reimplemented.
- **Unchanged invariants:** Existing Headroom routes, providers, credentials, model IDs, lifecycle, and rollback behavior do not change. With Azure configuration absent, the new extension is inert.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A configured URL or redirect target could receive the API key | Validate HTTPS, documented Azure host suffixes, exact `/openai/v1` path, and absence of URL credentials/query/fragment before any fetch; disable redirect following. |
| `/models` may include deployments that do not support Chat Completions | Do not probe or hide them heuristically; document the limitation and surface the provider's normal unsupported-model error after selection. |
| The list response lacks context, output, reasoning, image, and pricing metadata | Use clearly documented generic placeholders and Pi's existing per-model overrides; never claim inferred capabilities, and expect defaults to understate or overstate some deployments. |
| A refresh fails or is cancelled | Pass Pi's abort signal and rely on Pi's last-good dynamic catalog behavior for the same endpoint; do not replace it with an empty/error result. |
| The base URL changes while Pi has a cached catalog | Scope the provider's synchronous catalog by each model's normalized recorded base URL, hiding resource-A deployments from lookup, restoration, and selection until resource B refreshes successfully. |
| Azure's v1 `/models` implementation returns identifiers that are not callable deployment names | Treat one live returned-ID Chat Completions request as a release gate; if it fails for identifier semantics, stop and revisit the endpoint contract rather than add name heuristics. |
| Error handling leaks secrets | Report status/category only, avoid raw bodies and headers, and assert that fake keys never appear in thrown messages. |
| A future Azure API changes the v1 model-list contract | Keep response validation narrow, cite the tested OpenAPI contract, and fail clearly instead of accepting malformed entries. |
| Pi provider APIs drift | Declare the Pi AI peer dependency, follow the installed 0.84.1 complete-provider API, and cover registration/refresh behavior in the focused test. |
| Generic placeholder metadata underuses or overstates a deployment | Allow `models.json` `modelOverrides`; add automatic capability metadata only if Azure later exposes a reliable deployment-capability contract. |

---

## Documentation / Operational Notes

- No migration or rollout flag is needed: absence of `AZURE_FOUNDRY_BASE_URL` leaves the extension inactive.
- API-key rotation is handled by changing the environment variable or repeating `/login azure-foundry`; model metadata does not contain the key.
- A live smoke check should use a non-production key, confirm the deployment IDs shown by `/model`, select one known chat-capable deployment, and send a minimal prompt. This validates the returned-ID/deployment-name assumption that mocks cannot prove. Do not record credentials or full provider responses in repository artifacts.

---

## Sources & References

- Related extension pattern: `extensions/headroom.ts`
- Existing tests: `test/test.ts`
- Institutional learning: `docs/solutions/headroom-integration-lessons.md`
- Pi extension/provider documentation: https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/extensions.md
- Pi custom model documentation: https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/models.md
- Microsoft Foundry endpoint guidance: https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/endpoints
- Microsoft Foundry OpenAI v1 guidance: https://learn.microsoft.com/en-us/azure/foundry/openai/api-version-lifecycle
- Azure Foundry v1 OpenAPI specification: https://github.com/Azure/azure-rest-api-specs/blob/main/specification/ai/data-plane/OpenAI.v1/azure-v1-v1-generated.json
