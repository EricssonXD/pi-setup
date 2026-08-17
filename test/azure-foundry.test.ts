import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  createModels,
  InMemoryCredentialStore,
  InMemoryModelsStore,
  type FetchFunction,
} from "@earendil-works/pi-ai";
import azureFoundryExtension, {
  AZURE_FOUNDRY_BASE_URL_ENV,
  AZURE_FOUNDRY_PROVIDER_ID,
  createAzureFoundryProvider,
  fetchAzureFoundryModels,
  normalizeAzureFoundryBaseUrl,
  parseAzureFoundryModels,
} from "../extensions/azure-foundry.ts";

const BASE_URL = "https://example.openai.azure.com/openai/v1";
const OTHER_BASE_URL = "https://other.services.ai.azure.com/openai/v1";
const API_KEY = "test-secret-key";
const originalBaseUrl = process.env[AZURE_FOUNDRY_BASE_URL_ENV];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function modelList(...ids: string[]) {
  return {
    object: "list",
    data: ids.map((id) => ({ id, object: "model", created: 1, owned_by: "azure" })),
  };
}

afterEach(() => {
  if (originalBaseUrl === undefined) delete process.env[AZURE_FOUNDRY_BASE_URL_ENV];
  else process.env[AZURE_FOUNDRY_BASE_URL_ENV] = originalBaseUrl;
});

describe("Azure Foundry base URL validation", () => {
  it("normalizes both documented host forms", () => {
    assert.equal(
      normalizeAzureFoundryBaseUrl("https://example.openai.azure.com/openai/v1/"),
      BASE_URL,
    );
    assert.equal(
      normalizeAzureFoundryBaseUrl("https://example.services.ai.azure.com/openai/v1///"),
      "https://example.services.ai.azure.com/openai/v1",
    );
  });

  it("rejects endpoints that could send credentials elsewhere", () => {
    const invalid = [
      "http://example.openai.azure.com/openai/v1",
      "https://evil.example/openai/v1",
      "https://user:pass@example.openai.azure.com/openai/v1",
      "https://example.openai.azure.com:8443/openai/v1",
      "https://example.openai.azure.com/openai/v1?api-version=v1",
      "https://example.openai.azure.com/openai/v1#models",
      "https://example.openai.azure.com/openai/deployments/demo",
    ];

    for (const url of invalid) {
      assert.throws(() => normalizeAzureFoundryBaseUrl(url), /Azure Foundry base URL/);
    }
  });
});

describe("Azure Foundry model parsing", () => {
  it("maps unique deployment IDs to Pi Chat Completions models", () => {
    const models = parseAzureFoundryModels(modelList("deploy-a", "deploy-b", "deploy-a"), BASE_URL);

    assert.deepEqual(models.map(({ id }) => id), ["deploy-a", "deploy-b"]);
    assert.deepEqual(
      models.map(({ provider, api, baseUrl, input, reasoning }) => ({ provider, api, baseUrl, input, reasoning })),
      [
        {
          provider: AZURE_FOUNDRY_PROVIDER_ID,
          api: "openai-completions",
          baseUrl: BASE_URL,
          input: ["text"],
          reasoning: false,
        },
        {
          provider: AZURE_FOUNDRY_PROVIDER_ID,
          api: "openai-completions",
          baseUrl: BASE_URL,
          input: ["text"],
          reasoning: false,
        },
      ],
    );
  });

  it("skips unsafe IDs without altering valid deployment names", () => {
    const payload = {
      data: [
        { id: "valid-deployment" },
        { id: "" },
        { id: " surrounded " },
        { id: "line\nbreak" },
        { id: "x".repeat(257) },
        { id: 42 },
        {},
      ],
    };

    assert.deepEqual(parseAzureFoundryModels(payload, BASE_URL).map(({ id }) => id), ["valid-deployment"]);
  });

  it("accepts an empty catalog and rejects malformed top-level payloads", () => {
    assert.deepEqual(parseAzureFoundryModels({ data: [] }, BASE_URL), []);
    for (const payload of [null, [], {}, { data: null }, { data: {} }]) {
      assert.throws(() => parseAzureFoundryModels(payload, BASE_URL), /malformed model list/);
    }
  });
});

