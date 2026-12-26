/**
 * Git tool — version control operations via git CLI
 */

import { execFile } from "child_process";
import type { Tool, ToolResult } from "./types.js";

export interface GitInput {
  action:
    | "status"
    | "commit"
    | "push"
    | "pull"
    | "diff"
    | "log"
    | "branch"
    | "checkout"
    | "add"
    | "clone";
  message?: string;
  branch?: string;
  remote?: string;
  path?: string;
  count?: number;
  url?: string;
  since?: string;
  ref?: string;
  /** Shorten a diff for a model to read. See condenseDiff() */
  condensed?: boolean;
}

export interface GitPolicy {
  allowPush: boolean;
  allowForcePush: boolean;
  allowedRemotes: string[];
  maxLogCount: number;
}

export class GitTool implements Tool {
  name = "git";
  description = "Git version control for the current repository";
  parameters = {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["status", "commit", "push", "pull", "diff", "log", "branch", "checkout", "add", "clone"],
        description: "Git operation to perform",
      },
      message: { type: "string", description: "Commit message" },
      branch: { type: "string", description: "Branch name" },
      remote: { type: "string", description: "Remote name (default: origin)" },
      path: { type: "string", description: "File path for add/diff" },
      count: { type: "number", description: "Number of log entries (default: 10)" },
      since: { type: "string", description: "Only log commits after this, e.g. '7 days ago'" },
      ref: { type: "string", description: "Commit to diff against; HEAD includes staged changes" },
      url: { type: "string", description: "Repository URL for clone" },
    },
    required: ["action"],
  };

  constructor(private policy: GitPolicy) {}

  /**
   * Throw if policy forbids this call. Runs before the user is asked to approve.
   */
  async check(input: unknown): Promise<void> {
    const gi = (input ?? {}) as GitInput;
    if (gi.action === "push" && !this.policy.allowPush) {
      throw new Error("Push is disabled by policy");
    }
    // A value starting with "-" would be read by git as an option
    for (const field of ["branch", "remote", "path", "url", "ref", "since"] as const) {
      if (typeof gi[field] === "string" && gi[field].startsWith("-")) {
        throw new Error(`Invalid ${field}: '${gi[field]}'`);
      }
    }
    if ((gi.action === "push" || gi.action === "pull") && gi.remote) {
      if (!this.policy.allowedRemotes.includes(gi.remote)) {
        throw new Error(`Remote '${gi.remote}' is not allowed by policy`);
      }
    }
  }

  async execute(input: unknown): Promise<ToolResult> {
    const startTime = Date.now();
    const gi = input as GitInput;

    try {
      if (!gi.action) throw new Error("Missing required parameter: action");
      await this.check(gi);

      let output: unknown;

      switch (gi.action) {
        case "status":
          output = (await this.run(["status", "--short"])) || "Working tree clean";
          break;
        case "add":
          output =
            (await this.run(["add", "--", gi.path || "."])) || `Staged ${gi.path || "all changes"}`;
          break;
        case "commit":
          if (!gi.message) throw new Error("Missing required parameter: message");
          output = await this.run(["commit", "-m", gi.message]);
          break;
        case "push":
          if (!this.policy.allowPush) throw new Error("Push is disabled by policy");
          output = await this.run(["push", gi.remote || "origin", gi.branch || "HEAD"]);
          break;
        case "pull":
          output = await this.run(["pull", gi.remote || "origin", gi.branch || ""]);
          break;
        case "diff":
          output = gi.condensed
            ? await this.condensedDiff(gi.ref)
            : (await this.run([
                "diff",
                ...(gi.ref ? [gi.ref] : []),
                ...(gi.path ? ["--", gi.path] : []),
              ])) || "No changes";
          break;
        case "log": {
          const fallback = gi.since ? this.policy.maxLogCount : 10;
          const count = Math.max(
            1,
            Math.min(Math.floor(Number(gi.count)) || fallback, this.policy.maxLogCount)
          );
          output =
            (await this.run([
              "log",
              `-${count}`,
              "--date=short",
              "--pretty=format:%h %ad %an: %s",
              ...(gi.since ? [`--since=${gi.since}`] : []),
              ...(gi.path ? ["--", gi.path] : []),
            ])) || "No commits found";
          break;
        }
        case "branch":
          output = gi.branch
            ? await this.run(["branch", gi.branch])
            : await this.run(["branch", "-a"]);
          break;
        case "checkout":
          if (!gi.branch) throw new Error("Missing required parameter: branch");
          output = await this.run(["checkout", gi.branch]);
          break;
        case "clone":
          if (!gi.url) throw new Error("Missing required parameter: url");
          output = await this.run(["clone", gi.url, gi.path || ""]);
          break;
        default:
          throw new Error(`Unknown git action: ${gi.action}`);
      }

      return { success: true, output, metadata: { duration_ms: Date.now() - startTime } };
    } catch (error) {
      return {
        success: false,
        error: { code: "GIT_ERROR", message: (error as Error).message, recoverable: true },
        metadata: { duration_ms: Date.now() - startTime },
      };
    }
  }

  /** A diff of the user's own work: no dependencies, build output or lockfiles */
  private async condensedDiff(ref = "HEAD"): Promise<string> {
    const skip = ["**/node_modules/**", "**/dist/**", "**/package-lock.json", "**/pnpm-lock.yaml", "**/yarn.lock"];
    const paths = ["--", ":/", ...skip.map((glob) => `:(top,exclude,glob)${glob}`)];
    const diff = await this.run(["diff", "--no-ext-diff", ref, ...paths]);
    const added = await this.run(["ls-files", "--others", "--exclude-standard", ...paths]);
    if (!diff && !added) return "No changes";

    const parts = [condenseDiff(diff)];
    if (added) {
      const files = added.split("\n");
      parts.push(
        `${NEW_FILES_NOTE} ${files.slice(0, 20).join(", ")}${files.length > 20 ? `, and ${files.length - 20} more` : ""}`
      );
    }
    return parts.filter(Boolean).join("\n\n");
  }

  private run(args: string[]): Promise<string> {
    const filtered = args.filter((a) => a !== "");
    return new Promise((resolve, reject) => {
      // Line ending warnings aren't results or errors
      const quiet = ["-c", "core.safecrlf=false", ...filtered];
      execFile("git", quiet, { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr.trim() || stdout.trim() || err.message));
          return;
        }
        resolve(stdout.trim() || stderr.trim());
      });
    });
  }
}

