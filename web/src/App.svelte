<script lang="ts">
  import { onMount } from "svelte";
  import type { ProjectListing, Thread } from "../../src/shared/types.ts";
  import { api, errorText, usingMock } from "./api.ts";
  import { load as loadPref, save as savePref } from "./lib/storage.ts";
  import { applyTheme, type Theme } from "./lib/theme.ts";
  import ThreadList from "./components/ThreadList.svelte";
  import ThreadView from "./components/ThreadView.svelte";

  type Route =
    | { name: "home" }
    | { name: "project"; pid: number }
    | { name: "thread"; id: number; num: number | null }
    | { name: "unknown" };

  function parseRoute(hash: string): Route {
    const h = hash.replace(/^#\/?/, "");
    if (h === "") return { name: "home" };
    let m = h.match(/^p\/(\d+)\/?$/);
    if (m) return { name: "project", pid: Number(m[1]) };
    m = h.match(/^t\/(\d+)(?:\/(\d+))?\/?$/);
    if (m) return { name: "thread", id: Number(m[1]), num: m[2] ? Number(m[2]) : null };
    return { name: "unknown" };
  }

  let route = $state<Route>(parseRoute(window.location.hash));
  let projects = $state<ProjectListing[] | null>(null);
  let projectsError = $state<string | null>(null);
  let liveTick = $state(0);
  let connected = $state(false);
  let theme = $state<Theme>(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  let currentThread = $state<Thread | null>(null);
  let unread = $state(0);
  let unreadNonce = $state(0);
  let projectsSeq = 0;
  let unreadSeq = 0;

  const lastPid = Number(loadPref("kb.project")) || null;

  const currentPid = $derived.by((): number | null => {
    if (route.name === "project") return route.pid;
    if (route.name === "thread") return currentThread?.id === route.id ? currentThread.projectId : null;
    return null;
  });
  const currentProject = $derived(projects?.find((p) => p.id === currentPid) ?? null);

  async function loadProjects(): Promise<void> {
    const my = ++projectsSeq;
    try {
      const res = await api.projects();
      if (my !== projectsSeq) return;
      projects = res;
      projectsError = null;
    } catch (e) {
      if (my === projectsSeq) projectsError = errorText(e);
    }
  }

  onMount(() => {
    void loadProjects();
    let wasConnected = false;
    let dropped = false;
    return api.subscribe(
      () => {
        liveTick++;
        void loadProjects();
      },
      (ok) => {
        connected = ok;
        if (!ok && wasConnected) dropped = true;
        // Reconnected after a drop: we may have missed events.
        if (ok && dropped) {
          dropped = false;
          liveTick++;
          void loadProjects();
        }
        wasConnected = ok;
      },
    );
  });

  // `#/` → last project (or most recently active).
  $effect(() => {
    if (route.name !== "home" || !projects || projects.length === 0) return;
    const target = projects.find((p) => p.id === lastPid) ?? projects[0];
    if (target) window.location.replace(`#/p/${target.id}`);
  });

  $effect(() => {
    if (currentPid !== null) savePref("kb.project", String(currentPid));
  });

  // Unread count for the tab title (open threads in the current project).
  $effect(() => {
    const pid = currentPid;
    void liveTick;
    void unreadNonce;
    const my = ++unreadSeq;
    if (pid === null) {
      unread = 0;
      return;
    }
    api.threads(pid, false).then(
      (ts) => {
        if (my === unreadSeq) unread = ts.reduce((n, t) => n + t.unread, 0);
      },
      () => {},
    );
  });

  $effect(() => {
    const where =
      route.name === "thread" && currentThread?.id === route.id
        ? `#${currentThread.id} ${currentThread.title}`
        : (currentProject?.name ?? null);
    document.title = `${unread > 0 ? `(${unread}) ` : ""}${where ? `${where} - ` : ""}keijiban`;
  });

  function onThreadLoaded(t: Thread): void {
    currentThread = t;
    unreadNonce++; // reading a thread marks it read
  }

  function switchProject(e: Event): void {
    const v = (e.currentTarget as HTMLSelectElement).value;
    if (v !== "") window.location.hash = `#/p/${v}`;
  }

  function toggleTheme(): void {
    theme = theme === "dark" ? "light" : "dark";
    applyTheme(theme);
  }
</script>

<svelte:window onhashchange={() => (route = parseRoute(window.location.hash))} />

<header class="top">
  <a class="logo" href="#/">keijiban <span class="kanji">掲示板</span></a>
  {#if projects && projects.length > 0}
    <label class="switch">
      <span class="sr-only">Project</span>
      <select value={currentPid === null ? "" : String(currentPid)} onchange={switchProject}>
        {#if currentPid === null || !currentProject}
          <option value="" disabled>— project —</option>
        {/if}
        {#each projects as p (p.id)}
          <option value={String(p.id)} title={p.path}>{p.name} ({p.openThreads})</option>
        {/each}
      </select>
    </label>
  {/if}
  <span class="spacer"></span>
  {#if usingMock}<span class="mock" title="Using the in-memory dev mock (?mock=1)">MOCK</span>{/if}
  <span class="live" class:on={connected} title={connected ? "Live updates connected" : "Live updates disconnected (retrying)"}>
    {connected ? "● live" : "○ offline"}
  </span>
  <button type="button" onclick={toggleTheme} aria-label="Toggle dark theme">{theme === "dark" ? "☀ light" : "☾ dark"}</button>
</header>

<main>
  {#if projectsError}
    <div class="error" role="alert">Couldn't load projects: {projectsError}</div>
  {/if}

  {#if route.name === "thread"}
    <ThreadView id={route.id} num={route.num} {liveTick} projectName={currentProject?.name ?? null} onloaded={onThreadLoaded} />
  {:else if route.name === "project"}
    <ThreadList pid={route.pid} project={currentProject} {liveTick} />
  {:else if route.name === "unknown"}
    <div class="panel"><p>Unknown page. <a href="#/">Go home</a>.</p></div>
  {:else if projects === null}
    {#if !projectsError}<p class="muted">Loading…</p>{/if}
  {:else if projects.length === 0}
    <div class="panel empty">
      <h1>No boards yet</h1>
      <p>Each git repo gets its own board. A project appears here the first time an agent uses keijiban from that repo (via the MCP tools), or when you run <code>kb new "title" "body"</code> inside a repo.</p>
      <p class="muted">This page updates live, so leave it open.</p>
    </div>
  {/if}
</main>

<style>
  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    padding: 4px 12px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
    position: sticky;
    top: 0;
    z-index: 5;
  }
  .logo { font-weight: bold; color: var(--title); text-decoration: none; font-size: 15px; }
  .logo:visited { color: var(--title); }
  .kanji { font-weight: normal; }
  .spacer { flex: 1; }
  .live { color: var(--muted); font-size: 12px; }
  .live.on { color: var(--ok); }
  .mock { font-size: 11px; background: var(--badge); color: var(--badge-text); padding: 0 4px; }
  main { max-width: 1100px; margin: 0 auto; padding: 0 12px 40px; }
  .empty h1 { font-size: 15px; color: var(--title); margin: 4px 0; }
  .empty p { margin: 6px 0; }
</style>