describe("Azure Foundry model discovery", () => {
  it("requests /models with bearer auth, cancellation, and redirects disabled", async () => {
    const controller = new AbortController();
    let request: { url: string; init?: RequestInit } | undefined;
    const fakeFetch: FetchFunction = async (input, init) => {
      request = { url: String(input), init };
      return jsonResponse(modelList("deploy-a"));
    };

    const models = await fetchAzureFoundryModels(BASE_URL, API_KEY, controller.signal, fakeFetch);

    assert.equal(models[0]?.id, "deploy-a");
    assert.equal(request?.url, `${BASE_URL}/models`);
    assert.equal(new Headers(request?.init?.headers).get("authorization"), `Bearer ${API_KEY}`);
    assert.equal(request?.init?.redirect, "error");
    assert.equal(request?.init?.signal, controller.signal);
  });

  it("rejects an untrusted base URL again at the credential-bearing fetch boundary", async () => {
    let called = false;
    const fakeFetch: FetchFunction = async () => {
      called = true;
      return jsonResponse(modelList("deploy-a"));
    };

    await assert.rejects(
      fetchAzureFoundryModels("https://evil.example/openai/v1", API_KEY, new AbortController().signal, fakeFetch),
      /Invalid Azure Foundry base URL/,
    );
    assert.equal(called, false);
  });

  it("returns secret-free errors for redirects and upstream failures", async () => {
    for (const status of [302, 401, 403, 404, 429, 500]) {
      const fakeFetch: FetchFunction = async () => new Response(`raw-body-${API_KEY}`, { status });
      await assert.rejects(
        fetchAzureFoundryModels(BASE_URL, API_KEY, new AbortController().signal, fakeFetch),
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          assert.match(message, new RegExp(String(status)));
          assert.doesNotMatch(message, /test-secret-key|raw-body/);
          return true;
        },
      );
    }
  });

  it("rejects invalid JSON as a malformed model list", async () => {
    const fakeFetch: FetchFunction = async () => new Response("{", { status: 200 });
    await assert.rejects(
      fetchAzureFoundryModels(BASE_URL, API_KEY, new AbortController().signal, fakeFetch),
      /malformed model list/,
    );
  });

  it("redacts secrets from transport failures", async () => {
    const fakeFetch: FetchFunction = async () => {
      throw new Error(`transport echoed ${API_KEY}`);
    };

    await assert.rejects(
      fetchAzureFoundryModels(BASE_URL, API_KEY, new AbortController().signal, fakeFetch),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /request failed/);
        assert.doesNotMatch(message, /test-secret-key/);
        return true;
      },
    );
  });

  it("does not start a request when already cancelled", async () => {
    const controller = new AbortController();
    controller.abort(new DOMException("cancelled", "AbortError"));
    let called = false;
    const fakeFetch: FetchFunction = async () => {
      called = true;
      return jsonResponse(modelList("deploy-a"));
    };

    await assert.rejects(
      fetchAzureFoundryModels(BASE_URL, API_KEY, controller.signal, fakeFetch),
      (error: unknown) => error instanceof DOMException && error.name === "AbortError",
    );
    assert.equal(called, false);
  });
});

