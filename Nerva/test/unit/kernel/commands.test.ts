import { describe, expect, it } from "vitest";
import { parseCommand } from "../../../core/kernel/commands.js";
import { describeCall, isReadOnly } from "../../../core/kernel/approvals.js";
import { resolveCommand, splitCommand } from "../../../core/tools/exec.js";

const direct = (tool: string, operation: string, inputs = {}) => ({
  type: "direct", tool, operation, inputs,
});

describe("parseCommand", () => {
  it.each([
    ["read package.json", direct("fs", "read", { path: "package.json" })],
    ["list src/", direct("fs", "list", { path: "src/" })],
    ['write "hi" to workspace/a.txt', direct("fs", "write", { path: "workspace/a.txt", content: "hi\n" })],
    ["search for TODO in core/", direct("fs", "grep", { pattern: "TODO", path: "core/" })],
    ["search the web for cats", direct("web", "search", { query: "cats" })],
    ["fetch https://example.com", direct("web", "fetch", { url: "https://example.com" })],
    ["git status", direct("git", "status")],
    ["log 5", direct("git", "log", { count: 5 })],
    ["run node --version", direct("process", "exec", { command: "node", args: ["--version"] })],
    ["run git status", direct("git", "status")],
  ])("understands %s", (input, expected) => {
    expect(parseCommand(input)).toEqual(expected);
  });

  it.each([
    "hello",
    "read me a story",
    "find the bug in my code",
    "run the tests and tell me what failed",
    "what changed this week?",
    "list three reasons to use git",
  ])("leaves %s to the model", (input) => {
    expect(parseCommand(input)).toBeNull();
  });
});

describe("approval rules", () => {
  it.each([
    ["fs", "read", {}, true],
    ["fs", "write", {}, false],
    ["process", "exec", { command: "ls" }, false],
    ["git", "branch", {}, true],
    ["git", "branch", { branch: "new" }, false],
    ["web", "fetch", { url: "x" }, true],
    ["web", "fetch", { url: "x", method: "POST" }, false],
    ["something-new", "read", {}, false],
  ])("%s %s %j is read-only: %s", (tool, operation, inputs, expected) => {
    expect(isReadOnly(tool, operation, inputs)).toBe(expected);
  });

  it("remembers commands by their exact text", () => {
    const key = (args: string[]) => describeCall("process", "exec", { command: "npm", args }).key;
    expect(key(["test"])).not.toBe(key(["publish"]));
  });
});

describe("splitCommand", () => {
  it("respects quotes", () => {
    expect(splitCommand(`git commit -m "two words" 'and more'`)).toEqual([
      "git", "commit", "-m", "two words", "and more",
    ]);
  });
  it("rejects unbalanced quotes", () => {
    expect(() => splitCommand(`echo "oops`)).toThrow();
  });
  it.runIf(process.platform === "win32")("won't pass shell characters to cmd.exe", () => {
    expect(() => resolveCommand("npm", ["test", "& calc"])).toThrow();
  });
});
