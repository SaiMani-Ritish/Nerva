import { beforeEach, describe, expect, it, vi } from "vitest";
import { Kernel, type KernelEvent } from "../../../core/kernel/kernel.js";
import type { ApprovalDecision } from "../../../core/kernel/approvals.js";
import { MemoryManager } from "../../../core/memory/index.js";
import { OllamaConnectionError } from "../../../core/models/ollama-adapter.js";
import { ToolRegistryImpl } from "../../../core/tools/registry.js";

const CHAT = JSON.stringify({ action: "chat", complexity: "simple", confidence: 0.95, needsClarification: false });
const COMPLEX = JSON.stringify({ action: "do", complexity: "complex", confidence: 0.95, needsClarification: false });
const plan = (...steps: object[]) => JSON.stringify({ steps });

let replies: (string | Error)[];
let prompts: string[];
let written: unknown[];
let outputs: Record<string, unknown>;

function setup(approvalMode: "ask" | "auto" | "readonly" = "ask") {
  const adapter = {
    generate: vi.fn(async (prompt, options) => {
      prompts.push(prompt.messages.map((m: { content: string }) => m.content).join("\n"));
      options.signal?.throwIfAborted();
      const text = replies.shift() ?? "";
      if (text instanceof Error) throw text;
      options.onToken?.(text);
      return { text, tokensUsed: 1, model: "fake", latencyMs: 1 };
    }),
    embed: vi.fn(),
    getCapabilities: () => ({ maxContextLength: 8192 }),
  };
  const registry = new ToolRegistryImpl();
  const tool = (name: string, actions: string[]) =>
    registry.register({
      name,
      description: name,
      parameters: { type: "object", properties: { action: { type: "string", enum: actions } } },
      execute: async (input: never) => {
        const { action } = input as { action: string };
        if (action === "write") written.push(input);
        const output = outputs[`${name}.${action}`];
        return output instanceof Error
          ? { success: false, error: { code: "X", message: output.message }, metadata: { duration_ms: 1 } }
          : { success: true, output, metadata: { duration_ms: 1 } };
      },
    } as never);
  tool("fs", ["read", "write", "grep"]);
  tool("git", ["log", "status", "diff"]);

  const kernel = new Kernel(
    { modelAdapter: "fake", toolsEnabled: [], agentsEnabled: [], memoryConfig: { tokenBudget: 4096, vectorStoreEnabled: false }, approvalMode },
    { modelAdapter: adapter as never, toolRegistry: registry, memoryManager: new MemoryManager({ tokenBudget: 4096, vectorStoreEnabled: false }) }
  );
  const events: KernelEvent[] = [];
  kernel.onEvent((e) => events.push(e));
  const ask = (input: string, signal?: AbortSignal) =>
    kernel.process(input, { threadId: "t", userId: "u", history: [], metadata: {}, signal });
  return { kernel, ask, events, adapter };
}

beforeEach(() => {
  replies = [];
  prompts = [];
  written = [];
  outputs = { "fs.read": "file text", "fs.write": "Wrote a.txt", "fs.grep": ["a.ts:1: TODO"], "git.log": "abc fix", "git.status": "M a.ts", "git.diff": "+x" };
});

describe("plain commands", () => {
  it("run without the model", async () => {
    const { ask, adapter } = setup();
    expect((await ask("read a.txt")).content).toBe("file text");
    expect(adapter.generate).not.toHaveBeenCalled();
  });
});