export const PARTIAL_NOTE = "[Partial diff]";
export const NEW_FILES_NOTE = "[New files, not in the diff until you run git add]";

/**
 * Fit a diff into `limit` characters, sharing the space between files so one
 * big file can't push out the rest
 */
export function condenseDiff(diff: string, limit = 12_000): string {
  if (diff.length <= limit) return diff;

  const files = diff.split(/^(?=diff --git )/m).sort((a, b) => a.length - b.length);
  const shown: string[] = [];
  const omitted: string[] = [];
  let left = limit;
  files.forEach((file, i) => {
    const share = Math.floor(left / (files.length - i));
    // Less than this says nothing useful about a file. Save the space for others
    const room = Math.max(share, Math.min(600, left));
    if (file.length > room && room < 600) {
      omitted.push(file.match(/^diff --git a\/(\S+)/)?.[1] ?? "unknown");
      return;
    }
    const text = file.length > room ? `${file.slice(0, room)}\n[… rest of this file not shown]\n` : file;
    shown.push(text);
    left = Math.max(0, left - text.length);
  });
  const names = omitted.length > 0 ? ` Left out: ${omitted.slice(0, 15).join(", ")}${omitted.length > 15 ? ` and ${omitted.length - 15} more` : ""}.` : "";
  return `${PARTIAL_NOTE} Too large to show in full.${names}\n\n${shown.join("")}`;
}
