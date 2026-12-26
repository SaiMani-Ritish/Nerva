/**
 * Nerva Agents Tour - planner, executor and summarizer, without the kernel
 */

import { ExecutorAgent } from "../../core/agents/executor.js";
import { PlannerAgent } from "../../core/agents/planner.js";
import { SummarizerAgent } from "../../core/agents/summarizer.js";
import { loadConfig } from "../../core/config/index.js";
import { isReadOnly } from "../../core/kernel/approvals.js";
import { OllamaSession } from "../../core/models/ollama-session.js";
import { FilesystemTool } from "../../core/tools/fs.js";

const session = new OllamaSession();
await session.refresh();
if (!session.ready) throw new Error("No model available. Run: nerva doctor");

const { policies } = await loadConfig();
const fs = new FilesystemTool(policies.filesystem);

// Planner: turn a goal into steps
const plan = await new PlannerAgent(session.adapter).createPlan({
  goal: "read docs/first-principles.md",
  availableTools: ["fs"],
  toolDescriptions: `- fs: ${fs.description}\n    action (read | list | search | grep, required)\n    path (string, required)`,
});
// Small models sometimes leave the action out of the inputs
for (const step of plan.steps) step.inputs.action ??= "read";
console.log("Plan");
for (const step of plan.steps) console.log(`  ${step.id}. ${step.tool} ${JSON.stringify(step.inputs)}`);

// Executor: run the steps. This one only allows reading
const executor = new ExecutorAgent({
  getTool: (name) => (name === "fs" ? fs : undefined),
  execute: async (_name, inputs) => {
    const result = await fs.execute(inputs);
    if (!result.success) throw new Error(result.error?.message);
    return result.output;
  },
  authorize: async (name, inputs) => {
    if (!isReadOnly(name, String(inputs.action), inputs)) throw new Error("Read-only example");
  },
});
console.log("\nProgress");
const { results } = await executor.executePlan(plan, (update) => {
  if (update.type === "progress") console.log(`  step ${update.stepId}: ${update.status}`);
});

// Summarizer: shorten what came back
const text = results.map((r) => (r.success ? String(r.output) : `Failed: ${r.error}`)).join("\n");
const { summary } = await new SummarizerAgent(session.adapter).summarize({ text, level: "brief" });
console.log(`\nSummary\n${summary}`);
