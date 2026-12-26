/**
 * Intent parser - converts natural language to structured intent
 */

import type { Intent, Message } from "./types.js";
import type { ModelAdapter, Prompt } from "../models/types.js";
import { extractJson } from "../models/json.js";
import { OllamaConnectionError } from "../models/ollama-adapter.js";

export interface IntentParserConfig {
  confidenceThreshold?: number;
  availableTools?: string[];
}

export interface ParseOptions {
  /** Recent conversation, so follow-ups like "now do the other one" make sense */
  history?: Message[];
  signal?: AbortSignal;
}

const INTENT_SYSTEM_PROMPT = `You sort requests for Nerva, an assistant that can use tools on the user's computer. Reply with one JSON object.

Fields:
- "action": one lowercase verb. Use "chat" when no tool is needed.
- "target": the file, URL, search text or command it acts on, or null
- "parameters": object with extra details, usually {}
- "complexity": "simple" or "complex"
- "confidence": 0 to 1
- "needsClarification": true only if you cannot act without an answer
- "clarificationQuestions": array of strings, usually []

How to choose:
1. Greetings, general knowledge, opinions, writing help, questions about the conversation or about you: action "chat", complexity "simple", confidence 0.95.
2. Anything about the user's files, project, git history or the live web needs tools: complexity "complex". This includes summarizing, comparing, or doing several things.
3. Prefer acting over asking. If a sensible default exists, use it and set needsClarification to false.

Examples:
"hello there" -> {"action":"chat","target":null,"parameters":{},"complexity":"simple","confidence":0.95,"needsClarification":false,"clarificationQuestions":[]}
"what does a mutex do?" -> {"action":"chat","target":"mutex","parameters":{},"complexity":"simple","confidence":0.95,"needsClarification":false,"clarificationQuestions":[]}
"what version is in package.json" -> {"action":"answer","target":"package.json","parameters":{},"complexity":"complex","confidence":0.95,"needsClarification":false,"clarificationQuestions":[]}
"what changed in this repo this week" -> {"action":"summarize","target":"git history","parameters":{},"complexity":"complex","confidence":0.95,"needsClarification":false,"clarificationQuestions":[]}`;

const INTENT_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string" },
    target: { type: ["string", "null"] },
    parameters: { type: "object" },
    complexity: { type: "string", enum: ["simple", "complex"] },
    confidence: { type: "number" },
    needsClarification: { type: "boolean" },
    clarificationQuestions: { type: "array", items: { type: "string" } },
  },
  required: ["action", "target", "complexity", "confidence", "needsClarification"],
};

export class IntentParser {
  private modelAdapter?: ModelAdapter;
  private config: IntentParserConfig;

  constructor(config?: IntentParserConfig, modelAdapter?: ModelAdapter) {
    this.config = {
      confidenceThreshold: config?.confidenceThreshold ?? 0.6,
      availableTools: config?.availableTools ?? [],
    };
    this.modelAdapter = modelAdapter;
  }

  /**
   * Set the model adapter for LLM-based parsing
   */
  setModelAdapter(adapter: ModelAdapter): void {
    this.modelAdapter = adapter;
  }

  /**
   * Parse natural language input into structured intent
   */
  async parse(input: string, options: ParseOptions = {}): Promise<Intent> {
    // If no model adapter, use heuristic parsing
    if (!this.modelAdapter) {
      return this.parseHeuristic(input);
    }

    try {
      return await this.parseLLM(input, options);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      // Fallback to heuristic on LLM failure
      const intent = this.parseHeuristic(input);
      // Asking for details won't help if the real problem is the connection
      if (intent.needsClarification && error instanceof OllamaConnectionError) throw error;
      return intent;
    }
  }

  /**
   * Parse using LLM
   */
  private async parseLLM(input: string, options: ParseOptions): Promise<Intent> {
    const prompt = this.buildPrompt(input, options.history ?? []);

    const response = await this.modelAdapter!.generate(prompt, {
      maxTokens: 500,
      temperature: 0, // Same input, same intent
      format: INTENT_SCHEMA,
      signal: options.signal,
    });

    return this.parseResponse(response.text, input);
  }

