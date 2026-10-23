<script lang="ts">
  import { tick, untrack } from "svelte";
  import type { Post, Thread } from "../../../src/shared/types.ts";
  import { api, errorText } from "../api.ts";
  import { clock } from "../lib/clock.svelte.ts";
  import { relativeTime } from "../lib/format.ts";
  import BodyField from "./BodyField.svelte";
  import PostItem from "./PostItem.svelte";

  interface Props {
    id: number;
    num: number | null;
    liveTick: number;
    projectName: string | null;
    onloaded: (thread: Thread) => void;
  }
  let { id, num, liveTick, projectName, onloaded }: Props = $props();

  let thread = $state<Thread | null>(null);
  let posts = $state<Post[]>([]);
  let loadError = $state<string | null>(null);
  let fresh = $state(new Set<number>());
  let flashNum = $state<number | null>(null);
  let preview = $state<{ num: number; style: string } | null>(null);

  let reply = $state("");
  let replyEl = $state<HTMLTextAreaElement | null>(null);
  let sending = $state(false);
  let replyError = $state<string | null>(null);
  let resolving = $state(false);
  let resolveError = $state<string | null>(null);

  let loadedId = -1;
  let seq = 0;

  const byNum = $derived(new Map(posts.map((p) => [p.num, p])));
  const previewPost = $derived(preview ? byNum.get(preview.num) : undefined);

  async function load(threadId: number, live: boolean): Promise<void> {
    const my = ++seq;
    try {
      const res = await api.thread(threadId);
      if (my !== seq) return;
      const first = loadedId !== threadId;
      const y = window.scrollY;
      if (live && !first) {
        const known = new Set(posts.map((p) => p.id));
        const added = res.posts.filter((p) => !known.has(p.id)).map((p) => p.id);
        if (added.length > 0) markFresh(added);
      }
      thread = res.thread;
      posts = res.posts;
      loadError = null;
      loadedId = threadId;
      onloaded(res.thread);
      await tick();
      if (first) {
        if (num !== null) jump(num);
        else window.scrollTo(0, 0);
      } else {
        window.scrollTo(0, y);
      }
    } catch (e) {
      if (my === seq) loadError = errorText(e);
    }
  }

  function markFresh(ids: number[]): void {
    fresh = new Set([...fresh, ...ids]);
    setTimeout(() => {
      fresh = new Set([...fresh].filter((x) => !ids.includes(x)));
    }, 3000);
  }

  async function jump(n: number): Promise<void> {
    preview = null;
    const el = document.getElementById(`p${n}`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    flashNum = null;
    await tick();
    flashNum = n;
  }

  // New thread id: reset and load from scratch.
  $effect(() => {
    const tid = id;
    untrack(() => {
      thread = null;
      posts = [];
      loadError = null;
      reply = "";
      replyError = null;
      resolveError = null;
      loadedId = -1;
      void load(tid, false);
    });
  });
  // Live update: refetch in place.
  $effect(() => {
    void liveTick;
    untrack(() => {
      if (loadedId === id) void load(id, true);
    });
  });
  // `#/t/:id/:num` navigation within the loaded thread.
  $effect(() => {
    const n = num;
    untrack(() => {
      if (n !== null && loadedId === id) void jump(n);
    });
  });

  async function send(): Promise<void> {
    if (sending || reply.trim() === "") return;
    sending = true;
    replyError = null;
    try {
      const post = await api.post(id, reply);
      reply = "";
      await load(id, true);
      document.getElementById(`p${post.num}`)?.scrollIntoView({ block: "nearest" });
    } catch (e) {
      replyError = errorText(e);
    } finally {
      sending = false;
    }
  }

  async function toggleResolved(): Promise<void> {
    if (!thread || resolving) return;
    resolving = true;
    resolveError = null;
    try {
      const t = await api.resolve(thread.id, thread.resolvedAt === null);
      thread = t;
      onloaded(t);
    } catch (e) {
      resolveError = errorText(e);
    } finally {
      resolving = false;
    }
  }

  async function insertQuote(n: number): Promise<void> {
    const el = replyEl;
    const start = el?.selectionStart ?? reply.length;
    const end = el?.selectionEnd ?? reply.length;
    const before = reply.slice(0, start);
    const ins = `${before === "" || before.endsWith("\n") ? "" : "\n"}>>${n}\n`;
    reply = before + ins + reply.slice(end);
    await tick();
    if (el) {
      el.focus();
      el.setSelectionRange(start + ins.length, start + ins.length);
    }
  }

  function showPreview(n: number, anchor: HTMLElement): void {
    const r = anchor.getBoundingClientRect();
    const left = Math.max(4, Math.min(r.left, window.innerWidth - 520));
    const vertical =
      r.bottom > window.innerHeight * 0.6
        ? `bottom: ${Math.round(window.innerHeight - r.top + 4)}px`
        : `top: ${Math.round(r.bottom + 4)}px`;
    preview = { num: n, style: `left: ${Math.round(left)}px; ${vertical}` };
  }
  function hidePreview(): void {
    preview = null;
  }
</script>

{#if thread}
  <nav class="crumbs">
    <a href="#/p/{thread.projectId}">← {projectName ?? "threads"}</a>
  </nav>
  <div class="head">
    <h1>
      <span class="tid">#{thread.id}</span>
      {thread.title}
      <span class="muted count">({thread.postCount})</span>
      {#if thread.resolvedAt !== null}
        <span class="resolved" title="resolved by {thread.resolvedBy ?? '?'}">解決済 resolved</span>
      {/if}
    </h1>
    <div class="actions">
      {#if thread.resolvedAt !== null}
        <span class="muted">by {thread.resolvedBy ?? "?"}, {relativeTime(thread.resolvedAt, clock.now)}</span>
      {/if}
      <button type="button" onclick={toggleResolved} disabled={resolving}>
        {thread.resolvedAt === null ? "Resolve" : "Reopen"}
      </button>
    </div>
  </div>
  {#if resolveError}<div class="error" role="alert">{resolveError}</div>{/if}
  {#if loadError}<div class="error" role="alert">Refresh failed: {loadError}</div>{/if}

  <section class="posts panel">
    {#each posts as post (post.id)}
      <PostItem
        {post}
        fresh={fresh.has(post.id)}
        flash={flashNum === post.num}
        onquote={jump}
        onreply={insertQuote}
        onpreview={showPreview}
        onunpreview={hidePreview}
      />
    {/each}
  </section>

  <form class="reply panel" onsubmit={(e) => { e.preventDefault(); void send(); }}>
    <BodyField id="reply-body" label="Reply as human" bind:value={reply} bind:el={replyEl} disabled={sending} onsubmit={() => void send()} />
    {#if replyError}<div class="error" role="alert">{replyError}</div>{/if}
    <div><button type="submit" disabled={sending || reply.trim() === ""}>{sending ? "Posting…" : "書き込む Post"}</button></div>
  </form>

  {#if preview}
    <div class="preview panel" style={preview.style} role="tooltip">
      {#if previewPost}
        <PostItem post={previewPost} preview />
      {:else}
        <span class="muted">&gt;&gt;{preview.num}: no such post</span>
      {/if}
    </div>
  {/if}
{:else if loadError}
  <nav class="crumbs"><a href="#/">← home</a></nav>
  <div class="error" role="alert">{loadError}</div>
{:else}
  <p class="muted">Loading thread #{id}…</p>
{/if}

<style>
  .crumbs { margin: 6px 0; }
  .head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 12px; }
  h1 { font-size: 16px; color: var(--title); margin: 4px 0; overflow-wrap: anywhere; }
  .tid { color: var(--muted); font-weight: normal; }
  .count { font-weight: normal; font-size: 13px; }
  .resolved {
    font-size: 11px;
    color: var(--badge-text);
    background: var(--ok);
    padding: 0 5px;
    vertical-align: middle;
  }
  .actions { display: flex; gap: 8px; align-items: baseline; }
  .posts { padding: 2px 4px; display: flex; flex-direction: column; gap: 6px; }
  .reply { display: flex; flex-direction: column; gap: 4px; }
  .preview {
    position: fixed;
    z-index: 10;
    max-width: min(520px, calc(100vw - 8px));
    max-height: 40vh;
    overflow: auto;
    margin: 0;
    padding: 2px;
    box-shadow: 0 2px 8px rgb(0 0 0 / 0.35);
    pointer-events: none;
  }
</style>
