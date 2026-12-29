/**
 * Nerva Shell - Interactive TUI Application
 */

import { spawn } from "child_process";
import { promises as fs } from "fs";
import * as path from "path";
import type {
  Kernel,
  KernelEvent,
  PlanEventData,
  StepEventData,
} from "../../core/kernel/kernel.js";
import type { ApprovalDecision, ApprovalRequest } from "../../core/kernel/approvals.js";
import { COMMON_COMMANDS } from "../../core/kernel/common-commands.js";
import { WORKFLOWS } from "../../core/kernel/workflows.js";
import { nervaHome } from "../../core/config/settings.js";
import { isEmbeddingModel } from "../../core/models/ollama-session.js";
import {
  OLLAMA_DOWNLOAD_URL,
  RECOMMENDED_MODELS,
  type OllamaStatus,
} from "../../core/models/ollama-manager.js";
import { colorize, fg } from "./ansi.js";
import { getBannerLines, getExitBannerString } from "./banner.js";
import { KeyReader, type Key } from "./keys.js";
import { formatDuration, Renderer, selectableItems } from "./renderer.js";
import {
  dropRedrawn,
  needsTerminal,
  resolveFolder,
  runAttached,
  runCaptured,
} from "./terminal.js";
import { sanitize } from "./text.js";
import type {
  Block,
  Menu,
  MenuItem,
  ShellConfig,
  ShellConnection,
  ShellInput,
  ShellOutput,
  Thread,
  View,
} from "./types.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const MAX_BLOCKS = 500;
const APPROVAL_DELAY_MS = 400;
/** Output kept from one command: on screen, and for the model to read */
const MAX_COMMAND_OUTPUT = 200_000;
const MAX_REMEMBERED_OUTPUT = 4000;

interface SlashCommand {
  name: string;
  args?: string;
  description: string;
  run: (args: string) => void | Promise<void>;
}

/** An entry in the list above the prompt */
interface Suggestion {
  label: string;
  description: string;
  /** What Tab puts in the prompt */
  insert: string;
}

/** Work in progress that ctrl+c can cancel */
interface Job {
  label: string;
  startedAt: number;
  abort: AbortController;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}

/**
 * Main Nerva Shell class
 */
export class NervaShell {
  private readonly input: ShellInput;
  private readonly output: ShellOutput;
  private readonly renderer: Renderer;
  private readonly keys = new KeyReader();
  private readonly connection?: ShellConnection;
  private readonly commands: SlashCommand[];
  private readonly historyPath: string;
  private readonly historySize: number;
  private readonly scratchpadPath: string;

  private threads: Thread[] = [];
  private thread: Thread;
  private text = "";
  private cursor = 0;
  private scroll = 0;
  private suggestionIndex = 0;
  private menu?: Menu;
  private panel: "help" | "scratchpad" | null = null;
  private approval?: {
    request: ApprovalRequest;
    shownAt: number;
    resolve: (decision: ApprovalDecision) => void;
  };
  private job?: Job;
  private warming?: AbortController;

  private history: string[] = [];
  private historyIndex = -1;
  private lastInputAt = 0;
  private deliberate = false;
  private draft = "";
  private scratchpad: string[] = [""];
  private scratchCursor = { row: 0, col: 0 };
  private scratchChanged = false;

  private timer?: ReturnType<typeof setInterval>;
  private pendingDraw?: ReturnType<typeof setTimeout>;
  private running = false;
  /** True while another program, such as vim, has the terminal */
  private handedOver = false;
  private previousFolder?: string;
  private onStopped?: () => void;
  private restoreConsole?: () => void;

  constructor(
    private kernel: Kernel,
    private config: ShellConfig = {}
  ) {
    this.input = config.input ?? process.stdin;
    this.output = config.output ?? process.stdout;
    this.renderer = new Renderer(this.output);
    this.connection = config.connection;
    this.historyPath = config.historyPath ?? path.join(nervaHome(), "history");
    this.historySize = config.historySize ?? 200;
    // Absolute, so it stays the same file when the folder changes
    this.scratchpadPath = path.resolve(config.scratchpadPath ?? "./scratch/scratchpad.md");
    this.commands = this.buildCommands();
    this.thread = this.createThread("Main");

    this.kernel.setApprovalHandler((request) => this.askApproval(request));
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  /**
   * Start the shell. Resolves when the user exits.
   */
  async start(): Promise<void> {
    this.running = true;
    await this.loadHistory();
    await this.loadScratchpad();

    const stopped = new Promise<void>((resolve) => (this.onStopped = resolve));
    this.setupTerminal();
    this.showWelcome();
    this.draw();
    if (this.connection) void this.guard(this.checkConnection());
    await stopped;
  }

  /**
   * Stop the shell
   */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.approval?.resolve("deny");
    this.job?.abort.abort();
    this.warming?.abort();
    clearInterval(this.timer);
    clearTimeout(this.pendingDraw);

    await this.saveHistory();
    await this.saveScratchpad();
    this.cleanupTerminal();
    this.output.write(`\n${getExitBannerString()}\n${dim("  session closed")}\n\n`);
    this.onStopped?.();
  }

