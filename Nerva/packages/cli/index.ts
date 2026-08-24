/**
 * Nerva CLI - Command Line Interface
 */

// Load environment variables from .env file
import "dotenv/config";

import { loadConfig, createLogger, LogLevel, type NervaConfig } from "../../core/config/index.js";
import { NervaShell, getBannerString } from "../../apps/shell/index.js";
import { Kernel } from "../../core/kernel/kernel.js";
import { ToolRegistryImpl } from "../../core/tools/registry.js";
import { createTools } from "../../core/tools/index.js";
import { MemoryManager } from "../../core/memory/index.js";
import {
  OllamaAdapter,
  DEFAULT_OLLAMA_MODEL,
  type OllamaModelInfo,
} from "../../core/models/ollama-adapter.js";

const logger = createLogger("cli");

/**
 * CLI command handlers
 */
const commands: Record<string, (args: string[]) => Promise<void>> = {
  run: runCommand,
  help: helpCommand,
  version: versionCommand,
  config: configCommand,
  "model": modelCommand,
};

/**
 * Parse command line arguments
 */
function parseArgs(): { command: string; args: string[] } {
  const args = process.argv.slice(2);
  const command = args[0] || "run";
  return { command, args: args.slice(1) };
}

/**
 * Main entry point
 */
async function main(): Promise<void> {
  const { command, args } = parseArgs();

  const handler = commands[command];
  if (!handler) {
    console.error(`Unknown command: ${command}`);
    console.error('Run "nerva help" for available commands');
    process.exit(1);
  }

  try {
    await handler(args);
  } catch (error) {
    logger.error("Command failed", { error: (error as Error).message });
    console.error(`\nError: ${(error as Error).message}`);
    process.exit(1);
  }
}

/**
 * Run the Nerva shell
 */
async function runCommand(args: string[]): Promise<void> {
  logger.info("Starting Nerva...");

  // Parse run options
  const options = {
    configDir: getArgValue(args, "--config", "-c"),
    logLevel: getArgValue(args, "--log-level", "-l"),
    noColor: hasFlag(args, "--no-color"),
  };

  // Set log level
  if (options.logLevel) {
    const level = LogLevel[options.logLevel.toUpperCase() as keyof typeof LogLevel];
    if (level !== undefined) {
      logger.setLevel(level);
    }
  }

  // Load configuration
  logger.info("Loading configuration...");
  const config = await loadConfig(options.configDir);

  // Create model adapter
  logger.info("Initializing model adapter...");
  const { adapter: modelAdapter, modelName } = await createModelAdapter(config);

  // Create tool registry
  logger.info("Loading tools...");
  const toolRegistry = new ToolRegistryImpl();
  const tools = await createTools();
  for (const tool of tools) {
    if (config.tools.tools[tool.name]?.enabled !== false) {
      toolRegistry.register(tool);
    }
  }

  // Create memory manager
  const memoryManager = new MemoryManager({
    tokenBudget: config.policies.llm.maxTokensPerRequest,
    vectorStoreEnabled: true,
    summaryThreshold: 0.8,
    loggerBasePath: "./scratch/transcripts",
  });

  // Create kernel
  logger.info("Initializing kernel...");
  const kernel = new Kernel(
    {
      modelAdapter: config.models.default.local || config.models.default.cloud,
      toolsEnabled: Object.keys(config.tools.tools).filter(
        (t) => config.tools.tools[t].enabled
      ),
      agentsEnabled: ["planner", "executor", "summarizer"],
      memoryConfig: {
        tokenBudget: config.policies.llm.maxTokensPerRequest,
        vectorStoreEnabled: true,
      },
    },
    {
      modelAdapter,
      toolRegistry,
      memoryManager,
    }
  );

  // Create and start shell
  logger.info("Starting shell...");
  const shell = new NervaShell(kernel, {
    modelName,
    listModels: async () => {
      const installed = await modelAdapter.listModels();
      return installed.map((m) => ({
        name: m.name,
        parameterSize: m.parameterSize,
        sizeLabel: formatSize(m.sizeBytes),
      }));
    },
    onModelSelect: async (name: string) => {
      const next = new OllamaAdapter({
        model: name,
        baseUrl: process.env.OLLAMA_URL || "http://localhost:11434",
      });
      const health = await next.checkHealth();
      if (!health.ok) {
        throw new Error(health.error || `Model '${name}' is not available`);
      }
      kernel.setModelAdapter(next);
      // Remember the choice for the next session
      await persistOllamaModel(name);
    },
  });
  await shell.start();

  logger.info("Nerva stopped");
}

