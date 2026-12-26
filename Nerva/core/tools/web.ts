/**
 * Web tool - HTTP requests with allowlist and rate limiting
 */

import type { Tool, ToolResult } from "./types.js";

export interface WebInput {
  action: "fetch" | "search";
  url?: string; // For fetch
  method?: "GET" | "POST" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
  query?: string; // For search
  limit?: number;
}

export interface NetworkPolicy {
  allowedHosts: string[];
  blockedHosts: string[];
  rateLimit: {
    requests: number;
    windowSeconds: number;
  };
  timeoutSeconds: number;
  maxResponseSize: number;
}

export interface SearchResult {
  title: string;
  snippet: string;
  url: string;
}

const MAX_REDIRECTS = 5;

export class WebTool implements Tool {
  name = "web";
  description = "Search the web or fetch a page";
  parameters = {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["fetch", "search"],
        description: "Operation to perform",
      },
      url: {
        type: "string",
        description: "URL to fetch",
      },
      method: {
        type: "string",
        enum: ["GET", "POST", "PUT", "DELETE"],
        description: "HTTP method",
      },
      headers: {
        type: "object",
        description: "HTTP headers",
      },
      body: {
        type: "string",
        description: "Request body",
      },
      query: {
        type: "string",
        description: "Search query",
      },
      limit: {
        type: "number",
        description: "Max number of search results",
      },
    },
    required: ["action"],
  };

  private requestCount = 0;
  private lastResetTime = Date.now();

  constructor(
    private policy: NetworkPolicy,
    private userAgent: string = "Mozilla/5.0 (compatible; Nerva/0.3)"
  ) {}

  async execute(input: unknown): Promise<ToolResult> {
    const startTime = Date.now();
    const webInput = input as WebInput;

    try {
      if (!this.checkRateLimit()) {
        throw new Error("Rate limit exceeded");
      }

      let output: unknown;

      switch (webInput.action) {
        case "fetch":
          if (!webInput.url) {
            throw new Error("Missing required parameter: url");
          }
          if (!this.isAllowedHost(webInput.url)) {
            throw new Error(`Access denied: Host not allowed or blocked for URL '${webInput.url}'`);
          }
          output = await this.fetch(webInput);
          break;

        case "search":
          if (!webInput.query) {
            throw new Error("Missing required parameter: query");
          }
          output = await this.search(webInput);
          break;

        default:
          throw new Error(`Unknown action: ${webInput.action}`);
      }

      return {
        success: true,
        output,
        metadata: {
          duration_ms: Date.now() - startTime,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: {
          code: "WEB_ERROR",
          message: (error as Error).message,
          recoverable: true,
        },
        metadata: {
          duration_ms: Date.now() - startTime,
        },
      };
    }
  }

  /**
   * Throw if policy forbids this call. Runs before the user is asked to approve.
   */
  async check(input: unknown): Promise<void> {
    const { action, url } = (input ?? {}) as WebInput;
    if (action === "fetch" && url && !this.isAllowedHost(url)) {
      throw new Error(`Access denied: Host not allowed or blocked for URL '${url}'`);
    }
  }

  /**
   * Fetch a URL. HTML pages are returned as readable text.
   */
  private async fetch(input: WebInput): Promise<string> {
    const { text, contentType } = await this.request(input.url!, input);
    return contentType.includes("text/html") ? htmlToText(text) : text;
  }

  /**
   * HTTP request with timeout, size limit, and a host check on every redirect
   */
  private async request(
    url: string,
    init: Pick<WebInput, "method" | "headers" | "body"> = {}
  ): Promise<{ text: string; contentType: string }> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.policy.timeoutSeconds * 1000);

    try {
      let target = url;
      let method: string = init.method || "GET";
      let body = init.body;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const response = await fetch(target, {
          method,
          headers: { "User-Agent": this.userAgent, ...init.headers },
          body,
          signal: controller.signal,
          redirect: "manual",
        });

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          if (!location) throw new Error(`HTTP ${response.status} without a location`);
          const next = new URL(location, target);
          if (!this.isAllowedHost(next.href)) {
            throw new Error(`Access denied: redirect to blocked host '${next.hostname}'`);
          }
          // Never forward custom headers (they may hold credentials) to another host
          if (next.host !== new URL(target).host) init = {};
          if (response.status !== 307 && response.status !== 308) {
            method = "GET";
            body = undefined;
          }
          target = next.href;
          continue;
        }

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const contentLength = response.headers.get("content-length");
        if (contentLength && parseInt(contentLength) > this.policy.maxResponseSize) {
          throw new Error(`Response size exceeds limit (${this.policy.maxResponseSize})`);
        }

        const text = await response.text();
        if (text.length > this.policy.maxResponseSize) {
          throw new Error(`Response size exceeds limit (${this.policy.maxResponseSize})`);
        }

        return { text, contentType: response.headers.get("content-type") ?? "" };
      }
      throw new Error("Too many redirects");
    } catch (error) {
      if ((error as Error).name === "AbortError") {
        throw new Error(`Request timed out after ${this.policy.timeoutSeconds}s`);
      }
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      const detail = cause?.code || cause?.message;
      throw new Error(
        `Fetch failed: ${(error as Error).message}${detail ? ` (${detail})` : ""}`
      );
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Search the web with DuckDuckGo, falling back to Wikipedia
   */
  private async search(input: WebInput): Promise<SearchResult[]> {
    const query = encodeURIComponent(input.query!);
    const limit = Math.max(1, Math.min(Number(input.limit) || 5, 10));

    let results: SearchResult[] = [];
    let failure: Error | undefined;
    try {
      const page = await this.request(`https://html.duckduckgo.com/html/?q=${query}`, {
        headers: { Accept: "text/html", "Accept-Language": "en" },
      });
      results = parseDuckDuckGo(page.text);
    } catch (error) {
      failure = error as Error;
    }

    if (results.length === 0) {
      try {
        const page = await this.request(
          `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${limit}&srsearch=${query}`
        );
        results = parseWikipedia(page.text);
      } catch (error) {
        throw failure ?? error;
      }
    }
    return results.slice(0, limit);
  }

  /**
   * Check if host is allowed
   */
  private isAllowedHost(urlStr: string): boolean {
    try {
      const url = new URL(urlStr);
      if (url.protocol !== "http:" && url.protocol !== "https:") return false;
      const hostname = url.hostname.replace(/\.$/, "");

      // Check blocked hosts first
      if (this.policy.blockedHosts.some((rule) => matchesHost(hostname, rule))) return false;

      // Private addresses need an explicit entry; "*" does not cover them
      if (isPrivateAddress(hostname)) return this.policy.allowedHosts.includes(hostname);

      return this.policy.allowedHosts.some((rule) => matchesHost(hostname, rule));
    } catch {
      return false;
    }
  }

  /**
   * Check rate limit
   */
  private checkRateLimit(): boolean {
    const now = Date.now();
    const windowMs = this.policy.rateLimit.windowSeconds * 1000;
    
    if (now - this.lastResetTime > windowMs) {
      this.requestCount = 0;
      this.lastResetTime = now;
    }

    if (this.requestCount >= this.policy.rateLimit.requests) {
      return false;
    }

    this.requestCount++;
    return true;
  }
}