  private readonly onData = (chunk: string | Buffer): void => {
    const keys = this.keys.read(chunk.toString());
    // One key after a pause is a decision. Anything else is someone typing
    this.deliberate = keys.length === 1 && Date.now() - this.lastInputAt >= APPROVAL_DELAY_MS;
    this.lastInputAt = Date.now();
    for (const key of keys) {
      if (!this.running) return;
      this.handleKey(key);
    }
    this.draw();
  };

  private readonly onResize = (): void => {
    this.renderer.invalidate();
    this.draw();
  };

  /** Last resort, so a crash can't leave the terminal in raw mode */
  private readonly onExit = (): void => this.cleanupTerminal();

  private setupTerminal(): void {
    if (this.input.isTTY) this.input.setRawMode?.(true);
    this.input.setEncoding?.("utf8");
    this.input.resume?.();
    this.input.on("data", this.onData);
    this.output.on("resize", this.onResize);
    this.renderer.open();

    if (this.output === (process.stdout as ShellOutput)) {
      process.once("exit", this.onExit);
      // Anything printed directly would land on top of the interface
      const saved = { log: console.log, warn: console.warn, error: console.error };
      const capture = (...args: unknown[]) => {
        this.add({ kind: "note", text: sanitize(args.map(String).join(" ")) });
        this.draw();
      };
      Object.assign(console, { log: capture, warn: capture, error: capture });
      this.restoreConsole = () => Object.assign(console, saved);
    }
  }

  private cleanupTerminal(): void {
    this.input.off("data", this.onData);
    this.output.off("resize", this.onResize);
    process.off("exit", this.onExit);
    if (this.input.isTTY) this.input.setRawMode?.(false);
    this.input.pause?.();
    this.renderer.close();
    this.restoreConsole?.();
  }

  // ── Drawing ──────────────────────────────────────────────────────────────

  /** Text currently on screen */
  get screen(): string[] {
    return this.renderer.screen;
  }

  private draw(): void {
    if (!this.running || this.handedOver) return;
    clearTimeout(this.pendingDraw);
    this.pendingDraw = undefined;
    this.renderer.draw(this.buildView());
  }

  /** Redraw soon. Groups the many small updates of a streaming answer */
  private drawSoon(): void {
    this.pendingDraw ??= setTimeout(() => this.draw(), 40);
  }

  private buildView(): View {
    const suggestions = this.suggestions();
    this.suggestionIndex = Math.min(this.suggestionIndex, Math.max(0, suggestions.length - 1));

    let activity: string | undefined;
    if (this.job && !this.approval) {
      const elapsed = Date.now() - this.job.startedAt;
      const frame = SPINNER[Math.floor(elapsed / 100) % SPINNER.length];
      const seconds = `${Math.floor(elapsed / 1000)}s`;
      activity = `${bright(frame)} ${this.job.label} ${dim(`${seconds} · ctrl+c to cancel`)}`;
    }

    const count = this.thread.messageCount;
    return {
      blocks: this.thread.blocks,
      scroll: this.scroll,
      input: this.text,
      cursor: this.cursor,
      suggestions: suggestions.map((s) => ({ name: s.label, description: s.description })),
      suggestionIndex: this.suggestionIndex,
      activity,
      approval: this.approval && {
        title: sanitize(this.approval.request.title),
        details: this.approval.request.details.map(sanitize),
        scope: this.approval.request.scope,
      },
      menu: this.menu,
      panel: this.buildPanel(),
      statusLeft: dim(
        `${sanitize(path.basename(process.cwd()) || process.cwd())} · ${this.thread.name}${count > 0 ? ` · ${count} ${count === 1 ? "message" : "messages"}` : ""}`
      ),
      statusRight: this.connectionLabel(),
    };
  }

  private connectionLabel(): string {
    if (!this.connection) return "";
    const { model, ready } = this.connection;
    if (!ready) return `${colorize("○", fg.yellow)} ${dim("no model · /connect")}`;
    if (this.warming) return `${colorize("◌", fg.yellow)} ${dim(`loading ${model}`)}`;
    return `${colorize("●", fg.green)} ${dim(model)}`;
  }

  private buildPanel(): View["panel"] {
    if (this.panel === "help") return { title: "Help", lines: this.helpLines() };
    if (this.panel === "scratchpad") {
      const room = Math.max(1, this.renderer.height - 9);
      const first = Math.max(0, this.scratchCursor.row - room + 1);
      const lines = this.scratchpad.slice(first, first + room);
      while (lines.length < room) lines.push("");
      return {
        title: "Scratchpad · esc to close",
        lines,
        cursor: { row: this.scratchCursor.row - first, col: this.scratchCursor.col },
      };
    }
    return undefined;
  }

  private helpLines(): string[] {
    const row = (key: string, text: string) => `${bright(key.padEnd(12))}${dim(text)}`;
    return [
      "Ask in plain words, or type a command:",
      "",
      row("$cmd", "run it in your own shell: $npm test, $vim x, $cd .."),
      row("read x", "read, list, search for, fetch, run, git …"),
      row("/", "all slash commands"),
      row("ctrl+k", "command menu"),
      row("ctrl+t", "threads"),
      row("ctrl+p", "scratchpad"),
      row("ctrl+l", "clear"),
      row("pgup pgdn", "scroll"),
      row("↑ ↓", "input history"),
      row("ctrl+c", "cancel, or exit"),
      "",
      dim("Nerva asks before it changes anything. What you type after $ runs at once."),
      dim("Any key closes this."),
    ];
  }

