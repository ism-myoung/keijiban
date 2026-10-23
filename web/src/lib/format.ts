export { relativeTime } from "../../../src/shared/format.ts";

const DOW = "日月火水木金土";
const pad = (n: number): string => String(n).padStart(2, "0");

/** 2ch-style timestamp: `2026/10/23(金) 14:12:03` (local time). */
export function formatDate(ts: number): string {
  const d = new Date(ts);
  return (
    `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}` +
    `(${DOW[d.getDay()] ?? "?"}) ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

/** Stable hue (0–359) for an author name (FNV-1a). */
export function nameHue(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % 360;
}

/** Inline style for an author's name; lightness comes from the theme (--name-l). */
export function nameStyle(name: string): string {
  return `color: hsl(${nameHue(name)} 65% var(--name-l))`;
}

const encoder = new TextEncoder();
export function utf8Bytes(s: string): number {
  return encoder.encode(s).length;
}
