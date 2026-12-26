import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "events";
import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { stripAnsi, textLength } from "../../../apps/shell/ansi.js";
import { KeyReader } from "../../../apps/shell/keys.js";
import { composeFrame } from "../../../apps/shell/renderer.js";
import { NervaShell } from "../../../apps/shell/shell.js";
import { sanitize, wrap } from "../../../apps/shell/text.js";
import type { View } from "../../../apps/shell/types.js";
import type { ApprovalHandler } from "../../../core/kernel/approvals.js";

const ENTER = "\r";
const ESC = "\x1b";

let home: string;
let shell: NervaShell;
let input: EventEmitter;
let written: string;
let finished: Promise<void>;
let approve: ApprovalHandler;
let process_: ReturnType<typeof vi.fn>;
let emit: (type: string, data: unknown) => void;
let connection: Record<string, unknown> & { model: string; ready: boolean };
let status: Record<string, unknown>;

const text = () => shell.screen.map(stripAnsi).join("\n");
const type = (keys: string) => input.emit("data", keys);
const shows = (expected: string | RegExp) => vi.waitFor(() => expect(text()).toMatch(expected), 2000);
const reply = (content: string, kind = "success") => ({ type: kind, content, metadata: { duration_ms: 5 } });

async function open(): Promise<void> {
  written = "";
  input = new EventEmitter();
  const output = Object.assign(new EventEmitter(), {
    columns: 90,
    rows: 40,
    write: (chunk: string) => (written += chunk),
  });
  const kernel = {
    setApprovalHandler: (handler: ApprovalHandler) => (approve = handler),
    onEvent: (callback: (event: unknown) => void) =>
      (emit = (kind, data) => callback({ type: kind, data, timestamp: 0 })),
    process: process_,
  };
  shell = new NervaShell(kernel as never, {
    connection: connection as never,
    input,
    output,
    historyPath: path.join(home, "history"),
    scratchpadPath: path.join(home, "notes.md"),
  });
  finished = shell.start();
  await vi.waitFor(() => expect(shell.screen.length).toBe(40));
}

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "nerva-shell-"));
  process_ = vi.fn(async () => reply("the answer"));
  status = { state: "running", url: "http://x", version: "1", models: [{ name: "gemma4:e4b", sizeBytes: 9e9 }] };
  connection = {
    model: "gemma4:e4b",
    ready: true,
    refresh: vi.fn(async () => status),
    start: vi.fn(async () => {
      status = { ...status, state: "running" };
      connection.ready = true;
    }),
    warmUp: vi.fn(async () => undefined),
    connect: vi.fn(),
    useModel: vi.fn(async (name: string) => (connection.model = name)),
    pull: vi.fn(async (_name, progress) => progress({ status: "x", completed: 5e8, total: 1e9 })),
  };
});

afterEach(async () => {
  await shell?.stop();
  await fs.rm(home, { recursive: true, force: true });
});

describe("asking", () => {
  it("sends the request and shows the answer", async () => {
    await open();
    type("hello ✨" + ENTER);
    await shows("the answer");
    expect(process_.mock.calls[0][0]).toBe("hello ✨");
  });

  it("shows steps and streamed text as they happen", async () => {
    let finish!: (value: unknown) => void;
    process_.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await open();
    type("do it" + ENTER);
    emit("plan_created", { goal: "", steps: [{ id: 1, label: "git log" }] });
    emit("step_completed", { stepId: 1, durationMs: 12 });
    emit("token", { text: "Partly " });
    await shows(/✓ git log 12ms[\s\S]*Partly/);
    expect(text()).toContain("ctrl+c to cancel");
    finish(reply("Partly done"));
    await shows("Partly done");
  });

  it("cancels with ctrl+c and stays open", async () => {
    process_.mockImplementation(
      (_input, { signal }) =>
        new Promise((resolve) => signal.addEventListener("abort", () => resolve(reply("Cancelled", "error"))))
    );
    await open();
    type("slow" + ENTER);
    type("\x03");
    await shows("Cancelled.");
  });

  it("shows failures without crashing", async () => {
    process_.mockRejectedValue(new Error("it broke"));
    await open();
    type("x" + ENTER);
    await shows("✗ it broke");
  });

  it("strips escape codes from results", async () => {
    process_.mockResolvedValue(reply("a\x1b]0;title\x07b\x1b[2Jc"));
    await open();
    type("x" + ENTER);
    await shows("abc");
    expect(written).not.toContain("title");
  });
});