  private showWelcome(): void {
    const example = (text: string, note: string) =>
      `  ${colorize(text.padEnd(26), fg.white)}${dim(note)}`;
    this.add({
      kind: "banner",
      lines: [
        "",
        ...getBannerLines(),
        "",
        example("/changes", "what happened here this week"),
        example("/review", "check your uncommitted work"),
        example("$npm test", "run a command, then ask about it"),
        example("explain package.json", "or just ask, in plain words"),
        "",
        dim("  / commands  ·  $ shell  ·  ? help  ·  ctrl+c exit"),
        "",
      ],
    });
  }

  private add<T extends Block>(block: T, thread: Thread = this.thread): T {
    thread.blocks.push(block);
    if (thread.blocks.length > MAX_BLOCKS) thread.blocks.shift();
    return block;
  }

  // ── Keys ─────────────────────────────────────────────────────────────────

  private handleKey(key: Key): void {
    if (key.name === "ctrl+c") return this.interrupt();
    if (this.approval) return this.handleApprovalKey(key);
    if (this.menu) return this.handleMenuKey(this.menu, key);
    if (this.panel === "help") {
      this.panel = null;
      return;
    }
    if (this.panel === "scratchpad") return this.handleScratchpadKey(key);
    this.handleInputKey(key);
  }

  private interrupt(): void {
    if (this.job) {
      this.job.abort.abort();
      this.approval?.resolve("deny");
    } else if (this.menu || this.panel) {
      this.menu = undefined;
      this.panel = null;
    } else if (this.text) {
      this.setInput("");
    } else {
      void this.stop();
    }
  }

  private handleApprovalKey(key: Key): void {
    const { request, resolve, shownAt } = this.approval!;
    if (key.name === "pageup" || key.name === "pagedown") return this.scrollBy(key.name);
    if (key.name === "escape") return resolve("deny");
    // A "y" that is part of a paste or of a sentence being typed is not an answer
    if (key.pasted || !this.deliberate || Date.now() - shownAt < APPROVAL_DELAY_MS) return;
    switch (key.name === "text" ? key.text.toLowerCase() : "") {
      case "y":
        return resolve("allow");
      case "a":
        return resolve("always");
      case "n":
        return resolve("deny");
      case "v":
        this.add({ kind: "output", text: request.details.map(sanitize).join("\n") });
        this.scroll = 0;
    }
  }

  private handleMenuKey(menu: Menu, key: Key): void {
    const items = selectableItems(menu);
    switch (key.name) {
      case "escape":
        this.menu = undefined;
        return;
      case "up":
        menu.index = items.length ? (menu.index - 1 + items.length) % items.length : 0;
        return;
      case "down":
        menu.index = items.length ? (menu.index + 1) % items.length : 0;
        return;
      case "enter": {
        const item = items[menu.index];
        if (!item) return;
        this.menu = undefined;
        void this.guard(item.run());
        return;
      }
      case "backspace":
        if (menu.filter) {
          menu.filter = menu.filter.slice(0, -1);
          menu.index = 0;
        }
        return;
      case "text":
        if (menu.filter !== undefined) {
          menu.filter += oneLine(key.text);
          menu.index = 0;
        }
    }
  }

  private handleInputKey(key: Key): void {
    const suggestions = this.suggestions();
    switch (key.name) {
      case "enter":
        // After "$", run exactly what was typed, never a suggestion
        return this.submit(this.text.startsWith("$") ? undefined : suggestions[this.suggestionIndex]);
      case "tab":
        if (suggestions[this.suggestionIndex]) {
          this.setInput(suggestions[this.suggestionIndex].insert);
        }
        return;
      case "up":
        if (suggestions.length > 0) {
          this.suggestionIndex =
            (this.suggestionIndex - 1 + suggestions.length) % suggestions.length;
        } else this.navigateHistory(-1);
        return;
      case "down":
        if (suggestions.length > 0) {
          this.suggestionIndex = (this.suggestionIndex + 1) % suggestions.length;
        } else this.navigateHistory(1);
        return;
      case "pageup":
      case "pagedown":
        return this.scrollBy(key.name);
      case "left":
        this.cursor -= this.charBefore().length;
        return;
      case "right":
        this.cursor += this.charAfter().length;
        return;
      case "home":
      case "ctrl+a":
        this.cursor = 0;
        return;
      case "end":
      case "ctrl+e":
        this.cursor = this.text.length;
        return;
      case "backspace": {
        const size = this.charBefore().length;
        return this.edit(this.cursor - size, this.cursor, "");
      }
      case "delete":
        return this.edit(this.cursor, this.cursor + this.charAfter().length, "");
      case "ctrl+u":
        return this.edit(0, this.cursor, "");
      case "ctrl+w": {
        const kept = this.text.slice(0, this.cursor).replace(/\S+\s*$/, "").length;
        return this.edit(kept, this.cursor, "");
      }
      case "escape":
        return this.setInput("");
      case "ctrl+d":
        if (!this.text) void this.stop();
        return;
      case "ctrl+k":
        return this.openCommandMenu();
      case "ctrl+t":
        return this.openThreadMenu();
      case "ctrl+p":
        this.panel = "scratchpad";
        return;
      case "ctrl+l":
        return this.clear();
      case "text":
        if (key.text === "?" && !this.text) {
          this.panel = "help";
          return;
        }
        this.edit(this.cursor, this.cursor, oneLine(key.text));
    }
  }

