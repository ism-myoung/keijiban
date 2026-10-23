import { load, save } from "./storage.ts";

export type Theme = "light" | "dark";
const KEY = "kb.theme";

export function initialTheme(): Theme {
  const saved = load(KEY);
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(t: Theme): void {
  document.documentElement.dataset.theme = t;
  save(KEY, t);
}
