import {
  createProvider,
  openAICompletionsApi,
  type ApiKeyAuth,
  type FetchFunction,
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

// ponytail: /models has no capabilities; use models.json overrides until Azure exposes them.
const MODEL_DEFAULTS = {
  reasoning: false,
  input: ["text"] as const,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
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
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    path !== "/openai/v1"
  ) {
    throw new Error(
      "Invalid Azure Foundry base URL: expected https://<resource>.openai.azure.com/openai/v1 or https://<resource>.services.ai.azure.com/openai/v1",
    );
  }

  url.pathname = path;
  return url.toString().replace(/\/$/u, "");
}

function isSafeModelId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= MAX_MODEL_ID_LENGTH &&
    id.trim() === id &&
    !CONTROL_CHARACTERS.test(id)
  );
}

export function parseAzureFoundryModels(
  payload: unknown,
  baseUrl: string,
): Model<"openai-completions">[] {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !Array.isArray((payload as { data?: unknown }).data)
  ) {
    throw new Error("Azure Foundry returned a malformed model list");
  }

  const ids = new Set<string>();
  for (const entry of (payload as { data: unknown[] }).data) {
    if (typeof entry !== "object" || entry === null) continue;
    const id = (entry as { id?: unknown }).id;
    if (isSafeModelId(id)) ids.add(id);
  }

  return [...ids].map((id) => ({
    id,
    name: id,
    api: "openai-completions",
    provider: AZURE_FOUNDRY_PROVIDER_ID,
    baseUrl,
    ...MODEL_DEFAULTS,
    input: [...MODEL_DEFAULTS.input],
    cost: { ...MODEL_DEFAULTS.cost },
  }));
}

function discoveryError(status: number): Error {
  const reason =
    status >= 300 && status < 400
      ? "redirect rejected"
      : status === 401 || status === 403
        ? "authentication failed"
        : status === 404
          ? "models endpoint not found"
          : status === 429
            ? "rate limited"
            : status >= 500
              ? "service unavailable"
              : "request rejected";
  return new Error(
    `Azure Foundry model discovery failed: ${reason} (HTTP ${status})`,
  );
}

export async function fetchAzureFoundryModels(
  baseUrl: string,
  apiKey: string,
  signal: AbortSignal,
  fetchImpl: FetchFunction = globalThis.fetch,
): Promise<Model<"openai-completions">[]> {
  signal.throwIfAborted();
  const normalizedBaseUrl = normalizeAzureFoundryBaseUrl(baseUrl);

  let response: Response;
  try {
    response = await fetchImpl(`${normalizedBaseUrl}/models`, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      redirect: "error",
      signal,
    });
  } catch {
    signal.throwIfAborted();
    throw new Error("Azure Foundry model discovery failed: request failed");
  }

  if (!response.ok) throw discoveryError(response.status);

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Azure Foundry returned a malformed model list");
  }
  return parseAzureFoundryModels(payload, normalizedBaseUrl);
}

export function createAzureFoundryProvider(
  configuredBaseUrl?: string,
  fetchImpl: FetchFunction = globalThis.fetch,
): Provider<"openai-completions"> {
  let activeBaseUrl = configuredBaseUrl === undefined
    ? undefined
    : normalizeAzureFoundryBaseUrl(configuredBaseUrl);
  const apiKeyAuth: ApiKeyAuth = {
    name: "Azure Foundry API key",
    login: async (interaction) => {
      const baseUrl = normalizeAzureFoundryBaseUrl(await interaction.prompt({
        type: "text",
        message: "Enter Azure Foundry base URL",
        placeholder: "https://<resource>.services.ai.azure.com/openai/v1",
      }));
      const key = await interaction.prompt({
        type: "secret",
        message: "Enter Azure Foundry API key",
      });
      interaction.signal.throwIfAborted();
      activeBaseUrl = baseUrl;
      return {
        type: "api_key",
        key,
        env: { [AZURE_FOUNDRY_BASE_URL_ENV]: baseUrl },
      };
    },
    resolve: async ({ ctx, credential, signal }) => {
      const baseUrlValue = credential?.env?.[AZURE_FOUNDRY_BASE_URL_ENV]
        ?? await ctx.env(AZURE_FOUNDRY_BASE_URL_ENV)
        ?? configuredBaseUrl;
      const key = credential?.key ?? await ctx.env(AZURE_FOUNDRY_API_KEY_ENV);
      signal.throwIfAborted();
      if (!baseUrlValue || !key) return undefined;
      activeBaseUrl = normalizeAzureFoundryBaseUrl(baseUrlValue);
      return {
        auth: { apiKey: key, baseUrl: activeBaseUrl },
        env: { [AZURE_FOUNDRY_BASE_URL_ENV]: activeBaseUrl },
        source: credential ? "stored credential" : AZURE_FOUNDRY_API_KEY_ENV,
      };
    },
  };
  const provider = createProvider<"openai-completions">({
    id: AZURE_FOUNDRY_PROVIDER_ID,
    name: "Azure Foundry",
    baseUrl: activeBaseUrl,
    auth: { apiKey: apiKeyAuth },
    models: [],
    fetchModels: ({ credential, signal }) => {
      if (credential?.type !== "api_key" || !credential.key) {
        throw new Error("Azure Foundry API key is not configured");
      }
      const baseUrl = normalizeAzureFoundryBaseUrl(
        credential.env?.[AZURE_FOUNDRY_BASE_URL_ENV] ?? "",
      );
      activeBaseUrl = baseUrl;
      return fetchAzureFoundryModels(
        baseUrl,
        credential.key,
        signal,
        fetchImpl,
      );
    },
    api: openAICompletionsApi(),
  });

  return {
    ...provider,
    getModels: () => activeBaseUrl === undefined
      ? []
      : provider.getModels().filter((model) => model.baseUrl === activeBaseUrl),
  };
}

export default function azureFoundryExtension(pi: ExtensionAPI): void {
  pi.registerProvider(createAzureFoundryProvider(process.env[AZURE_FOUNDRY_BASE_URL_ENV]));
}
