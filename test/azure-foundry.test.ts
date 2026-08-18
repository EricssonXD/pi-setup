import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  AZURE_FOUNDRY_PROVIDER_ID,
  configuredAzureFoundryModels,
  isSafeModelId,
  normalizeAzureFoundryBaseUrl,
  readAzureFoundryModelOverride,
  readAzureFoundrySettings,
  writeAzureFoundryModelOverride,
  writeAzureFoundryModels,
} from "../extensions/azure-foundry.ts";

const BASE_URL = "https://example.openai.azure.com/openai/v1";
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function temporaryPath(name: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "azure-foundry-"));
  temporaryDirectories.push(directory);
  return join(directory, name);
}

describe("Azure Foundry base URL validation", () => {
  it("normalizes both documented host forms", () => {
    assert.equal(normalizeAzureFoundryBaseUrl(`${BASE_URL}/`), BASE_URL);
    assert.equal(normalizeAzureFoundryBaseUrl("https://example.services.ai.azure.com/openai/v1///"), "https://example.services.ai.azure.com/openai/v1");
  });

  it("rejects endpoints that could send credentials elsewhere", () => {
    for (const url of ["http://example.openai.azure.com/openai/v1", "https://evil.example/openai/v1", "https://user:pass@example.openai.azure.com/openai/v1", "https://example.openai.azure.com:8443/openai/v1", "https://example.openai.azure.com/openai/v1?api-version=v1", "https://example.openai.azure.com/openai/deployments/demo"]) {
      assert.throws(() => normalizeAzureFoundryBaseUrl(url), /Azure Foundry base URL/);
    }
  });
});

describe("Azure Foundry configured deployments", () => {
  it("maps unknown deployment names to Chat Completions models", () => {
    const models = configuredAzureFoundryModels(["deploy-a", "deploy-b", "deploy-a", " bad ", 42], BASE_URL);
    assert.deepEqual(models.map(({ id }) => id), ["deploy-a", "deploy-b"]);
    assert.deepEqual(models.map(({ provider, api, baseUrl, reasoning }) => ({ provider, api, baseUrl, reasoning })), [
      { provider: AZURE_FOUNDRY_PROVIDER_ID, api: "openai-completions", baseUrl: BASE_URL, reasoning: true },
      { provider: AZURE_FOUNDRY_PROVIDER_ID, api: "openai-completions", baseUrl: BASE_URL, reasoning: true },
    ]);
  });

  it("reuses built-in metadata for an exact deployment name", () => {
    const [model] = configuredAzureFoundryModels(["gpt-5.6-sol"], BASE_URL);
    assert.deepEqual({
      api: model.api,
      reasoning: model.reasoning,
      name: model.name,
      input: model.input,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      thinkingLevelMap: model.thinkingLevelMap,
      compat: model.compat,
    }, {
      api: "azure-openai-responses",
      reasoning: true,
      name: "GPT-5.6 Sol",
      input: ["text", "image"],
      contextWindow: 1_050_000,
      maxTokens: 128_000,
      thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" },
      compat: { supportsOpenAIGrammarTools: true },
    });
  });

  it("lists deployments before stored credentials resolve the Azure endpoint", () => {
    assert.deepEqual(configuredAzureFoundryModels(["deploy-a"]).map(({ id, baseUrl }) => ({ id, baseUrl })), [
      { id: "deploy-a", baseUrl: "" },
    ]);
    for (const id of ["", " leading", "trailing ", "line\nbreak", "x".repeat(257), 42]) assert.equal(isSafeModelId(id), false);
  });

  it("preserves unrelated settings and writes a deduplicated deployment list", async () => {
    const path = await temporaryPath("settings.json");
    await writeFile(path, JSON.stringify({ theme: "dark", azureFoundry: { region: "eastus" } }), "utf8");
    await writeAzureFoundryModels(["deploy-a", "deploy-a", " bad ", "deploy-b"], path);

    assert.deepEqual(await readAzureFoundrySettings(path), {
      theme: "dark",
      azureFoundry: { region: "eastus", models: ["deploy-a", "deploy-b"] },
    });
    assert.match(await readFile(path, "utf8"), /\n$/);
  });

  it("rejects malformed settings rather than overwriting them", async () => {
    const path = await temporaryPath("settings.json");
    await writeFile(path, "[]", "utf8");
    await assert.rejects(writeAzureFoundryModels(["deploy-a"], path), /settings\.json must contain an object/);
  });

  it("rejects malformed model configuration rather than overwriting it", async () => {
    const path = await temporaryPath("models.json");
    await writeFile(path, "[]", "utf8");
    await assert.rejects(writeAzureFoundryModelOverride("deploy-a", { reasoning: true }, path), /models\.json must contain an object/);
    assert.equal(await readFile(path, "utf8"), "[]");
  });

  it("writes model overrides without replacing unrelated configuration", async () => {
    const path = await temporaryPath("models.json");
    await writeFile(path, JSON.stringify({
      providers: {
        openai: { modelOverrides: { existing: { contextWindow: 42 } } },
        "azure-foundry": {
          baseUrl: "https://example.invalid",
          modelOverrides: {
            "deploy-a": { name: "Custom name", reasoning: false },
            "deploy-b": { input: ["text"] },
          },
        },
      },
    }), "utf8");

    const override = await readAzureFoundryModelOverride("deploy-a", path);
    override.input = ["text", "image"];
    override.contextWindow = 200_000;
    await writeAzureFoundryModelOverride("deploy-a", override, path);

    const config = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(config.providers.openai, { modelOverrides: { existing: { contextWindow: 42 } } });
    assert.deepEqual(config.providers["azure-foundry"], {
      baseUrl: "https://example.invalid",
      modelOverrides: {
        "deploy-a": { name: "Custom name", reasoning: false, input: ["text", "image"], contextWindow: 200_000 },
        "deploy-b": { input: ["text"] },
      },
    });
  });

  it("removes an empty Azure Foundry provider override", async () => {
    const path = await temporaryPath("models.json");
    await writeFile(path, JSON.stringify({ providers: { openai: { baseUrl: "https://example.invalid" }, "azure-foundry": {} } }), "utf8");
    await writeAzureFoundryModelOverride("deploy-a", {}, path);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
      providers: { openai: { baseUrl: "https://example.invalid" } },
    });

    await writeFile(path, JSON.stringify({ providers: { "azure-foundry": {} } }), "utf8");
    await writeAzureFoundryModelOverride("deploy-a", {}, path);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { providers: {} });
  });
});
