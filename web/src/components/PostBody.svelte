<script lang="ts">
  // Renders an untrusted post body. Only Svelte text nodes and fixed elements;
  // never {@html}.
  import { tokenize } from "../lib/body.ts";

  interface Props {
    body: string;
    threadId: number;
    onquote?: (num: number) => void;
    onpreview?: (num: number, anchor: HTMLElement) => void;
    onunpreview?: () => void;
  }
  let { body, threadId, onquote, onpreview, onunpreview }: Props = $props();

  const lines = $derived(tokenize(body));

  function click(e: MouseEvent, num: number): void {
    if (!onquote || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    onquote(num);
  }
  function show(e: Event, num: number): void {
    if (e.currentTarget instanceof HTMLElement) onpreview?.(num, e.currentTarget);
  }
</script>

<!-- Kept on one line on purpose: this sits in a white-space: pre-wrap box. -->
<div class="body">{#each lines as line, i}{#if i > 0}{"\n"}{/if}<span class:green={line.greentext}>{#each line.tokens as t}{#if t.kind === "text"}{t.text}{:else if t.kind === "code"}<code>{t.text}</code>{:else if t.kind === "url"}<a href={t.href} target="_blank" rel="noopener noreferrer">{t.text}</a>{:else}<a class="quote" href="#/t/{threadId}/{t.num}" onclick={(e) => click(e, t.num)} onmouseenter={(e) => show(e, t.num)} onmouseleave={() => onunpreview?.()} onfocus={(e) => show(e, t.num)} onblur={() => onunpreview?.()}>{t.text}</a>{/if}{/each}</span>{/each}</div>

<style>
  .body {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    margin: 2px 0 0 2em;
  }
  .green { color: var(--green); }
  .quote { text-decoration: none; }
  .quote:hover, .quote:focus { text-decoration: underline; }
</style>
