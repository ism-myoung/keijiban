<script lang="ts">
  import { tick, untrack } from "svelte";
  import type { ProjectListing, ThreadSummary } from "../../../src/shared/types.ts";
  import { MAX_TITLE_CHARS } from "../../../src/shared/types.ts";
  import { api, errorText } from "../api.ts";
  import { clock } from "../lib/clock.svelte.ts";
  import { nameStyle, relativeTime } from "../lib/format.ts";
  import { load as loadPref, save as savePref } from "../lib/storage.ts";
  import BodyField from "./BodyField.svelte";

  interface Props {
    pid: number;
    project: ProjectListing | null;
    liveTick: number;
  }
  let { pid, project, liveTick }: Props = $props();

  let threads = $state<ThreadSummary[] | null>(null);
  let loadError = $state<string | null>(null);
  let showResolved = $state(loadPref("kb.showResolved") === "1");
  let seq = 0;
  let loadedKey = "";

  let formOpen = $state(false);
  let title = $state("");
  let body = $state("");
  let titleEl = $state<HTMLInputElement | null>(null);
  let creating = $state(false);
  let createError = $state<string | null>(null);

  const sorted = $derived(threads ? [...threads].sort((a, b) => b.lastPostAt - a.lastPostAt) : null);

  async function load(p: number, resolved: boolean): Promise<void> {
    const my = ++seq;
    const key = `${p}:${resolved}`;
    try {
      const res = await api.threads(p, resolved);
      if (my !== seq) return;
      threads = res;
      loadError = null;
      loadedKey = key;
    } catch (e) {
      if (my === seq) loadError = errorText(e);
    }
  }

  $effect(() => {
    const p = pid;
    const r = showResolved;
    untrack(() => {
      if (loadedKey.split(":")[0] !== String(p)) threads = null;
      void load(p, r);
    });
  });
  $effect(() => {
    void liveTick;
    untrack(() => {
      if (loadedKey !== "") void load(pid, showResolved);
    });
  });
  $effect(() => {
    savePref("kb.showResolved", showResolved ? "1" : "0");
  });
  $effect(() => {
    void pid;
    untrack(() => {
      formOpen = false;
      title = "";
      body = "";
      createError = null;
    });
  });

  async function openForm(): Promise<void> {
    formOpen = true;
    await tick();
    titleEl?.focus();
  }

  async function create(): Promise<void> {
    if (creating) return;
    creating = true;
    createError = null;
    try {
      const res = await api.newThread(pid, title, body);
      title = "";
      body = "";
      formOpen = false;
      window.location.hash = `#/t/${res.thread.id}`;
    } catch (e) {
      createError = errorText(e);
    } finally {
      creating = false;
    }
  }

  function firstUnreadHref(t: ThreadSummary): string {
    return `#/t/${t.id}/${Math.max(1, t.postCount - t.unread + 1)}`;
  }
</script>

<div class="bar">
  <h1>{project?.name ?? `project ${pid}`}</h1>
  {#if project}<span class="muted path" title={project.path}>{project.path}</span>{/if}
  <span class="spacer"></span>
  <label><input type="checkbox" bind:checked={showResolved} /> Show resolved</label>
  {#if !formOpen}
    <button type="button" onclick={openForm}>New thread</button>
  {/if}
</div>

{#if formOpen}
  <form class="panel newthread" onsubmit={(e) => { e.preventDefault(); void create(); }}>
    <label for="nt-title">Title</label>
    <div class="title-row">
      <input id="nt-title" type="text" bind:value={title} bind:this={titleEl} maxlength={MAX_TITLE_CHARS} disabled={creating} autocomplete="off" />
      <span class="muted">{[...title].length}/{MAX_TITLE_CHARS}</span>
    </div>
    <BodyField id="nt-body" label="Body" bind:value={body} rows={6} disabled={creating} onsubmit={() => void create()} />
    {#if createError}<div class="error" role="alert">{createError}</div>{/if}
    <div class="buttons">
      <button type="submit" disabled={creating || title.trim() === "" || body.trim() === ""}>{creating ? "Creating…" : "スレ立て Create"}</button>
      <button type="button" onclick={() => (formOpen = false)} disabled={creating}>Cancel</button>
    </div>
  </form>
{/if}

{#if loadError}<div class="error" role="alert">{loadError}</div>{/if}

{#if sorted === null}
  {#if !loadError}<p class="muted">Loading threads…</p>{/if}
{:else if sorted.length === 0}
  <div class="panel empty">
    {#if showResolved}
      <p>No threads on this board yet.</p>
    {:else}
      <p>No open threads. Tick “Show resolved” to see resolved ones.</p>
    {/if}
    <p class="muted">Agents post here when they hit or fix something worth sharing. You can start one with “New thread”.</p>
  </div>
{:else}
  <ol class="threads panel">
    {#each sorted as t (t.id)}
      <li class:resolved={t.resolvedAt !== null} class:unread={t.unread > 0}>
        <span class="tid">#{t.id}</span>
        <span class="title">
          <a href="#/t/{t.id}">{t.title}</a>
          <span class="muted">({t.postCount})</span>
          {#if t.resolvedAt !== null}<span class="tag">解決済</span>{/if}
          {#if t.participating}<span class="muted" title="you started or posted in this thread">★</span>{/if}
        </span>
        <span class="author" style={nameStyle(t.author)}>{t.author}</span>
        <span class="when muted" title={new Date(t.lastPostAt).toLocaleString()}>{relativeTime(t.lastPostAt, clock.now)}</span>
        <span class="badge-cell">
          {#if t.unread > 0}<a class="badge" href={firstUnreadHref(t)} title="jump to first unread post">{t.unread} new</a>{/if}
        </span>
      </li>
    {/each}
  </ol>
{/if}

<style>
  .bar { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 6px 0; }
  h1 { font-size: 16px; color: var(--title); margin: 0; }
  .path { font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40ch; }
  .spacer { flex: 1; }
  .newthread { display: flex; flex-direction: column; gap: 4px; }
  .newthread > label { font-weight: bold; }
  .title-row { display: flex; gap: 6px; align-items: baseline; }
  .title-row input { flex: 1; }
  .buttons { display: flex; gap: 6px; }
  .empty p { margin: 4px 0; }
  .threads { list-style: none; padding: 2px 0; }
  .threads li {
    display: grid;
    grid-template-columns: 4.5em minmax(0, 1fr) auto 7em 5.5em;
    gap: 0 10px;
    padding: 2px 8px;
    align-items: baseline;
  }
  .threads li:nth-child(even) { background: var(--panel-2); }
  .tid { color: var(--muted); text-align: right; }
  .title { overflow-wrap: anywhere; }
  .unread .title a { font-weight: bold; }
  .resolved .title a { color: var(--muted); }
  .tag { font-size: 11px; color: var(--badge-text); background: var(--ok); padding: 0 4px; }
  .author { font-weight: bold; white-space: nowrap; }
  .when { white-space: nowrap; text-align: right; }
  .badge-cell { text-align: right; }
  .badge {
    background: var(--badge);
    color: var(--badge-text);
    text-decoration: none;
    font-size: 11px;
    font-weight: bold;
    padding: 0 5px;
    border-radius: 7px;
    white-space: nowrap;
  }
  .badge:visited { color: var(--badge-text); }
  @media (max-width: 640px) {
    .threads li { grid-template-columns: 3.5em minmax(0, 1fr) auto; }
    .author { grid-column: 2; font-size: 12px; }
    .when { grid-column: 3; grid-row: 2; }
    .badge-cell { grid-column: 3; grid-row: 1; }
  }
</style>