interface ModelAdapterResult {
  adapter: OllamaAdapter;
  modelName: string;
}

/**
 * Create model adapter based on configuration
 */
async function createModelAdapter(_config: NervaConfig): Promise<ModelAdapterResult> {
  // Use Ollama with Gemma 4 as the default model
  const model = process.env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL;
  const baseUrl = process.env.OLLAMA_URL || "http://localhost:11434";

  const adapter = new OllamaAdapter({ model, baseUrl });

  // If the configured model tag isn't installed exactly, fall back to the
  // closest installed variant of the same model family (e.g. gemma4 -> gemma4:e4b)
  try {
    const installed = await adapter.listModels();
    const exact = installed.some((m) => m.name === model);
    if (!exact && installed.length > 0) {
      const base = model.split(":")[0];
      const variant = installed.find((m) => m.name.split(":")[0] === base);
      if (variant) {
        logger.info(`Model '${model}' not installed; using '${variant.name}' instead`);
        adapter.setModel(variant.name);
      }
    }
  } catch {
    // Ollama unreachable - handled by the health check below
  }

  // Check if Ollama is running
  const health = await adapter.checkHealth();

  if (!health.ok) {
    logger.error("Ollama not available!");
    logger.error(health.error || "Unknown error");
    logger.info("");
    logger.info("To set up Ollama:");
    logger.info("1. Install: https://ollama.com/download");
    logger.info("2. Start:   ollama serve");
    logger.info(`3. Pull:    ollama pull ${model}`);
    logger.info("4. Run:     npm start");
    logger.info("");

    // Return adapter anyway - will show error on use
    return { adapter, modelName: `${model} (not running)` };
  }

  logger.info(`Using Ollama: ${model} (local)`);
  return { adapter, modelName: model };
}

/**
 * Show help
 */
async function helpCommand(_args: string[]): Promise<void> {
  console.log("\n" + getBannerString());
  console.log(`
Nerva - LLM-native Agent Harness

USAGE:
  nerva <command> [options]

COMMANDS:
  run             Start the Nerva shell (default)
  help            Show this help message
  version         Show version information
  config          Show current configuration
  model list      List configured and installed (Ollama) models
  model select    Pick a model interactively: nerva model select [name]
  model pull      Download a model

RUN OPTIONS:
  -c, --config <dir>    Configuration directory (default: ./config)
  -l, --log-level       Log level: debug, info, warn, error
  --no-color            Disable color output

ENVIRONMENT VARIABLES:
  OPENAI_API_KEY        OpenAI API key for cloud models
  ANTHROPIC_API_KEY     Anthropic API key for Claude models
  NERVA_LOG_LEVEL       Default log level
  NERVA_CONFIG_DIR      Default config directory

EXAMPLES:
  nerva                 Start shell with default config
  nerva run -l debug    Start with debug logging
  nerva config          Show current configuration
  nerva model list      List configured + installed Ollama models
  nerva model select    Interactively choose an installed model
  nerva model select gemma4:12b
                        Set a specific model as default

For more information, visit: https://github.com/nerva-project/nerva
`);
}

/**
 * Show version
 */
async function versionCommand(_args: string[]): Promise<void> {
  console.log("\n" + getBannerString() + "\n");
  console.log("Nerva v0.2.0");
  console.log(`Node.js ${process.version}`);
  console.log(`Platform: ${process.platform} ${process.arch}`);
}

/**
 * Show configuration
 */
async function configCommand(args: string[]): Promise<void> {
  const configDir = getArgValue(args, "--config", "-c");
  const config = await loadConfig(configDir);

  console.log("\n=== Nerva Configuration ===\n");

  console.log("Models:");
  for (const model of config.models.models) {
    const status = model.enabled ? "✓" : "✗";
    console.log(`  ${status} ${model.name} (${model.type}/${model.provider})`);
  }
  console.log(`  Default local: ${config.models.default.local}`);
  console.log(`  Default cloud: ${config.models.default.cloud}`);

  console.log("\nTools:");
  for (const [name, tool] of Object.entries(config.tools.tools)) {
    const toolConfig = tool as { enabled: boolean; description: string };
    const status = toolConfig.enabled ? "✓" : "✗";
    console.log(`  ${status} ${name}: ${toolConfig.description}`);
  }

  console.log("\nPolicies:");
  console.log(`  Filesystem roots: ${config.policies.filesystem.allowRoots.join(", ")}`);
  console.log(`  Network rate limit: ${config.policies.network.rateLimit.requests}/min`);
  console.log(`  Max tokens: ${config.policies.llm.maxTokensPerRequest}`);
  console.log(`  Max cost/request: $${config.policies.llm.maxCostPerRequest}`);

  console.log("\nEnvironment:");
  console.log(`  OPENAI_API_KEY: ${process.env.OPENAI_API_KEY ? "set" : "not set"}`);
  console.log(`  ANTHROPIC_API_KEY: ${process.env.ANTHROPIC_API_KEY ? "set" : "not set"}`);
}

