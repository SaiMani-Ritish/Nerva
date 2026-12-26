# Unit Tests

Fast, focused tests for individual components.

## Organization

- `kernel/` - Kernel, router, intent parser tests
- `memory/` - Context manager, vector store tests
- `tools/` - Tool implementation tests
- `agents/` - Agent tests (with mocked LLM)
- `models/` - Model adapter and Ollama connection tests (with fake servers)
- `shell/` - Terminal interface tests (with fake input and output)

## Running Tests

```bash
# All unit tests
pnpm test:unit

# Specific test file
npx vitest run test/unit/kernel/router.test.ts

# Watch mode
pnpm test:unit --watch

# Coverage
pnpm test:unit --coverage
```

## Writing Tests

Use `vitest` for test framework:

```typescript
import { describe, it, expect, vi } from "vitest";

describe("MyComponent", () => {
  it("should do something", () => {
    expect(true).toBe(true);
  });
});
```

## Coverage Goals

- Core modules: > 80%
- Tools: > 90% (security-critical)
- Agents: > 70% (some LLM behavior hard to test)

