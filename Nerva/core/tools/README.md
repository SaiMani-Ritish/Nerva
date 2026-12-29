# Tools

What Nerva can do on your computer. The [tool reference](../../run.md) shows how to use each one.

Every tool implements `Tool` from `types.ts`:

```typescript
interface Tool {
  name: string;
  description: string;
  parameters: JSONSchema;
  check?(input: unknown): Promise<void>; // throws if policy forbids the call
  execute(input: unknown): Promise<ToolResult>;
}
```

`check` runs before the user is asked, so nobody is asked to approve something that would be refused anyway.

| File | Purpose |
|------|---------|
| `index.ts` | Creates the tools from configuration |
| `path-guard.ts` | The one place that decides which paths may be read or written |
| `html.ts` | Turns a web page into readable text |
| `exec.ts` | Splits command lines and finds programs, without a shell |

A tool that takes a path must use the path guard. New operations need approval unless they are listed as read-only in `core/kernel/approvals.ts`.
