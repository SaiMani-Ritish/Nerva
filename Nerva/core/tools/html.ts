/**
 * Web page to readable text: the article without menus, with headings, lists,
 * tables and code blocks kept in a form people and models can both read
 */

/** Parts of a page that are never its content */
const CHROME = ["nav", "footer", "aside", "button", "select", "dialog", "form"];

/** Tags inside a sentence, which shouldn't leave a space behind */
const INLINE = /<\/?(a|b|i|em|strong|span|mark|small|sub|sup|u|kbd|var|samp)\b[^>]*>/gi;

export function decodeEntities(text: string): string {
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

/** Remove an element and everything in it, innermost first so nesting works */
function removeElement(html: string, tag: string): string {
  const innermost = new RegExp(`<${tag}\\b[^<>]*>(?:(?!<${tag}\\b)[\\s\\S])*?</${tag}>`, "gi");
  for (let depth = 0; depth < 10; depth++) {
    const next = html.replace(innermost, " ");
    if (next === html) break;
    html = next;
  }
  return html;
}

/** What is inside the first <tag>, up to the last </tag> */
function inside(html: string, tag: string): string | undefined {
  const open = html.match(new RegExp(`<${tag}\\b[^<>]*>`, "i"));
  const close = [...html.matchAll(new RegExp(`</${tag}\\b`, "gi"))].pop();
  if (!open || !close) return undefined;
  return html.slice(open.index! + open[0].length, close.index);
}

/**
 * Pages can be broken or hostile. Each pattern here has to give up quickly on
 * a tag that is never closed, or one bad page would freeze Nerva
 */
export function htmlToText(html: string): string {
  const end = html.lastIndexOf(">") + 1; // After this, "<" can't start a tag
  const body = (html.slice(0, end) + html.slice(end).replace(/<[\s\S]*/, ""))
    .replace(/\0/g, "")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?(?:<\/\1>|$)/gi, "");
  const title = body.match(/<title\b[^<>]*>([^<]*)/i)?.[1];
  const page = body.replace(/<title\b[^<>]*>[^<]*/gi, "");

  const whole = toText(page);
  // Prefer the marked-up article, unless that leaves next to nothing
  const main = inside(page, "main") ?? inside(page, "article") ?? page;
  // A header holds the title, but also buttons and language lists
  const plain = main.replace(
    /<header\b[^<>]*>((?:(?!<header\b)[\s\S])*?)<\/header>/gi,
    (_, header: string) => header.match(/<h1\b[\s\S]*?<\/h1>/i)?.[0] ?? " "
  );
  const article = toText(CHROME.reduce(removeElement, plain));
  const text = article.length >= Math.min(200, whole.length) ? article : whole;

  const heading = title ? toText(title) : "";
  return heading && !/^# /m.test(text) ? `# ${heading}\n\n${text}` : text;
}

function toText(html: string): string {
  // Set code blocks aside: their line breaks and indentation mean something
  const blocks: string[] = [];
  const marked = html.replace(/<pre\b[^<>]*>((?:(?!<pre\b)[\s\S])*?)<\/pre>/gi, (_, code: string) => {
    const text = decodeEntities(code.replace(/<br\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, ""));
    blocks.push(text.trimEnd().replace(/^\s*\n/, ""));
    return `\n\n\0${blocks.length - 1}\0\n\n`;
  });

  return decodeEntities(
    marked
      .replace(/<h([1-6])\b[^>]*>/gi, (_, level: string) => `\n\n${"#".repeat(Number(level))} `)
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<tr\b[^<>]*>((?:(?!<tr\b)[\s\S])*?)<\/tr>/gi, (_, row: string) => tableRow(row))
      .replace(/<(br|\/li|\/?tr)\b[^>]*>/gi, "\n")
      .replace(/<\/?(p|div|h[1-6]|ul|ol|dl|dt|dd|section|article|table|blockquote)\b[^>]*>/gi, "\n\n")
      .replace(/<\/?code\b[^>]*>/gi, "`")
      .replace(INLINE, "")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/¶/g, "") // Link markers after headings
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^(-|#{1,6})\n+(?=[^\n#-])/gm, "$1 ") // "-" on one line, its text on the next
    .replace(/^(?:-|#{1,6})$/gm, "")
    .replace(/\n\n(?=- )/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^(.* \| .*)\n\n(?=.* \| )/gm, "$1\n") // Table rows
    .replace(/\0(\d+)\0/g, (_, index: string) => `\`\`\`\n${blocks[Number(index)]}\n\`\`\``)
    .trim();
}

/** "cell | cell" on one line, or as it was if the table is only there for layout */
function tableRow(row: string): string {
  const cells = row
    .split(/<\/t[dh]>/i)
    .map((cell) =>
      cell
        .replace(INLINE, "")
        .replace(/<(?!\/?code\b)[^>]+>/gi, " ")
        .replace(/\s+/g, " ")
        .trim()
    );
  while (cells[cells.length - 1] === "") cells.pop();
  return cells.some((cell) => cell.length > 300) ? row : `\n${cells.join(" | ")}\n`;
}
