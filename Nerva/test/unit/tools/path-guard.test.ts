import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { PathGuard } from "../../../core/tools/path-guard.js";
import { FilesystemTool } from "../../../core/tools/fs.js";

let root: string;
let policy: ConstructorParameters<typeof PathGuard>[0];

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "nerva-guard-"));
  await fs.mkdir(path.join(root, "project", "workspace"), { recursive: true });
  await fs.mkdir(path.join(root, "outside"));
  await fs.writeFile(path.join(root, "outside", "private.txt"), "private");
  await fs.writeFile(path.join(root, "project", ".env"), "KEY=1");
  await fs.writeFile(path.join(root, "project", "a.txt"), "TODO one");
  // A junction works on Windows without special rights
  await fs.symlink(path.join(root, "outside"), path.join(root, "project", "workspace", "link"), "junction");
  policy = {
    allowRoots: [path.join(root, "project", "workspace")],
    readRoots: [path.join(root, "project")],
    denyPatterns: [".*", "*.pem", "**/node_modules/**"],
    denyPaths: [],
  };
});

afterAll(() => fs.rm(root, { recursive: true, force: true }));

describe("PathGuard", () => {
  const at = (...parts: string[]) => path.join(root, ...parts);

  it("reads the project but writes only in the workspace", async () => {
    const guard = new PathGuard(policy);
    await expect(guard.check(at("project", "a.txt"), "read")).resolves.toBeDefined();
    await expect(guard.check(at("project", "a.txt"), "write")).rejects.toThrow();
    await expect(guard.check(at("project", "workspace", "new.txt"), "write")).resolves.toBeDefined();
  });

  it.each([
    ["a parent path", ["project", "..", "outside", "private.txt"]],
    ["a sibling with the same prefix", ["project-other", "x.txt"]],
    ["a hidden file", ["project", ".env"]],
    ["a key", ["project", "deep", "server.pem"]],
    ["dependencies", ["project", "node_modules", "x", "index.js"]],
    ["a link that leaves the sandbox", ["project", "workspace", "link", "private.txt"]],
  ])("refuses %s", async (_name, parts) => {
    await expect(new PathGuard(policy).check(at(...parts), "read")).rejects.toThrow();
  });

  it("follows the current folder when the policy has relative roots", async () => {
    const guard = new PathGuard({ allowRoots: ["./workspace"], readRoots: ["."], denyPatterns: [".*"], denyPaths: [] });
    await expect(guard.check(at("project", "a.txt"), "read")).rejects.toThrow("outside sandbox");
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(at("project"));
    await expect(guard.check("a.txt", "read")).resolves.toBe(at("project", "a.txt"));
    await expect(guard.check("a.txt", "write")).rejects.toThrow("read-only");
    await expect(guard.check(".env", "read")).rejects.toThrow("blocked by policy");
    await expect(guard.check("package.json/../../outside/private.txt", "read")).rejects.toThrow("outside sandbox");
    cwd.mockRestore();
  });

  it("refuses to write through a link that leaves the sandbox", async () => {
    await expect(
      new PathGuard(policy).check(at("project", "workspace", "link", "new.txt"), "write")
    ).rejects.toThrow();
  });
});

describe("FilesystemTool search", () => {
  it("reports paths from the working directory", async () => {
    const tool = new FilesystemTool({
      allowRoots: [],
      readRoots: ["."],
      denyPatterns: [],
      denyPaths: [],
      maxFileSize: 1e6,
    } as never);
    const result = await tool.execute({ action: "grep", path: "core/tools", pattern: "class PathGuard" });
    expect(result.output).toEqual([expect.stringMatching(/^core\/tools\/path-guard\.ts:\d+: /)]);
  });
});
