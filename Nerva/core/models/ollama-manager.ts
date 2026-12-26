/**
 * Ollama manager - finds, starts and connects to Ollama, and downloads models,
 * so users never have to leave Nerva to set it up.
 */

import { spawn } from "child_process";
import { existsSync } from "fs";
import * as os from "os";
import * as path from "path";
import { OllamaAdapter, type OllamaModelInfo } from "./ollama-adapter.js";
import { readLines, readOllamaError } from "./ollama-http.js";

export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
export const OLLAMA_DOWNLOAD_URL = "https://ollama.com/download";

export type OllamaState = "running" | "stopped" | "not-installed" | "unreachable";

export interface OllamaStatus {
  /** "unreachable" means a remote server that Nerva cannot start itself */
  state: OllamaState;
  url: string;
  version?: string;
  models: OllamaModelInfo[];
}

export interface PullProgress {
  status: string;
  completed?: number;
  total?: number;
}

export interface RecommendedModel {
  name: string;
  size: string;
  note: string;
}

/** Download sizes from the Ollama registry, December 2026 */
export const RECOMMENDED_MODELS: RecommendedModel[] = [
  { name: "gemma4:e4b", size: "6.6 GB", note: "best results · 8 GB+ memory" },
  { name: "qwen3:4b", size: "2.5 GB", note: "good balance" },
  { name: "llama3.2:3b", size: "2.0 GB", note: "light" },
  { name: "qwen2.5:1.5b", size: "1.0 GB", note: "smallest · basic answers" },
];

/**
 * Turn what people type ("localhost", "10.0.0.5:11434", "0.0.0.0") into a URL
 */
export function normalizeOllamaUrl(input: string): string {
  const text = input.trim().replace(/\/+$/, "");
  if (!text) return DEFAULT_OLLAMA_URL;

  const hasScheme = /^https?:\/\//i.test(text);
  if (!hasScheme && text.includes("://")) {
    throw new Error(`'${input}' is not an http address`);
  }
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `http://${text}`);
  } catch {
    throw new Error(`'${input}' is not a valid address`);
  }
  // 0.0.0.0 is a listen address, not somewhere to connect to
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  const port = url.port || (hasScheme ? "" : "11434");
  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.hostname}${port ? `:${port}` : ""}${pathname}`;
}

/**
 * Match a requested model to an installed one: exact, then ":latest",
 * then any variant of the same family ("gemma4" finds "gemma4:e4b")
 */
export function resolveModelName(
  requested: string,
  installed: Pick<OllamaModelInfo, "name">[]
): string | undefined {
  const names = installed.map((m) => m.name);
  if (names.includes(requested)) return requested;
  if (requested.includes(":")) return undefined;
  if (names.includes(`${requested}:latest`)) return `${requested}:latest`;
  return names.find((name) => name.split(":")[0] === requested);
}

export class OllamaManager {
  private url: string;

  constructor(url: string = DEFAULT_OLLAMA_URL) {
    this.url = normalizeOllamaUrl(url);
  }

  getUrl(): string {
    return this.url;
  }

  setUrl(url: string): void {
    this.url = normalizeOllamaUrl(url);
  }

  /** True if the configured server is this computer */
  isLocal(): boolean {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(this.url).hostname);
  }

  async status(): Promise<OllamaStatus> {
    const version = await this.version();
    if (version !== undefined) {
      const models = await new OllamaAdapter({ baseUrl: this.url }).listModels();
      return { state: "running", url: this.url, version, models };
    }
    const state = !this.isLocal()
      ? "unreachable"
      : this.findBinary()
        ? "stopped"
        : "not-installed";
    return { state, url: this.url, models: [] };
  }

  /** Server version, or undefined if nothing is answering */
  private async version(): Promise<string | undefined> {
    try {
      const response = await fetch(`${this.url}/api/version`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return undefined;
      const data = (await response.json()) as { version?: string };
      return data.version ?? "unknown";
    } catch {
      return undefined;
    }
  }

  /** Locate the ollama program, checking PATH and the usual install folders */
  findBinary(): string | undefined {
    const file = process.platform === "win32" ? "ollama.exe" : "ollama";
    const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
    if (process.platform === "win32") {
      if (process.env.LOCALAPPDATA) {
        dirs.push(path.join(process.env.LOCALAPPDATA, "Programs", "Ollama"));
      }
    } else {
      dirs.push(
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/usr/bin",
        path.join(os.homedir(), ".local", "bin"),
        "/Applications/Ollama.app/Contents/Resources"
      );
    }
    return dirs.map((dir) => path.join(dir, file)).find((candidate) => existsSync(candidate));
  }

  /**
   * Start the Ollama server and wait until it answers.
   * It runs in the background and keeps running after Nerva exits.
   */
  async start(timeoutMs = 60_000): Promise<void> {
    if ((await this.version()) !== undefined) return;
    if (!this.isLocal()) {
      throw new Error(`${this.url} is another computer. Start Ollama there, then reconnect`);
    }
    const binary = this.findBinary();
    if (!binary) {
      throw new Error(`Ollama isn't installed. Get it from ${OLLAMA_DOWNLOAD_URL}`);
    }

    const child = spawn(binary, ["serve"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, OLLAMA_HOST: new URL(this.url).host },
    });
    let failure: string | undefined;
    child.once("error", (error) => (failure = error.message));
    child.once("exit", (code) => (failure = `it exited with code ${code}`));
    child.unref();

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ((await this.version()) !== undefined) return;
      if (failure) throw new Error(`Ollama didn't start: ${failure}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw new Error("Ollama didn't answer in time. Try running: ollama serve");
  }

  /** Download a model, reporting progress as it goes */
  async pull(
    model: string,
    onProgress?: (progress: PullProgress) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const response = await fetch(`${this.url}/api/pull`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, stream: true }),
      signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`Couldn't download ${model}: ${await readOllamaError(response)}`);
    }

    let finished = false;
    for await (const line of readLines(response.body)) {
      const update = JSON.parse(line) as PullProgress & { error?: string };
      if (update.error) throw new Error(`Couldn't download ${model}: ${update.error}`);
      if (update.status === "success") finished = true;
      onProgress?.(update);
    }
    if (!finished) throw new Error(`Download of ${model} stopped early. Run it again to resume`);
  }
}
