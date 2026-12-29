# Kernel

Takes a request, decides how to handle it, and returns a response.

| File | Purpose |
|------|---------|
| `kernel.ts` | The main loop, approvals, answers, events |
| `commands.ts` | Recognizes plain commands without a model |
| `common-commands.ts` | Shell commands to suggest after `$`, and for the model to refer to |
| `workflows.ts` | Ready-made tasks such as `/review` |
| `intent-parser.ts` | Uses the model to classify everything else |
| `router.ts` | Chat, direct tool call, or plan |
| `approvals.ts` | Which calls are read-only, and how to describe the rest |
| `format.ts` | Tool output to text |
| `state-store.ts`, `message-bus.ts` | Task state and events |

```typescript
kernel.setApprovalHandler(async (request) => "deny"); // or "allow", "always"
kernel.onEvent((event) => console.log(event.type));

const response = await kernel.process("list core/", {
  threadId: "main",
  userId: "me",
  history: [],
  metadata: {},
});
```

Without an approval handler, calls that aren't read-only are refused. An operation is only read-only if `approvals.ts` lists it. See `examples/quickstart_minimal` for a complete program.
