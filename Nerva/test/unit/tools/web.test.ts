import { describe, it, expect, vi, beforeEach } from "vitest";
import { WebTool } from "../../../core/tools/web";

// Mock global fetch
global.fetch = vi.fn();

describe("WebTool", () => {
  let tool: WebTool;

  beforeEach(() => {
    vi.resetAllMocks();
    tool = new WebTool({
      allowedHosts: ["example.com", "*.api.com"],
      blockedHosts: ["bad.api.com"],
      rateLimit: { requests: 2, windowSeconds: 1 },
      timeoutSeconds: 5,
      maxResponseSize: 1024 * 1024,
    });
  });

  it("should block explicitly blocked host even if allowed by wildcard", async () => {
    const result = await tool.execute({
      action: "fetch",
      url: "https://bad.api.com/v1",
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toContain("Access denied");
  });


  it("should fetch allowed url", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (global.fetch as any).mockResolvedValue({
      ok: true,
      headers: {
        get: () => null,
      },
      text: () => Promise.resolve("mock response"),
    });

    const result = await tool.execute({
      action: "fetch",
      url: "https://example.com/data",
    });

    expect(result.success).toBe(true);
    expect(result.output).toBe("mock response");
    expect(global.fetch).toHaveBeenCalledWith(
      "https://example.com/data",
      expect.objectContaining({ method: "GET" })
    );
  });

  it("should block disallowed host", async () => {
    const result = await tool.execute({
      action: "fetch",
      url: "https://evil.com/data",
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toContain("Access denied");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("should support wildcard allowed hosts", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (global.fetch as any).mockResolvedValue({
      ok: true,
      headers: {
        get: () => null,
      },
      text: () => Promise.resolve("ok"),
    });

    const result = await tool.execute({
      action: "fetch",
      url: "https://sub.api.com/v1",
    });

    expect(result.success).toBe(true);
  });

  it("should enforce rate limit", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (global.fetch as any).mockResolvedValue({
      ok: true,
      headers: {
        get: () => null,
      },
      text: () => Promise.resolve("ok"),
    });

    // Request 1
    await tool.execute({ action: "fetch", url: "https://example.com/1" });
    // Request 2
    await tool.execute({ action: "fetch", url: "https://example.com/2" });
    
    // Request 3 (should fail)
    const result = await tool.execute({ action: "fetch", url: "https://example.com/3" });

    expect(result.success).toBe(false);
    expect(result.error?.message).toContain("Rate limit exceeded");
  });

  it("should return search results", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (global.fetch as any).mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      text: () =>
        Promise.resolve(
          '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&amp;rut=x">First &amp; best</a>' +
            '<a class="result__snippet" href="#">A <b>useful</b> page</a>'
        ),
    });
    // The search engine must be an allowed host too
    const searchTool = new WebTool({
      allowedHosts: ["*"],
      blockedHosts: [],
      rateLimit: { requests: 2, windowSeconds: 1 },
      timeoutSeconds: 5,
      maxResponseSize: 1024 * 1024,
    });
    const result = await searchTool.execute({ action: "search", query: "test query" });

    expect(result.success).toBe(true);
    expect(result.output).toEqual([
      { title: "First & best", snippet: "A useful page", url: "https://example.org/a" },
    ]);
  });
});
