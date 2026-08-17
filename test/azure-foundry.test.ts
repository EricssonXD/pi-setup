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
  readAzureFoundrySettings,
  writeAzureFoundryModels,
} from "../extensions/azure-foundry.ts";

const BASE_URL = "https://example.openai.azure.com/openai/v1";
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function temporarySettingsPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "azure-foundry-"));
  temporaryDirectories.push(directory);
  return join(directory, "settings.json");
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
  it("maps unique valid settings entries to Chat Completions models", () => {
    const models = configuredAzureFoundryModels(["deploy-a", "deploy-b", "deploy-a", " bad ", 42], BASE_URL);
    assert.deepEqual(models.map(({ id }) => id), ["deploy-a", "deploy-b"]);
    assert.deepEqual(models.map(({ provider, api, baseUrl }) => ({ provider, api, baseUrl })), [
      { provider: AZURE_FOUNDRY_PROVIDER_ID, api: "openai-completions", baseUrl: BASE_URL },
      { provider: AZURE_FOUNDRY_PROVIDER_ID, api: "openai-completions", baseUrl: BASE_URL },
    ]);
  });

  it("lists deployments before stored credentials resolve the Azure endpoint", () => {
    assert.deepEqual(configuredAzureFoundryModels(["deploy-a"]).map(({ id, baseUrl }) => ({ id, baseUrl })), [
      { id: "deploy-a", baseUrl: "" },
    ]);
    for (const id of ["", " leading", "trailing ", "line\nbreak", "x".repeat(257), 42]) assert.equal(isSafeModelId(id), false);
  });

  it("preserves unrelated settings and writes a deduplicated deployment list", async () => {
    const path = await temporarySettingsPath();
    await writeFile(path, JSON.stringify({ theme: "dark", azureFoundry: { region: "eastus" } }), "utf8");
    await writeAzureFoundryModels(["deploy-a", "deploy-a", " bad ", "deploy-b"], path);

    assert.deepEqual(await readAzureFoundrySettings(path), {
      theme: "dark",
      azureFoundry: { region: "eastus", models: ["deploy-a", "deploy-b"] },
    });
    assert.match(await readFile(path, "utf8"), /\n$/);
  });

  it("rejects malformed settings rather than overwriting them", async () => {
    const path = await temporarySettingsPath();
    await writeFile(path, "[]", "utf8");
    await assert.rejects(writeAzureFoundryModels(["deploy-a"], path), /settings\.json must contain an object/);
  });
});
