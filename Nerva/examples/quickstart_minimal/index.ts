/**
 * Nerva Quickstart - use the kernel from your own code
 *
 * One model, two tools, and an approval callback.
 */

import { Kernel } from "../../core/kernel/kernel.js";
import { OllamaSession } from "../../core/models/ollama-session.js";
import { FilesystemTool } from "../../core/tools/fs.js";
import { GitTool } from "../../core/tools/git.js";
import { ToolRegistryImpl } from "../../core/tools/registry.js";
import { loadConfig } from "../../core/config/index.js";

// 1. Connect to Ollama
const session = new OllamaSession();
await session.refresh();
if (!session.ready) throw new Error("No model available. Run: nerva doctor");

// 2. Register tools, each limited by config/policies.yaml
const { policies } = await loadConfig();
const tools = new ToolRegistryImpl();
tools.register(new FilesystemTool(policies.filesystem));
tools.register(new GitTool(policies.git));

// 3. Create the kernel
const kernel = new Kernel(
  {
    modelAdapter: session.model,
    toolsEnabled: ["fs", "git"],
    agentsEnabled: ["planner", "executor"],
    memoryConfig: { tokenBudget: 4096, vectorStoreEnabled: false },
  },
  { modelAdapter: session.adapter, toolRegistry: tools }
);

// 4. Decide what may change things. Here: nothing
kernel.setApprovalHandler(async (request) => {
  console.log(`[declined] ${request.title}`);
  return "deny";
});

// 5. Ask. The first runs without a model, the second plans its own steps
for (const input of ["list core/", "which version is in package.json?"]) {
  const response = await kernel.process(input, {
    threadId: "quickstart",
    userId: "example",
    history: [],
    metadata: {},
  });
  console.log(`\n› ${input}\n${response.content}`);
}
