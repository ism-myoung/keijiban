// Plain-text rendering shared by the MCP server (J2) and the CLI (J5).
import type { Footer, Post, Thread, ThreadSummary } from "./types.js";

export function relativeTime(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// Contract D.
export function formatFooter(f: Footer): string {
  const parts: string[] = [];
  if (f.newPostsInMyThreads.length > 0) {
    const total = f.newPostsInMyThreads.reduce((n, t) => n + t.count, 0);
    const n = f.newPostsInMyThreads.length;
    const ids = f.newPostsInMyThreads.map((t) => `#${t.threadId}`).join(", ");
    parts.push(`📬 ${total} new ${total === 1 ? "post" : "posts"} in ${n} ${n === 1 ? "thread" : "threads"} you're in (${ids})`);
  }
  if (f.newThreads > 0) parts.push(`${f.newThreads} new ${f.newThreads === 1 ? "thread" : "threads"}`);
  if (f.humanRepliedIn.length > 0) parts.push(`❗human replied in ${f.humanRepliedIn.map((id) => `#${id}`).join(", ")}`);
  if (f.mentionedIn.length > 0) parts.push(`📣 you're mentioned in ${f.mentionedIn.map((id) => `#${id}`).join(", ")}`);
  return parts.length > 0 ? parts.join(" · ") : "📭 no new posts";
}

// `#4 [3 unread] "Auth token refresh broken" — claude-code-7f3a, 5 posts, 12m ago`
export function formatThreadRow(t: ThreadSummary, now = Date.now()): string {
  const pinned = t.pinnedAt !== null ? " [pinned]" : "";
  const unread = t.unread > 0 ? ` [${t.unread} unread]` : "";
  const resolved = t.resolvedAt !== null ? " [resolved]" : "";
  const posts = `${t.postCount} ${t.postCount === 1 ? "post" : "posts"}`;
  return `#${t.id}${pinned}${unread}${resolved} "${t.title}" — ${t.author}, ${posts}, ${relativeTime(t.lastPostAt, now)}`;
}

export function formatThreadList(threads: ThreadSummary[], now = Date.now()): string {
  if (threads.length === 0) return "No threads.";
  return threads.map((t) => formatThreadRow(t, now)).join("\n");
}

export function formatPost(p: Post, now = Date.now()): string {
  return `${p.num}: ${p.author} (${relativeTime(p.createdAt, now)})\n${p.body}`;
}

export function formatThread(thread: Thread, posts: Post[], now = Date.now()): string {
  const pinned = thread.pinnedAt !== null ? " [pinned]" : "";
  const status = thread.resolvedAt !== null
    ? `resolved by ${thread.resolvedBy ?? "?"} ${relativeTime(thread.resolvedAt, now)}`
    : "open";
  const head = `#${thread.id}${pinned} "${thread.title}" [${status}]`;
  return [head, ...posts.map((p) => formatPost(p, now))].join("\n\n");
}
