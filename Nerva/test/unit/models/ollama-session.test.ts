import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "fs";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import * as os from "os";
import * as path from "path";
import { loadSettings } from "../../../core/config/settings.js";
import { normalizeOllamaUrl, resolveModelName } from "../../../core/models/ollama-manager.js";
import { OllamaSession } from "../../../core/models/ollama-session.js";

let home: string;
let server: Server;
let url: string;
let models: string[];

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "nerva-home-"));
  vi.stubEnv("NERVA_HOME", home);
  // Choices are also written to .env in the current folder. Never touch the real one
  vi.spyOn(process, "cwd").mockReturnValue(home);
  for (const name of ["OLLAMA_URL", "OLLAMA_HOST", "OLLAMA_MODEL"]) vi.stubEnv(name, "");
  models = ["nomic-embed-text:latest", "gemma4:e4b"];
  server = createServer((request, response) => {
    if (request.url === "/api/version") return response.end('{"version":"1.2.3"}');
    if (request.url === "/api/tags") {
      return response.end(JSON.stringify({ models: models.map((name) => ({ name, size: 1e9, details: {} })) }));
    }
    if (request.url === "/api/pull") {
      response.write('{"status":"pulling","completed":5,"total":10}\n{"sta');
      return setTimeout(() => {
        models.push("tiny:latest");
        response.end('tus":"success"}\n');
      }, 20);
    }
    response.statusCode = 404;
    return response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(home, { recursive: true, force: true });
});

describe("normalizeOllamaUrl", () => {
  it.each([
    ["localhost", "http://localhost:11434"],
    ["10.0.0.5:9000", "http://10.0.0.5:9000"],
    ["0.0.0.0", "http://127.0.0.1:11434"],
    ["https://ollama.example.com/", "https://ollama.example.com"],
    ["", "http://127.0.0.1:11434"],
  ])("%s", (input, expected) => expect(normalizeOllamaUrl(input)).toBe(expected));

  it("rejects other protocols", () => {
    expect(() => normalizeOllamaUrl("ftp://x")).toThrow();
  });
});

describe("resolveModelName", () => {
  const installed = [{ name: "gemma4:e4b" }, { name: "qwen3:latest" }];
  it.each([["gemma4", "gemma4:e4b"], ["qwen3", "qwen3:latest"], ["gemma4:12b", undefined], ["other", undefined]])(
    "%s", (requested, expected) => expect(resolveModelName(requested, installed)).toBe(expected)
  );
});

describe("OllamaSession", () => {
  it("connects and picks a model that can chat", async () => {
    const session = new OllamaSession({ url, model: "missing" });
    expect(await session.refresh()).toMatchObject({ state: "running", version: "1.2.3" });
    expect(session.ready).toBe(true);
    expect(session.model).toBe("gemma4:e4b");
  });

  it("isn't ready without a model", async () => {
    models = [];
    const session = new OllamaSession({ url });
    await session.refresh();
    expect(session.ready).toBe(false);
  });

  it("remembers the chosen server and model", async () => {
    const session = new OllamaSession({ url: "http://127.0.0.1:1" });
    await session.connect(url);
    await session.useModel("gemma4");
    expect(loadSettings()).toEqual({ ollamaUrl: url, model: "gemma4:e4b" });
  });

  it("updates an existing .env entry and nothing else in the file", async () => {
    const file = path.join(home, ".env");
    await fs.writeFile(file, "A_KEY=1\r\nOLLAMA_MODEL=old\r\nB=2\r\n");
    const session = new OllamaSession({ url });
    await session.useModel("gemma4");
    await session.connect(url);
    expect(await fs.readFile(file, "utf-8")).toBe("A_KEY=1\r\nOLLAMA_MODEL=gemma4:e4b\r\nB=2\r\n");
  });

  it("doesn't create a .env", async () => {
    await new OllamaSession({ url }).useModel("gemma4");
    await expect(fs.access(path.join(home, ".env"))).rejects.toThrow();
  });

  it("keeps the old server if the new one doesn't answer", async () => {
    const session = new OllamaSession({ url });
    await expect(session.connect("http://127.0.0.1:1")).rejects.toThrow("Nothing answered");
    expect(session.manager.getUrl()).toBe(url);
  });

  it("downloads a model with progress", async () => {
    const session = new OllamaSession({ url });
    const progress = vi.fn();
    await session.pull("tiny", progress);
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ completed: 5, total: 10 }));
    expect(await session.useModel("tiny")).toBe("tiny:latest");
  });
});