/**
 * Model management command
 */
async function modelCommand(args: string[]): Promise<void> {
  const subcommand = args[0];

  switch (subcommand) {
    case "list":
      await modelListCommand();
      break;
    case "select":
    case "use":
      await modelSelectCommand(args.slice(1));
      break;
    case "pull":
      await modelPullCommand(args.slice(1));
      break;
    default:
      console.log("Usage: nerva model <list|select|pull> [options]");
  }
}

/**
 * Helper: Get the Ollama adapter for model management
 */
function getManagementAdapter(): OllamaAdapter {
  return new OllamaAdapter({
    baseUrl: process.env.OLLAMA_URL || "http://localhost:11434",
  });
}

/**
 * Format bytes as human readable size
 */
function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024 * 1024)).toFixed(1)} TB`;
  }
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${Math.round(bytes / (1024 * 1024))} MB`;
  }
  return `${bytes} B`;
}

/**
 * List installed models from the local Ollama instance
 * (same data source as `ollama list`)
 */
async function fetchInstalledModels(): Promise<OllamaModelInfo[]> {
  const adapter = getManagementAdapter();
  try {
    return await adapter.listModels();
  } catch (error) {
    console.log(`\n⚠️  Could not reach Ollama: ${(error as Error).message.split("\n")[0]}`);
    console.log("   Start it with: ollama serve");
    return [];
  }
}

/**
 * List models
 */
async function modelListCommand(): Promise<void> {
  const config = await loadConfig();
  const defaultLocal = process.env.OLLAMA_MODEL || config.models.default.local;

  console.log("\n=== Installed Ollama Models ===\n");

  const installed = await fetchInstalledModels();
  if (installed.length > 0) {
    for (const model of installed) {
      const isDefault = model.name === defaultLocal ? " ← default" : "";
      const details = [
        model.parameterSize,
        model.quantization,
        formatSize(model.sizeBytes),
      ]
        .filter(Boolean)
        .join(", ");
      console.log(`  ${model.name}${isDefault}`);
      console.log(`      ${details}`);
    }
  } else if (!process.env.OLLAMA_MODEL) {
    console.log(`  (none found — default remains ${defaultLocal})`);
  }

  console.log("\n=== Configured Models ===\n");

  console.log("Local Models:");
  for (const model of config.models.models.filter((m: { type: string }) => m.type === "local")) {
    const status = model.enabled ? "✓" : "✗";
    const isDefault = model.name === config.models.default.local ? "(default)" : "";
    console.log(`  ${status} ${model.name} ${isDefault}`);
    console.log(`      Provider: ${model.provider}`);
    console.log(`      Path: ${model.modelPath || "not set"}`);
    console.log(`      Context: ${model.contextSize} tokens`);
  }

  console.log("\nCloud Models:");
  for (const model of config.models.models.filter((m: { type: string }) => m.type === "cloud")) {
    const status = model.enabled ? "✓" : "✗";
    const isDefault = model.name === config.models.default.cloud ? "(default)" : "";
    console.log(`  ${status} ${model.name} ${isDefault}`);
    console.log(`      Provider: ${model.provider}`);
    console.log(`      Model ID: ${model.modelId || "not set"}`);
    console.log(`      Context: ${model.contextSize} tokens`);
    if (model.costPerToken) {
      console.log(`      Cost: $${model.costPerToken}/token`);
    }
  }

  console.log(
    `\nTip: run "nerva model select" to pick an installed model, ` +
      `or "nerva model pull gemma4:12b" to download one.`
  );
}

/**
 * Select a model interactively (or by name) and persist it to .env
 */
