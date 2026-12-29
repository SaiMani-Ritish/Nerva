import { describe, expect, it } from "vitest";
import * as os from "os";
import * as path from "path";
import {
  dropRedrawn,
  needsTerminal,
  resolveFolder,
  runCaptured,
} from "../../../apps/shell/terminal.js";
import { COMMON_COMMANDS } from "../../../core/kernel/common-commands.js";

const never = new AbortController().signal;

describe("needsTerminal", () => {
  it.each([
    "vim a.txt", "sudo vim a.txt", "EDITOR=x vim.exe a", "cat a | less", "python", "ssh host",
    "git commit", "git commit --amend", "git add -p", "git rebase -i HEAD~2", "ollama run x",
  ])("%s", (command) => expect(needsTerminal(command)).toBe(true));

  it.each([
    "ls", "python a.py", "npm test", "git commit -m x", "git commit -am 'x'", "git log", "cat vim.txt",
    'echo "a | less"', "ollama list", "",
  ])("not %s", (command) => expect(needsTerminal(command)).toBe(false));
});

describe("runCaptured", () => {
  it("collects both output streams and the exit code", async () => {
    let output = "";
    const code = await runCaptured("echo out; echo err >&2; exit 4", (text) => (output += text), never);
    expect(code).toBe(4);
    expect(output).toMatch(/out/);
    expect(output).toMatch(/err/);
  });

  it("doesn't wait for input", async () => {
    expect(await runCaptured("cat", () => undefined, never)).toBe(0);
  });

  it("stops the command and everything it started", async () => {
    const abort = new AbortController();
    let pid = 0;
    const script = "setInterval(() => {}, 1000); console.log(process.pid)";
    const running = runCaptured(`node -e "${script}"; echo after`, (text) => {
      pid = Number(text);
      abort.abort();
    }, abort.signal);
    await running;
    expect(pid).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(() => process.kill(pid, 0)).toThrow(); // Not running any more
  });
});

describe("resolveFolder", () => {
  it("understands the usual shortcuts", () => {
    expect(resolveFolder("")).toBe(os.homedir());
    expect(resolveFolder("~/x")).toBe(path.join(os.homedir(), "x"));
    expect(resolveFolder("..")).toBe(path.dirname(process.cwd()));
    expect(resolveFolder("-", "/before")).toBe("/before");
    expect(() => resolveFolder("-")).toThrow();
  });
  it.runIf(process.platform === "win32")("understands Git Bash paths", () => {
    expect(resolveFolder("/c/Users")).toBe("C:\\Users");
  });
});

it("keeps only the final state of progress bars", () => {
  expect(dropRedrawn("10%\r50%\r100%\ndone\r\n")).toBe("100%\ndone\n");
});

it("common commands are unique and mark what to fill in", () => {
  const usages = COMMON_COMMANDS.map((c) => c.usage);
  expect(new Set(usages).size).toBe(usages.length);
  // "<file>" would be a redirect if someone ran it as it is
  for (const usage of usages) expect(usage).not.toMatch(/[<>]/);
});