  private handleScratchpadKey(key: Key): void {
    const pos = this.scratchCursor;
    const lines = this.scratchpad;
    const line = lines[pos.row];
    switch (key.name) {
      case "escape":
      case "ctrl+p":
        this.panel = null;
        void this.saveScratchpad();
        return;
      case "enter":
        lines.splice(pos.row, 1, line.slice(0, pos.col), line.slice(pos.col));
        pos.row++;
        pos.col = 0;
        break;
      case "backspace":
        if (pos.col > 0) {
          lines[pos.row] = line.slice(0, pos.col - 1) + line.slice(pos.col);
          pos.col--;
        } else if (pos.row > 0) {
          pos.col = lines[pos.row - 1].length;
          lines[pos.row - 1] += line;
          lines.splice(pos.row, 1);
          pos.row--;
        }
        break;
      case "up":
      case "down":
        pos.row = clamp(pos.row + (key.name === "up" ? -1 : 1), 0, lines.length - 1);
        pos.col = Math.min(pos.col, lines[pos.row].length);
        return;
      case "left":
        pos.col = Math.max(0, pos.col - 1);
        return;
      case "right":
        pos.col = Math.min(line.length, pos.col + 1);
        return;
      case "text": {
        const added = sanitize(key.text).split("\n");
        const tail = line.slice(pos.col);
        added[0] = line.slice(0, pos.col) + added[0];
        pos.col = added[added.length - 1].length;
        added[added.length - 1] += tail;
        lines.splice(pos.row, 1, ...added);
        pos.row += added.length - 1;
        break;
      }
      default:
        return;
    }
    this.scratchChanged = true;
  }

  // ── Input line ───────────────────────────────────────────────────────────

  private setInput(text: string): void {
    this.text = text;
    this.cursor = text.length;
    this.suggestionIndex = 0;
  }

  private edit(from: number, to: number, insert: string): void {
    this.text = this.text.slice(0, from) + insert + this.text.slice(to);
    this.cursor = from + insert.length;
    this.suggestionIndex = 0;
    this.historyIndex = -1;
  }

  private charBefore(): string {
    return [...this.text.slice(0, this.cursor)].pop() ?? "";
  }

  private charAfter(): string {
    return [...this.text.slice(this.cursor)][0] ?? "";
  }

  private scrollBy(direction: "pageup" | "pagedown"): void {
    const page = Math.max(1, this.renderer.height - 8);
    const change = direction === "pageup" ? page : -page;
    const most = this.renderer.contentHeight(this.thread.blocks);
    this.scroll = clamp(this.scroll + change, 0, most);
  }

  private navigateHistory(direction: number): void {
    if (this.history.length === 0) return;
    if (this.historyIndex === -1) {
      if (direction > 0) return;
      this.draft = this.text;
      this.historyIndex = this.history.length;
    }
    const next = Math.max(0, this.historyIndex + direction);
    if (next >= this.history.length) {
      this.historyIndex = -1;
      this.setInput(this.draft);
    } else {
      this.setInput(this.history[next]);
      this.historyIndex = next;
    }
  }

  private suggestions(): Suggestion[] {
    const typed = this.text.match(/^([/$])(\S*)$/);
    // While stepping through history, up and down keep moving through it
    if (!typed || this.historyIndex !== -1) return [];
    const start = typed[2].toLowerCase();

    if (typed[1] === "$") {
      return COMMON_COMMANDS.filter((c) => c.usage.startsWith(start)).map((c) => ({
        label: `$${c.usage}`,
        description: c.description,
        // Up to the first word the user has to fill in
        insert: `$${c.usage.replace(/[A-Z]{3,}.*$/, "")}`,
      }));
    }
    return this.commands
      .filter((c) => c.name.startsWith(start))
      .map((c) => ({
        label: `/${c.name}${c.args ? ` ${c.args}` : ""}`,
        description: c.description,
        insert: `/${c.name}${c.args ? " " : ""}`,
      }));
  }

