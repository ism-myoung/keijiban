// Tiny entry used by the MCP tests: `node --import tsx test/mcp/entry.ts`.
import { runMcpServer } from "../../src/mcp/server.js";

runMcpServer().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
