/**
 * Shell TUI types
 */

import type { OllamaStatus, PullProgress } from "../../core/models/ollama-manager.js";

/** What the shell needs from the model connection (see OllamaSession) */
export interface ShellConnection {
  readonly model: string;
  readonly ready: boolean;
  refresh(): Promise<OllamaStatus>;
  start(): Promise<void>;
  warmUp(signal?: AbortSignal): Promise<void>;
  connect(url: string): Promise<OllamaStatus>;
  useModel(name: string): Promise<string>;
  pull(
    model: string,
    onProgress?: (progress: PullProgress) => void,
    signal?: AbortSignal
  ): Promise<void>;
}

export interface ShellConfig {
  connection?: ShellConnection;
  historySize?: number;
  historyPath?: string;
  scratchpadPath?: string;
  /** Tools to show in /tools */
  tools?: { name: string; description: string }[];
  /** Defaults to the real terminal. Tests pass their own streams */
  input?: ShellInput;
  output?: ShellOutput;
}

export interface ShellInput extends NodeJS.EventEmitter {
  isTTY?: boolean;
  setRawMode?(raw: boolean): unknown;
  setEncoding?(encoding: BufferEncoding): unknown;
  resume?(): unknown;
  pause?(): unknown;
}

export interface ShellOutput extends NodeJS.EventEmitter {
  columns?: number;
  rows?: number;
  write(text: string): unknown;
}

export interface PlanStepView {
  id: number;
  label: string;
  status: "waiting" | "running" | "done" | "failed";
  durationMs?: number;
}

/** One entry in the conversation */
export type Block =
  | { kind: "banner"; lines: string[] }
  | { kind: "user"; text: string }
  | { kind: "answer"; text: string }
  /** `tail` keeps the end of a long text instead of the start */
  | { kind: "output"; text: string; tail?: boolean }
  | { kind: "note"; text: string }
  | { kind: "success"; text: string }
  | { kind: "error"; text: string }
  | { kind: "plan"; steps: PlanStepView[] }
  | { kind: "progress"; label: string; detail: string; fraction?: number };

export interface Thread {
  id: string;
  name: string;
  blocks: Block[];
  messageCount: number;
  lastActivityAt: number;
}

export interface MenuItem {
  label: string;
  /** Dim text on the right */
  meta?: string;
  /** Marks the active choice */
  current?: boolean;
  run: () => void | Promise<void>;
}

/** Text inserted between groups of menu items */
export interface MenuHeading {
  heading: string;
}

export interface Menu {
  title: string;
  intro?: string[];
  items: (MenuItem | MenuHeading)[];
  /** Position among the selectable items */
  index: number;
  /** Set to allow typing to filter */
  filter?: string;
}

/** Everything the renderer needs to draw one frame */
export interface View {
  blocks: Block[];
  /** Lines scrolled up from the bottom */
  scroll: number;
  input: string;
  /** Cursor position in the input, in code units */
  cursor: number;
  suggestions: { name: string; description: string }[];
  suggestionIndex: number;
  activity?: string;
  approval?: { title: string; details: string[]; scope: string };
  menu?: Menu;
  panel?: { title: string; lines: string[]; cursor?: { row: number; col: number } };
  statusLeft: string;
  statusRight: string;
}
