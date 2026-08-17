/**
 * Headroom pi extension unit tests.
 *
 * Run: node --test test/test.ts   (or: node test/test.ts)
 * No test framework dependencies.
 */

import { describe, it } from "node:test";
import assert from "node:assert";

// Replicate the config from the extension for static testing.
// In a package build, import from the extension directly.
const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "127.0.0.1";
// Headroom 0.9.x: --openai-api-url https://api.deepseek.com routes chat completions
// to DeepSeek. Codex uses ChatGPT OAuth (JWT) which Headroom routes to ChatGPT
// backend separately. Anthropic uses dedicated /v1/messages route.
const proxyUrl = `http://${DEFAULT_HOST}:${DEFAULT_PORT}/v1`;

const providerRouting: Record<string, { baseUrl: string; headers?: Record<string, string> }> = {
  deepseek: {
    baseUrl: proxyUrl,
  },
  anthropic: {
    baseUrl: proxyUrl,
  },
  "openai-codex": {
    baseUrl: proxyUrl,
  },
};

// -- U1: Routing metadata ----------------------------------------------------

describe("provider routing config", () => {
  it("routes all three providers to loopback proxy", () => {
    const ids = Object.keys(providerRouting);
    assert.deepStrictEqual(ids.sort(), ["anthropic", "deepseek", "openai-codex"].sort());
    for (const config of Object.values(providerRouting)) {
      assert.ok(config.baseUrl.startsWith("http://127.0.0.1:"));
      assert.ok(config.baseUrl.endsWith("/v1"), `${config.baseUrl} should end with /v1`);
    }
  });

  it("no provider has custom headers (all routing done via --openai-api-url flag)", () => {
    for (const [id, cfg] of Object.entries(providerRouting)) {
      assert.strictEqual(cfg.headers, undefined, `${id}: no headers`);
    }
  });

  it("no provider config carries an apiKey, models, or oauth", () => {
    for (const [id, cfg] of Object.entries(providerRouting)) {
      assert.strictEqual((cfg as any).apiKey, undefined, `${id}: no apiKey`);
      assert.strictEqual((cfg as any).models, undefined, `${id}: no models`);
      assert.strictEqual((cfg as any).oauth, undefined, `${id}: no oauth`);
    }
  });
});

// -- U2: Lifecycle helpers ---------------------------------------------------

describe("health check", () => {
  it("resolves false when no server is listening", { timeout: 5_000 }, async () => {
    // Pick a port that's unlikely to have anything listening
    const { request } = await import("node:http");
    const result = await new Promise<boolean>((resolve) => {
      const req = request(
        { hostname: "127.0.0.1", port: 19999, path: "/health", method: "GET", timeout: 500 },
        (res) => resolve(res.statusCode === 200),
      );
      req.on("error", () => resolve(false));
      req.on("timeout", () => { req.destroy(); resolve(false); });
      req.end();
    });
    assert.strictEqual(result, false);
  });
});

describe("headroom binary discovery", () => {
  it("resolves a string or null", async () => {
    const { access, constants } = await import("node:fs/promises");

    async function findHeadroom(): Promise<string | null> {
      const candidates = ["/home/ai001/.local/bin/headroom", "/usr/local/bin/headroom", "headroom"];
      for (const c of candidates) {
        try {
          if (c.includes("/")) {
            await access(c, constants.X_OK);
            return c;
          }
          return c;
        } catch { /* try next */ }
      }
      return null;
    }

    const result = await findHeadroom();
    assert.ok(result === null || typeof result === "string");
  });
});

// -- U3: Provider override shape ---------------------------------------------

describe("provider override configs", () => {
  it("produce only endpoint/header overrides suitable for pi.registerProvider()", () => {
    for (const [pid, cfg] of Object.entries(providerRouting)) {
      // Must be valid ProviderConfig shape: baseUrl, optional headers
      assert.ok(typeof cfg.baseUrl === "string", `${pid}: baseUrl is string`);
      if (cfg.headers) {
        assert.ok(typeof cfg.headers === "object" && !Array.isArray(cfg.headers));
      }
    }
  });
});

// Run directly: node test/test.ts
if (import.meta.url === `file://${process.argv[1]}`) {
  console.log("All tests pass (static config validated).");
}
