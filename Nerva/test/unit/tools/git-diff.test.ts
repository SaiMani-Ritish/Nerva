import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "child_process";
import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { condenseDiff, GitTool, NEW_FILES_NOTE, PARTIAL_NOTE } from "../../../core/tools/git.js";

const file = (name: string, size: number) =>
  `diff --git a/${name} b/${name}\n${"+x\n".repeat(size / 3)}`;

describe("condenseDiff", () => {
  it("leaves small diffs alone", () => {
    expect(condenseDiff(file("a.ts", 300))).toBe(file("a.ts", 300));
  });

  it("keeps small files whole when one file is huge", () => {
    const result = condenseDiff(file("big.ts", 90_000) + file("small.ts", 300));
    expect(result).toContain(PARTIAL_NOTE);
    expect(result).toContain(file("small.ts", 300));
    expect(result).toContain("a/big.ts");
    expect(result.length).toBeLessThan(13_000);
  });

  it("names files it leaves out and stays within the limit", () => {
    const many = Array.from({ length: 200 }, (_, i) => file(`f${i}.ts`, 3000)).join("");
    const result = condenseDiff(many);
    expect(result).toMatch(/Left out: f\d+\.ts/);
    expect(result.length).toBeLessThan(14_000);
  });
});

describe("condensed diff in a repository", () => {
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, stdio: "pipe" });
  const previous = process.cwd();

  beforeAll(async () => {
    repo = await fs.mkdtemp(path.join(os.tmpdir(), "nerva-git-"));
    await fs.mkdir(path.join(repo, "node_modules"));
    for (const name of ["a.txt", "node_modules/b.js", "package-lock.json"]) {
      await fs.writeFile(path.join(repo, name), "old\n");
    }
    git("init", "-q");
    git("add", "-f", ".");
    git("commit", "-qm", "first");
    vi.stubEnv("GIT_DIR", path.join(repo, ".git"));
    vi.stubEnv("GIT_WORK_TREE", repo);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    expect(process.cwd()).toBe(previous);
    await fs.rm(repo, { recursive: true, force: true });
  });

  const diff = async () => {
    const tool = new GitTool({ allowPush: false, allowForcePush: false, allowedRemotes: [], maxLogCount: 10 });
    const result = await tool.execute({ action: "diff", condensed: true });
    expect(result.error).toBeUndefined();
    return String(result.output);
  };

  it("reports no changes, ignores dependencies, and lists new files", async () => {
    expect(await diff()).toBe("No changes");
    for (const name of ["node_modules/b.js", "package-lock.json"]) {
      await fs.writeFile(path.join(repo, name), "new\n");
    }
    expect(await diff()).toBe("No changes");
    await fs.writeFile(path.join(repo, "a.txt"), "new\n");
    await fs.writeFile(path.join(repo, "c.txt"), "new\n");
    const result = await diff();
    expect(result).toContain("a.txt");
    expect(result).toContain(`${NEW_FILES_NOTE} c.txt`);
    expect(result).not.toMatch(/node_modules|package-lock/);
  });
});
