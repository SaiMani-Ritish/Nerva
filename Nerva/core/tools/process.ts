/**
 * Process tool - safe command execution with whitelist
 */

import { spawn } from "child_process";
import type { Tool, ToolResult } from "./types.js";
import { resolveCommand, splitCommand } from "./exec.js";

export interface ProcessExecInput {
  command: string;
  args?: string[];
  cwd?: string;
  timeout?: number;
}

export interface ProcessExecOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ProcessPolicy {
  whitelist: string[];
  blacklist: string[];
  timeoutSeconds: number;
  maxOutputSize: number;
  /** Set when git policy disables push, so it can't be reached from here */
  blockGitPush?: boolean;
}

export class ProcessTool implements Tool {
  name = "process";
  description = "Run an allowed system command";
  parameters = {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "Program to run, e.g. npm",
      },
      args: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Command arguments",
      },
      cwd: {
        type: "string",
        description: "Current working directory",
      },
      timeout: {
        type: "number",
        description: "Timeout in milliseconds",
      },
    },
    required: ["command"],
  };

  constructor(private policy: ProcessPolicy) {}

  /**
   * Throw if policy forbids this call. Runs before the user is asked to approve.
   */
  async check(input: unknown): Promise<void> {
    this.validate(input as ProcessExecInput);
  }

  /**
   * Split "npm test" into program and arguments, then apply the policy
   */
  private validate(input: ProcessExecInput): ProcessExecInput & { args: string[] } {
    if (!input.command) {
      throw new Error("Missing required parameter: command");
    }
    const [command, ...inline] = splitCommand(String(input.command));
    if (!command) {
      throw new Error("Missing required parameter: command");
    }
    const args = [...inline, ...(input.args ?? []).map(String)];

    // Security check: blacklist first
    if (this.isBlacklisted(command)) {
      throw new Error(`Access denied: Command '${command}' is blacklisted`);
    }

    // Security check: whitelist
    if (!this.isWhitelisted(command)) {
      throw new Error(`Access denied: Command '${command}' is not whitelisted`);
    }

    if (this.policy.blockGitPush && command === "git" && args.includes("push")) {
      throw new Error("Push is disabled by policy");
    }

    return { ...input, command, args };
  }

  async execute(input: unknown): Promise<ToolResult> {
    const startTime = Date.now();

    try {
      const processInput = this.validate(input as ProcessExecInput);
      const output = await this.exec(processInput);
      const success = output.exitCode === 0;

      return {
        success,
        output,
        error: success
          ? undefined
          : {
              code: "PROCESS_EXIT",
              message: [
                `'${processInput.command}' exited with code ${output.exitCode}`,
                (output.stderr || output.stdout).trim().slice(-2000),
              ]
                .filter(Boolean)
                .join("\n"),
              recoverable: true,
            },
        metadata: {
          duration_ms: Date.now() - startTime,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: {
          code: "PROCESS_ERROR",
          message: (error as Error).message,
          recoverable: false,
        },
        metadata: {
          duration_ms: Date.now() - startTime,
        },
      };
    }
  }

  /**
   * Execute a command
   */
  private async exec(
    input: ProcessExecInput & { args: string[] }
  ): Promise<ProcessExecOutput> {
    const resolved = resolveCommand(input.command, input.args);
    return new Promise((resolve, reject) => {
      const child = spawn(resolved.file, resolved.args, {
        cwd: input.cwd,
        shell: false, // Security: disable shell execution
        stdio: ["ignore", "pipe", "pipe"], // No stdin, so programs can't wait for input
        windowsHide: true,
        windowsVerbatimArguments: resolved.windowsVerbatimArguments,
      });

      let stdout = "";
      let stderr = "";
      let outputLimitExceeded = false;

      child.stdout.on("data", (data) => {
        stdout += data.toString();
        if (stdout.length + stderr.length > this.policy.maxOutputSize) {
          outputLimitExceeded = true;
          child.kill();
        }
      });

      child.stderr.on("data", (data) => {
        stderr += data.toString();
        if (stdout.length + stderr.length > this.policy.maxOutputSize) {
          outputLimitExceeded = true;
          child.kill();
        }
      });

      // Timeout handling
      const timeoutMs = input.timeout || this.policy.timeoutSeconds * 1000;
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`Command timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      child.on("error", (error) => {
        clearTimeout(timer);
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        reject(missing ? new Error(`'${input.command}' isn't installed or isn't on PATH`) : error);
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        if (outputLimitExceeded) {
          reject(new Error(`Output size exceeded limit (${this.policy.maxOutputSize})`));
          return;
        }
        resolve({
          stdout,
          stderr,
          exitCode: code === null ? -1 : code,
        });
      });
    });
  }

  /**
   * Check if command is whitelisted
   */
  private isWhitelisted(command: string): boolean {
    return this.policy.whitelist.includes(command);
  }

  /**
   * Check if command is blacklisted
   */
  private isBlacklisted(command: string): boolean {
    return this.policy.blacklist.includes(command);
  }
}
