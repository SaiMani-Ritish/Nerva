/**
 * Turn tool output into text for people and for prompts
 */

export function formatOutput(value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return "Done. There was no output.";
  }
  if (typeof value === "string") return value;
  if (typeof value !== "object") return String(value);

  if (Array.isArray(value)) {
    if (value.length === 0) return "Nothing found.";
    return value.map((item, i) => formatItem(item, i)).join("\n");
  }

  const record = value as Record<string, unknown>;

  // Command output
  if (typeof record.stdout === "string" && "exitCode" in record) {
    const text = [record.stdout, record.stderr]
      .map((part) => String(part ?? "").trimEnd())
      .filter(Boolean)
      .join("\n");
    return text || "Done. There was no output.";
  }

  // Flat records read better as "key: value" lines
  const entries = Object.entries(record).filter(([, v]) => v !== undefined);
  if (entries.every(([, v]) => v === null || typeof v !== "object")) {
    return entries.map(([key, v]) => `${humanize(key)}: ${v}`).join("\n");
  }
  return JSON.stringify(value, null, 2);
}

function formatItem(item: unknown, index: number): string {
  if (item && typeof item === "object") {
    const { title, url, snippet } = item as Record<string, unknown>;
    if (title && url) {
      return [`${index + 1}. ${title}`, `   ${url}`, snippet ? `   ${snippet}` : ""]
        .filter(Boolean)
        .join("\n");
    }
    return JSON.stringify(item);
  }
  return String(item);
}

/** "blankLines" -> "blank lines" */
function humanize(key: string): string {
  return key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
}

/** Shorten text for a prompt, saying how much was left out */
export function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[… ${text.length - limit} more characters not shown]`;
}