/** Match a host against "example.com", "*.example.com" (and its apex), "10.*" or "*" */
function matchesHost(hostname: string, rule: string): boolean {
  if (rule === "*") return true;
  if (rule.startsWith("*.")) {
    return hostname === rule.slice(2) || hostname.endsWith(rule.slice(1));
  }
  if (rule.endsWith(".*")) return hostname.startsWith(rule.slice(0, -1));
  return hostname === rule;
}

function isPrivateAddress(hostname: string): boolean {
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  if (hostname.startsWith("[")) {
    // Loopback, unspecified, IPv4-mapped, unique-local and link-local IPv6
    return /^\[(::|f[cd]|fe[89ab])/i.test(hostname);
  }
  const parts = hostname.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return false;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function decodeEntities(text: string): string {
  const named: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
    ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  };
  return text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (match, code: string) => {
    if (code[0] !== "#") return named[code.toLowerCase()] ?? match;
    const hex = code[1].toLowerCase() === "x";
    const point = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, "")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<(br|\/?(p|div|h[1-6]|tr|ul|ol|section|article|table|pre))\b[^>]*>/gi, "\n")
      .replace(/<\/?(a|b|i|em|strong|span|code|mark|small|sub|sup|u)\b[^>]*>/gi, "")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseDuckDuckGo(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  // Each chunk starts at a result title and holds that result's snippet
  for (const chunk of html.split(/(?=<a[^>]*class="result__a")/)) {
    const link = chunk.match(/^<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    const href = decodeEntities(link[1]);
    const redirected = href.match(/[?&]uddg=([^&]+)/);
    const url = redirected ? decodeURIComponent(redirected[1]) : href;
    if (!/^https?:/.test(url) || url.startsWith("https://duckduckgo.com/y.js")) continue; // Ads
    const snippet = chunk.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    results.push({
      title: htmlToText(link[2]),
      snippet: snippet ? htmlToText(snippet[1]).replace(/\s+/g, " ") : "",
      url,
    });
  }
  return results;
}

function parseWikipedia(json: string): SearchResult[] {
  const data = JSON.parse(json) as {
    query?: { search?: { title: string; snippet: string }[] };
  };
  return (data.query?.search ?? []).map((entry) => ({
    title: entry.title,
    snippet: htmlToText(entry.snippet),
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(entry.title.replace(/ /g, "_"))}`,
  }));
}