describe("approvals", () => {
  const write = 'write "x" to a.txt';

  it("refuses changes when nobody can be asked", async () => {
    const { ask } = setup();
    expect(await ask(write)).toMatchObject({ type: "error", content: "Needs approval: Write a.txt" });
    expect(written).toHaveLength(0);
  });

  it.each<[ApprovalDecision, number, number]>([["deny", 0, 2], ["allow", 2, 2], ["always", 2, 1]])(
    "%s: runs %i of 2 writes after asking %i times",
    async (decision, runs, asks) => {
      const { kernel, ask } = setup();
      const handler = vi.fn(async () => decision);
      kernel.setApprovalHandler(handler);
      await ask(write);
      await ask(write);
      expect(written).toHaveLength(runs);
      expect(handler).toHaveBeenCalledTimes(asks);
    }
  );

  it("asks again after moving to another folder", async () => {
    const { kernel, ask } = setup();
    const handler = vi.fn(async () => "always" as const);
    kernel.setApprovalHandler(handler);
    await ask(write);
    const cwd = vi.spyOn(process, "cwd").mockReturnValue("/elsewhere");
    await ask(write);
    cwd.mockRestore();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("never asks in readonly mode, and never writes", async () => {
    const { kernel, ask } = setup("readonly");
    const handler = vi.fn(async () => "allow" as const);
    kernel.setApprovalHandler(handler);
    expect((await ask(write)).type).toBe("error");
    expect(handler).not.toHaveBeenCalled();
    expect(written).toHaveLength(0);
  });

  it("asks about changes the model plans", async () => {
    const { kernel, ask } = setup();
    kernel.setApprovalHandler(async () => "deny");
    replies = [COMPLEX, plan({ id: 1, action: "write", tool: "fs", inputs: { action: "write", path: "a.txt", content: "x" }, dependsOn: null })];
    expect((await ask("save a note please")).content).toMatch(/^Declined/);
    expect(written).toHaveLength(0);
  });
});

describe("planned tasks", () => {
  it("answer from what the tools returned", async () => {
    const { ask, events } = setup();
    replies = [COMPLEX, plan({ id: 1, action: "log", tool: "git", inputs: { action: "log" }, dependsOn: null }), "You fixed a bug."];
    expect((await ask("what did I do lately")).content).toBe("You fixed a bug.");
    expect(prompts[2]).toContain("abc fix");
    const types = events.map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(["plan_created", "step_started", "step_completed", "token"]));
  });

  it("pass one step's output to the next", async () => {
    const { ask } = setup("auto");
    replies = [COMPLEX, plan(
      { id: 1, action: "grep", tool: "fs", inputs: { action: "grep", pattern: "TODO", path: "." }, dependsOn: null },
      { id: 2, action: "write", tool: "fs", inputs: { action: "write", path: "a.txt", content: "${step_1.output}" }, dependsOn: [1] }
    )];
    expect((await ask("save the todos to a.txt")).content).toBe("Wrote a.txt");
    expect(written[0]).toMatchObject({ content: expect.stringContaining("a.ts:1: TODO") });
  });

  it("can use the model as a step", async () => {
    const { ask } = setup("auto");
    replies = [COMPLEX, plan(
      { id: 1, action: "log", tool: "git", inputs: { action: "log" }, dependsOn: null },
      { id: 2, action: "summarize", tool: "llm", inputs: { instruction: "Summarize", text: "${step_1.output}" }, dependsOn: [1] },
      { id: 3, action: "write", tool: "fs", inputs: { action: "write", path: "a.txt", content: "${step_2.output}" }, dependsOn: [2] }
    ), "A summary"];
    expect((await ask("write up recent work in a.txt")).content).toBe("Wrote a.txt");
    expect(prompts[2]).toContain("abc fix");
    expect(written[0]).toMatchObject({ content: "A summary" });
  });

  it.each(["which license does this project use?", "how does core/kernel work?"])(
    "look at the files for: %s",
    async (question) => {
      const { ask } = setup();
      replies = [CHAT, plan({ id: 1, action: "read", tool: "fs", inputs: { action: "read", path: "LICENSE" }, dependsOn: null }), "Apache"];
      expect((await ask(question)).content).toBe("Apache");
    }
  );

  it("skip a final thinking step", async () => {
    const { ask, adapter } = setup();
    replies = [COMPLEX, plan(
      { id: 1, action: "log", tool: "git", inputs: { action: "log" }, dependsOn: null },
      { id: 2, action: "think", tool: "llm", inputs: { instruction: "Sum up", text: "${step_1.output}" }, dependsOn: [1] }
    ), "Done"];
    expect((await ask("what happened lately")).content).toBe("Done");
    expect(adapter.generate).toHaveBeenCalledTimes(3);
  });

  it("report a failed step instead of inventing an answer", async () => {
    const { ask } = setup();
    outputs["git.log"] = new Error("not a git repository");
    replies = [COMPLEX, plan({ id: 1, action: "log", tool: "git", inputs: { action: "log" }, dependsOn: null }), "made up"];
    const response = await ask("what did I do lately");
    expect(response.type).toBe("error");
    expect(response.content).toContain("not a git repository");
  });
});

describe("workflows", () => {
  it("skip the model when there is nothing to do", async () => {
    const { ask, adapter } = setup();
    outputs["git.diff"] = "No changes";
    expect((await ask("/review")).content).toMatch(/^Nothing to review/);
    expect(adapter.generate).not.toHaveBeenCalled();
  });

  it("standup covers uncommitted work without commits", async () => {
    const { ask } = setup();
    outputs["git.log"] = "No commits found";
    replies = ["In progress: a.ts"];
    expect((await ask("/standup")).content).toBe("In progress: a.ts");
  });
});

describe("conversation", () => {
  it("remembers earlier messages", async () => {
    const { ask } = setup();
    replies = [CHAT, "Hi Sam", CHAT, "Sam"];
    await ask("my name is Sam");
    await ask("who am I");
    expect(prompts[3]).toContain("my name is Sam");
  });

  it("knows about commands the user ran", async () => {
    const { kernel, ask } = setup();
    await kernel.remember("t", "I ran a command:\n<terminal>\n$ npm test\nExpected 2, got 3\n</terminal>");
    replies = [CHAT, "It expected 2."];
    await ask("why did that fail?");
    expect(prompts[1]).toContain("Expected 2, got 3");
  });

  it("explains a missing connection", async () => {
    const { ask } = setup();
    replies = [new OllamaConnectionError("http://x")];
    expect(await ask("hello")).toMatchObject({ type: "error", content: expect.stringContaining("/connect") });
  });

  it("can be cancelled", async () => {
    const { ask } = setup();
    const abort = new AbortController();
    abort.abort();
    expect(await ask("hello there", abort.signal)).toMatchObject({ type: "error", content: "Cancelled" });
  });
});
