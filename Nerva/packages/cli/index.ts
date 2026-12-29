#!/usr/bin/env node
/**
 * Nerva CLI - Command Line Interface
 */

import * as dotenv from "dotenv";
import { execFileSync } from "child_process";
import * as path from "path";
import * as readline from "readline";
import { loadConfig, createLogger, LogLevel, type NervaConfig } from "../../core/config/index.js";
import { NervaShell, getBannerString, setColorEnabled, colorize, fg } from "../../apps/shell/index.js";
import { formatBytes } from "../../apps/shell/shell.js";
import { sanitize } from "../../apps/shell/text.js";
import { Kernel, type PlanEventData, type StepEventData } from "../../core/kernel/kernel.js";
import type { ApprovalHandler } from "../../core/kernel/approvals.js";
import { parseCommand } from "../../core/kernel/commands.js";
import { WORKFLOWS, findWorkflow } from "../../core/kernel/workflows.js";
import { ToolRegistryImpl } from "../../core/tools/registry.js";
import { createTools } from "../../core/tools/index.js";
import { MemoryManager } from "../../core/memory/index.js";
import { OllamaSession } from "../../core/models/ollama-session.js";
import { OLLAMA_DOWNLOAD_URL, RECOMMENDED_MODELS } from "../../core/models/ollama-manager.js";

export const VERSION = "0.3.0";

dotenv.config({ quiet: true });

const logger = createLogger("cli", { level: LogLevel.WARN });
const dim = (text: string) => colorize(text, fg.brightBlack);
const progress = (text: string) => process.stderr.write(text);

interface Options {
  configDir?: string;
  logLevel?: string;
  yes: boolean;
  help: boolean;
  version: boolean;
  noColor: boolean;
  rest: string[];
}

/**
 * Parse command line arguments. Everything after "--" is taken literally.
 */
function parseArgs(argv: string[]): Options {
  const options: Options = { yes: false, help: false, version: false, noColor: false, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") ? argv[i].split(/=(.*)/s) : [argv[i]];
    const value = () => {
      const next = inline ?? argv[++i];
      if (!next) throw new Error(`${flag} needs a value`);
      return next;
    };
    if (flag === "--") {
      options.rest.push(...argv.slice(i + 1));
      break;
    } else if (flag === "-c" || flag === "--config") options.configDir = value();
    else if (flag === "-l" || flag === "--log-level") options.logLevel = value();
    else if (flag === "-y" || flag === "--yes") options.yes = true;
    else if (flag === "-h" || flag === "--help") options.help = true;
    else if (flag === "-v" || flag === "--version") options.version = true;
    else if (flag === "--no-color") options.noColor = true;
    else if (/^--?[a-z]/i.test(flag)) throw new Error(`Unknown option ${flag}. See: nerva help`);
    else options.rest.push(argv[i]);
  }
  return options;
}

/**
 * Main entry point. Returns the exit code.
 */
async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  if (options.noColor || !process.stdout.isTTY) setColorEnabled(false);
  if (options.logLevel) {
    const level = LogLevel[options.logLevel.toUpperCase() as keyof typeof LogLevel];
    if (level === undefined) throw new Error("Log level must be debug, info, warn or error");
    process.env.NERVA_LOG_LEVEL = options.logLevel; // For loggers created later
    logger.setLevel(level);
  }

  if (options.version) return versionCommand();
  if (options.help) return helpCommand();

  const [command = "run", ...args] = options.rest;
  switch (command) {
    case "run":
      return runCommand(options);
    case "ask":
      return askCommand(args.join(" "), options);
    case "doctor":
      return doctorCommand(options);
    case "model":
    case "models":
      return modelCommand(args);
    case "config":
      return configCommand(options);
    case "version":
      return versionCommand();
    case "help":
      return helpCommand();
    default:
      if (findWorkflow(command)) return askCommand(`/${command}`, options);
      console.error(`Unknown command: ${command}`);
      console.error(`Try: nerva ask "${options.rest.join(" ")}"   or: nerva help`);
      return 1;
  }
}

/**
 * Build the kernel and its tools from configuration
 */
