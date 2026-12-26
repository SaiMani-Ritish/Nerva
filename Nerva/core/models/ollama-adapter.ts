/**
 * Ollama local model adapter
 * Connects to Ollama running locally on port 11434
 */

import type {
  ModelAdapter,
  Prompt,
  GenOptions,
  LLMOutput,
  Embedding,
  ModelCapabilities,
} from "./types.js";
import { readLines, readOllamaError } from "./ollama-http.js";

export interface OllamaAdapterConfig {
  model?: string;
  baseUrl?: string;
  contextLength?: number;
}

/** Thrown when nothing answers at the Ollama address */
export class OllamaConnectionError extends Error {
  constructor(url: string) {
    super(`Can't reach Ollama at ${url}. In Nerva, type /connect to start it`);
    this.name = "OllamaConnectionError";
  }
}

interface OllamaMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface OllamaChatRequest {
  model: string;
  messages: OllamaMessage[];
  stream: boolean;
  think: boolean;
  keep_alive: string;
  format?: "json" | Record<string, unknown>;
  options?: {
    temperature?: number;
    num_predict?: number;
    stop?: string[];
    num_ctx?: number;
  };
}

interface OllamaChatResponse {
  model: string;
  message: {
    role: string;
    content: string;
  };
  done: boolean;
  done_reason?: string;
  error?: string;
  total_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
}

interface OllamaEmbedResponse {
  embedding: number[];
}

export interface OllamaModelInfo {
  name: string;
  sizeBytes: number;
  parameterSize?: string;
  quantization?: string;
  modifiedAt?: string;
  family?: string;
}

interface OllamaTagEntry {
  name: string;
  size: number;
  digest: string;
  modified_at: string;
  details?: {
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
  };
}

/** Default Ollama model used by Nerva */
export const DEFAULT_OLLAMA_MODEL = "gemma4";

/** Context window requested from Ollama; its own default is often smaller */
const DEFAULT_CONTEXT_LENGTH = 8192;

const DEFAULT_URL = "http://127.0.0.1:11434";

export class OllamaAdapter implements ModelAdapter {
  private model: string;
  private baseUrl: string;
  private contextLength: number;

  constructor(config: OllamaAdapterConfig = {}) {
    this.model = config.model || DEFAULT_OLLAMA_MODEL;
    this.baseUrl = config.baseUrl || DEFAULT_URL;
    this.contextLength =
      config.contextLength || Number(process.env.OLLAMA_NUM_CTX) || DEFAULT_CONTEXT_LENGTH;
  }

  /**
   * Get the currently configured model name
   */
  getModel(): string {
    return this.model;
  }

  /**
   * Switch to a different installed model
   */
  setModel(model: string): void {
    this.model = model;
  }

  /**
   * Connect to a different server
   */
  setBaseUrl(url: string): void {
    this.baseUrl = url;
  }

  /**
   * List locally installed models (equivalent of `ollama list`)
   */
  async listModels(): Promise<OllamaModelInfo[]> {
    const response = await this.request("/api/tags");
    const data = (await response.json()) as { models?: OllamaTagEntry[] };

    return (data.models || []).map((m) => ({
      name: m.name,
      sizeBytes: m.size,
      parameterSize: m.details?.parameter_size,
      quantization: m.details?.quantization_level,
      modifiedAt: m.modified_at,
      family: m.details?.family,
    }));
  }

  async generate(prompt: Prompt, options: GenOptions = {}): Promise<LLMOutput> {
    const requestBody: OllamaChatRequest = {
      model: this.model,
      messages: prompt.messages.map(({ role, content }) => ({ role, content })),
      stream: options.onToken !== undefined,
      think: false, // Reasoning models would otherwise spend the token budget thinking
      keep_alive: "15m",
      format: options.format,
      options: {
        temperature: options.temperature ?? 0.7,
        num_predict: options.maxTokens ?? 2048,
        stop: options.stopSequences,
        num_ctx: this.contextLength,
      },
    };

    const response = await this.request("/api/chat", requestBody, options.signal);

    let text = "";
    let last: OllamaChatResponse | undefined;
    if (options.onToken && response.body) {
      for await (const line of readLines(response.body)) {
        last = JSON.parse(line) as OllamaChatResponse;
        if (last.error) throw new Error(`Ollama error: ${last.error}`);
        const piece = last.message?.content ?? "";
        text += piece;
        if (piece) options.onToken(piece);
      }
    } else {
      last = (await response.json()) as OllamaChatResponse;
      text = last.message.content;
    }

    const promptTokens = last?.prompt_eval_count || 0;
    const completionTokens = last?.eval_count || 0;
    return {
      text,
      finishReason: last?.done_reason === "length" ? "length" : "stop",
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      },
      metadata: {
        model: this.model,
        totalDuration: last?.total_duration,
      },
    };
  }

  /**
   * Load the model into memory. The first load can take a minute or more, so
   * the app does this at startup instead of on the first question.
   */
  async warmUp(signal?: AbortSignal): Promise<void> {
    const response = await this.request(
      "/api/chat",
      {
        model: this.model,
        messages: [],
        stream: false,
        keep_alive: "15m",
        // Must match generate(), or Ollama loads the model a second time
        options: { num_ctx: this.contextLength },
      },
      signal
    );
    await response.text();
  }

  async embed(text: string): Promise<Embedding> {
    const response = await this.request("/api/embeddings", {
      model: this.model,
      prompt: text,
    });
    const data = (await response.json()) as OllamaEmbedResponse;
    return {
      vector: data.embedding,
      model: this.model,
    };
  }

  /**
   * GET, or POST when a body is given. Failures become readable errors.
   */
  private async request(
    endpoint: string,
    body?: unknown,
    signal?: AbortSignal
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${endpoint}`, {
        method: body ? "POST" : "GET",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new OllamaConnectionError(this.baseUrl);
    }
    if (!response.ok) {
      throw new Error(`Ollama error: ${await readOllamaError(response)}`);
    }
    return response;
  }

  getCapabilities(): ModelCapabilities {
    return {
      maxContextLength: this.contextLength,
      supportsStreaming: true,
      supportsEmbedding: true,
      costPerToken: 0, // Free!
    };
  }

  /**
   * Check if Ollama is running and model is available
   */
  async checkHealth(): Promise<{ ok: boolean; error?: string }> {
    try {
      const models = await this.listModels();
      const found = models.some((m) => m.name === this.model || m.name === `${this.model}:latest`);
      return found
        ? { ok: true }
        : { ok: false, error: `Model '${this.model}' isn't downloaded` };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }
}
