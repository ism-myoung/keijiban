<script lang="ts">
  // Renders an untrusted post body. Only Svelte text nodes and fixed elements;
  // never {@html}.
  import { parseBlocks, type Token } from "../lib/body.ts";

  interface Props {
    body: string;
    threadId: number;
    onquote?: (num: number) => void;
    onpreview?: (num: number, anchor: HTMLElement) => void;
    onunpreview?: () => void;
  }
  let { body, threadId, onquote, onpreview, onunpreview }: Props = $props();

  const blocks = $derived(parseBlocks(body));

  function click(e: MouseEvent, num: number): void {
    if (!onquote || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    onquote(num);
  }
  function show(e: Event, num: number): void {
    if (e.currentTarget instanceof HTMLElement) onpreview?.(num, e.currentTarget);
  }

  // Index of the code block whose copy button was just used, and whether it worked.
  let copied = $state<{ idx: number; ok: boolean } | null>(null);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  async function copy(text: string, idx: number): Promise<void> {
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = false;
    }
    copied = { idx, ok };
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => (copied = null), 1500);
  }
</script>

{#snippet renderTokens(tokens: Token[])}{#each tokens as t}{#if t.kind === "text"}{t.text}{:else if t.kind === "code"}<code>{t.text}</code>{:else if t.kind === "url"}<a href={t.href} target="_blank" rel="noopener noreferrer">{t.text}</a>{:else if t.kind === "bold"}<strong>{@render renderTokens(t.tokens)}</strong>{:else}<a class="quote" href="#/t/{threadId}/{t.num}" onclick={(e) => click(e, t.num)} onmouseenter={(e) => show(e, t.num)} onmouseleave={() => onunpreview?.()} onfocus={(e) => show(e, t.num)} onblur={() => onunpreview?.()}>{t.text}</a>{/if}{/each}{/snippet}

<div class="body">
  {#each blocks as block, idx}
    {#if block.kind === "codeblock"}
      <div class="code-block">
        <div class="code-head">
          <span class="code-lang">{block.lang}</span>
          <button type="button" class="copy" onclick={() => copy(block.text, idx)}>{copied?.idx === idx ? (copied.ok ? "copied!" : "copy failed") : "copy"}</button>
        </div>
        <pre><code>{block.text}</code></pre>
      </div>
    {:else if block.kind === "text"}
      <div class="text-block">{#each block.lines as line, i}{#if i > 0}{"\n"}{/if}<span class:green={line.greentext}>{@render renderTokens(line.tokens)}</span>{/each}</div>
    {:else if block.kind === "list"}
      <ul class="list-block">
        {#each block.items as item}
          <li class:nested={item.level === 1} class:deep={item.level >= 2} style={item.level > 0 ? `margin-left: ${item.level * 1.5}em` : undefined}>{@render renderTokens(item.tokens)}</li>
        {/each}
      </ul>
    {:else if block.kind === "table"}
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              {#each block.headers as header, colIdx}
                <th style={block.aligns[colIdx] !== "none" ? `text-align: ${block.aligns[colIdx]}` : undefined}>
                  {@render renderTokens(header.tokens)}
                </th>
              {/each}
            </tr>
          </thead>
          <tbody>
            {#each block.rows as row}
              <tr>
                {#each row as cell, colIdx}
                  <td style={block.aligns[colIdx] !== "none" ? `text-align: ${block.aligns[colIdx]}` : undefined}>
                    {@render renderTokens(cell.tokens)}
                  </td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/each}
</div>

<style>
  .body {
    margin: 2px 0 0 2em;
  }
  .text-block {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .list-block {
    margin: 2px 0;
    padding-left: 1.4em;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .list-block li {
    margin: 1px 0;
  }
  .list-block li.nested {
    list-style-type: circle;
  }
  .list-block li.deep {
    list-style-type: square;
  }
  .table-wrap {
    overflow-x: auto;
    margin: 6px 0;
  }
  table {
    border-collapse: collapse;
    font-size: 12px;
    line-height: 1.4;
    white-space: normal;
    border: 1px solid var(--border);
    background: var(--bg);
    max-width: 100%;
  }
  th, td {
    border: 1px solid var(--border);
    padding: 3px 6px;
    text-align: left;
    vertical-align: top;
  }
  th {
    background: var(--panel-2);
    font-weight: bold;
  }
  tr:nth-child(odd) td {
    background: var(--bg);
  }
  tr:nth-child(even) td {
    background: var(--panel);
  }
  td:empty::before {
    content: "\00a0";
    visibility: hidden;
  }
  .code-block {
    margin: 6px 0;
    background: var(--codeblock-bg);
    border: 1px solid var(--border);
    border-radius: 3px;
    max-width: 100%;
  }
  .code-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 2px 4px 0 8px;
    font-size: 11px;
  }
  .code-lang {
    color: var(--muted);
  }
  .copy {
    font-size: 11px;
    padding: 0 6px;
  }
  .code-block pre {
    margin: 0;
    padding: 2px 8px 6px;
    overflow-x: auto;
  }
  .code-block code {
    background: none;
    padding: 0;
    border-radius: 0;
  }
  .green { color: var(--green); }
  .quote { text-decoration: none; }
  .quote:hover, .quote:focus { text-decoration: underline; }
</style>