async function createKernel(options: Options, session: OllamaSession) {
  const config = await loadConfig(options.configDir);
  const registry = new ToolRegistryImpl();
  for (const tool of await createTools(config)) {
    if (config.tools.tools[tool.name]?.enabled !== false) registry.register(tool);
  }
  logger.debug("Tools loaded", registry.list().map((t) => t.name));

  const tokenBudget = config.policies.llm.maxTokensPerRequest;
  const kernel = new Kernel(
    {
      modelAdapter: session.model,
      toolsEnabled: registry.list().map((t) => t.name),
      agentsEnabled: ["planner", "executor", "summarizer"],
      memoryConfig: { tokenBudget, vectorStoreEnabled: true },
      approvalMode: config.policies.approvals.mode,
    },
    {
      modelAdapter: session.adapter,
      toolRegistry: registry,
      memoryManager: new MemoryManager({
        tokenBudget,
        vectorStoreEnabled: true,
        summaryThreshold: 0.8,
        loggerBasePath: path.resolve("./scratch/transcripts"),
      }),
    }
  );
  return { kernel, registry };
}

/**
 * Run the Nerva shell
 */
async function runCommand(options: Options): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('The Nerva shell needs an interactive terminal. For scripts, use: nerva ask "..."');
    return 1;
  }
  const session = new OllamaSession();
  const { kernel, registry } = await createKernel(options, session);
  const shell = new NervaShell(kernel, {
    connection: session,
    tools: registry.list().map(({ name, description }) => ({ name, description })),
  });
  await shell.start();
  return 0;
}

/**
 * Answer one request and exit. The answer goes to stdout, progress to stderr.
 */
async function askCommand(input: string, options: Options): Promise<number> {
  if (!input.trim()) {
    console.error('What should Nerva do? Example: nerva ask "what changed this week"');
    return 1;
  }

  const session = new OllamaSession();
  const { kernel } = await createKernel(options, session);
  kernel.setApprovalHandler(options.yes ? async () => "allow" : terminalApproval());

  // Plain commands work without a model, so only insist on one when it's needed
  const workflow = input.startsWith("/") ? findWorkflow(input) : undefined;
  const command = parseCommand(input);
  const needsModel = workflow ? workflow.instruction !== undefined : command?.type !== "direct";
  if (needsModel) await ensureModel(session);

  const interactive = process.stderr.isTTY;
  let streamed = "";
  let steps: PlanEventData["steps"] = [];
  kernel.onEvent((event) => {
    if (event.type === "token") {
      streamed += (event.data as { text: string }).text;
      if (process.stdout.isTTY) process.stdout.write(sanitize((event.data as { text: string }).text));
    } else if (event.type === "plan_created") {
      steps = (event.data as PlanEventData).steps;
    } else if (interactive && (event.type === "step_completed" || event.type === "step_failed")) {
      const { stepId } = event.data as StepEventData;
      const label = steps.find((s) => s.id === stepId)?.label ?? "";
      progress(dim(`${event.type === "step_completed" ? "✓" : "✗"} ${sanitize(label)}`) + "\n");
    }
  });

  const abort = new AbortController();
  process.once("SIGINT", () => abort.abort());

  const response = await kernel.process(input, {
    threadId: "ask",
    userId: "cli-user",
    history: [],
    metadata: {},
    signal: abort.signal,
  });

  const onScreen = process.stdout.isTTY && streamed !== "";
  if (response.type === "error") {
    if (onScreen) process.stdout.write("\n");
    console.error(sanitize(response.content));
    return 1;
  }
  // Escape codes are only a risk on a terminal. Piped output stays byte for byte
  const text = process.stdout.isTTY ? sanitize(response.content) : response.content;
  process.stdout.write(onScreen ? "\n" : text.endsWith("\n") ? text : `${text}\n`);
  return response.type === "clarification" ? 2 : 0;
}

