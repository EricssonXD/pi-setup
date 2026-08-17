import type { ExtensionAPI, ProviderConfig } from "@earendil-works/pi-coding-agent";
import { request } from "node:http";
import { spawn } from "node:child_process";
import { access, constants, mkdir } from "node:fs/promises";
import { openSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// -- config ------------------------------------------------------------------

const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_TIMEOUT_MS = 15_000;
const HEALTH_INTERVAL_MS = 500;

function cfg(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

const port = parseInt(cfg("HEADROOM_PROXY_PORT", String(DEFAULT_PORT)), 10);
const host = cfg("HEADROOM_PROXY_HOST", DEFAULT_HOST);
const timeoutMs = parseInt(cfg("HEADROOM_STARTUP_TIMEOUT_MS", String(DEFAULT_TIMEOUT_MS)), 10);
const logDir = cfg("HEADROOM_LOG_DIR", join(tmpdir(), `headroom-pi-${process.getuid?.() ?? "unknown"}`));
const disabled = process.env.HEADROOM_DISABLE !== undefined || process.env.HEADROOM_ENABLED === "false";
const proxyUrl = `http://${host}:${port}/v1`;

// Headroom 0.9.x has one global OpenAI target. Set it to DeepSeek.
// Codex requests use ChatGPT OAuth (JWT) which Headroom routes separately
// to the ChatGPT backend regardless of --openai-api-url.
// Anthropic uses a dedicated /v1/messages route.
const providerRouting: Record<string, ProviderConfig> = {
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

// -- provider IDs the extension owns -----------------------------------------
const OWNED_PROVIDERS = Object.keys(providerRouting);

// -- helpers -----------------------------------------------------------------

function healthCheck(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request(
      { hostname: host, port, path: "/health", method: "GET", timeout: 2000 },
      (res) => resolve(res.statusCode === 200),
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.end();
  });
}

async function findHeadroom(): Promise<string | null> {
  // Check common locations, then rely on PATH
  const candidates = [
    join(process.env.HOME ?? "/tmp", ".local", "bin", "headroom"),
    "/usr/local/bin/headroom",
    "headroom", // PATH lookup
  ];
  for (const c of candidates) {
    try {
      if (c.includes("/")) {
        await access(c, constants.X_OK);
        return c;
      }
      // For bare name, rely on spawn finding it via PATH
      return c;
    } catch { /* try next */ }
  }
  return null;
}

function proxyLogPath(): string {
  return join(logDir, "headroom-proxy.log");
}

// -- extension ---------------------------------------------------------------

export default function (pi: ExtensionAPI) {
  let ownedChild: { kill: () => void } | null = null;
  let activated = false;

  // Session lifecycle: start or reuse proxy, then register overrides
  pi.on("session_start", async (_event, ctx) => {
    if (disabled) {
      ctx.ui.notify("Headroom proxy: disabled via env", "info");
      return;
    }

    // 1. Health check: reuse healthy proxy
    let healthy = await healthCheck();
    let childProcess: ReturnType<typeof spawn> | null = null;

    if (!healthy) {
      // 3. Spawn proxy
      const headroomBin = await findHeadroom();
      if (!headroomBin) {
        ctx.ui.notify(
          "Headroom: 'headroom' executable not found. Install with: pip install headroom-ai",
          "warning",
        );
        return;
      }

      try {
        const logPath = proxyLogPath();
        mkdirSync(logDir, { recursive: true });
        const logFd = openSync(logPath, "a");
        // Also capture stderr separately for diagnostics
        const errPath = join(logDir, "headroom-proxy.err");
        const errFd = openSync(errPath, "a");

        // Docker wrapper defaults to --host 127.0.0.1 inside container (invisible to port mapping)
        childProcess = spawn(headroomBin, ["proxy", "--host", "0.0.0.0", "--port", String(port), "--no-telemetry", "--openai-api-url", "https://api.deepseek.com"], {
          stdio: ["ignore", logFd, errFd],
          detached: false,
          env: { ...process.env },
        });

        childProcess.on("error", (err) => {
          ctx.ui.notify(`Headroom proxy failed to start: ${err.message}`, "error");
          childProcess = null;
        });

        childProcess.on("exit", (code) => {
          if (ownedChild && code !== null) {
            ctx.ui.notify(`Headroom proxy exited (code ${code})`, "warning");
          }
        });

        ownedChild = childProcess;
      } catch (err) {
        ctx.ui.notify(`Headroom: failed to start proxy: ${err}`, "error");
        return;
      }

      // 4. Wait for readiness
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, HEALTH_INTERVAL_MS));
        healthy = await healthCheck();
        if (healthy) break;
      }

      if (!healthy) {
        const errHint = `(stderr: ${join(logDir, "headroom-proxy.err")})`;
        ctx.ui.notify(
          `Headroom proxy not ready after ${timeoutMs}ms ${errHint}. ` +
          "Pi remains in direct mode.",
          "warning",
        );
        // Clean up orphaned process
        if (childProcess && childProcess.exitCode === null) {
          childProcess.kill();
          ownedChild = null;
        }
        return;
      }
    }

    // 5. Register provider overrides (endpoint + headers only, preserves models/auth)
    for (const [pid, config] of Object.entries(providerRouting)) {
      pi.registerProvider(pid, config);
    }
    activated = true;

    const source = childProcess ? "started" : "reused";
    ctx.ui.notify(`Headroom proxy ${source} on ${host}:${port} — DeepSeek, Anthropic, Codex routed.`, "info");
  });

  // Cleanup: unregister overrides, kill owned process
  pi.on("session_shutdown", async (_event, _ctx) => {
    if (activated) {
      // Unregister provider overrides — restores built-in provider endpoints
      for (const pid of OWNED_PROVIDERS) {
        pi.unregisterProvider(pid);
      }
      activated = false;
    }

    // Kill only the process we spawned
    if (ownedChild) {
      ownedChild.kill();
      ownedChild = null;
    }
  });

  // -- testability: expose state for test assertions -------------------------
  // Expose via extension-internal symbols; tests can import to verify
  const testExports = { disabled, port, host, timeoutMs, proxyUrl, providerRouting };
  return testExports;
}
