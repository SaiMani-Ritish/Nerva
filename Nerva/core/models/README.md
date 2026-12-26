# Models

| File | Purpose |
|------|---------|
| `ollama-session.ts` | The app's current connection: server, model, readiness |
| `ollama-manager.ts` | Finds and starts Ollama, downloads models |
| `ollama-adapter.ts` | Generates text, with streaming and structured output |
| `openai-adapter.ts` | OpenAI. Not connected to the app yet |
| `local-adapter.ts` | Placeholder for llama.cpp. Not implemented |
| `fallback-adapter.ts` | Tries one adapter, then another |

```typescript
const session = new OllamaSession();
await session.refresh();
if (session.ready) {
  const { text } = await session.adapter.generate({
    messages: [{ role: "user", content: "Hello" }],
  });
}
```
