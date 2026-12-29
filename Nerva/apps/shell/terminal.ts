/**
 * Runs the commands the user types after "$", in their own shell
 */

import { execFile, spawn, type ChildProcess } from "child_process";
import { existsSync } from "fs";
import * as os from "os";
import * as path from "path";

/** Programs that draw on the screen or ask questions, so they need the real terminal */
const FULL_SCREEN = new Set([
  "vim", "vi", "nvim", "view", "nano", "emacs", "less", "more", "man", "top", "htop", "btop",
  "tmux", "screen", "ssh", "sftp", "ftp", "telnet", "su", "passwd", "fzf", "lazygit", "claude",
]);
/** Programs that open a prompt when started without arguments */
const PROMPTS = new Set([
  "bash", "sh", "zsh", "fish", "cmd", "powershell", "pwsh", "python", "python3", "py", "node",
  "irb", "sqlite3", "mysql", "psql",
]);

export interface UserShell {
  file: string;
  args: string[];
}

/** The user's shell. On Windows that is Git Bash if it's there, else PowerShell */
export function findShell(): UserShell {
  const { SHELL, PATH = "", ProgramFiles = "C:\\Program Files" } = process.env;
  if (SHELL && existsSync(SHELL)) return { file: SHELL, args: ["-c"] };
  if (process.platform !== "win32") return { file: "/bin/sh", args: ["-c"] };

  // Not just "bash": in System32 that is WSL, which has other files and programs
  const gitFolders = PATH.split(path.delimiter)
    .filter((dir) => existsSync(path.join(dir, "git.exe")))
    .flatMap((dir) => [path.dirname(dir), path.dirname(path.dirname(dir))]);
  const bash = [...gitFolders, path.join(ProgramFiles, "Git")]
    .map((dir) => path.join(dir, "bin", "bash.exe"))
    .find((file) => existsSync(file));
  return bash
    ? { file: bash, args: ["-c"] }
    : { file: "powershell.exe", args: ["-NoProfile", "-Command"] };
}

/** True if a command has to take over the terminal, like vim or a python prompt */
export function needsTerminal(command: string): boolean {
  const unquoted = command.replace(/"[^"]*"|'[^']*'/g, "_");
  return unquoted.split(/&&|\|\|?|;/).some((part) => {
    const words = part.trim().split(/\s+/);
    while (/^\w+=/.test(words[0]) || words[0] === "sudo") words.shift();
    const program = path.basename(words[0] ?? "").replace(/\.exe$/i, "");
    const args = words.slice(1);

    if (program === "git") {
      const quiet = args.some((arg) => /^(-[a-z]*m|--message|--no-edit|-F|--file)/.test(arg));
      return (args[0] === "commit" && !quiet) || args.some((arg) => /^(-i|-p|--interactive|--patch)$/.test(arg));
    }
    if (program === "ollama") return args[0] === "run";
    return FULL_SCREEN.has(program) || (PROMPTS.has(program) && args.length === 0);
  });
}

/**
 * Run a command and report its output as it comes. Resolves to the exit code.
 * The command can't ask for input, so it fails instead of waiting forever.
 */
export function runCaptured(
  command: string,
  onOutput: (text: string) => void,
  signal: AbortSignal
): Promise<number> {
  const { file, args } = findShell();
  return new Promise((resolve, reject) => {
    const child = spawn(file, [...args, command], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32", // Its own group, so all of it can be stopped
    });
    const abort = () => {
      stopTree(child);
      // If something it started survives, don't wait for it
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        resolve(130);
      }, 2000).unref();
    };
    signal.addEventListener("abort", abort, { once: true });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", onOutput);
    }
    child.once("error", reject);
    child.once("close", (code) => {
      signal.removeEventListener("abort", abort);
      resolve(code ?? 130);
    });
  });
}

/** Run a command that has the terminal to itself. Resolves to the exit code */
export function runAttached(command: string): Promise<number> {
  const { file, args } = findShell();
  // Ctrl+C goes to every program in the terminal. It isn't meant for Nerva now
  const ignore = () => undefined;
  process.on("SIGINT", ignore);
  return new Promise<number>((resolve, reject) => {
    const child = spawn(file, [...args, command], { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 130));
  }).finally(() => process.off("SIGINT", ignore));
}

function stopTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => undefined);
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    // Already gone
  }
}

/** Where "cd TARGET" leads */
export function resolveFolder(target: string, previous?: string): string {
  if (target === "" || target === "~") return os.homedir();
  if (target === "-") {
    if (!previous) throw new Error("There is no earlier folder to go back to");
    return previous;
  }
  let folder = target.replace(/^~(?=[/\\])/, () => os.homedir());
  // Git Bash writes C:\Users as /c/Users
  if (process.platform === "win32") {
    folder = folder.replace(/^\/([a-z])(?=\/|$)/i, (_, drive: string) => `${drive.toUpperCase()}:/`);
  }
  return path.resolve(folder);
}

/** Progress bars redraw a line with \r. Keep only the last version of it */
export function dropRedrawn(text: string): string {
  return text.replace(/\r+\n/g, "\n").replace(/[^\n]*\r/g, "");
}
