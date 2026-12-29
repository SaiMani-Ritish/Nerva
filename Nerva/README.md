# Nerva user guide

An LLM-native agent harness for your terminal, running on local models.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.3-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-18+-green.svg)](https://nodejs.org/)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

## Install

You need [Node.js 18+](https://nodejs.org/), [pnpm](https://pnpm.io/) (or npm) and [Ollama](https://ollama.com/download).

```bash
git clone https://github.com/SaiMani-Ritish/Nerva.git
cd Nerva/Nerva
pnpm install
pnpm build
pnpm start
```

Nerva finds Ollama, offers to start it, and lets you pick or download a model. There is nothing else to configure.

If something doesn't work, run `node dist/packages/cli/index.js doctor`. It checks Node.js, Git, the configuration, Ollama and your model.

To use the shorter `nerva` command from any folder, run `npm link` once in this folder. The examples below assume you did. Otherwise, replace `nerva` with `node dist/packages/cli/index.js`.

## Connect to Ollama

Nerva shows a setup menu when it needs one. You can also open it yourself:

| Command | What it does |
|---------|--------------|
| `/connect` | Check the connection, and start Ollama if it isn't running |
| `/connect 192.168.1.20` | Use Ollama on another computer |
| `/models` | Switch models or download one |
| `/pull qwen3:4b` | Download a model by name |

Suggested models, with download sizes:

| Model | Size | Good for |
|-------|------|----------|
| `gemma4:e4b` | 6.6 GB | Best results, wants 8 GB+ of memory |
| `qwen3:4b` | 2.5 GB | A good balance |
| `llama3.2:3b` | 2.0 GB | Light |
| `qwen2.5:1.5b` | 1.0 GB | Smallest, basic answers |

Your choice is saved in `~/.nerva/settings.json`. If your `.env` already sets `OLLAMA_MODEL` or `OLLAMA_URL`, Nerva updates that entry too, because environment variables win over saved settings.

Without a model, plain commands such as `read`, `list`, `search for` and `git status` still work.

## Use the shell

Ask in plain words, or type a command:

```
› which files handle routing?
› explain core/kernel/router.ts
› search the web for typescript 5 decorators
› write a summary of README.md to workspace/summary.md
› run node --version
```

Nerva remembers the conversation, so "now make it shorter" works. Each thread has its own memory, which lasts until you close Nerva.

### Run your own commands

Put `$` in front to run a command in your own shell, right where you are:

```
› $npm test
› why did that fail?
› $vim src/app.js
› $cd ../other-project
```

- Nerva reads the output, so you can ask about it.
- `vim`, `less`, `ssh` and other full-screen programs get the whole terminal. Nerva comes back when you quit them. For a program Nerva doesn't recognize, use `$$`, as in `$$ my-tool`.
- `$cd` moves Nerva too, so it reads and works in the new folder. The folder is shown at the bottom left.
- Type `$` to see common commands, and `Tab` to complete one. You can also ask, for example "how do I unpack a tar file?"

Commands run in the shell set in `SHELL`. On Windows without one, that is Git Bash, or PowerShell if Git isn't installed.

### Workflows

| Command | What it does |
|---------|--------------|
| `/review` | Review your uncommitted changes, except dependencies and lockfiles |
| `/changes` | Summarize the last 7 days of commits |
| `/standup` | Write a standup update from recent work |
| `/todos` | List TODO and FIXME notes in the code |

### Keys

| Key | Action |
|-----|--------|
| `/` or `$` then `Tab` | Complete a command |
| `Ctrl+K` | Command menu |
| `Ctrl+T` | Threads |
| `Ctrl+P` | Scratchpad for notes |
| `Ctrl+L` | Clear the screen |
| `PgUp` `PgDn` | Scroll |
| `↑` `↓` | Input history |
| `?` | Help |
| `Ctrl+C` | Cancel the current request, or exit |

## Use it from scripts

```bash
nerva ask "which license does this project use?"
nerva ask --yes "write a summary of README.md to workspace/summary.md"
nerva review > review.md
```

The answer goes to stdout and progress to stderr. The exit code is 0 on success, 1 on an error, and 2 if Nerva needs more details. Changes are refused when there is no terminal to ask on, unless you pass `--yes`.

Run `nerva help` for all commands and options.

## Safety

- **Nerva asks first.** Writing files, committing and running any command need your approval. `a` allows the same kind of action until you exit; for commands, that means that exact command.
- **Your own commands.** What you type after `$` runs at once, with no approval or whitelist, as in any terminal. Only you can start one: the model can suggest a command but never run it this way.
- **Files.** Nerva can read the folder you are in and write only to `workspace/`, `scratch/` and `examples/`. Hidden files such as `.env`, keys, and anything outside are off limits, including through links.
- **Commands.** Only programs on the whitelist can run. This limits which programs start, not what they do: `node` or `python` can do anything you can, so read a command before approving it.
- **Web.** Private network addresses are blocked, including after redirects.
- **Git push** is off by default.

## Configuration

| File | What it controls |
|------|------------------|
| `config/policies.yaml` | Approvals, folders, commands, network limits |
| `config/tools.yaml` | Which tools are on |

Restart Nerva after a change. Two common ones, in `policies.yaml`:

```yaml
approvals:
  mode: ask        # or: auto (never ask), readonly (refuse all changes)

filesystem:
  allow_roots:     # Nerva can read and write here
    - ./workspace
    - ./docs       # added
```

If the folder you start Nerva in has its own `config/policies.yaml`, Nerva uses that `config/` folder instead.

| Variable | Description |
|----------|-------------|
| `OLLAMA_URL` | Ollama address (default `http://127.0.0.1:11434`) |
| `OLLAMA_MODEL` | Model to use |
| `OLLAMA_NUM_CTX` | Context window in tokens (default 8192). Larger needs more memory |
| `NERVA_CONFIG_DIR` | Configuration folder |
| `NERVA_HOME` | Settings and history folder (default `~/.nerva`) |
| `NERVA_LOG_LEVEL` | `debug`, `info`, `warn` or `error` |
| `NO_COLOR` | Turn off color |

## Tools

On by default: `fs`, `web`, `process`, `git`, `code`, `clipboard`, `pdf`. Off until you set them up: `docker`, `database`, `ssh`, `email`, `calendar`, `image`, `audio`, `screenshot`. See the [tool reference](run.md).

## Limits

- Answers are as good as the model. Small models make mistakes, so check anything important.
- Plans are fixed before they run. For questions that span many files, name the file or folder you mean.
- The first answer after a start is slower while the model loads.
- The app uses Ollama only. The OpenAI adapter in `core/models/` works from code but isn't connected to the shell.

## Develop

```bash
pnpm dev         # rebuild on change
pnpm test:unit
pnpm test:e2e
pnpm lint
```

| Folder | Contents |
|--------|----------|
| `core/kernel/` | Commands, intent, routing, approvals, workflows |
| `core/agents/` | Planner, executor, summarizer |
| `core/tools/` | The 15 tools and the path guard |
| `core/models/` | Ollama connection and model adapters |
| `core/memory/` | Conversation memory |
| `apps/shell/` | Terminal interface |
| `packages/cli/` | `nerva` command |
| `examples/` | Using the kernel and agents from code |

To add a tool, implement the `Tool` interface from `core/tools/types.ts` and register it in `core/tools/index.ts`. Its operations need approval unless you list them as read-only in `core/kernel/approvals.ts`. To add a workflow, add an entry to `core/kernel/workflows.ts`; it becomes a slash command and a CLI command.

More: [architecture](docs/architecture.md), [demo guide](docs/DEMO.md), [contributing](CONTRIBUTING.md), [changelog](CHANGELOG.md).

## License

[Apache-2.0](LICENSE)