  private submit(suggestion?: Suggestion): void {
    let input = this.text.trim();
    if (!input) return;

    if (suggestion && input !== suggestion.insert.trim()) {
      if (suggestion.insert.endsWith(" ")) return this.setInput(suggestion.insert);
      input = suggestion.insert;
    }

    const words: Record<string, string> = { help: "/help", exit: "/exit", quit: "/exit", clear: "/clear" };
    input = words[input.toLowerCase()] ?? input;

    const match = input.match(/^\/(\S+)\s*(.*)$/);
    const command = match && this.commands.find((c) => c.name === match[1].toLowerCase());

    // Commands that only open menus still work while Nerva is busy
    if (this.job && !(command && ["exit", "help", "threads"].includes(command.name))) {
      this.add({ kind: "note", text: "Still working on the last request. Press ctrl+c to cancel it." });
      this.scroll = 0;
      return;
    }

    if (this.history[this.history.length - 1] !== input) {
      this.history.push(input);
      if (this.history.length > this.historySize) this.history.shift();
    }
    this.historyIndex = -1;
    this.setInput("");
    this.scroll = 0;

    if (match && !command) {
      this.add({ kind: "error", text: `There's no /${match[1]} command. Type / to see them all.` });
      return;
    }
    if (input.startsWith("$")) void this.guard(this.runCommand(input.slice(1).trim()));
    else void this.guard(command ? command.run(match[2].trim()) : this.ask(input));
  }

  // ── The user's own commands ──────────────────────────────────────────────

