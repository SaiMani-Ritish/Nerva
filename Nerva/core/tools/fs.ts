/**
 * Filesystem tool - sandboxed file operations
 */

import { promises as fs } from "fs";
import * as path from "path";
import type { Tool, ToolResult } from "./types.js";
import { PathGuard } from "./path-guard.js";

export interface FsInput {
  action: "read" | "write" | "list" | "search" | "grep";
  path: string;
  content?: string;
  pattern?: string;
  encoding?: string;
}

export interface FilesystemPolicy {
  allowRoots: string[];
  readRoots?: string[];
  denyPatterns: string[];
  denyPaths: string[];
  maxFileSize: number;
}

const MAX_MATCHES = 200;
const MAX_GREP_FILE_SIZE = 1024 * 1024;
const MAX_LINE_LENGTH = 200;

export class FilesystemTool implements Tool {
  name = "fs";
  description = "Read, write, list and search files";
  parameters = {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["read", "write", "list", "search", "grep"],
        description:
          "read a file; write a file; list a directory; search for file NAMES; grep for text INSIDE files",
      },
      path: {
        type: "string",
        description: "File or directory path (use . for the project)",
      },
      content: {
        type: "string",
        description: "Full text to write (write only)",
      },
      pattern: {
        type: "string",
        description: "Regular expression (search and grep only)",
      },
      encoding: {
        type: "string",
        description: "File encoding (default: utf-8)",
      },
    },
    required: ["action", "path"],
  };

  private guard: PathGuard;

  constructor(private policy: FilesystemPolicy) {
    this.guard = new PathGuard(policy);
  }

  /**
   * Throw if policy forbids this call. Runs before the user is asked to approve.
   */
  async check(input: unknown): Promise<void> {
    const { action, path: target } = (input ?? {}) as FsInput;
    if (!action || !target) {
      throw new Error("Missing required parameters: action, path");
    }
    await this.guard.check(target, action === "write" ? "write" : "read");
  }

  async execute(input: unknown): Promise<ToolResult> {
    const startTime = Date.now();
    const fsInput = input as FsInput;

    try {
      if (!fsInput.action || !fsInput.path) {
        throw new Error("Missing required parameters: action, path");
      }

      const resolvedPath = await this.guard.check(
        fsInput.path,
        fsInput.action === "write" ? "write" : "read"
      );

      let output: unknown;

      switch (fsInput.action) {
        case "read":
          output = await this.read(resolvedPath, fsInput.path, fsInput.encoding || "utf-8");
          break;
        case "write":
          if (fsInput.content === undefined) {
            throw new Error("Missing required parameter: content");
          }
          output = await this.write(
            resolvedPath,
            fsInput.path,
            fsInput.content,
            fsInput.encoding || "utf-8"
          );
          break;
        case "list":
          output = await this.list(resolvedPath, fsInput.path);
          break;
        case "search":
        case "grep":
          if (!fsInput.pattern) {
            throw new Error("Missing required parameter: pattern");
          }
          output =
            fsInput.action === "grep"
              ? await this.grep(resolvedPath, fsInput.path, fsInput.pattern)
              : await this.search(resolvedPath, fsInput.path, fsInput.pattern);
          break;
        default:
          throw new Error(
            `The fs tool can't '${fsInput.action}'. It can read, write, list, search and grep`
          );
      }

      return {
        success: true,
        output,
        metadata: {
          duration_ms: Date.now() - startTime,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: {
          code: "FS_ERROR",
          message: (error as Error).message,
          recoverable: false,
        },
        metadata: {
          duration_ms: Date.now() - startTime,
        },
      };
    }
  }

  private async read(resolved: string, label: string, encoding: string): Promise<string> {
    const stats = await this.stat(resolved, label);
    if (stats.isDirectory()) {
      throw new Error(`'${label}' is a directory. Try: list ${label}`);
    }
    if (stats.size > this.policy.maxFileSize) {
      throw new Error(`File size (${stats.size}) exceeds limit (${this.policy.maxFileSize})`);
    }
    return fs.readFile(resolved, { encoding: encoding as BufferEncoding });
  }

  private async write(
    resolved: string,
    label: string,
    content: string,
    encoding: string
  ): Promise<string> {
    const size = Buffer.byteLength(content);
    if (size > this.policy.maxFileSize) {
      throw new Error(`Content size (${size}) exceeds limit (${this.policy.maxFileSize})`);
    }
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, content, { encoding: encoding as BufferEncoding });
    const lines = content.replace(/\n$/, "").split("\n").length;
    return `Wrote ${label} (${lines} ${lines === 1 ? "line" : "lines"})`;
  }

  private async list(resolved: string, label: string): Promise<string[]> {
    const stats = await this.stat(resolved, label);
    if (stats.isFile()) return [path.basename(resolved)];
    const names = await fs.readdir(resolved);
    return names.filter((name) => !this.guard.isDenied(path.join(resolved, name)));
  }

  /** Find files whose name or path matches */
  private async search(resolved: string, label: string, pattern: string): Promise<string[]> {
    const regex = toRegex(pattern);
    const results: string[] = [];
    await this.walk(resolved, label, async (_file, relative) => {
      if (regex.test(relative) || regex.test(path.basename(relative))) results.push(relative);
      return results.length < MAX_MATCHES;
    });
    return results;
  }

  /** Find lines of text inside files. Returns "path:line: text" entries */
  private async grep(resolved: string, label: string, pattern: string): Promise<string[]> {
    const regex = toRegex(pattern);
    const results: string[] = [];
    await this.walk(resolved, label, async (file, relative) => {
      const stats = await fs.stat(file);
      if (stats.size > MAX_GREP_FILE_SIZE) return true;
      const content = await fs.readFile(file, "utf-8");
      if (content.includes("\0")) return true; // Binary
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length && results.length < MAX_MATCHES; i++) {
        const line = lines[i].slice(0, 2000);
        if (regex.test(line)) {
          const text = line.trim();
          const shown =
            text.length > MAX_LINE_LENGTH ? `${text.slice(0, MAX_LINE_LENGTH)}…` : text;
          results.push(`${relative}:${i + 1}: ${shown}`);
        }
      }
      return results.length < MAX_MATCHES;
    });
    return results;
  }

  /**
   * Visit files under a path, skipping links and anything policy denies.
   * The visitor returns false to stop.
   */
  private async walk(
    resolved: string,
    label: string,
    visit: (file: string, relative: string) => Promise<boolean>
  ): Promise<void> {
    // Report paths from where the user is, not from the folder being searched
    const base = path.isAbsolute(label)
      ? "."
      : path.posix.normalize(label.split(path.sep).join("/")).replace(/\/$/, "");
    const stats = await this.stat(resolved, label);
    if (stats.isFile()) {
      await visit(resolved, base === "." ? path.basename(resolved) : base);
      return;
    }

    const visitDir = async (dir: string): Promise<boolean> => {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink() || this.guard.isDenied(full)) continue;
        if (entry.isDirectory()) {
          if (!(await visitDir(full))) return false;
        } else if (entry.isFile()) {
          const inside = path.relative(resolved, full).split(path.sep).join("/");
          const relative = base === "." ? inside : `${base}/${inside}`;
          const keepGoing = await visit(full, relative).catch(() => true); // Unreadable file
          if (!keepGoing) return false;
        }
      }
      return true;
    };
    await visitDir(resolved);
  }

  private async stat(resolved: string, label: string) {
    try {
      return await fs.stat(resolved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`No such file or directory: ${label}`);
      }
      throw error;
    }
  }
}

/** Case-insensitive regex; falls back to literal text if the pattern is invalid */
function toRegex(pattern: string): RegExp {
  try {
    return new RegExp(pattern, "i");
  } catch {
    return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  }
}
