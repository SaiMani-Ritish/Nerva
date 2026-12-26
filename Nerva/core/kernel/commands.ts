/**
 * Command grammar - recognises plain requests like "read package.json" or
 * "git status" without a model. They run instantly and work offline.
 *
 * It only matches when the whole input fits a known shape. Anything else
 * returns null and goes to the model.
 */

import type { PlanStep } from "../agents/types.js";
import { splitCommand } from "../tools/exec.js";

export type ParsedCommand =
  | {
      type: "direct";
      tool: string;
      operation: string;
      inputs: Record<string, unknown>;
    }
  /** Gather information with fixed steps, then answer the original request */
  | { type: "plan"; steps: PlanStep[] };

const URL_PATTERN = /^https?:\/\/\S+$/i;
const HERE = /^(?:\.|here|(?:the |this )?(?:current |project )?(?:directory|folder|project|repo|repository|codebase|code))$/i;

/** GIT subcommands passed straight to the process tool (which asks first) */
const GIT_PASSTHROUGH =
  /^(?:show|blame|stash|tag|remote|fetch|shortlog|ls-files|switch|restore|merge|rebase|reset|rev-parse|push)$/;

function unquote(text: string): string {
  const match = text.trim().match(/^(["'`])(.*)\1$/);
  return match ? match[2] : text.trim();
}

/** A single token that is clearly a path: has a dot or slash, or is quoted */
function asPath(text: string): string | null {
  const trimmed = text.trim();
  if (HERE.test(trimmed)) return ".";
  const quoted = /^(["'`]).+\1$/.test(trimmed);
  const value = unquote(trimmed);
  if (!quoted && (/\s/.test(value) || !/[./\\]/.test(value))) return null;
  return /[.?!,]$/.test(value) && !/^\.{1,2}$/.test(value) ? null : value;
}

function direct(
  tool: string,
  operation: string,
  inputs: Record<string, unknown> = {}
): ParsedCommand {
  return { type: "direct", tool, operation, inputs };
}

export function parseCommand(raw: string): ParsedCommand | null {
  const input = raw.trim();
  let m: RegExpMatchArray | null;

  // Explicit shell escape: "!npm test"
  if ((m = input.match(/^!\s*(\S.*)$/))) return toProcess(m[1]);

  // write "text" to path
  if ((m = input.match(/^write\s+(["'])([\s\S]*)\1\s+(?:in)?to\s+(\S+)$/i))) {
    return direct("fs", "write", { path: unquote(m[3]), content: `${m[2]}\n` });
  }
  if (input.includes("\n")) return null;

  // read path | fetch url
  if ((m = input.match(/^(?:read|open|cat|show|view)\s+(.+)$/i))) {
    const target = unquote(m[1]);
    if (URL_PATTERN.test(target)) return direct("web", "fetch", { url: target });
    const file = asPath(m[1]);
    if (file && file !== ".") {
      return /\.pdf$/i.test(file)
        ? direct("pdf", "read", { path: file })
        : direct("fs", "read", { path: file });
    }
  }
  if ((m = input.match(/^(?:fetch|get|download)\s+(\S+)$/i)) && URL_PATTERN.test(m[1])) {
    return direct("web", "fetch", { url: m[1] });
  }

  // list [files] [in] [path]
  if ((m = input.match(/^(?:list|ls)(?:\s+(?:all\s+)?(?:the\s+)?files)?(?:\s+(?:in|under|of))?(?:\s+(.+))?$/i))) {
    if (!m[1]) return direct("fs", "list", { path: "." });
    const dir = asPath(m[1]);
    if (dir) return direct("fs", "list", { path: dir });
    // "files in src": a bare word is a folder only after "in"
    const bare = input.match(/\s(?:in|under|of)\s+([\w-]+)$/i);
    if (bare) return direct("fs", "list", { path: bare[1] });
  }

  // search the web for X
  if (
    (m = input.match(/^(?:search|look)\s+(?:the\s+)?(?:web|internet|online)\s+for\s+(.+)$/i)) ||
    (m = input.match(/^(?:google|web search)\s+(?:for\s+)?(.+)$/i))
  ) {
    return direct("web", "search", { query: unquote(m[1]) });
  }

  // search for X [in path]
  if (
    (m = input.match(
      /^(?:search|grep|find)\s+(?:for\s+)?("[^"]+"|'[^']+'|\S+)(?:\s+(?:in|under)\s+(.+))?$/i
    ))
  ) {
    const quoted = /^["']/.test(m[1]);
    const isFind = /^find/i.test(input);
    const where = m[2] ? asPath(m[2]) ?? (/^[\w-]+$/.test(m[2]) ? m[2] : null) : ".";
    if (where && (quoted || !isFind || m[2])) {
      return direct("fs", "grep", { pattern: unquote(m[1]), path: where });
    }
  }

  // explain | summarize a file or page: read it, then let the model answer
  if ((m = input.match(/^(?:explain|summari[sz]e|describe)\s+(?:the\s+)?(?:file\s+)?(.+)$/i))) {
    const target = unquote(m[1]);
    const isUrl = URL_PATTERN.test(target);
    const file = asPath(m[1]);
    if (isUrl || (file && /\.\w+$/.test(file) && !/\.(?:png|jpe?g|gif|webp|bmp|mp3|wav|m4a)$/i.test(file))) {
      const isPdf = /\.pdf$/i.test(target);
      return {
        type: "plan",
        steps: [
          step(
            1,
            isUrl ? "web" : isPdf ? "pdf" : "fs",
            isUrl ? { action: "fetch", url: target } : { action: "read", path: file }
          ),
        ],
      };
    }
  }

  // code metrics
  if ((m = input.match(/^(analy[sz]e|lint|complexity)\s+(?:of\s+)?(\S+)$/i))) {
    const file = asPath(m[2]);
    if (file && /\.\w+$/.test(file)) {
      const operation = /^analy/i.test(m[1]) ? "analyze" : m[1].toLowerCase();
      return direct("code", operation, { path: file });
    }
  }

  const git = parseGit(input);
  if (git) return git;

  // clipboard
  if (/^(?:paste|clipboard|clipboard read|read clipboard)$/i.test(input)) {
    return direct("clipboard", "read");
  }
  if ((m = input.match(/^copy\s+(["'])(.+)\1\s+to\s+(?:the\s+)?clipboard$/i))) {
    return direct("clipboard", "write", { content: m[2] });
  }

  // run command. Leave sentences ("run the tests and tell me...") to the model
  if ((m = input.match(/^(?:run|exec|execute)\s+(\S.*)$/i))) {
    const sentence =
      /^(?:the|my|all|a|an|this|our|some|tests?|it)\b/i.test(m[1]) ||
      /\s(?:and|then)\s/i.test(m[1].replace(/"[^"]*"|'[^']*'/g, ""));
    if (!sentence) return toProcess(m[1]);
  }

  return null;
}

function toProcess(line: string): ParsedCommand | null {
  let words: string[];
  try {
    words = splitCommand(line);
  } catch {
    return null; // Unbalanced quotes: probably prose
  }
  if (words.length === 0) return null;
  // Known git commands use the git tool, so its policy applies
  if (words[0] === "git") {
    const git = parseGit(line.trim());
    if (git) return git;
  }
  return direct("process", "exec", { command: words[0], args: words.slice(1) });
}

function parseGit(input: string): ParsedCommand | null {
  let m: RegExpMatchArray | null;

  if (/^(?:git\s+)?status$/i.test(input)) return direct("git", "status");
  if ((m = input.match(/^(?:git\s+)?diff(?:\s+(\S+))?$/i))) {
    if (!m[1]) return direct("git", "diff");
    if (/^HEAD\S*$/.test(m[1])) return direct("git", "diff", { ref: m[1] });
    const file = asPath(m[1]);
    if (file && !m[1].startsWith("-") && !m[1].includes("..")) {
      return direct("git", "diff", { path: file });
    }
  }
  if ((m = input.match(/^(?:git\s+)?log(?:\s+-?(?:n\s*)?(\d+))?$/i))) {
    return direct("git", "log", m[1] ? { count: Number(m[1]) } : {});
  }
  if (/^git\s+(?:branch|branches)$|^branches$/i.test(input)) return direct("git", "branch");
  if (/^(?:git\s+)?pull$/i.test(input)) return direct("git", "pull");
  if (/^git\s+push$/i.test(input)) return direct("git", "push");
  if ((m = input.match(/^(?:git\s+)?commit\s+(?:-m\s+)?(["'])(.+)\1$/i))) {
    return direct("git", "commit", { message: m[2] });
  }
  if ((m = input.match(/^(?:git\s+add|stage)\s+(\S+)$/i)) && !m[1].startsWith("-")) {
    const all = /^(?:all|everything)$/i.test(m[1]);
    return direct("git", "add", { path: all ? "." : unquote(m[1]) });
  }
  if ((m = input.match(/^(?:git\s+)?checkout\s+([\w./-]+)$/i)) && !m[1].startsWith("-")) {
    return direct("git", "checkout", { branch: m[1] });
  }

  // Any other real git command line runs as typed
  if ((m = input.match(/^git\s+(\S+)(.*)$/))) {
    const known =
      GIT_PASSTHROUGH.test(m[1]) || (/^(?:diff|log|branch|checkout|commit)$/.test(m[1]) && /^\s+-/.test(m[2]));
    if (known) {
      try {
        const [command, ...args] = splitCommand(input);
        return direct("process", "exec", { command, args });
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function step(
  id: number,
  tool: string,
  inputs: Record<string, unknown>,
  dependsOn: number[] | null = null
): PlanStep {
  return {
    id,
    action: String(inputs.action ?? tool),
    tool,
    inputs,
    rationale: "",
    dependsOn,
    estimatedTimeMs: 1000,
  };
}
