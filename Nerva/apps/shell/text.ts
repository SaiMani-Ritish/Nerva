/**
 * Text layout for the terminal: cleaning, light Markdown, and wrapping
 */

import { charWidth, colorize, fg, style, textLength } from "./ansi.js";

/**
 * Remove control characters from text we didn't write (files, web pages, model
 * output). Otherwise an escape sequence in a file could take over the terminal.
 */
export function sanitize(text: string): string {
  return (
    text
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, "  ")
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-_])/g, "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "")
  );
}

/** Style headings, bullets, bold and code. Expects sanitized text */
export function renderMarkdown(text: string): string {
  let inCode = false;
  return text
    .split("\n")
    .flatMap((line) => {
      if (/^\s*```/.test(line)) {
        inCode = !inCode;
        return [];
      }
      if (inCode) return [`  ${colorize(line, fg.white)}`];
      const heading = line.match(/^#{1,6}\s+(.*)$/);
      if (heading) {
        return [colorize(heading[1].replace(/\*\*/g, ""), fg.brightWhite, undefined, [style.bold])];
      }
      return [
        line
          .replace(/^(\s*)[*+-]\s+/, "$1• ")
          .replace(/\*\*([^*]+)\*\*/g, (_, bold: string) =>
            colorize(bold, fg.brightWhite, undefined, [style.bold])
          )
          .replace(/`([^`]+)`/g, (_, code: string) => colorize(code, fg.brightWhite)),
      ];
    })
    .join("\n");
}

interface Cell {
  char: string;
  width: number;
  sgr: string;
}

function toCells(line: string): Cell[] {
  const cells: Cell[] = [];
  let sgr = "";
  // eslint-disable-next-line no-control-regex
  for (const part of line.match(/\x1b\[[0-9;]*m|[\s\S]/gu) ?? []) {
    if (part.length > 1 && part.startsWith("\x1b")) {
      sgr = part === style.reset ? "" : sgr + part;
    } else {
      cells.push({ char: part, width: charWidth(part), sgr });
    }
  }
  return cells;
}

function fromCells(cells: Cell[]): string {
  let out = "";
  let sgr = "";
  for (const cell of cells) {
    if (cell.sgr !== sgr) {
      out += (sgr ? style.reset : "") + cell.sgr;
      sgr = cell.sgr;
    }
    out += cell.char;
  }
  return out + (sgr ? style.reset : "");
}

/**
 * Wrap to a width at word boundaries, keeping styles across lines and lining
 * up continuation lines under list items
 */
export function wrap(text: string, width: number): string[] {
  const limit = Math.max(8, width);
  return text.split("\n").flatMap((line) => {
    if (textLength(line) <= limit) return [line];

    let cells = toCells(line);
    const lead = cells.map((c) => c.char).join("").match(/^\s*(?:(?:[•-]|\d+\.)\s+)?/)![0];
    const indent = Math.min(textLength(lead), Math.floor(limit / 2));
    const padding: Cell[] = Array.from({ length: indent }, () => ({ char: " ", width: 1, sgr: "" }));

    const lines: string[] = [];
    for (;;) {
      let used = 0;
      let end = 0;
      let space = -1;
      while (end < cells.length && used + cells[end].width <= limit) {
        if (cells[end].char === " " && end > indent) space = end;
        used += cells[end].width;
        end++;
      }
      if (end === cells.length) break;
      if (cells[end].char === " ") space = end;
      const cut = space > 0 ? space : Math.max(end, indent + 1);
      lines.push(fromCells(cells.slice(0, cut)));
      let next = cut;
      while (cells[next]?.char === " ") next++;
      if (next >= cells.length) return lines;
      cells = [...padding, ...cells.slice(next)];
    }
    lines.push(fromCells(cells));
    return lines;
  });
}