/** Ask on the terminal. Without one, there is nobody to ask, so refuse */
function terminalApproval(): ApprovalHandler | undefined {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return undefined;
  return async (request) => {
    progress(`\n${sanitize(request.title)}\n`);
    for (const line of request.details) progress(dim(`  ${sanitize(line)}`) + "\n");
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    const reply = await new Promise<string>((resolve) => {
      rl.once("close", () => resolve(""));
      rl.question("Go ahead? [y/N] ", resolve);
    });
    rl.close();
    return /^y(es)?$/i.test(reply.trim()) ? "allow" : "deny";
  };
}

/** Make sure a model can answer, starting Ollama if that's all it takes */
async function ensureModel(session: OllamaSession): Promise<void> {
  let status = await session.refresh();
  if (status.state === "stopped") {
    progress(dim("Starting Ollama…") + "\n");
    await session.start();
    status = await session.refresh();
  }
  if (status.state === "not-installed") {
    throw new Error(`Ollama isn't installed. Get it from ${OLLAMA_DOWNLOAD_URL}`);
  }
  if (status.state === "unreachable") {
    throw new Error(`Nothing answered at ${status.url}. Check OLLAMA_URL, or run nerva and use /connect`);
  }
  if (!session.ready) {
    throw new Error(`No models yet. Download one with: nerva model pull ${RECOMMENDED_MODELS[0].name}`);
  }
}

/**
 * Check that everything Nerva needs is in place
 */
async function doctorCommand(options: Options): Promise<number> {
  let healthy = true;
  const report = (ok: boolean, label: string, detail: string, fix?: string) => {
    if (!ok) healthy = false;
    const mark = ok ? colorize("✓", fg.green) : colorize("✗", fg.red);
    console.log(`  ${mark} ${label.padEnd(10)} ${detail}`);
    if (!ok && fix) console.log(dim(`               ${fix}`));
  };

  console.log(`\n${getBannerString()}\n`);
  report(Number(process.versions.node.split(".")[0]) >= 18, "Node.js", process.version, "Nerva needs version 18 or newer");

  try {
    const git = execFileSync("git", ["--version"], { encoding: "utf-8", windowsHide: true });
    report(true, "Git", git.trim().replace("git version ", ""));
  } catch {
    report(false, "Git", "not found", "Install it from https://git-scm.com to use git features");
  }

  let config: NervaConfig | undefined;
  try {
    config = await loadConfig(options.configDir);
    const on = Object.values(config.tools.tools).filter((t) => t.enabled).length;
    report(true, "Config", `${on} tools on, approvals: ${config.policies.approvals.mode}`);
  } catch (error) {
    report(false, "Config", (error as Error).message);
  }

  const session = new OllamaSession();
  const status = await session.refresh();
  const fixes = {
    running: "",
    stopped: "Start it from inside Nerva, or run: ollama serve",
    "not-installed": `Get it from ${OLLAMA_DOWNLOAD_URL}`,
    unreachable: "Check the address, or use /connect inside Nerva",
  };
  const running = status.state === "running";
  report(running, "Ollama", running ? `${status.version} at ${status.url}` : `${status.state} (${status.url})`, fixes[status.state]);
  if (running) {
    report(session.ready, "Model", session.ready ? session.model : "none downloaded", `Run: nerva model pull ${RECOMMENDED_MODELS[0].name}`);
  }
  console.log();
  return healthy ? 0 : 1;
}

/**
 * Model management: list, use, pull
 */
