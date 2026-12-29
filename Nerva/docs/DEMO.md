# Demo guide

A five-minute walkthrough that shows what makes Nerva different: it acts, it asks first, and it runs locally.

## Before you start

1. `pnpm build`, then run `node dist/packages/cli/index.js doctor`. Everything should have a check mark.
2. Open Nerva once and wait until the model name at the bottom right has a green dot. The first load is slow, so do it before the audience arrives.
3. Leave a small uncommitted change in the repository, so `/review` has something to read. Commit everything else: a very large diff is only reviewed in part.
4. Use a terminal at least 100 columns wide, with a large font.

## Script

| # | Type | Point to make |
|---|------|---------------|
| 1 | `git status` | Plain commands are instant and need no model |
| 2 | `which license does this project use?` | It finds the file itself and answers from what it read |
| 3 | `find the TODO comments in core/ and save them to workspace/todo.md` | It plans two steps. Pause on the approval card, then press `y` |
| 4 | `read workspace/todo.md` | The file is really there |
| 5 | `/review` | A ready-made workflow. The answer streams in |
| 6 | `what did I ask you to save earlier?` | It remembers the conversation |
| 7 | `$node missing.js`, then `why did that fail?` | Your own commands run in the same terminal, and Nerva reads the output |
| 8 | `read .env` | Refused by policy, before the model is involved |
| 9 | `/models` | Models are switched and downloaded without leaving Nerva |

To show the setup experience, quit Ollama before starting Nerva and choose **Start Ollama**.

To show scripting, exit and run `nerva todos` or `nerva ask "which license does this project use?"`.

## If something goes wrong

- **An answer is slow or wrong:** press `Ctrl+C` and ask again, naming the file you mean.
- **The connection drops:** type `/connect`.
- **No network:** everything works except web requests and downloads.

## Record it

Use any terminal recorder, for example [asciinema](https://asciinema.org/) or [VHS](https://github.com/charmbracelet/vhs). Record steps 2, 3 and 5; together they take about a minute.
