# CLI

The `nerva` command. Run `nerva help` for the full list.

```bash
nerva                      # open the shell
nerva ask "..."            # answer one request and exit
nerva review               # workflows: review, changes, standup, todos
nerva doctor               # check that everything works
nerva model                # list, use <name>, pull <name>
nerva config               # show the current configuration
```

`index.ts` builds the kernel and tools from configuration. `ask` writes the answer to stdout and progress to stderr, and refuses changes when it can't ask anyone, unless `--yes` is given.