  /**
   * Build the LLM prompt
   */
  private buildPrompt(input: string, history: Message[]): Prompt {
    let userMessage = "";
    if (history.length > 0) {
      const recent = history
        .slice(-4)
        .map((m) => `${m.role}: ${m.content.slice(0, 300)}`)
        .join("\n");
      userMessage += `Conversation so far:\n${recent}\n\n`;
    }
    userMessage += `Parse this user input:\n\n"${input}"`;

    if (this.config.availableTools && this.config.availableTools.length > 0) {
      userMessage += `\n\nAvailable tools: ${this.config.availableTools.join(", ")}`;
    }

    return {
      messages: [
        { role: "system", content: INTENT_SYSTEM_PROMPT },
        { role: "user", content: userMessage },
      ],
    };
  }

  /**
   * Parse LLM response into Intent
   */
  private parseResponse(text: string, originalInput: string): Intent {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const parsed = extractJson(text) as any;

      const intent: Intent = {
        action: parsed.action || "unknown",
        target: parsed.target || undefined,
        parameters: parsed.parameters || {},
        complexity: parsed.complexity || "simple",
        confidence: parsed.confidence ?? 0.5,
        needsClarification:
          parsed.needsClarification ||
          parsed.confidence < this.config.confidenceThreshold!,
        clarificationQuestions: parsed.clarificationQuestions || [],
      };

      // Validate confidence threshold
      if (intent.confidence < this.config.confidenceThreshold!) {
        intent.needsClarification = true;
        if (intent.clarificationQuestions!.length === 0) {
          intent.clarificationQuestions = [
            "Could you be more specific about what you want to do?",
          ];
        }
      }

      return intent;
    } catch {
      // If JSON parsing fails, return heuristic result
      return this.parseHeuristic(originalInput);
    }
  }

  /**
   * Heuristic-based parsing (fallback when LLM unavailable)
   */
  parseHeuristic(input: string): Intent {
    const normalized = input.toLowerCase().trim();
    const words = normalized.split(/\s+/);

    // Extract action from first verb-like word
    const action = this.extractAction(words);

    // Extract target (file path, URL, etc.)
    const target = this.extractTarget(input);

    // Classify complexity
    const complexity = this.classifyComplexity(normalized);

    // Extract parameters
    const parameters = this.extractParameters(input);

    // Calculate confidence
    const confidence = this.calculateConfidence(action, target, normalized);

    // Determine if clarification needed
    const needsClarification = confidence < this.config.confidenceThreshold!;

    return {
      action,
      target,
      parameters,
      complexity,
      confidence,
      needsClarification,
      clarificationQuestions: needsClarification
        ? this.generateClarificationQuestions(action, target)
        : [],
    };
  }

  /**
   * Extract action from input words
   */
  private extractAction(words: string[]): string {
    const actionVerbs = [
      // File operations
      "read", "write", "create", "delete", "list", "search", "find", "copy", "move",
      // Web operations
      "fetch", "download", "get", "post",
      // Process operations
      "run", "execute",
      // LLM / general
      "summarize", "explain", "analyze", "plan", "research", "build", "open", "show", "display",
      // Git operations
      "commit", "push", "pull", "diff", "log", "branch", "checkout", "stage", "clone",
      // Docker operations
      "deploy", "container",
      // Code operations
      "refactor", "lint",
      // Clipboard
      "paste", "clipboard",
      // Database
      "query", "select", "insert", "update",
      // PDF
      "pdf", "extract",
      // SSH
      "ssh", "remote",
      // Email
      "email", "send", "mail",
      // Calendar
      "schedule", "meeting", "calendar", "appointment",
      // Image
      "describe", "ocr", "image",
      // Audio
      "transcribe", "speak", "record",
      // Screenshot
      "screenshot", "capture",
    ];

    for (const word of words) {
      if (actionVerbs.includes(word)) {
        return word;
      }
    }

    // Check for common patterns
    if (words.includes("what") || words.includes("how")) {
      return "explain";
    }
    if (words.includes("make") || words.includes("generate")) {
      return "create";
    }

    return "unknown";
  }

  /**
   * Extract target from input
   */
  private extractTarget(input: string): string | undefined {
    // Match file paths
    const pathMatch = input.match(
      /(?:^|\s)((?:\.{0,2}\/)?[\w\-./]+\.\w+)(?:\s|$)/
    );
    if (pathMatch) {
      return pathMatch[1];
    }

    // Match URLs
    const urlMatch = input.match(/(https?:\/\/[^\s]+)/);
    if (urlMatch) {
      return urlMatch[1];
    }

    // Match quoted strings
    const quotedMatch = input.match(/["']([^"']+)["']/);
    if (quotedMatch) {
      return quotedMatch[1];
    }

    // Match directory paths
    const dirMatch = input.match(/(?:^|\s)((?:\.{0,2}\/)?[\w\-./]+\/)(?:\s|$)/);
    if (dirMatch) {
      return dirMatch[1];
    }

    return undefined;
  }

  /**
   * Classify intent complexity
   */
  private classifyComplexity(input: string): "simple" | "complex" {
    const complexPatterns = [
      /and\s+then/i,
      /after\s+that/i,
      /first\s+.+\s+then/i,
      /finally/i,
      /research/i,
      /analyze/i,
      /refactor/i,
      /convert\s+all/i,
      /summarize\s+.+\s+and/i,
      /create\s+a\s+project/i,
      /build\s+.+\s+with/i,
    ];

    for (const pattern of complexPatterns) {
      if (pattern.test(input)) {
        return "complex";
      }
    }

    // Check for multiple actions
    const actionCount = (
      input.match(
        /\b(read|write|create|delete|search|fetch|run|summarize)\b/gi
      ) || []
    ).length;
    if (actionCount > 1) {
      return "complex";
    }

    return "simple";
  }

  /**
   * Extract parameters from input
   */
  private extractParameters(input: string): Record<string, unknown> {
    const params: Record<string, unknown> = {};

    // Extract key=value patterns
    const kvMatches = input.matchAll(/(\w+)\s*=\s*["']?([^"'\s]+)["']?/g);
    for (const match of kvMatches) {
      params[match[1]] = match[2];
    }

    // Extract common flags
    if (/--?recursive|-r\b/i.test(input)) {
      params.recursive = true;
    }
    if (/--?verbose|-v\b/i.test(input)) {
      params.verbose = true;
    }
    if (/--?force|-f\b/i.test(input)) {
      params.force = true;
    }

    // Extract numeric values
    const numMatch = input.match(/\b(\d+)\s*(lines?|bytes?|mb|kb|gb)/i);
    if (numMatch) {
      params.limit = parseInt(numMatch[1], 10);
      params.limitUnit = numMatch[2].toLowerCase();
    }

    return params;
  }

  /**
   * Calculate confidence score
   */
  private calculateConfidence(
    action: string,
    target: string | undefined,
    input: string
  ): number {
    let confidence = 0.3; // Base confidence

    // Known action increases confidence
    if (action !== "unknown") {
      confidence += 0.3;
    }

    // Having a target increases confidence
    if (target) {
      confidence += 0.2;
    }

    // Longer, more specific input increases confidence
    if (input.length > 20) {
      confidence += 0.1;
    }

    // Question marks reduce confidence (might need explanation)
    if (input.includes("?")) {
      confidence -= 0.1;
    }

    return Math.min(1, Math.max(0, confidence));
  }

  /**
   * Generate clarification questions
   */
  private generateClarificationQuestions(
    action: string,
    target: string | undefined
  ): string[] {
    const questions: string[] = [];

    if (action === "unknown") {
      questions.push("What would you like me to do?");
    }

    if (!target) {
      if (["read", "write", "create", "delete"].includes(action)) {
        questions.push("Which file or directory?");
      } else if (["fetch", "download", "get"].includes(action)) {
        questions.push("What URL should I access?");
      } else if (["run", "execute"].includes(action)) {
        questions.push("What command should I run?");
      }
    }

    if (questions.length === 0) {
      questions.push("Could you provide more details?");
    }

    return questions;
  }
}
