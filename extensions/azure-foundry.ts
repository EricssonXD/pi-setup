import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  azureOpenAIResponsesApi,
  createProvider,
  getModel,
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
const MODELS_PATH = join(homedir(), ".pi", "agent", "models.json");

// ponytail: exact deployment names reuse Pi metadata; aliases stay user-managed via modelOverrides.
const MODEL_DEFAULTS = {
  reasoning: true,
  input: ["text"] as const,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
};

type JsonObject = Record<string, unknown>;
type Settings = JsonObject & {
  azureFoundry?: { models?: unknown };
};

function asObject(value: unknown, message: string): JsonObject {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) return value as JsonObject;
  throw new Error(message);
}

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

type AzureFoundryApi = "azure-openai-responses" | "openai-completions";

export function configuredAzureFoundryModels(ids: unknown, baseUrl?: string): Model<AzureFoundryApi>[] {
  if (!Array.isArray(ids)) return [];
  const normalizedBaseUrl = baseUrl ? normalizeAzureFoundryBaseUrl(baseUrl) : "";
  return [...new Set(ids.filter(isSafeModelId))].map((id) => {
    const known = getModel("azure-openai-responses", id) ?? getModel("openai", id);
    return {
      id,
      name: known?.name ?? id,
      api: known ? "azure-openai-responses" : "openai-completions",
      provider: AZURE_FOUNDRY_PROVIDER_ID,
      baseUrl: normalizedBaseUrl,
      reasoning: known?.reasoning ?? MODEL_DEFAULTS.reasoning,
      input: [...(known?.input ?? MODEL_DEFAULTS.input)],
      cost: { ...(known?.cost ?? MODEL_DEFAULTS.cost) },
      contextWindow: known?.contextWindow ?? MODEL_DEFAULTS.contextWindow,
      maxTokens: known?.maxTokens ?? MODEL_DEFAULTS.maxTokens,
      ...(known?.thinkingLevelMap && { thinkingLevelMap: { ...known.thinkingLevelMap } }),
      ...(known?.compat && { compat: { ...known.compat } }),
    };
  });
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

async function readModelsConfig(path: string): Promise<JsonObject> {
  try {
    return asObject(JSON.parse(await readFile(path, "utf8")), "models.json must contain an object");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Could not read ${path}: models.json must contain an object`);
  }
}

export async function readAzureFoundryModelOverride(id: string, path = MODELS_PATH): Promise<JsonObject> {
  const config = await readModelsConfig(path);
  const providers = config.providers === undefined ? {} : asObject(config.providers, "models.json providers must contain an object");
  const provider = providers[AZURE_FOUNDRY_PROVIDER_ID] === undefined ? {} : asObject(providers[AZURE_FOUNDRY_PROVIDER_ID], "azure-foundry provider config must contain an object");
  const overrides = provider.modelOverrides === undefined ? {} : asObject(provider.modelOverrides, "azure-foundry modelOverrides must contain an object");
  return overrides[id] === undefined ? {} : { ...asObject(overrides[id], `Override for ${id} must contain an object`) };
}

export async function writeAzureFoundryModelOverride(id: string, override: JsonObject, path = MODELS_PATH): Promise<void> {
  if (!isSafeModelId(id)) throw new Error("Invalid Azure Foundry deployment name");
  const config = await readModelsConfig(path);
  const providers = config.providers === undefined ? {} : asObject(config.providers, "models.json providers must contain an object");
  const provider = providers[AZURE_FOUNDRY_PROVIDER_ID] === undefined ? {} : asObject(providers[AZURE_FOUNDRY_PROVIDER_ID], "azure-foundry provider config must contain an object");
  const overrides = provider.modelOverrides === undefined ? {} : asObject(provider.modelOverrides, "azure-foundry modelOverrides must contain an object");
  const nextOverrides = { ...overrides };
  if (Object.keys(override).length > 0) nextOverrides[id] = override;
  else delete nextOverrides[id];

  const nextProvider = { ...provider };
  if (Object.keys(nextOverrides).length > 0) nextProvider.modelOverrides = nextOverrides;
  else delete nextProvider.modelOverrides;
  const nextProviders = { ...providers };
  if (Object.keys(nextProvider).length > 0) nextProviders[AZURE_FOUNDRY_PROVIDER_ID] = nextProvider;
  else delete nextProviders[AZURE_FOUNDRY_PROVIDER_ID];
  config.providers = nextProviders;

  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.azure-foundry.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  await rename(temporaryPath, path);
}

export function createAzureFoundryProvider(configuredBaseUrl?: string, configuredModels: unknown = []): Provider<AzureFoundryApi> {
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
  return createProvider<AzureFoundryApi>({
    id: AZURE_FOUNDRY_PROVIDER_ID,
    name: "Azure Foundry",
    baseUrl: initialBaseUrl,
    auth: { apiKey: apiKeyAuth },
    models: configuredAzureFoundryModels(configuredModels, initialBaseUrl),
    api: {
      "azure-openai-responses": azureOpenAIResponsesApi(),
      "openai-completions": openAICompletionsApi(),
    },
  });
}

export default function azureFoundryExtension(pi: ExtensionAPI): void {
  pi.registerProvider(createAzureFoundryProvider(
    process.env[AZURE_FOUNDRY_BASE_URL_ENV],
    readSettingsFromDisk().azureFoundry?.models,
  ));
  pi.registerCommand("azure-foundry", {
    description: "Manage Azure Foundry deployments and model metadata",
    handler: async (_args, ctx) => {
      let models = (await readAzureFoundrySettings()).azureFoundry?.models;
      models = Array.isArray(models) ? models.filter(isSafeModelId) : [];
      while (true) {
        const add = "Add deployment";
        const done = "Done";
        const choice = await ctx.ui.select("Azure Foundry deployments", [add, ...models, done]);
        if (!choice || choice === done) return;
        if (choice === add) {
          const id = await ctx.ui.input("Azure Foundry deployment name", "e.g. gpt-4o-production");
          if (!id) continue;
          if (!isSafeModelId(id)) {
            ctx.ui.notify("Deployment names must be non-empty, trimmed, and at most 256 characters.", "error");
            continue;
          }
          await writeAzureFoundryModels([...new Set([...models, id])]);
          ctx.ui.notify("Saved Azure Foundry deployment. Reloading…", "info");
          await ctx.reload();
          return;
        }

        const configure = "Configure metadata";
        const remove = "Remove deployment";
        const action = await ctx.ui.select(choice, [configure, remove, "Back"]);
        if (action === remove) {
          await writeAzureFoundryModels(models.filter((id) => id !== choice));
          ctx.ui.notify("Removed Azure Foundry deployment. Reloading…", "info");
          await ctx.reload();
          return;
        }
        if (action !== configure) continue;

        const automatic = configuredAzureFoundryModels([choice])[0]!;
        const override = await readAzureFoundryModelOverride(choice);
        const has = (key: string) => Object.hasOwn(override, key);
        const current = (key: string) => has(key) ? override[key] : `automatic (${String(automatic[key as keyof typeof automatic])})`;
        const parameter = async (key: string, label: string, edit: () => Promise<void>) => {
          const action = await ctx.ui.select(`${label}: ${String(current(key))}`, ["Modify", "Reset to automatic", "Back"]);
          if (action === "Reset to automatic") delete override[key];
          else if (action !== "Modify") return false;
          else await edit();
          await writeAzureFoundryModelOverride(choice, override);
          return true;
        };

        while (true) {
          const action = await ctx.ui.select(`Metadata for ${choice}`, [
            `Name: ${String(current("name"))}`,
            `API: ${String(current("api"))}`,
            `Input: ${Array.isArray(current("input")) ? (current("input") as string[]).join(", ") : String(current("input"))}`,
            `Reasoning: ${String(current("reasoning"))}`,
            `Context window: ${String(current("contextWindow"))}`,
            `Maximum output: ${String(current("maxTokens"))}`,
            "Reset all overrides",
            "Back",
          ]);
          if (!action || action === "Back") break;
          if (action === "Reset all overrides") {
            for (const key of ["name", "api", "input", "reasoning", "contextWindow", "maxTokens"]) delete override[key];
            await writeAzureFoundryModelOverride(choice, override);
            continue;
          }

          const key = action.split(":", 1)[0];
          if (key === "Name") await parameter("name", "Name", async () => {
            const value = await ctx.ui.input("Model display name", String(current("name")));
            if (value) override.name = value;
          });
          else if (key === "API") await parameter("api", "API", async () => {
            const value = await ctx.ui.select("Transport API", ["azure-openai-responses", "openai-completions", "Back"]);
            if (value !== "Back") override.api = value;
          });
          else if (key === "Input") await parameter("input", "Input", async () => {
            const value = await ctx.ui.select("Image input", ["Text only", "Text and image", "Back"]);
            if (value !== "Back") override.input = value === "Text and image" ? ["text", "image"] : ["text"];
          });
          else if (key === "Reasoning") await parameter("reasoning", "Reasoning", async () => {
            const value = await ctx.ui.select("Reasoning", ["Enabled", "Disabled", "Back"]);
            if (value !== "Back") override.reasoning = value === "Enabled";
          });
          else if (key === "Context window" || key === "Maximum output") {
            const parameterKey = key === "Context window" ? "contextWindow" : "maxTokens";
            await parameter(parameterKey, key, async () => {
              while (true) {
                const value = await ctx.ui.input(`${key} (positive whole number)`, String(current(parameterKey)));
                if (/^\d+$/u.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0) {
                  override[parameterKey] = Number(value);
                  break;
                }
                ctx.ui.notify("Enter a positive whole number.", "error");
              }
            });
          }
        }
        ctx.ui.notify("Saved model metadata. Reloading…", "info");
        await ctx.reload();
        return;
      }
    },
  });
}
