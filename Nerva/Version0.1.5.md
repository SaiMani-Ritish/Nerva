# What is Nerva?

Nerva is an **LLM-native Agent Harness** — its Kernel translates natural-language intent into governed, multi-step actions:

| Harness Concept | Nerva Implementation |
|---|---|
| Control Plane | Nerva Kernel (Intent interpretation, routing & task state) |
| Session Memory | Context window with token budget & retrieval store |
| Governed Capabilities | Tool providers (fs, web, process, git, docker, db, etc.) |
| Specialist Workers | Agents (Planner, Executor, Summarizer) |
| Governance & Policy | Allowlists, execution limits, approval rules |

In short: Nerva is an LLM-native agent harness that orchestrates your tasks — you speak naturally, and the Nerva Kernel routes your requests safely to the right tools and specialist agents.

---

## Tasks You Can Perform Right Now

### 1. File Operations (`fs` tool)
- `read package.json`
- `list files in src/`
- `search for "TODO" in the codebase`
- `write "hello" to test.txt`

### 2. Web Requests (`web` tool)
- `fetch https://api.github.com/users/octocat`
- `search the web for "TypeScript tutorials"`

### 3. System Commands (`process` tool)
- `run ls -la`
- `execute npm --version`

### 4. Conversational AI
- `Hello, what can you do?`
- `Help me understand this project`
- `Explain how context memory works`

### 5. Shell Features

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Command palette |
| `Ctrl+T` | Thread selector (multiple conversations) |
| `Ctrl+P` | Scratchpad for notes |
| `↑` / `↓` | Browse command history |
| `?` | Help menu |
| `Ctrl+C` | Exit |

---

## Security Built-In

- **Sandboxed filesystem** — Only `./workspace` and `./scratch` accessible
- **Command whitelist** — Only approved commands (`ls`, `cat`, `npm`, etc.)
- **Rate limiting** — Protection against runaway requests

---

The LLM (currently `qwen2.5:1.5b` via Ollama) interprets what you want and orchestrates the right tools/agents to accomplish it.