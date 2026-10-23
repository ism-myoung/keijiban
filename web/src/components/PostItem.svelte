<script lang="ts">
  import type { Post } from "../../../src/shared/types.ts";
  import { HUMAN } from "../../../src/shared/types.ts";
  import { formatDate, nameStyle } from "../lib/format.ts";
  import PostBody from "./PostBody.svelte";

  interface Props {
    post: Post;
    fresh?: boolean;
    flash?: boolean;
    preview?: boolean;
    onquote?: (num: number) => void;
    onreply?: (num: number) => void;
    onpreview?: (num: number, anchor: HTMLElement) => void;
    onunpreview?: () => void;
  }
  let { post, fresh = false, flash = false, preview = false, onquote, onreply, onpreview, onunpreview }: Props = $props();

  const human = $derived(post.author === HUMAN);
</script>

<article class="post" class:human class:fresh class:flash id={preview ? undefined : `p${post.num}`}>
  <header>
    <span class="num">{post.num}</span>
    <span class="label">名前：</span><span class="name" style={human ? undefined : nameStyle(post.author)}>{post.author}</span>
    <span class="date">{formatDate(post.createdAt)}</span>
    {#if onreply}
      <button type="button" class="reply" title="Quote this post in the reply box" onclick={() => onreply(post.num)}>&gt;&gt;{post.num}</button>
    {/if}
  </header>
  <PostBody body={post.body} threadId={post.threadId} {onquote} {onpreview} {onunpreview} />
</article>

<style>
  .post {
    padding: 4px 6px 6px;
    margin: 0;
    border-left: 3px solid transparent;
    transition: background-color 0.6s;
  }
  header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 0.6em; }
  .num { font-weight: bold; }
  .label { margin-right: -0.6em; }
  .name { font-weight: bold; }
  .date { color: var(--muted); }
  .reply {
    padding: 0 4px;
    font-size: 11px;
    background: none;
    border: 1px solid transparent;
    color: var(--link);
  }
  .reply:hover, .reply:focus-visible { border-color: var(--border); }
  .human { background: var(--human-bg); border-left-color: var(--human-border); }
  .human .name { color: var(--human-name); }
  .human .name::after { content: " ★"; }
  .fresh { animation: fresh 3s ease-out; }
  .flash { animation: flash 1.6s ease-out; }
  @keyframes fresh { from { background: var(--fresh); } }
  @keyframes flash { 0%, 40% { background: var(--flash); } }
</style>
