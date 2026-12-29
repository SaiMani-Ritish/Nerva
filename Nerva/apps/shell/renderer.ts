/**
 * Shell TUI Renderer
 *
 * composeFrame() is a pure function from view to screen lines. Renderer writes
 * only the lines that changed, so nothing flickers while text streams in.
 */

import {
  box,
  charWidth,
  colorize,
  cursor,
  drawBox,
  fg,
  padRight,
  screen,
  style,
  textLength,
  truncate,
} from "./ansi.js";
import { renderMarkdown, wrap } from "./text.js";
import type { Block, Menu, MenuItem, ShellOutput, View } from "./types.js";

const MAX_OUTPUT_LINES = 400;
const PROMPT = "› ";

const dim = (text: string) => colorize(text, fg.brightBlack);
const white = (text: string) => colorize(text, fg.brightWhite);
const bold = (text: string) => colorize(text, fg.brightWhite, undefined, [style.bold]);

export interface Frame {
  lines: string[];
  /** Zero-based cursor position, or null to hide it */
  cursor: { row: number; col: number } | null;
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

const cache = new WeakMap<Block, { text: string; width: number; lines: string[] }>();

/** Lay out a block. Long texts are cached, since every frame needs them */
export function renderBlock(block: Block, width: number): string[] {
  if (block.kind !== "output" && block.kind !== "answer") return layoutBlock(block, width);
  const hit = cache.get(block);
  if (hit && hit.text === block.text && hit.width === width) return hit.lines;
  const lines = layoutBlock(block, width);
  cache.set(block, { text: block.text, width, lines });
  return lines;
}

function layoutBlock(block: Block, width: number): string[] {
  const inner = width - 4;
  const indent = (lines: string[]) => lines.map((line) => `  ${line}`);

  switch (block.kind) {
    case "banner":
      return block.lines;
    case "user":
      return [
        "",
        ...wrap(block.text, inner).map(
          (line, i) => `${dim(i === 0 ? PROMPT : "  ")}${bold(line)}`
        ),
        "",
      ];
    case "answer":
      return indent(wrap(renderMarkdown(block.text), inner));
    case "output": {
      const all = block.text.split("\n");
      const hidden = all.length - MAX_OUTPUT_LINES;
      const kept = block.tail ? all.slice(-MAX_OUTPUT_LINES) : all.slice(0, MAX_OUTPUT_LINES);
      const lines = indent(kept.flatMap((line) => wrap(line, inner)));
      if (hidden <= 0) return lines;
      return block.tail
        ? [dim(`  … ${hidden} earlier lines`), ...lines]
        : [...lines, dim(`  … ${hidden} more lines`)];
    }
    case "note":
      return indent(wrap(block.text, inner).map(dim));
    case "success":
      return wrap(block.text, inner - 2).map((line, i) =>
        i === 0 ? `  ${colorize("✓", fg.green)} ${line}` : `    ${line}`
      );
    case "error":
      return wrap(block.text, inner - 2).map((line, i) =>
        i === 0 ? `  ${colorize("✗", fg.red)} ${line}` : `    ${line}`
      );
    case "plan":
      return block.steps.map((step) => {
        const icon = {
          waiting: dim("○"),
          running: white("◐"),
          done: colorize("✓", fg.green),
          failed: colorize("✗", fg.red),
        }[step.status];
        const time = step.durationMs === undefined ? "" : ` ${formatDuration(step.durationMs)}`;
        const label = truncate(step.label.replace(/\s+/g, " "), inner - 2 - time.length);
        return `  ${icon} ${step.status === "running" ? white(label) : dim(label)}${dim(time)}`;
      });
    case "progress": {
      if (block.fraction === undefined) return [`  ${block.label}  ${dim(block.detail)}`];
      const size = Math.max(10, Math.min(32, width - 30));
      const filled = Math.round(Math.max(0, Math.min(1, block.fraction)) * size);
      const bar = white("━".repeat(filled)) + dim("━".repeat(size - filled));
      const percent = `${Math.floor(block.fraction * 100)}%`.padStart(4);
      return [`  ${block.label}`, `  ${bar} ${percent}  ${dim(block.detail)}`];
    }
  }
}

/** Items the user can move between, after filtering */
export function selectableItems(menu: Menu): MenuItem[] {
  const items = menu.items.filter((item): item is MenuItem => "run" in item);
  const filter = menu.filter?.toLowerCase();
  return filter
    ? items.filter((item) => `${item.label} ${item.meta ?? ""}`.toLowerCase().includes(filter))
    : items;
}

function renderMenu(menu: Menu, width: number, height: number): string[] {
  const boxWidth = Math.min(68, width - 4);
  const inner = boxWidth - 4;
  const selectable = selectableItems(menu);
  const selected = selectable[menu.index];

  const head = (menu.intro ?? []).flatMap((line) => wrap(line, inner)).map(dim);
  if (menu.filter !== undefined) {
    head.push(menu.filter ? `${dim("filter")} ${white(menu.filter)}` : dim("type to filter"));
  }
  if (head.length > 0) head.push("");

  const rows: { text: string; selected: boolean }[] = [];
  for (const item of menu.items) {
    if ("heading" in item) {
      if (menu.filter) continue;
      if (rows.length > 0) rows.push({ text: "", selected: false });
      rows.push({ text: dim(item.heading), selected: false });
      continue;
    }
    if (!selectable.includes(item)) continue;
    const active = item === selected;
    const mark = item.current ? colorize(" ●", fg.green) : "";
    const meta = item.meta ?? "";
    const label = truncate(item.label, Math.max(8, inner - 5 - textLength(meta)));
    const left = `${active ? bold(`${PROMPT}${label}`) : `  ${label}`}${mark}`;
    const gap = Math.max(1, inner - textLength(left) - textLength(meta));
    rows.push({ text: truncate(left + " ".repeat(gap) + dim(meta), inner), selected: active });
  }
  if (selectable.length === 0) rows.push({ text: dim("Nothing matches"), selected: false });

  // Keep the selected row in view when the list is longer than the screen
  const room = Math.max(1, height - head.length - 5);
  const at = Math.max(0, rows.findIndex((row) => row.selected));
  const start = Math.max(0, Math.min(at - Math.floor(room / 2), rows.length - room));
  const body = [
    ...head,
    ...rows.slice(start, start + room).map((row) => row.text),
    "",
    dim("↑↓ move · enter select · esc close"),
  ];
  return drawBox(body.map((line) => ` ${line}`), boxWidth, menu.title);
}

function renderApproval(
  approval: NonNullable<View["approval"]>,
  width: number,
  height: number
): string[] {
  const boxWidth = Math.min(96, width - 2);
  const inner = boxWidth - 4;
  const room = Math.max(1, Math.min(12, height - 12));
  const shown = approval.details.slice(0, room).map((line) => truncate(line, inner));
  const hidden = approval.details.length - shown.length;
  const body = [
    ...wrap(approval.title, inner).map(bold),
    ...(shown.length > 0 ? [""] : []),
    ...shown,
    ...(hidden > 0 ? [dim(`… ${hidden} more ${hidden === 1 ? "line" : "lines"} (v to view all)`)] : []),
  ];
  const keys = [
    `${bold("y")} yes`,
    `${bold("n")} no`,
    `${bold("a")} always ${dim(`(${approval.scope}, this session)`)}`,
  ].join("   ");
  return [
    "",
    ...drawBox(body.map((line) => ` ${line}`), boxWidth, "Approve?").map((line) => ` ${line}`),
    `  ${truncate(keys, width - 3)}`,
  ];
}

/** Place a box in the middle of the lines above the prompt */
function overlay(lines: string[], boxLines: string[], width: number, height: number): number {
  const top = Math.max(0, Math.floor((height - boxLines.length) / 2));
  const left = Math.max(0, Math.floor((width - textLength(boxLines[0] ?? "")) / 2));
  boxLines.slice(0, height).forEach((line, i) => {
    lines[top + i] = " ".repeat(left) + line;
  });
  return top;
}

/** The part of the input that fits, scrolled sideways to keep the cursor visible */
function visibleInput(input: string, position: number, width: number) {
  const before = [...input.slice(0, position)];
  let used = 0;
  let start = before.length;
  while (start > 0 && used + charWidth(before[start - 1]) < width) {
    used += charWidth(before[--start]);
  }
  let text = before.slice(start).join("");
  let total = used;
  for (const char of input.slice(position)) {
    total += charWidth(char);
    if (total > width) break;
    text += char;
  }
  return { text, col: used };
}

export function composeFrame(view: View, width: number, height: number): Frame {
  // Footer: approval or suggestions, activity, rule, prompt, status
  const footer: string[] = [];
  if (view.approval) {
    footer.push(...renderApproval(view.approval, width, height));
  } else {
    const nameWidth = Math.max(0, ...view.suggestions.map((s) => s.name.length)) + 2;
    const max = Math.min(8, Math.max(1, height - 8));
    const first = Math.max(0, view.suggestionIndex - max + 1);
    view.suggestions.slice(first, first + max).forEach((s, i) => {
      const active = first + i === view.suggestionIndex;
      const name = padRight(s.name, nameWidth);
      footer.push(truncate(`  ${active ? bold(name) : name}${dim(s.description)}`, width));
    });
  }
  if (view.activity) footer.push("", truncate(`  ${view.activity}`, width));
  footer.push(dim(box.horizontal.repeat(width)));
  const { text, col } = visibleInput(view.input, view.cursor, width - PROMPT.length - 1);
  const placeholder = view.input ? "" : dim("Ask anything, or type / for commands");
  footer.push(truncate(bold(PROMPT) + (text || placeholder), width));
  const gap = width - textLength(view.statusLeft) - textLength(view.statusRight) - 2;
  footer.push(
    gap > 0
      ? ` ${view.statusLeft}${" ".repeat(gap)}${view.statusRight}`
      : truncate(` ${view.statusRight}`, width)
  );

  const visibleFooter = footer.slice(-height);
  const room = height - visibleFooter.length;
  const content = view.blocks.flatMap((block) => renderBlock(block, width));
  const scroll = Math.min(view.scroll, Math.max(0, content.length - room));
  const end = content.length - scroll;
  const lines = content.slice(Math.max(0, end - room), end).map((line) => truncate(line, width));
  while (lines.length < room) lines.push("");
  if (scroll > 0 && room > 0) {
    lines[room - 1] = dim(`  ↓ ${scroll} more lines · pgdn`);
  }

  let position: Frame["cursor"] = view.approval
    ? null
    : { row: height - 2, col: PROMPT.length + col };

  if (view.menu) {
    overlay(lines, renderMenu(view.menu, width, room), width, room);
    position = null;
  } else if (view.panel) {
    const boxLines = drawBox(
      view.panel.lines.map((line) => ` ${line}`),
      Math.min(width - 2, 100),
      view.panel.title
    );
    const top = overlay(lines, boxLines, width, room);
    const left = Math.floor((width - textLength(boxLines[0])) / 2);
    position = view.panel.cursor
      ? { row: top + 1 + view.panel.cursor.row, col: left + 2 + view.panel.cursor.col }
      : null;
  }

  return { lines: [...lines, ...visibleFooter], cursor: position };
}

export class Renderer {
  private previous: string[] = [];

