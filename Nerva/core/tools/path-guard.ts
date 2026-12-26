/**
 * Path guard - the single place that decides which paths tools may touch.
 *
 * Every check runs twice: once on the path as written, and once on its real
 * location, so a symlink inside the sandbox cannot point outside it.
 */

import { promises as fs } from "fs";
import * as path from "path";
import type { Tool, ToolResult } from "./types.js";

export type PathAccess = "read" | "write";

export interface PathPolicy {
  /** Directories tools may read and write */
  allowRoots: string[];
  /** Directories tools may read but not write */
  readRoots?: string[];
  /** Glob patterns, relative to a root. No slash = matches any path segment */
  denyPatterns: string[];
  denyPaths: string[];
}

/**
 * Convert a deny glob to a regex tested against a root-relative path.
 *  ".*"                 any hidden file or directory, at any depth
 *  "*.pem"              any .pem file, at any depth
 *  "** /node_modules/**" the directory and everything in it (no space)
 */
export function denyGlobToRegExp(glob: string): RegExp {
  const translate = (text: string): string =>
    text
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, "\0")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")
      .replace(/\0/g, ".*");

  if (!glob.includes("/")) {
    return new RegExp(`(?:^|/)${translate(glob)}(?:/|$)`, "i");
  }

  let body = glob.replace(/^\.\//, "");
  let prefix = "^";
  let suffix = "$";
  if (body.startsWith("**/")) {
    prefix = "^(?:.*/)?";
    body = body.slice(3);
  }
  if (body.endsWith("/**")) {
    suffix = "(?:/.*)?$";
    body = body.slice(0, -3);
  }
  return new RegExp(prefix + translate(body) + suffix, "i");
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

/** Resolve symlinks, tolerating a target that does not exist yet */
async function realPath(target: string): Promise<string> {
  const missing: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...missing);
    } catch (error) {
      const parent = path.dirname(current);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === current) {
        throw error;
      }
      // A dangling symlink reports ENOENT too; its destination is unknown
      const link = await fs.lstat(current).catch(() => null);
      if (link) throw new Error("unresolvable link");
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

export class PathGuard {
  private readonly baseDir: string;
  private readonly writeRoots: string[];
  private readonly readRoots: string[];
  private readonly denyPaths: string[];
  private readonly denyPatterns: RegExp[];
  private readonly writeLabels: string;

  constructor(policy: PathPolicy, baseDir: string = process.cwd()) {
    const resolve = (p: string) => path.resolve(baseDir, p);
    this.baseDir = baseDir;
    this.writeRoots = policy.allowRoots.map(resolve);
    this.readRoots = [...this.writeRoots, ...(policy.readRoots ?? []).map(resolve)];
    this.denyPaths = policy.denyPaths.map(resolve);
    this.denyPatterns = policy.denyPatterns.map(denyGlobToRegExp);
    this.writeLabels = policy.allowRoots.join(", ");
  }

  /**
   * Resolve a path to its absolute form, or throw if policy forbids it
   */
  async check(target: string, access: PathAccess): Promise<string> {
    if (typeof target !== "string" || target.includes("\0")) {
      throw new Error("Access denied: invalid path is outside sandbox");
    }
    const resolved = path.resolve(this.baseDir, target);

    // NTFS alternate data streams ("x.pem::$DATA") would dodge the patterns
    if (process.platform === "win32" && resolved.slice(2).includes(":")) {
      throw new Error(`Access denied: '${target}' is blocked by policy`);
    }

    this.assertAllowed(target, resolved, access, this.readRoots, this.writeRoots);

    let real: string;
    let realRead: string[];
    let realWrite: string[];
    try {
      real = await realPath(resolved);
      realRead = await Promise.all(this.readRoots.map(realPath));
      realWrite = await Promise.all(this.writeRoots.map(realPath));
    } catch {
      throw new Error(`Access denied: '${target}' could not be resolved safely`);
    }
    this.assertAllowed(target, real, access, realRead, realWrite);

    return resolved;
  }

  /**
   * True if a deny rule covers this absolute path
   */
  isDenied(absolute: string, roots: string[] = this.readRoots): boolean {
    if (this.denyPaths.some((deny) => isInside(absolute, deny))) return true;
    return roots
      .filter((root) => isInside(absolute, root))
      .some((root) => {
        const rel = path.relative(root, absolute).split(path.sep).join("/");
        return rel !== "" && this.denyPatterns.some((regex) => regex.test(rel));
      });
  }

  private assertAllowed(
    label: string,
    absolute: string,
    access: PathAccess,
    readRoots: string[],
    writeRoots: string[]
  ): void {
    if (!readRoots.some((root) => isInside(absolute, root))) {
      throw new Error(`Access denied: '${label}' is outside sandbox`);
    }
    if (this.isDenied(absolute, readRoots)) {
      throw new Error(`Access denied: '${label}' is blocked by policy`);
    }
    if (access === "write" && !writeRoots.some((root) => isInside(absolute, root))) {
      throw new Error(
        `Access denied: '${label}' is read-only. Writable folders: ${this.writeLabels}`
      );
    }
  }
}

/**
 * Apply the path guard to a tool that takes file paths but has no sandbox
 */
export function withPathGuard(
  tool: Tool,
  guard: PathGuard,
  fields: { read?: string[]; write?: string[] }
): Tool {
  const check = async (input: unknown): Promise<void> => {
    const values = (input ?? {}) as Record<string, unknown>;
    for (const field of fields.read ?? []) {
      if (values[field] !== undefined) await guard.check(values[field] as string, "read");
    }
    for (const field of fields.write ?? []) {
      if (values[field] !== undefined) await guard.check(values[field] as string, "write");
    }
    await tool.check?.(input);
  };

  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    check,
    async execute(input: unknown): Promise<ToolResult> {
      try {
        await check(input);
      } catch (error) {
        return {
          success: false,
          error: {
            code: "ACCESS_DENIED",
            message: (error as Error).message,
            recoverable: false,
          },
          metadata: { duration_ms: 0 },
        };
      }
      return tool.execute(input);
    },
  };
}
