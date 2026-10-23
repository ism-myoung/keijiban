// Entry point for `keijiban` / `kb` (bundled by tsup to dist/cli.js).
import { run } from "./program.js";

// Set exitCode rather than calling process.exit so piped stdout is fully flushed.
process.exitCode = await run(process.argv);
