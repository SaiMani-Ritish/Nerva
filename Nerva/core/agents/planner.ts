/**
 * Planner agent - decomposes goals into executable steps
 */

import type { Plan, PlanStep } from "./types.js";
import type { ModelAdapter, Prompt } from "../models/types.js";
import { extractJson } from "../models/json.js";

export interface PlannerInput {
  goal: string;
  availableTools: string[];
  /** Tool names with their inputs, for the prompt */
  toolDescriptions?: string;
  signal?: AbortSignal;
  context?: Record<string, unknown>;
}

export interface PlannerConfig {
  maxSteps?: number;
  maxCost?: number;
  maxTimeMs?: number;
}

const PLANNER_SYSTEM_PROMPT = `You plan work for Nerva, an assistant that uses tools on the user's computer. Break the goal into the fewest tool steps that achieve it. Reply with one JSON object.

{
  "steps": [
    {
      "id": 1,
      "action": "short description",
      "tool": "tool name from the list",
      "inputs": { "action": "...", "other inputs": "..." },
      "dependsOn": null
    }
  ]
}

Rules:
1. Only gather what is needed. After the steps run, another assistant reads every result and answers the user, so never add a step just to summarize or explain.
2. Use only the listed tools and inputs. "inputs.action" is required when the tool lists actions.
3. To use the full result of an earlier step inside a later one, write \${step_1.output} and add that id to "dependsOn".
4. To write new text based on a result into a file, first use the "llm" tool to produce the text, then write \${step_N.output}.
5. Only write files, commit or run commands if the user asked for that. Write to the workspace/ folder unless they name another place.
6. Paths are relative to the project. Use "." for the whole project.

Examples:
Goal "what changed this week":
{"steps":[{"id":1,"action":"read recent commits","tool":"git","inputs":{"action":"log","since":"7 days ago"},"dependsOn":null}]}

Goal "what was done recently" (no time given, so use a count):
{"steps":[{"id":1,"action":"read recent commits","tool":"git","inputs":{"action":"log","count":15},"dependsOn":null}]}

Goal "find the TODOs and save them to workspace/todo.md":
{"steps":[{"id":1,"action":"find TODO notes","tool":"fs","inputs":{"action":"grep","pattern":"TODO","path":"."},"dependsOn":null},{"id":2,"action":"save them","tool":"fs","inputs":{"action":"write","path":"workspace/todo.md","content":"\${step_1.output}"},"dependsOn":[1]}]}

Goal "write a summary of README.md to workspace/summary.md":
{"steps":[{"id":1,"action":"read the file","tool":"fs","inputs":{"action":"read","path":"README.md"},"dependsOn":null},{"id":2,"action":"summarize","tool":"llm","inputs":{"instruction":"Summarize this document in a few short paragraphs","text":"\${step_1.output}"},"dependsOn":[1]},{"id":3,"action":"save it","tool":"fs","inputs":{"action":"write","path":"workspace/summary.md","content":"\${step_2.output}"},"dependsOn":[2]}]}`;

const PLAN_SCHEMA = {
  type: "object",
  properties: {
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          action: { type: "string" },
          tool: { type: "string" },
          inputs: { type: "object" },
          dependsOn: { type: ["array", "null"], items: { type: "integer" } },
        },
        required: ["id", "action", "tool", "inputs"],
      },
    },
  },
  required: ["steps"],
};

export class PlannerAgent {
  private config: PlannerConfig;

  constructor(
    private modelAdapter: ModelAdapter,
    config?: PlannerConfig
  ) {
    this.config = {
      maxSteps: config?.maxSteps ?? 20,
      maxCost: config?.maxCost ?? 10.0,
      maxTimeMs: config?.maxTimeMs ?? 300000, // 5 minutes
    };
  }

  /**
   * Create a plan for achieving the goal
   */
  async createPlan(input: PlannerInput): Promise<Plan> {
    const prompt = this.buildPrompt(input);

    const response = await this.modelAdapter.generate(prompt, {
      maxTokens: 2000,
      temperature: 0, // Same goal, same plan
      format: PLAN_SCHEMA,
      signal: input.signal,
    });

    const plan = this.parsePlanResponse(response.text);
    this.normalizeTools(plan, input.availableTools);
    this.validatePlan(plan, input.availableTools);

    return plan;
  }

