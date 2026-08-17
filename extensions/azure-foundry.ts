import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  createProvider,
  openAICompletionsApi,
  type ApiKeyAuth,
  type Model,
  type Provider,
} from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const AZURE_FOUNDRY_PROVIDER_ID = "azure-foundry";
export const AZURE_FOUNDRY_BASE_URL_ENV = "AZURE_FOUNDRY_BASE_URL";
const AZURE_FOUNDRY_API_KEY_ENV = "AZURE_FOUNDRY_API_KEY";
const MAX_MODEL_ID_LENGTH = 256;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;
const ALLOWED_HOST_SUFFIXES = [".openai.azure.com", ".services.ai.azure.com"];
const SETTINGS_PATH = join(homedir(), ".pi", "agent", "settings.json");

// ponytail: deployment metadata stays user-managed until Azure exposes a usable catalog API.
const MODEL_DEFAULTS = {
  reasoning: false,
  input: ["text"] as const,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
};

type Settings = Record<string, unknown> & {
  azureFoundry?: { models?: unknown };
};

export function normalizeAzureFoundryBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid Azure Foundry base URL");
  }

  const path = url.pathname.replace(/\/+$/u, "");
  if (
    url.protocol !== "https:" ||
    !ALLOWED_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix)) ||
    url.username || url.password || url.port || url.search || url.hash || path !== "/openai/v1"
  ) {
    throw new Error("Invalid Azure Foundry base URL: expected https://<resource>.openai.azure.com/openai/v1 or https://<resource>.services.ai.azure.com/openai/v1");
  }

  url.pathname = path;
  return url.toString().replace(/\/$/u, "");
}

export function isSafeModelId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= MAX_MODEL_ID_LENGTH && id.trim() === id && !CONTROL_CHARACTERS.test(id);
}

export function configuredAzureFoundryModels(ids: unknown, baseUrl?: string): Model<"openai-completions">[] {
  if (!Array.isArray(ids)) return [];
  const normalizedBaseUrl = baseUrl ? normalizeAzureFoundryBaseUrl(baseUrl) : "";
  return [...new Set(ids.filter(isSafeModelId))].map((id) => ({
    id,
    name: id,
    api: "openai-completions",
    provider: AZURE_FOUNDRY_PROVIDER_ID,
    baseUrl: normalizedBaseUrl,
    ...MODEL_DEFAULTS,
    input: [...MODEL_DEFAULTS.input],
    cost: { ...MODEL_DEFAULTS.cost },
  }));
}

function parseAzureFoundrySettings(value: unknown): Settings {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) return value as Settings;
  throw new Error("settings.json must contain an object");
}

function readSettingsFromDisk(): Settings {
  try {
    return parseAzureFoundrySettings(JSON.parse(readFileSync(SETTINGS_PATH, "utf8")));
  } catch {
    return {};
  }
}

export async function readAzureFoundrySettings(path = SETTINGS_PATH): Promise<Settings> {
  try {
    return parseAzureFoundrySettings(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Could not read ${path}: settings.json must contain an object`);
  }
}

export async function writeAzureFoundryModels(models: string[], path = SETTINGS_PATH): Promise<void> {
  const settings = await readAzureFoundrySettings(path);
  settings.azureFoundry = { ...settings.azureFoundry, models: [...new Set(models.filter(isSafeModelId))] };
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.azure-foundry.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  await rename(temporaryPath, path);
}

export function createAzureFoundryProvider(configuredBaseUrl?: string, configuredModels: unknown = []): Provider<"openai-completions"> {
  const initialBaseUrl = configuredBaseUrl === undefined ? undefined : normalizeAzureFoundryBaseUrl(configuredBaseUrl);
  const apiKeyAuth: ApiKeyAuth = {
    name: "Azure Foundry API key",
    login: async (interaction) => {
      const baseUrl = normalizeAzureFoundryBaseUrl(await interaction.prompt({ type: "text", message: "Enter Azure Foundry base URL", placeholder: "https://<resource>.services.ai.azure.com/openai/v1" }));
      const key = await interaction.prompt({ type: "secret", message: "Enter Azure Foundry API key" });
      interaction.signal.throwIfAborted();
      return { type: "api_key", key, env: { [AZURE_FOUNDRY_BASE_URL_ENV]: baseUrl } };
    },
    resolve: async ({ ctx, credential, signal }) => {
      const baseUrlValue = credential?.env?.[AZURE_FOUNDRY_BASE_URL_ENV] ?? await ctx.env(AZURE_FOUNDRY_BASE_URL_ENV) ?? configuredBaseUrl;
      const key = credential?.key ?? await ctx.env(AZURE_FOUNDRY_API_KEY_ENV);
      signal.throwIfAborted();
      if (!baseUrlValue || !key) return undefined;
      const baseUrl = normalizeAzureFoundryBaseUrl(baseUrlValue);
      return { auth: { apiKey: key, baseUrl }, env: { [AZURE_FOUNDRY_BASE_URL_ENV]: baseUrl }, source: credential ? "stored credential" : AZURE_FOUNDRY_API_KEY_ENV };
    },
  };
  return createProvider<"openai-completions">({
    id: AZURE_FOUNDRY_PROVIDER_ID,
    name: "Azure Foundry",
    baseUrl: initialBaseUrl,
    auth: { apiKey: apiKeyAuth },
    models: configuredAzureFoundryModels(configuredModels, initialBaseUrl),
    api: openAICompletionsApi(),
  });
}

export default function azureFoundryExtension(pi: ExtensionAPI): void {
  pi.registerProvider(createAzureFoundryProvider(
    process.env[AZURE_FOUNDRY_BASE_URL_ENV],
    readSettingsFromDisk().azureFoundry?.models,
  ));
  pi.registerCommand("azure-foundry", {
    description: "Add or remove Azure Foundry deployment names",
    handler: async (_args, ctx) => {
      let models = (await readAzureFoundrySettings()).azureFoundry?.models;
      models = Array.isArray(models) ? models.filter(isSafeModelId) : [];
      while (true) {
        const add = "Add deployment";
        const done = "Done";
        const choice = await ctx.ui.select("Azure Foundry deployments", [add, ...models.map((id) => `Remove: ${id}`), done]);
        if (!choice || choice === done) return;
        if (choice === add) {
          const id = await ctx.ui.input("Azure Foundry deployment name", "e.g. gpt-4o-production");
          if (!id) continue;
          if (!isSafeModelId(id)) {
            ctx.ui.notify("Deployment names must be non-empty, trimmed, and at most 256 characters.", "error");
            continue;
          }
          models = [...new Set([...models, id])];
        } else {
          models = models.filter((id) => choice !== `Remove: ${id}`);
        }
        await writeAzureFoundryModels(models);
        ctx.ui.notify("Saved Azure Foundry deployments. Reloading…", "info");
        await ctx.reload();
        return;
      }
    },
  });
}