async function modelCommand(args: string[]): Promise<number> {
  const [action = "list", name] = args;
  const session = new OllamaSession();

  if (action === "pull") {
    if (!name) {
      console.log("Usage: nerva model pull <name>\n\nSuggestions:");
      for (const m of RECOMMENDED_MODELS) {
        console.log(`  ${m.name.padEnd(16)}${m.size.padEnd(9)}${m.note}`);
      }
      return 1;
    }
    if ((await session.refresh()).state === "stopped") {
      progress(dim("Starting Ollama…") + "\n");
      await session.start();
    }
    let shown = "";
    await session.pull(name, ({ status, completed, total }) => {
      const text = total
        ? `${Math.floor(((completed ?? 0) / total) * 100)}% of ${formatBytes(total)}`
        : sanitize(status);
      if (text === shown || !process.stderr.isTTY) return;
      shown = text;
      progress(`\r\x1b[2K${name}  ${text}`);
    });
    if (process.stderr.isTTY) progress("\r\x1b[2K");
    console.log(`Downloaded ${name}. Nerva will use it from now on.`);
    await session.useModel(name);
    return 0;
  }

  if (action === "use" || action === "select") {
    if (!name) {
      console.log("Usage: nerva model use <name>\nSee what you have with: nerva model list");
      return 1;
    }
    console.log(`Using ${await session.useModel(name)}`);
    return 0;
  }

  if (action === "list") {
    const status = await session.refresh();
    if (status.state !== "running") {
      console.error(`Ollama is ${status.state} (${status.url}). Run nerva to set it up.`);
      return 1;
    }
    if (status.models.length === 0) {
      console.log(`No models yet. Try: nerva model pull ${RECOMMENDED_MODELS[0].name}`);
    }
    for (const model of status.models) {
      const mark = model.name === session.model ? "●" : " ";
      const size = [model.parameterSize, formatBytes(model.sizeBytes)].filter(Boolean).join(", ");
      console.log(`${mark} ${model.name.padEnd(28)}${dim(size)}`);
    }
    return 0;
  }

  console.error("Usage: nerva model [list | use <name> | pull <name>]");
  return 1;
}

/**
 * Show help
 */
function helpCommand(): number {
  const row = (name: string, text: string) => `  ${name.padEnd(22)}${text}`;
  console.log(`
${getBannerString()}

USAGE
${row("nerva", "Open the shell")}
${row('nerva ask "..."', "Answer one request and exit")}
${WORKFLOWS.map((w) => row(`nerva ${w.id}`, w.description)).join("\n")}

SETUP
${row("nerva doctor", "Check that everything works")}
${row("nerva model", "List models")}
${row("nerva model use <x>", "Switch model")}
${row("nerva model pull <x>", "Download a model")}
${row("nerva config", "Show current configuration")}
${row("nerva version", "Show version information")}

OPTIONS
${row("-y, --yes", "Approve every action (with ask)")}
${row("-c, --config <dir>", "Use another configuration folder")}
${row("-l, --log-level <x>", "debug, info, warn or error")}
${row("--no-color", "Turn off color")}

ENVIRONMENT
${row("OLLAMA_URL", "Ollama address (default http://127.0.0.1:11434)")}
${row("OLLAMA_MODEL", "Model to use")}
${row("OLLAMA_NUM_CTX", "Context window in tokens (default 8192)")}
${row("NERVA_CONFIG_DIR", "Configuration folder")}
${row("NERVA_HOME", "Settings and history folder (default ~/.nerva)")}
`);
  return 0;
}

/**
 * Show version
 */
function versionCommand(): number {
  console.log(`Nerva ${VERSION}`);
  console.log(dim(`Node.js ${process.version} · ${process.platform} ${process.arch}`));
  return 0;
}

/**
 * Show configuration
 */
async function configCommand(options: Options): Promise<number> {
  const { tools, policies } = await loadConfig(options.configDir);
  const session = new OllamaSession();

  console.log("\nTools");
  for (const [name, tool] of Object.entries(tools.tools)) {
    console.log(`  ${tool.enabled ? "✓" : "✗"} ${name.padEnd(12)}${dim(tool.description)}`);
  }
  console.log("\nPolicies");
  console.log(`  Approvals     ${policies.approvals.mode}`);
  console.log(`  Read + write  ${policies.filesystem.allowRoots.join(", ")}`);
  console.log(`  Read only     ${policies.filesystem.readRoots.join(", ")}`);
  console.log(`  Never         ${policies.filesystem.denyPatterns.join(", ")}`);
  console.log(`  Commands      ${policies.commands.whitelist.join(", ")}`);
  console.log(`  Git push      ${policies.git.allowPush ? "allowed" : "off"}`);
  console.log("\nOllama");
  console.log(`  Address       ${session.manager.getUrl()}`);
  console.log(`  Model         ${session.model}\n`);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
    // Idle keep-alive connections to Ollama would hold the process open.
    // Wait for piped output to be written first
    process.stdout.write("", () => process.exit());
  },
  (error: Error) => {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
);