async function modelSelectCommand(args: string[]): Promise<void> {
  const requested = args[0];

  console.log("\n=== Select a Model ===\n");

  const models = await fetchInstalledModels();

  if (models.length === 0) {
    console.log("\nNo installed models found.");
    console.log("Pull one first, e.g.: ollama pull gemma4");
    return;
  }

  let selected: string | undefined;

  if (requested) {
    // Direct selection - accept exact match or base-name match
    selected =
      models.find((m) => m.name === requested)?.name ??
      models.find((m) => m.name.startsWith(`${requested}:`))?.name;

    if (!selected) {
      console.log(`Model "${requested}" is not installed.`);
      console.log("\nInstalled models:");
      for (const m of models) {
        console.log(`  - ${m.name}`);
      }
      console.log(`\nTo install it: ollama pull ${requested}`);
      process.exitCode = 1;
      return;
    }
  } else {
    // Interactive numbered picker
    const currentDefault = process.env.OLLAMA_MODEL;
    console.log("Installed models:\n");
    models.forEach((m, i) => {
      const marker =
        m.name === currentDefault
          ? colorizeCurrent(m.name)
          : `  ${i + 1}. ${m.name}`;
      console.log(marker);
    });

    selected = await promptForSelection(models);
    if (!selected) {
      console.log("\nCancelled.");
      return;
    }
  }

  persistOllamaModel(selected);
  console.log(`\n✓ Default model set to: ${selected}`);
  console.log("It will be used next time you run: nerva run");
}

function colorizeCurrent(name: string): string {
  return `→ ${name}  (current default)`;
}

/**
 * Prompt user to pick one of the models by number, with readline
 */
async function promptForSelection(models: OllamaModelInfo[]): Promise<string | undefined> {
  const readline = await import("readline");
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question("\nSelect model number (or press Enter to cancel): ", (answer) => {
      rl.close();
      const index = parseInt(answer.trim(), 10);
      if (!Number.isNaN(index) && index >= 1 && index <= models.length) {
        resolve(models[index - 1].name);
      } else {
        resolve(undefined);
      }
    });
  });
}

/**
 * Persist OLLAMA_MODEL=<name> into the project .env file
 */
async function persistOllamaModel(modelName: string): Promise<void> {
  const { promises: fs } = await import("fs");
  const path = await import("path");
  const envPath = path.join(process.cwd(), ".env");

  let content = "";
  try {
    content = await fs.readFile(envPath, "utf-8");
  } catch {
    // No .env file yet
  }

  const line = `OLLAMA_MODEL=${modelName}`;
  if (/^OLLAMA_MODEL=.*$/m.test(content)) {
    content = content.replace(/^OLLAMA_MODEL=.*$/m, line);
  } else {
    content = content.trimEnd() + (content ? "\n" : "") + `${line}\n`;
  }

  await fs.writeFile(envPath, content, "utf-8");
}

/**
 * Pull/download a model
 */
async function modelPullCommand(args: string[]): Promise<void> {
  const modelName = args[0];

  if (!modelName) {
    console.log("Usage: nerva model pull <model-name>");
    console.log("\nRecommended models:");
    console.log("  gemma4           - Google Gemma 4 (Nerva default)");
    console.log("  gemma4:e4b       - Gemma 4 Effective 4B (laptops, ~3GB)");
    console.log("  gemma4:12b       - Gemma 4 12B (~8GB)");
    console.log("  gemma4:26b       - Gemma 4 26B MoE (~17GB)");
    console.log("  gemma4:31b       - Gemma 4 31B Dense (~20GB)");
    console.log("  qwen2.5:1.5b     - Fast small model (~1GB)");
    return;
  }

  console.log(`\nPulling model: ${modelName}...`);

  // Delegate to the ollama CLI so progress bars stream through
  const { spawn } = await import("child_process");
  const child = spawn("ollama", ["pull", modelName], { stdio: "inherit", shell: true });

  await new Promise<void>((resolve) => {
    child.on("close", (code) => {
      if (code === 0) {
        console.log(`\n✓ Pulled ${modelName}`);
        console.log(`Run "nerva model select ${modelName}" to make it the default.`);
      } else {
        console.error(`\n✗ Failed to pull ${modelName} (exit code ${code})`);
      }
      resolve();
    });
  });
}

/**
 * Helper: Get argument value
 */
function getArgValue(args: string[], long: string, short?: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === long || (short && args[i] === short)) {
      return args[i + 1];
    }
    if (args[i].startsWith(`${long}=`)) {
      return args[i].split("=")[1];
    }
  }
  return undefined;
}

/**
 * Helper: Check for flag
 */
function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

// Run main
main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
