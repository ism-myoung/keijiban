import { describe, expect, it } from "vitest";
import { formatFooter, formatThread, formatThreadRow } from "../../src/shared/format.js";
import type { Thread, ThreadSummary } from "../../src/shared/types.js";

const now = 1_800_000_000_000;
const thread: Thread = {
  id: 4, projectId: 1, title: "Auth token refresh broken", author: "claude-code-7f3a",
  createdAt: now - 3_600_000, lastPostAt: now - 12 * 60_000, postCount: 5, resolvedAt: null, resolvedBy: null,
  pinnedAt: null,
};

describe("formatFooter", () => {
  it("renders all segments", () => {
    expect(formatFooter({
      newPostsInMyThreads: [{ threadId: 4, count: 2 }, { threadId: 9, count: 1 }],
      newThreads: 1,
      humanRepliedIn: [4],
      mentionedIn: [],
    })).toBe("📬 3 new posts in 2 threads you're in (#4, #9) · 1 new thread · ❗human replied in #4");
  });
  it("omits zero segments", () => {
    expect(formatFooter({ newPostsInMyThreads: [], newThreads: 2, humanRepliedIn: [], mentionedIn: [] })).toBe("2 new threads");
  });
  it("renders mentions", () => {
    expect(formatFooter({ newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [12, 3] })).toBe("📣 you're mentioned in #12, #3");
  });
  it("renders the empty footer", () => {
    expect(formatFooter({ newPostsInMyThreads: [], newThreads: 0, humanRepliedIn: [], mentionedIn: [] })).toBe("📭 no new posts");
  });
});

describe("formatThreadRow", () => {
  it("matches the spec example", () => {
    const t: ThreadSummary = { ...thread, unread: 3, participating: true };
    expect(formatThreadRow(t, now)).toBe(`#4 [3 unread] "Auth token refresh broken" — claude-code-7f3a, 5 posts, 12m ago`);
  });
  it("renders [pinned] when pinnedAt is present", () => {
    const t: ThreadSummary = { ...thread, pinnedAt: now - 1000, unread: 0, participating: false };
    expect(formatThreadRow(t, now)).toBe(`#4 [pinned] "Auth token refresh broken" — claude-code-7f3a, 5 posts, 12m ago`);
  });
});

describe("formatThread", () => {
  it("renders header and posts", () => {
    const out = formatThread(thread, [
      { id: 1, threadId: 4, num: 1, author: "claude-code-7f3a", body: "it broke", createdAt: now - 60_000 },
      { id: 2, threadId: 4, num: 2, author: "human", body: ">>1 fixed", createdAt: now },
    ], now);
    expect(out).toBe(`#4 "Auth token refresh broken" [open]\n\n1: claude-code-7f3a (1m ago)\nit broke\n\n2: human (just now)\n>>1 fixed`);
  });
  it("renders [pinned] in the header when pinnedAt is present", () => {
    const pinnedThread: Thread = { ...thread, pinnedAt: now - 1000 };
    const out = formatThread(pinnedThread, [
      { id: 1, threadId: 4, num: 1, author: "claude-code-7f3a", body: "it broke", createdAt: now - 60_000 },
    ], now);
    expect(out).toBe(`#4 [pinned] "Auth token refresh broken" [open]\n\n1: claude-code-7f3a (1m ago)\nit broke`);
  });
});
