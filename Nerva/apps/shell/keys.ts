/**
 * Turn raw terminal input into named keys
 */

export interface Key {
  /** "enter", "up", "ctrl+k", ... or "text" for typed and pasted characters */
  name: string;
  text: string;
  pasted?: boolean;
}

const SEQUENCES: Record<string, string> = {
  "\x1b[A": "up", "\x1bOA": "up",
  "\x1b[B": "down", "\x1bOB": "down",
  "\x1b[C": "right", "\x1bOC": "right",
  "\x1b[D": "left", "\x1bOD": "left",
  "\x1b[H": "home", "\x1bOH": "home", "\x1b[1~": "home",
  "\x1b[F": "end", "\x1bOF": "end", "\x1b[4~": "end",
  "\x1b[3~": "delete",
  "\x1b[5~": "pageup",
  "\x1b[6~": "pagedown",
  "\x1b": "escape",
  "\r": "enter", "\n": "enter",
  "\t": "tab",
  "\x7f": "backspace", "\b": "backspace",
};

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

export class KeyReader {
  private paste: string | null = null;

  /** Parse a chunk of input. A paste may span several chunks */
  read(chunk: string): Key[] {
    const keys: Key[] = [];
    let rest = chunk;

    while (rest) {
      if (this.paste !== null) {
        const text = this.paste + rest;
        const end = text.indexOf(PASTE_END);
        if (end === -1) {
          this.paste = text;
          break;
        }
        keys.push({ name: "text", text: text.slice(0, end), pasted: true });
        this.paste = null;
        rest = text.slice(end + PASTE_END.length);
        continue;
      }
      if (rest.startsWith(PASTE_START)) {
        this.paste = "";
        rest = rest.slice(PASTE_START.length);
        continue;
      }
      // eslint-disable-next-line no-control-regex
      const part = rest.match(/^(?:\x1b\[[0-?]*[ -/]*[@-~]|\x1bO.|\x1b|[\s\S])/u)![0];
      rest = rest.slice(part.length);
      const code = part.charCodeAt(0);
      if (SEQUENCES[part]) {
        keys.push({ name: SEQUENCES[part], text: "" });
      } else if (part.length === 1 && code < 27) {
        keys.push({ name: `ctrl+${String.fromCharCode(code + 96)}`, text: "" });
      } else if (code >= 32) {
        keys.push({ name: "text", text: part });
      } // Anything else is an unknown escape sequence: ignore it
    }
    return keys;
  }
}
