/**
 * Workflows - ready-made tasks with fixed steps, so they behave the same way
 * every time. In the shell they are slash commands; on the CLI, subcommands.
 */

import type { PlanStep } from "../agents/types.js";
import { step } from "./commands.js";

export interface Workflow {
  id: string;
  description: string;
  steps: PlanStep[];
  /** What to do with the results. Omit to show them as they are (no model) */
  instruction?: string;
  /** If every step returns its text here, there is nothing to do */
  empty: { outputs: string[]; message: string };
}

export const WORKFLOWS: Workflow[] = [
  {
    id: "review",
    description: "Review your uncommitted changes",
    steps: [step(1, "git", { action: "diff", ref: "HEAD", condensed: true })],
    instruction:
      "Review this diff like a careful senior engineer. Lines starting with - were removed and lines starting with + were added. " +
      "Start with one sentence on what the change does. Then list real problems only (bugs, security, missing error handling), " +
      "naming the file for each. If you see no problems, say so plainly. Do not invent issues.",
    empty: { outputs: ["No changes"], message: "Nothing to review: there are no uncommitted changes." },
  },
  {
    id: "changes",
    description: "Summarize the last 7 days of commits",
    steps: [step(1, "git", { action: "log", since: "7 days ago" })],
    instruction:
      "Summarize what changed in this repository over the last week. Group related commits into a few short bullets.",
    empty: { outputs: ["No commits found"], message: "No commits in the last 7 days." },
  },
  {
    id: "standup",
    description: "Write a standup update from recent work",
    steps: [
      step(1, "git", { action: "log", since: "1 day ago" }),
      step(2, "git", { action: "status" }),
    ],
    instruction:
      "Write a short standup update in first person with two sections: Done (from the commits) and In progress (from the uncommitted files). " +
      "Use only what is shown.",
    empty: {
      outputs: ["No commits found", "Working tree clean"],
      message: "Nothing to report: no commits in the last day and no uncommitted work.",
    },
  },
  {
    id: "todos",
    description: "List TODO and FIXME notes in the code",
    steps: [step(1, "fs", { action: "grep", pattern: "\\b(TODO|FIXME|HACK)\\b", path: "." })],
    empty: { outputs: ["Nothing found."], message: "No TODO, FIXME or HACK notes found." },
  },
];

export function findWorkflow(id: string): Workflow | undefined {
  return WORKFLOWS.find((workflow) => workflow.id === id.replace(/^\//, ""));
}