  /**
   * Run what the user typed after "$". It is their command, so there is no
   * approval. Nerva keeps the output, so they can ask about it.
   */
  private async runCommand(line: string): Promise<void> {
    // "$$ command" hands over the terminal even if Nerva doesn't know the program
    const forced = line.startsWith("$");
    let command = forced ? line.slice(1).trim() : line;
    if (!command) return;
    this.add({ kind: "user", text: `$ ${sanitize(command)}` });

    // A shell started for one command can't change our folder, so do it here
    const cd = command.match(/^cd(?:\s+("[^"]+"|'[^']+'|[^\s&|;<>]+))?\s*(?:&&\s*(.+))?$/);
    if (cd) {
      this.changeFolder((cd[1] ?? "").replace(/^(["'])(.*)\1$/, "$2"));
      await this.kernel.remember(this.thread.id, `I moved to the folder ${process.cwd()}`);
      if (!cd[2]) return;
      command = cd[2];
    }

    if (forced || needsTerminal(command)) await this.handOver(command, forced);
    else await this.capture(command);
  }

  private changeFolder(target: string): void {
    const folder = resolveFolder(target, this.previousFolder);
    const from = process.cwd();
    try {
      process.chdir(folder);
    } catch {
      throw new Error(`No such folder: ${folder}`);
    }
    this.previousFolder = from;
    this.add({ kind: "success", text: `${sanitize(process.cwd())}\n` });
  }

  /** Run a command inside the interface, showing output as it arrives */
  private async capture(command: string): Promise<void> {
    const thread = this.thread;
    const started = Date.now();
    let block: Extract<Block, { kind: "output" }> | undefined;
    let raw = "";
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      refresh = undefined;
      const text = sanitize(dropRedrawn(raw)).trimEnd();
      if (!text) return;
      block ??= this.add({ kind: "output", text: "", tail: true }, thread);
      block.text = text;
      this.draw();
    };

    await this.runJob("Running", async (job) => {
      const code = await runCaptured(
        command,
        (chunk) => {
          raw = (raw + chunk).slice(-MAX_COMMAND_OUTPUT);
          refresh ??= setTimeout(show, 60);
        },
        job.abort.signal
      ).finally(() => clearTimeout(refresh));
      show();

      const duration = formatDuration(Date.now() - started);
      if (job.abort.signal.aborted) this.add({ kind: "note", text: "Cancelled.\n" }, thread);
      else if (code === 0) this.add({ kind: "note", text: `${duration}\n` }, thread);
      else this.add({ kind: "error", text: `exit code ${code} · ${duration}\n` }, thread);

      const ending = job.abort.signal.aborted ? "I cancelled it." : `Exit code: ${code}`;
      await this.rememberCommand(thread, command, block?.text || "(no output)", ending);
    });
  }

  /** Give a program the whole terminal, and take it back when it ends */
  private async handOver(command: string, wait: boolean): Promise<void> {
    const thread = this.thread;
    this.handedOver = true;
    this.input.off("data", this.onData);
    this.input.pause?.();
    if (this.input.isTTY) this.input.setRawMode?.(false);
    this.renderer.close();

    let code: number;
    try {
      code = await runAttached(command);
      // Keep errors, and output that isn't on a screen of its own, readable
      if (wait || code !== 0) {
        this.output.write(`\n${dim(`exit code ${code} · press any key to go back to Nerva`)}`);
        if (this.input.isTTY) this.input.setRawMode?.(true);
        await new Promise<void>((resolve) => {
          this.input.once("data", () => resolve());
          this.input.resume?.();
        });
      }
    } finally {
      if (this.input.isTTY) this.input.setRawMode?.(true);
      this.input.on("data", this.onData);
      this.input.resume?.();
      this.renderer.open();
      this.handedOver = false;
    }
    this.add(
      code === 0
        ? { kind: "note", text: "Done.\n" }
        : { kind: "error", text: `exit code ${code}\n` },
      thread
    );
    await this.rememberCommand(thread, command, "(it used the full screen, so there is no output)", `Exit code: ${code}`);
  }

  private rememberCommand(
    thread: Thread,
    command: string,
    output: string,
    ending: string
  ): Promise<void> {
    thread.lastActivityAt = Date.now();
    // Errors and totals come last, so keep the end
    const kept =
      output.length > MAX_REMEMBERED_OUTPUT ? `[…]\n${output.slice(-MAX_REMEMBERED_OUTPUT)}` : output;
    return this.kernel.remember(
      thread.id,
      `I ran a command in ${process.cwd()}:\n<terminal>\n$ ${sanitize(command)}\n${kept.replace(/<\/?terminal>/gi, "")}\n</terminal>\n${ending}`
    );
  }

  // ── Slash commands ───────────────────────────────────────────────────────

  private buildCommands(): SlashCommand[] {
    const commands: SlashCommand[] = WORKFLOWS.map((workflow) => ({
      name: workflow.id,
      description: workflow.description,
      run: () => this.ask(`/${workflow.id}`),
    }));

    if (this.config.connection) {
      commands.push(
        {
          name: "connect",
          description: "Connect to Ollama, or /connect <address>",
          run: (url) => this.connect(url),
        },
        {
          name: "models",
          description: "Switch or download models",
          run: () => this.openModelMenu(),
        },
        {
          name: "pull",
          args: "<model>",
          description: "Download a model by name",
          run: (name) => this.pull(name),
        }
      );
    }

    commands.push(
      { name: "tools", description: "What Nerva can use", run: () => this.showTools() },
      { name: "new", description: "Start a new thread", run: () => this.switchTo(this.createThread()) },
      { name: "threads", description: "Switch threads", run: () => this.openThreadMenu() },
      {
        name: "scratchpad",
        description: "Open your notes",
        run: () => {
          this.panel = "scratchpad";
        },
      },
      { name: "clear", description: "Clear the screen", run: () => this.clear() },
      {
        name: "help",
        description: "Keys and tips",
        run: () => {
          this.panel = "help";
        },
      },
      { name: "exit", description: "Close Nerva", run: () => this.stop() }
    );
    return commands;
  }

  private openCommandMenu(): void {
    this.menu = {
      title: "Commands",
      index: 0,
      filter: "",
      items: this.commands.map((command) => ({
        label: `/${command.name}`,
        meta: command.description,
        run: () => {
          if (command.args) return this.setInput(`/${command.name} `);
          if (this.job && !["exit", "help", "threads"].includes(command.name)) return;
          return command.run("");
        },
      })),
    };
  }

  private openThreadMenu(): void {
    const threads = [...this.threads].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    this.menu = {
      title: "Threads",
      index: 0,
      items: [
        ...threads.map((thread) => ({
          label: thread.name,
          meta: `${thread.messageCount} messages`,
          current: thread === this.thread,
          run: () => this.switchTo(thread),
        })),
        { label: "+ New thread", run: () => this.switchTo(this.createThread()) },
      ],
    };
  }

  private showTools(): void {
    const tools = this.config.tools ?? [];
    const width = Math.max(0, ...tools.map((t) => t.name.length)) + 2;
    this.add({
      kind: "output",
      text: [
        "",
        ...tools.map((t) => `${t.name.padEnd(width)}${t.description}`),
        "",
        "Turn tools on or off in config/tools.yaml",
        "",
      ].join("\n"),
    });
  }

  private clear(): void {
    this.thread.blocks = [];
    this.scroll = 0;
  }

  private createThread(name = `Thread ${this.threads.length + 1}`): Thread {
    const thread: Thread = {
      id: `thread_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name,
      blocks: [],
      messageCount: 0,
      lastActivityAt: Date.now(),
    };
    this.threads.push(thread);
    return thread;
  }

  private switchTo(thread: Thread): void {
    this.thread = thread;
    this.scroll = 0;
  }

  // ── Requests ─────────────────────────────────────────────────────────────

  /** Run something cancellable, with a spinner while it lasts */
  private async runJob(label: string, work: (job: Job) => Promise<void>): Promise<void> {
    const job: Job = { label, startedAt: Date.now(), abort: new AbortController() };
    this.job = job;
    this.timer = setInterval(() => this.draw(), 100);
    this.draw();
    try {
      await work(job);
    } finally {
      clearInterval(this.timer);
      this.job = undefined;
      this.draw();
    }
  }

  private async ask(input: string): Promise<void> {
    const thread = this.thread;
    this.add({ kind: "user", text: sanitize(input) });

    await this.runJob("Thinking", async (job) => {
      let plan: Extract<Block, { kind: "plan" }> | undefined;
      let answer: Extract<Block, { kind: "answer" }> | undefined;
      let raw = "";

      this.kernel.onEvent((event: KernelEvent) => {
        switch (event.type) {
          case "plan_created": {
            const { steps } = event.data as PlanEventData;
            plan = this.add(
              {
                kind: "plan",
                steps: steps.map((s) => ({
                  id: s.id,
                  label: sanitize(s.label),
                  status: "waiting" as const,
                })),
              },
              thread
            );
            job.label = "Working";
            break;
          }
          case "step_started":
          case "step_completed":
          case "step_failed": {
            const { stepId, durationMs } = event.data as StepEventData;
            const step = plan?.steps.find((s) => s.id === stepId);
            if (step) {
              step.status =
                event.type === "step_started"
                  ? "running"
                  : event.type === "step_completed"
                    ? "done"
                    : "failed";
              step.durationMs = durationMs;
            }
            break;
          }
          case "tool_started":
            job.label = "Working";
            break;
          case "answer_started":
            job.label = "Writing";
            break;
          case "token":
            raw += (event.data as { text: string }).text;
            if (!answer) {
              if (plan) this.add({ kind: "note", text: "" }, thread);
              answer = this.add({ kind: "answer", text: "" }, thread);
            }
            answer.text = sanitize(raw).trimStart();
            break;
          default:
            return;
        }
        this.drawSoon();
      });

      const response = await this.kernel.process(input, {
        threadId: thread.id,
        userId: "shell-user",
        history: [],
        metadata: { shell: true },
        signal: job.abort.signal,
      });
      this.kernel.onEvent(() => undefined);

      const content = sanitize(response.content);
      if (job.abort.signal.aborted) {
        this.add({ kind: "note", text: "Cancelled." }, thread);
      } else if (response.type === "error") {
        this.add({ kind: "error", text: content }, thread);
      } else if (answer) {
        answer.text = content;
      } else {
        this.add({ kind: "output", text: content }, thread);
      }
      const duration = formatDuration(response.metadata.duration_ms);
      this.add({ kind: "note", text: `${duration}\n` }, thread);
      thread.messageCount += 2;
      thread.lastActivityAt = Date.now();
    });
  }

  private askApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (!this.running || this.job?.abort.signal.aborted) return Promise.resolve("deny");
    return new Promise((resolve) => {
      this.menu = undefined;
      this.panel = null;
      this.approval = {
        request,
        shownAt: Date.now(),
        resolve: (decision) => {
          this.approval = undefined;
          resolve(decision);
        },
      };
      this.draw();
    });
  }

  // ── Ollama ───────────────────────────────────────────────────────────────

  /** Look at the connection and show whatever the user needs to do next */
  private async checkConnection(announce = false): Promise<void> {
    const connection = this.connection!;
    const wanted = connection.model;
    const status = await connection.refresh();

    if (status.state !== "running") {
      this.showSetup(status);
    } else if (!connection.ready) {
      await this.openModelMenu(status);
    } else {
      if (connection.model.split(":")[0] !== wanted.split(":")[0]) {
        this.add({
          kind: "note",
          text: `${wanted} isn't downloaded, so Nerva is using ${connection.model}. Change it with /models.\n`,
        });
      }
      if (announce) {
        this.add({ kind: "success", text: `Connected to Ollama ${status.version}, using ${connection.model}\n` });
      }
      this.warmUp();
    }
    this.draw();
  }

  /** Load the model in the background so the first answer isn't slow */
  private warmUp(): void {
    this.warming?.abort();
    const warming = new AbortController();
    this.warming = warming;
    const done = () => {
      if (this.warming === warming) this.warming = undefined;
      this.draw();
    };
    this.connection!.warmUp(warming.signal).then(done, (error: Error) => {
      if (!warming.signal.aborted && this.running) {
        this.add({ kind: "error", text: `Couldn't load ${this.connection!.model}: ${error.message}` });
      }
      done();
    });
    this.draw();
  }

  private showSetup(status: OllamaStatus): void {
    const other: MenuItem = {
      label: "Use another address",
      meta: "Ollama on another computer",
      run: () => this.setInput("/connect "),
    };
    const skip: MenuItem = {
      label: "Continue without a model",
      meta: "read, list, search, git still work",
      run: () => undefined,
    };
    const retry = (label: string): MenuItem => ({ label, run: () => this.checkConnection(true) });

    if (status.state === "stopped") {
      this.menu = {
        title: "Connect to Ollama",
        intro: ["Ollama is installed but not running. Nerva uses it to run AI models on your computer."],
        index: 0,
        items: [
          { label: "Start Ollama", meta: "recommended", run: () => this.startOllama() },
          other,
          skip,
        ],
      };
    } else if (status.state === "not-installed") {
      this.menu = {
        title: "Connect to Ollama",
        intro: [
          "Nerva needs Ollama, a free app that runs AI models on your computer.",
          `Get it from ${OLLAMA_DOWNLOAD_URL}, then come back here.`,
        ],
        index: 0,
        items: [
          {
            label: "Open the download page",
            run: () => {
              openInBrowser(OLLAMA_DOWNLOAD_URL);
              this.showSetup(status);
            },
          },
          retry("I've installed it"),
          other,
          skip,
        ],
      };
    } else {
      this.menu = {
        title: "Connect to Ollama",
        intro: [`Nothing answered at ${status.url}.`],
        index: 0,
        items: [
          retry("Try again"),
          {
            label: "Use this computer instead",
            run: () => this.connect("127.0.0.1"),
          },
          other,
          skip,
        ],
      };
    }
  }

  private startOllama(): Promise<void> {
    return this.runJob("Starting Ollama", async () => {
      await this.connection!.start();
      await this.checkConnection(true);
    });
  }

  private async connect(url: string): Promise<void> {
    if (!url) return this.checkConnection(true);
    await this.runJob(`Connecting to ${url}`, async () => {
      await this.connection!.connect(url);
      await this.checkConnection(true);
    });
  }

  private async openModelMenu(known?: OllamaStatus): Promise<void> {
    const connection = this.connection!;
    const status = known ?? (await connection.refresh());
    if (status.state !== "running") {
      this.showSetup(status);
      return this.draw();
    }

    const installed = status.models.filter((m) => !isEmbeddingModel(m));
    const names = new Set(installed.map((m) => m.name));
    const available = RECOMMENDED_MODELS.filter((m) => !names.has(m.name));
    const items: Menu["items"] = [];
    if (installed.length > 0) {
      items.push(
        { heading: "On this computer" },
        ...installed.map((model) => ({
          label: model.name,
          meta: [model.parameterSize, formatBytes(model.sizeBytes)].filter(Boolean).join(" · "),
          current: connection.ready && model.name === connection.model,
          run: () => this.selectModel(model.name),
        }))
      );
    }
    if (available.length > 0) {
      items.push(
        { heading: "Download" },
        ...available.map((model) => ({
          label: model.name,
          meta: `${model.note} · ${model.size}`,
          run: () => this.pull(model.name),
        }))
      );
    }
    this.menu = {
      title: "Models",
      intro: installed.length === 0 ? ["Pick a model to download. You only do this once."] : undefined,
      index: Math.max(0, installed.findIndex((m) => m.name === connection.model)),
      items: [
        ...items,
        { label: "Another model…", meta: "ollama.com/library", run: () => this.setInput("/pull ") },
      ],
    };
    this.draw();
  }

  private async selectModel(name: string): Promise<void> {
    const model = await this.connection!.useModel(name);
    this.add({ kind: "success", text: `Using ${model}\n` });
    this.warmUp();
  }

  private async pull(name: string): Promise<void> {
    if (!name) return this.setInput("/pull ");
    const connection = this.connection!;
    const status = await connection.refresh();
    if (status.state !== "running") return this.showSetup(status);

    const progress = this.add({
      kind: "progress",
      label: `Downloading ${sanitize(name)}`,
      detail: "starting",
    } as Extract<Block, { kind: "progress" }>);

    await this.runJob("Downloading", async (job) => {
      try {
        await connection.pull(
          name,
          ({ status: stage, completed, total }) => {
            // Small layers follow the big one. Don't let the bar jump back for them
            if (total && total > 50e6) {
              progress.fraction = (completed ?? 0) / total;
              progress.detail = `${formatBytes(completed ?? 0)} of ${formatBytes(total)}`;
            } else if (progress.fraction === undefined) {
              progress.detail = sanitize(stage);
            }
            this.drawSoon();
          },
          job.abort.signal
        );
      } catch (error) {
        progress.fraction = undefined;
        progress.detail = "stopped";
        if (!job.abort.signal.aborted) throw error;
        this.add({ kind: "note", text: `Paused. Run /pull ${sanitize(name)} to pick up where it left off.\n` });
        return;
      }
      progress.fraction = undefined;
      progress.detail = "done";
      await this.selectModel(name);
    });
  }

  /** Show failures in the conversation instead of crashing */
  private async guard(work: void | Promise<void>): Promise<void> {
    try {
      await work;
    } catch (error) {
      this.add({ kind: "error", text: `${sanitize((error as Error).message)}\n` });
    }
    this.draw();
  }

  // ── Files ────────────────────────────────────────────────────────────────

  private async loadHistory(): Promise<void> {
    // Older versions kept history in the project folder
    for (const file of [this.historyPath, path.join(process.cwd(), ".nerva_history")]) {
      const content = await fs.readFile(file, "utf-8").catch(() => null);
      if (content !== null) {
        this.history = content.split("\n").filter((line) => line.trim()).slice(-this.historySize);
        return;
      }
    }
  }

  private async saveHistory(): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.historyPath), { recursive: true });
      // Requests can be private, so keep the file readable by this user only
      await fs.writeFile(this.historyPath, `${this.history.join("\n")}\n`, { mode: 0o600 });
    } catch {
      // Not worth interrupting exit for
    }
  }

  private async loadScratchpad(): Promise<void> {
    const content = await fs.readFile(this.scratchpadPath, "utf-8").catch(() => "");
    this.scratchpad = sanitize(content).split("\n");
    this.scratchCursor = {
      row: this.scratchpad.length - 1,
      col: this.scratchpad[this.scratchpad.length - 1].length,
    };
  }

  private async saveScratchpad(): Promise<void> {
    if (!this.scratchChanged) return;
    try {
      await fs.mkdir(path.dirname(this.scratchpadPath), { recursive: true });
      await fs.writeFile(this.scratchpadPath, this.scratchpad.join("\n"), "utf-8");
      this.scratchChanged = false;
    } catch (error) {
      this.add({ kind: "error", text: `Couldn't save the scratchpad: ${(error as Error).message}` });
    }
  }
}

const dim = (text: string) => colorize(text, fg.brightBlack);
const bright = (text: string) => colorize(text, fg.brightWhite);

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function oneLine(text: string): string {
  return sanitize(text).replace(/\n+/g, " ");
}

function openInBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", () => undefined); // The address is on screen anyway
  child.unref();
}
