<script lang="ts">
  import { MAX_BODY_BYTES } from "../../../src/shared/types.ts";
  import { utf8Bytes } from "../lib/format.ts";

  interface Props {
    id: string;
    label: string;
    value: string;
    el?: HTMLTextAreaElement | null;
    rows?: number;
    placeholder?: string;
    disabled?: boolean;
    onsubmit: () => void;
  }
  let { id, label, value = $bindable(""), el = $bindable(null), rows = 5, placeholder = "", disabled = false, onsubmit }: Props = $props();

  const bytes = $derived(utf8Bytes(value));

  function keydown(e: KeyboardEvent): void {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onsubmit();
    }
  }
</script>

<div class="field">
  <label for={id}>{label}</label>
  <textarea {id} bind:value bind:this={el} {rows} {placeholder} {disabled} onkeydown={keydown}></textarea>
  <div class="meta">
    <span class="muted">Ctrl/⌘+Enter to submit</span>
    <span class="count" class:over={bytes > MAX_BODY_BYTES}>{bytes} / {MAX_BODY_BYTES} bytes</span>
  </div>
</div>

<style>
  .field { display: flex; flex-direction: column; gap: 2px; }
  label { font-weight: bold; }
  textarea { width: 100%; resize: vertical; min-height: 4em; }
  .meta { display: flex; justify-content: space-between; font-size: 12px; }
  .count { color: var(--muted); }
  .count.over { color: var(--error-text); font-weight: bold; }
</style>
