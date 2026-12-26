/**
 * Approvals - decides which tool calls need the user's go-ahead.
 *
 * Only calls listed here as read-only run freely. Everything else asks, so a
 * new tool or action is safe by default.
 */

import { existsSync } from "fs";

export type ApprovalDecision = "allow" | "always" | "deny";

export interface ApprovalRequest {
  tool: string;
  operation: string;
  /** One line, e.g. "Write workspace/todo.md" */
  title: string;
  /** What exactly will happen: file content, message, and so on */
  details: string[];
  /** "Always allow" covers later calls with the same key, for this session */
  key: string;
  /** What "always" would cover, e.g. "all file writes" */
  scope: string;
}

export type ApprovalHandler = (request: ApprovalRequest) => Promise<ApprovalDecision>;

const READ_ONLY: Record<string, string[]> = {
  fs: ["read", "list", "search", "grep"],
  web: ["search", "fetch"],
  git: ["status", "diff", "log", "branch"],
  code: ["analyze", "explain", "dependencies", "complexity", "refactor"],
  clipboard: ["read"],
  docker: ["ps", "images", "logs"],
  database: ["query", "tables", "schema", "connect"],
  pdf: ["read", "extract", "metadata", "summarize"],
  email: ["read", "list", "search"],
  calendar: ["list", "today", "week"],
  image: ["analyze", "describe", "ocr", "compare"],
  audio: ["transcribe", "analyze"],
};

export function isReadOnly(
  tool: string,
  operation: string,
  inputs: Record<string, unknown>
): boolean {
  if (tool === "llm") return true; // Only produces text
  if (!READ_ONLY[tool]?.includes(operation)) return false;
  // These become changes when given extra inputs
  if (tool === "git" && operation === "branch") return !inputs.branch;
  if (tool === "web" && operation === "fetch") {
    const method = String(inputs.method ?? "GET").toUpperCase();
    return method === "GET" && !inputs.body && !inputs.headers;
  }
  return true;
}

export function commandLine(inputs: Record<string, unknown>): string {
  const args = Array.isArray(inputs.args) ? inputs.args.map(String) : [];
  return [
    String(inputs.command ?? ""),
    ...args.map((arg) => (arg === "" || /\s/.test(arg) ? `"${arg}"` : arg)),
  ].join(" ");
}

export function describeCall(
  tool: string,
  operation: string,
  inputs: Record<string, unknown>
): ApprovalRequest {
  const base = {
    tool,
    operation,
    key: `${tool}.${operation}`,
    scope: `every ${tool} ${operation}`,
  };

  if (tool === "fs" && operation === "write") {
    return {
      ...base,
      title: `${existsSync(String(inputs.path)) ? "Replace" : "Write"} ${inputs.path}`,
      details: String(inputs.content ?? "").replace(/\n$/, "").split("\n"),
      scope: "all file writes",
    };
  }
  if (tool === "process") {
    const line = commandLine(inputs);
    return {
      ...base,
      title: `Run ${line}`,
      details: inputs.cwd ? [`in ${inputs.cwd}`] : [],
      key: `process:${inputs.cwd ?? ""}:${line}`,
      scope: "this exact command",
    };
  }
  if (tool === "git" && operation === "commit") {
    return { ...base, title: "Commit staged changes", details: [String(inputs.message ?? "")] };
  }

  const details = Object.entries(inputs)
    .filter(([name, value]) => name !== "action" && value !== undefined)
    .flatMap(([name, value]) =>
      `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`.split("\n")
    );
  return { ...base, title: `${tool} ${operation}`, details };
}

/** Short description of a call for progress lines, e.g. "git log 7 days ago" */
export function summarizeCall(tool: string, inputs: Record<string, unknown>): string {
  if (tool === "process") return `run ${commandLine(inputs)}`;
  if (tool === "llm") return `think: ${inputs.instruction ?? ""}`;
  const operation = String(inputs.action ?? "");
  const verb = tool === "fs" ? operation : `${tool} ${operation}`;
  const subject = ["pattern", "query", "url", "since", "message", "ref", "path", "branch"]
    .filter((name) => inputs[name] !== undefined && inputs[name] !== "")
    .map((name) =>
      name === "pattern" || name === "query" || name === "message"
        ? `"${inputs[name]}"`
        : name === "path" && inputs.pattern !== undefined
          ? `in ${inputs[name]}`
          : String(inputs[name])
    )
    .join(" ");
  return `${verb} ${subject}`.trim();
}
