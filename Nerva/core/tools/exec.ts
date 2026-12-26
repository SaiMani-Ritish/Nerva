/**
 * Command helpers shared by tools that launch programs
 */

import { existsSync } from "fs";
import * as path from "path";

export interface ResolvedCommand {
  file: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

/**
 * Split a command line into words, honouring single and double quotes.
 * Backslashes are kept as-is so Windows paths survive.
 */
export function splitCommand(line: string): string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quote: string | null = null;

  for (const char of line) {
    if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) throw new Error(`Unclosed ${quote} in command`);
  if (started) words.push(word);
  return words;
}

/**
 * Windows can't launch .cmd shims (npm, pnpm, npx) without a shell. Route only
 * those through cmd.exe, refusing any character cmd.exe would interpret.
 * Everything else is launched directly.
 */
export function resolveCommand(command: string, args: string[]): ResolvedCommand {
  if (process.platform !== "win32" || path.extname(command)) {
    return { file: command, args };
  }

  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    if ([".exe", ".com"].some((ext) => existsSync(path.join(dir, command + ext)))) {
      return { file: command, args };
    }
    const shim = path.join(dir, `${command}.cmd`);
    if (existsSync(shim)) {
      for (const arg of args) {
        if (/[&|<>^%!"\r\n]/.test(arg)) {
          throw new Error(`Argument '${arg}' has characters that aren't allowed with ${command}`);
        }
      }
      const line = [shim, ...args].map((part) => `"${part}"`).join(" ");
      return {
        file: process.env.ComSpec || "cmd.exe",
        args: ["/d", "/s", "/c", `"${line}"`],
        windowsVerbatimArguments: true,
      };
    }
  }
  return { file: command, args };
}
