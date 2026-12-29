/**
 * Ollama session - the connection the app is using right now: which server,
 * which model, and whether it is ready to answer.
 */

import { loadSettings, saveSettings, updateEnvFile } from "../config/settings.js";
import { DEFAULT_OLLAMA_MODEL, OllamaAdapter, type OllamaModelInfo } from "./ollama-adapter.js";
import {
  OllamaManager,
  resolveModelName,
  type OllamaStatus,
  type PullProgress,
} from "./ollama-manager.js";

export class OllamaSession {
  /** Where Nerva read .env. The current folder can change later */
  private readonly startFolder = process.cwd();
  readonly manager: OllamaManager;
  readonly adapter: OllamaAdapter;
  /** True once the server is up and the model is downloaded */
  ready = false;

  constructor(options: { url?: string; model?: string } = {}) {
    const settings = loadSettings();
    this.manager = new OllamaManager(
      options.url || process.env.OLLAMA_URL || process.env.OLLAMA_HOST || settings.ollamaUrl
    );
    this.adapter = new OllamaAdapter({
      baseUrl: this.manager.getUrl(),
      model:
        options.model || process.env.OLLAMA_MODEL || settings.model || DEFAULT_OLLAMA_MODEL,
    });
  }

  get model(): string {
    return this.adapter.getModel();
  }

  /**
   * Check the server and settle on a model. If the preferred one isn't
   * downloaded, use another that is, so there is something to talk to.
   */
  async refresh(): Promise<OllamaStatus> {
    const status = await this.manager.status();
    const model =
      resolveModelName(this.model, status.models) ??
      status.models.find((m) => !isEmbeddingModel(m))?.name;
    if (model) this.adapter.setModel(model);
    this.ready = status.state === "running" && model !== undefined;
    return status;
  }

  start(): Promise<void> {
    return this.manager.start();
  }

  /** Load the model into memory so the first answer isn't slow */
  warmUp(signal?: AbortSignal): Promise<void> {
    return this.adapter.warmUp(signal);
  }

  /** Switch to another server, if it answers, and remember it */
  async connect(url: string): Promise<OllamaStatus> {
    const previous = this.manager.getUrl();
    this.manager.setUrl(url);
    const status = await this.manager.status();
    if (status.state !== "running") {
      const failed = this.manager.getUrl();
      this.manager.setUrl(previous);
      throw new Error(`Nothing answered at ${failed}`);
    }
    this.adapter.setBaseUrl(this.manager.getUrl());
    await saveSettings({ ollamaUrl: this.manager.getUrl() });
    await updateEnvFile(this.startFolder, "OLLAMA_URL", this.manager.getUrl());
    return this.refresh();
  }

  /** Switch model and remember it. Returns the full name, e.g. "gemma4:e4b" */
  async useModel(requested: string): Promise<string> {
    const { models } = await this.manager.status();
    const name = resolveModelName(requested, models);
    if (!name) {
      throw new Error(`${requested} isn't downloaded. Get it with: /pull ${requested}`);
    }
    this.adapter.setModel(name);
    this.ready = true;
    await saveSettings({ model: name });
    await updateEnvFile(this.startFolder, "OLLAMA_MODEL", name);
    return name;
  }

  pull(
    model: string,
    onProgress?: (progress: PullProgress) => void,
    signal?: AbortSignal
  ): Promise<void> {
    return this.manager.pull(model, onProgress, signal);
  }
}

/** Embedding models can't chat */
export function isEmbeddingModel(model: OllamaModelInfo): boolean {
  return /embed|minilm|\bbge\b/i.test(model.name) || /bert/i.test(model.family ?? "");
}
