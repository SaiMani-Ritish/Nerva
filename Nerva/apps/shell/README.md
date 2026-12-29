# Shell

The interactive terminal interface. It has no UI dependencies. For keys and commands, see the [user guide](../../README.md).

| File | Purpose |
|------|---------|
| `shell.ts` | State, commands, Ollama setup, approvals |
| `renderer.ts` | `composeFrame()` turns a view into lines; `Renderer` writes only the lines that changed |
| `keys.ts` | Raw input to named keys, including paste |
| `terminal.ts` | Runs what the user types after `$`, captured or with the whole terminal |
| `text.ts` | Cleaning untrusted text, light Markdown, wrapping |
| `ansi.ts`, `banner.ts` | Colors, boxes, wordmark |

Three rules to keep:

- Pass any text Nerva didn't write (files, web pages, model output) through `sanitize()`, so it can't control the terminal.
- Pasted text, and keys typed just as an approval appears, must never count as consent.
- Only the user can start a `$` command. Enter runs exactly what was typed, never a suggestion.

Tests in `test/unit/shell/` drive the shell with fake input and output streams.