describe("Azure Foundry Pi provider integration", () => {
  it("refreshes from environment auth and retains the last good catalog on failure", async () => {
    let shouldFail = false;
    let authorization: string | null = null;
    const fakeFetch: FetchFunction = async (_input, init) => {
      authorization = new Headers(init?.headers).get("authorization");
      if (shouldFail) throw new Error("network down");
      return jsonResponse(modelList("deploy-a", "deploy-b"));
    };
    const runtime = createModels({
      modelsStore: new InMemoryModelsStore(),
      authContext: {
        env: async (name) => name === "AZURE_FOUNDRY_API_KEY" ? API_KEY : undefined,
        fileExists: async () => false,
      },
    });
    runtime.setProvider(createAzureFoundryProvider(BASE_URL, fakeFetch));

    const first = await runtime.refresh();
    assert.equal(first.errors.size, 0);
    assert.equal(authorization, `Bearer ${API_KEY}`);
    assert.deepEqual(runtime.getModels(AZURE_FOUNDRY_PROVIDER_ID).map(({ id }) => id), ["deploy-a", "deploy-b"]);

    shouldFail = true;
    const second = await runtime.refresh();
    assert.equal(second.errors.has(AZURE_FOUNDRY_PROVIDER_ID), true);
    assert.deepEqual(runtime.getModels(AZURE_FOUNDRY_PROVIDER_ID).map(({ id }) => id), ["deploy-a", "deploy-b"]);
  });

  it("prefers a stored Pi API key over environment auth", async () => {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify(AZURE_FOUNDRY_PROVIDER_ID, async () => ({
      type: "api_key",
      key: "stored-secret-key",
    }));
    let authorization: string | null = null;
    const fakeFetch: FetchFunction = async (_input, init) => {
      authorization = new Headers(init?.headers).get("authorization");
      return jsonResponse(modelList("deploy-a"));
    };
    const runtime = createModels({
      credentials,
      modelsStore: new InMemoryModelsStore(),
      authContext: {
        env: async (name) => name === "AZURE_FOUNDRY_API_KEY" ? "environment-secret-key" : undefined,
        fileExists: async () => false,
      },
    });
    runtime.setProvider(createAzureFoundryProvider(BASE_URL, fakeFetch));

    await runtime.refresh();
    assert.equal(authorization, "Bearer stored-secret-key");
  });

  it("does not expose a catalog cached for a different Azure resource", async () => {
    const store = new InMemoryModelsStore();
    const authContext = {
      env: async (name: string) => name === "AZURE_FOUNDRY_API_KEY" ? API_KEY : undefined,
      fileExists: async () => false,
    };
    const runtimeA = createModels({ modelsStore: store, authContext });
    runtimeA.setProvider(createAzureFoundryProvider(BASE_URL, async () => jsonResponse(modelList("resource-a"))));
    await runtimeA.refresh();

    const runtimeB = createModels({ modelsStore: store, authContext });
    runtimeB.setProvider(createAzureFoundryProvider(OTHER_BASE_URL, async () => jsonResponse(modelList("resource-b"))));
    await runtimeB.refresh({ allowNetwork: false });
    assert.deepEqual(runtimeB.getModels(AZURE_FOUNDRY_PROVIDER_ID), []);

    await runtimeB.refresh();
    assert.deepEqual(runtimeB.getModels(AZURE_FOUNDRY_PROVIDER_ID).map(({ id }) => id), ["resource-b"]);
  });

  it("stores the base URL and API key entered through Pi login", async () => {
    const credentials = new InMemoryCredentialStore();
    const runtime = createModels({ credentials, modelsStore: new InMemoryModelsStore() });
    runtime.setProvider(createAzureFoundryProvider(undefined, async () => jsonResponse(modelList("deploy-a"))));
    const prompts: string[] = [];

    await runtime.login(AZURE_FOUNDRY_PROVIDER_ID, "api_key", {
      prompt: async ({ type, message }) => {
        prompts.push(`${type}:${message}`);
        return type === "text" ? `${BASE_URL}/` : API_KEY;
      },
      notify: () => {},
    });

    assert.deepEqual(prompts, [
      "text:Enter Azure Foundry base URL",
      "secret:Enter Azure Foundry API key",
    ]);
    assert.deepEqual(await credentials.read(AZURE_FOUNDRY_PROVIDER_ID), {
      type: "api_key",
      key: API_KEY,
      env: { [AZURE_FOUNDRY_BASE_URL_ENV]: BASE_URL },
    });
    assert.equal((await runtime.getAuth(AZURE_FOUNDRY_PROVIDER_ID))?.auth.baseUrl, BASE_URL);

    const restarted = createModels({ credentials, modelsStore: new InMemoryModelsStore() });
    restarted.setProvider(createAzureFoundryProvider());
    assert.equal((await restarted.getAuth(AZURE_FOUNDRY_PROVIDER_ID))?.auth.baseUrl, BASE_URL);
  });

  it("registers the provider even when no base URL is configured", () => {
    delete process.env[AZURE_FOUNDRY_BASE_URL_ENV];
    const registered: Array<{ id?: string }> = [];

    azureFoundryExtension({ registerProvider: (provider: { id?: string }) => registered.push(provider) } as never);

    assert.deepEqual(registered.map(({ id }) => id), [AZURE_FOUNDRY_PROVIDER_ID]);
  });
});
