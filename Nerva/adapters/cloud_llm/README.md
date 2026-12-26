# Cloud LLM Adapters

> **Not implemented.** This is a design sketch for OpenAI and Anthropic. Nerva runs on Ollama; see [core/models](../../core/models/README.md).

Integrations with cloud LLM providers.

## Supported Providers

- OpenAI (GPT-4, GPT-3.5-turbo)
- Anthropic (Claude 3.5 Sonnet, etc.)
- Future: Google (Gemini), Cohere, etc.

## Configuration

API keys via environment variables:

```bash
export OPENAI_API_KEY=sk-...
export ANTHROPIC_API_KEY=sk-ant-...
```

Or in `.env` file (not committed):

```
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
```

## Usage

```typescript
import { OpenAIAdapter } from "./openai";

const adapter = new OpenAIAdapter({
  apiKey: process.env.OPENAI_API_KEY!,
  model: "gpt-4",
});

const output = await adapter.generate({ messages: [...] });
```
