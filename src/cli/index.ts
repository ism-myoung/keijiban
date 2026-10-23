// STUB (Gate 0). J5 replaces this with the real commander program.
import { Command } from "commander";
import { runMcpServer } from "../mcp/server.js";
import { startWebServer } from "../web/server.js";

const program = new Command("keijiban");
program.command("mcp").action(() => runMcpServer());
program.command("web").action(async () => { await startWebServer(); });
await program.parseAsync();