  /**
   * Parse the LLM response into a Plan object
   */
  private parsePlanResponse(text: string): Plan {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const parsed = extractJson(text) as any;

      // Normalize the response to our Plan type
      return {
        steps: (parsed.steps || []).map((step: Record<string, unknown>) => ({
          id: Number(step.id),
          action: step.action as string,
          tool: step.tool as string,
          inputs: (step.inputs || {}) as Record<string, unknown>,
          rationale: (step.rationale || "") as string,
          dependsOn: toIds(step.dependsOn ?? step.depends_on),
          estimatedTimeMs: (step.estimatedTimeMs ||
            step.estimated_time_ms ||
            1000) as number,
        })),
        totalEstimatedTimeMs:
          parsed.totalEstimatedTimeMs || parsed.total_estimated_time_ms || 0,
        totalEstimatedCost:
          parsed.totalEstimatedCost || parsed.total_estimated_cost || 0,
        parallelizable: parsed.parallelizable ?? false,
        risks: parsed.risks || [],
      };
    } catch (error) {
      throw new Error(
        `Failed to parse plan response: ${error instanceof Error ? error.message : "Unknown error"}`
      );
    }
  }

  /**
   * Models sometimes write "fs.read" for tool "fs" with action "read"
   */
  private normalizeTools(plan: Plan, availableTools: string[]): void {
    for (const step of plan.steps) {
      if (availableTools.includes(step.tool)) continue;
      const [tool, action] = String(step.tool).split(/[.:/]/);
      if (action && availableTools.includes(tool)) {
        step.tool = tool;
        step.inputs.action ??= action;
      }
    }
  }

  /**
   * Validate a plan structure
   */
  private validatePlan(plan: Plan, availableTools: string[]): void {
    const errors: string[] = [];

    // Check step count
    if (plan.steps.length > this.config.maxSteps!) {
      errors.push(
        `Plan has ${plan.steps.length} steps, exceeds max of ${this.config.maxSteps}`
      );
    }

    // Check step IDs are unique
    const stepIds = new Set<number>();
    for (const step of plan.steps) {
      if (stepIds.has(step.id)) {
        errors.push(`Duplicate step ID: ${step.id}`);
      }
      stepIds.add(step.id);
    }

    // Check dependencies reference valid steps
    for (const step of plan.steps) {
      if (step.dependsOn) {
        for (const depId of step.dependsOn) {
          if (!stepIds.has(depId)) {
            errors.push(
              `Step ${step.id} depends on non-existent step ${depId}`
            );
          }
          if (depId >= step.id) {
            errors.push(
              `Step ${step.id} depends on step ${depId} which comes after or is same`
            );
          }
        }
      }
    }

    // Check all tools are available
    const toolSet = new Set(availableTools);
    for (const step of plan.steps) {
      if (!toolSet.has(step.tool)) {
        errors.push(`Step ${step.id} uses unavailable tool: ${step.tool}`);
      }
    }

    // Check cost constraint
    if (
      this.config.maxCost &&
      plan.totalEstimatedCost > this.config.maxCost
    ) {
      errors.push(
        `Estimated cost ${plan.totalEstimatedCost} exceeds max of ${this.config.maxCost}`
      );
    }

    // Check time constraint
    if (
      this.config.maxTimeMs &&
      plan.totalEstimatedTimeMs > this.config.maxTimeMs
    ) {
      errors.push(
        `Estimated time ${plan.totalEstimatedTimeMs}ms exceeds max of ${this.config.maxTimeMs}ms`
      );
    }

    if (errors.length > 0) {
      throw new Error(`Plan validation failed:\n${errors.join("\n")}`);
    }
  }

  /**
   * Build the planning prompt
   */
  private buildPrompt(input: PlannerInput): Prompt {
    const userMessage = JSON.stringify(
      {
        goal: input.goal,
        available_tools: input.toolDescriptions ? undefined : input.availableTools,
        context: {
          ...input.context,
          max_cost: this.config.maxCost,
          max_time_ms: this.config.maxTimeMs,
        },
      },
      null,
      2
    );

    return {
      messages: [
        { role: "system", content: PLANNER_SYSTEM_PROMPT },
        {
          role: "user",
          content: input.toolDescriptions
            ? `Tools:\n${input.toolDescriptions}\n\n${userMessage}`
            : userMessage,
        },
      ],
    };
  }

  /**
   * Check if a plan can be parallelized
   */
  static canParallelize(plan: Plan): boolean {
    // A plan is parallelizable if there exist steps with no dependencies
    // that can run at the same time
    const levels = PlannerAgent.getExecutionLevels(plan);
    return levels.some((level) => level.length > 1);
  }

  /**
   * Get execution levels for parallel execution
   * Each level contains steps that can be executed in parallel
   */
  static getExecutionLevels(plan: Plan): PlanStep[][] {
    const levels: PlanStep[][] = [];
    const completed = new Set<number>();

    while (completed.size < plan.steps.length) {
      const level: PlanStep[] = [];

      for (const step of plan.steps) {
        if (completed.has(step.id)) continue;

        // Check if all dependencies are completed
        const depsComplete =
          !step.dependsOn || step.dependsOn.every((id) => completed.has(id));

        if (depsComplete) {
          level.push(step);
        }
      }

      if (level.length === 0) {
        throw new Error("Circular dependency detected in plan");
      }

      for (const step of level) {
        completed.add(step.id);
      }

      levels.push(level);
    }

    return levels;
  }
}

function toIds(value: unknown): number[] | null {
  if (value === null || value === undefined) return null;
  const ids = (Array.isArray(value) ? value : [value]).map(Number).filter(Number.isFinite);
  return ids.length > 0 ? ids : null;
}
