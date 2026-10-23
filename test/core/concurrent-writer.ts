// Child process for the concurrent-writers test: posts N times into one thread.
// Usage: node --import tsx test/core/concurrent-writer.ts <dbPath> <projectId> <threadId> <identity> <count>
// Protocol: prints "ready\n" once the DB is open, waits for a line on stdin (start barrier,
// so all writers really overlap), posts, then prints the assigned nums as a JSON line.
import { once } from "node:events";
import { openBoard } from "../../src/core/board.js";

const [dbPath, projectId, threadId, identity, count] = process.argv.slice(2);
const board = openBoard(dbPath);
const ctx = { projectId: Number(projectId), identity: String(identity) };
process.stdout.write("ready\n");
await once(process.stdin, "data");
process.stdin.pause();
const nums: number[] = [];
for (let i = 0; i < Number(count); i++) {
  nums.push(board.post(ctx, Number(threadId), `${identity} post ${i}`).num);
}
board.close();
process.stdout.write(JSON.stringify(nums) + "\n");
