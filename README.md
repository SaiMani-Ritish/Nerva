# Nerva

**An LLM-native agent harness for your terminal.** Say what you want in plain words. Nerva plans the steps, uses tools on your computer, and asks before it changes anything. It runs on local models through Ollama.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.3-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-18+-green.svg)](https://nodejs.org/)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

```
  █▄ █  █▀▀  █▀█  █ █  ▄▀█
  █ ▀█  ██▄  █▀▄  ▀▄▀  █▀█
  ────────────────────────
  llm-native agent harness

› find the TODOs in core/ and save them to workspace/todo.md

  ✓ grep "TODO" in core/ 55ms
  ◐ write workspace/todo.md

 ╭─ Approve? ───────────────────────────────────────────────╮
 │ Write workspace/todo.md                                  │
 ╰──────────────────────────────────────────────────────────╯
  y yes   n no   a always (all file writes, this session)
```

## Why Nerva?

I don't like how traditional interfaces force you through windows, menus, and mouse clicks. Nerva lets you express intent directly in natural language, and the Nerva Kernel works out which tools and agents make it happen. Typing-first, keyboard-driven, no GUI friction.

## Quickstart

You need [Node.js 18+](https://nodejs.org/), [pnpm](https://pnpm.io/) (or npm) and [Ollama](https://ollama.com/download).

```bash
git clone https://github.com/SaiMani-Ritish/Nerva.git
cd Nerva/Nerva
pnpm install
pnpm build
pnpm start
```

Nerva finds Ollama, offers to start it, and lets you pick or download a model. There is nothing else to configure.

Try these first:

| Type | What happens |
|------|--------------|
| `read package.json` | Runs at once, no model needed |
| `which license does this project use?` | Finds and reads the right file, then answers |
| `/review` | Reviews your uncommitted changes |
| `/` | Shows every command |

## How it works

![Nerva Flow Diagram](Nerva_Flow_Diagram.png)

1. **Plain commands and workflows** (`git status`, `/todos`) run directly.
2. **Everything else** goes to the model, which decides whether tools are needed.
3. The **planner** writes the steps and the **executor** runs them. Policy is checked first, then you are asked about anything that isn't read-only.
4. The model **answers from the results**.

## Learn more

- [User guide](Nerva/README.md): commands, tools, safety, configuration
- [Demo guide](Nerva/docs/DEMO.md): a five-minute walkthrough
- [Tool reference](Nerva/run.md): all 15 tools and how to switch them on
- [Architecture](Nerva/docs/architecture.md) and [contributing](Nerva/CONTRIBUTING.md)

## License

[Apache-2.0](LICENSE)

---

**Building to understand AI workflows and learn something from it.**