  constructor(private output: ShellOutput) {}

  get width(): number {
    return Math.max(20, this.output.columns || 80);
  }

  get height(): number {
    return Math.max(6, this.output.rows || 24);
  }

  /** Lines currently on screen */
  get screen(): string[] {
    return this.previous;
  }

  /** Switch to a separate screen, leaving the user's scrollback untouched */
  open(): void {
    this.output.write("\x1b[?1049h\x1b[?2004h" + screen.clear + cursor.home);
    this.previous = [];
  }

  close(): void {
    this.output.write("\x1b[?2004l\x1b[?1049l" + cursor.show);
    this.previous = [];
  }

  /** How far the conversation can scroll */
  contentHeight(blocks: Block[]): number {
    return blocks.reduce((sum, block) => sum + renderBlock(block, this.width).length, 0);
  }

  /** Redraw everything next time, e.g. after a resize */
  invalidate(): void {
    this.previous = [];
  }

  draw(view: View): void {
    const { lines, cursor: position } = composeFrame(view, this.width, this.height);
    let out = cursor.hide;
    if (this.previous.length !== lines.length) {
      out += screen.clear;
      this.previous = [];
    }
    lines.forEach((line, i) => {
      if (line !== this.previous[i]) {
        out += cursor.moveTo(i + 1, 1) + screen.clearLine + line;
      }
    });
    if (position) {
      out += cursor.moveTo(position.row + 1, position.col + 1) + cursor.show;
    }
    this.output.write(out);
    this.previous = lines;
  }
}
