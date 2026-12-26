# Agents tour

Uses the planner, executor and summarizer directly, without the kernel. It plans how to read a document, runs the plan with progress updates, and summarizes the result.

Run from the `Nerva/` app folder, with Ollama running:

```bash
pnpm build
node dist/examples/agents_tour/index.js
```