describe("approvals", () => {
  const request = { tool: "fs", operation: "write", title: "Write a.txt", details: ["hello"], key: "k", scope: "all file writes" };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 420));

  it.each([["y", "allow"], ["a", "always"], ["n", "deny"], [ESC, "deny"]])("%j means %s", async (key, decision) => {
    await open();
    const answer = approve(request);
    expect(text()).toMatch(/Write a\.txt[\s\S]*hello/);
    await settle();
    type(key);
    expect(await answer).toBe(decision);
  });

  it("ignores pasted text, sentences, and keys typed before it could be read", async () => {
    await open();
    const answer = approve(request);
    type("y");
    await settle();
    type("\x1b[200~y\x1b[201~");
    await settle();
    type("why not");
    for (const letter of "say yay") type(letter);
    expect(text()).toContain("Approve?");
    await settle();
    type("n");
    expect(await answer).toBe("deny");
  });

  it("denies when the shell closes", async () => {
    await open();
    const answer = approve(request);
    await shell.stop();
    expect(await answer).toBe("deny");
  });
});

describe("connecting to Ollama", () => {
  it("offers to start it", async () => {
    status = { ...status, state: "stopped" };
    connection.ready = false;
    await open();
    await shows("› Start Ollama");
    type(ENTER);
    await shows("Connected to Ollama 1, using gemma4:e4b");
    expect(connection.start).toHaveBeenCalled();
  });

  it("explains how to install it", async () => {
    status = { ...status, state: "not-installed" };
    connection.ready = false;
    await open();
    await shows("https://ollama.com/download");
  });

  it("offers downloads when there are no models", async () => {
    status = { ...status, models: [] };
    connection.ready = false;
    await open();
    await shows("Pick a model to download");
    type(ENTER);
    await vi.waitFor(() => expect(connection.useModel).toHaveBeenCalledWith("gemma4:e4b"));
  });

  it("connects to another address", async () => {
    await open();
    type("/connect 10.0.0.5" + ENTER);
    await vi.waitFor(() => expect(connection.connect).toHaveBeenCalledWith("10.0.0.5"));
  });
});

describe("editing", () => {
  it("completes slash commands", async () => {
    await open();
    type("/rev");
    expect(text()).toContain("/review");
    type("\t" + ENTER);
    await vi.waitFor(() => expect(process_.mock.calls[0]?.[0]).toBe("/review"));
  });

  it("rejects unknown commands", async () => {
    await open();
    type("/nope" + ENTER);
    await shows("There's no /nope command");
    expect(process_).not.toHaveBeenCalled();
  });

  it("saves history for next time", async () => {
    await open();
    type("first" + ENTER);
    await shows("the answer");
    await shell.stop();
    await open();
    type("\x1b[A");
    expect(text()).toContain("› first");
  });

  it("restores the terminal on exit", async () => {
    await open();
    type("\x03");
    await finished;
    expect(written).toContain("\x1b[?1049l");
    expect(stripAnsi(written)).toContain("session closed");
  });
});

describe("keys", () => {
  it("reads a paste split across chunks as one piece of text", () => {
    const reader = new KeyReader();
    expect(reader.read("\x1b[200~one\r")).toEqual([]);
    expect(reader.read("two\x1b[201~\r")).toEqual([
      { name: "text", text: "one\rtwo", pasted: true },
      { name: "enter", text: "" },
    ]);
  });
  it("ignores unknown sequences", () => {
    expect(new KeyReader().read("\x1b[1;5C")).toEqual([]);
  });
});

describe("layout", () => {
  it("wraps by visible width without losing words", () => {
    const long = "• one two three 漢字漢字漢字 four five six seven";
    const lines = wrap(long, 16);
    expect(Math.max(...lines.map(textLength))).toBeLessThanOrEqual(16);
    expect(lines.join(" ").replace(/\s+/g, " ")).toBe(long);
    expect(lines[1]).toMatch(/^ {2}\S/);
  });

  it("removes control characters", () => {
    expect(sanitize("a\x1b[31mb\u202ec\r\nd\te")).toBe("abc\nd  e");
  });

  it.each([[20, 6], [40, 10], [90, 30], [200, 60]])("always fills %i×%i exactly", (width, height) => {
    const view: View = {
      blocks: [{ kind: "output", text: "word ".repeat(300) }, { kind: "answer", text: "漢".repeat(200) }],
      scroll: 3, input: "x".repeat(300), cursor: 300, suggestions: [], suggestionIndex: 0, activity: "busy",
      statusLeft: "Main", statusRight: "model",
      approval: { title: "Write " + "y".repeat(150), details: Array(50).fill("z".repeat(150)), scope: "all" },
    };
    for (const v of [view, { ...view, approval: undefined, menu: { title: "Menu", index: 5, items: Array.from({ length: 40 }, (_, i) => ({ label: `item ${i}`, meta: "m".repeat(30), run: () => undefined })) } }]) {
      const { lines } = composeFrame(v, width, height);
      expect(lines).toHaveLength(height);
      expect(Math.max(...lines.map(textLength))).toBeLessThanOrEqual(width);
    }
  });
});
