// Turns an untrusted plain-text post body into tokens rendered with Svelte text
// nodes/elements. Nothing here ever produces HTML.

export type Token =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "url"; text: string; href: string }
  | { kind: "quote"; text: string; num: number };

export interface Line {
  /** 2ch "greentext": a line starting with `>` that isn't a `>>N` anchor. */
  greentext: boolean;
  tokens: Token[];
}

const TOKEN_RE = /`([^`\n]+)`|(https?:\/\/[^\s<>"`、。「」（）【】]+)|>>(\d{1,6})/gi;
const TRAILING_PUNCT = new Set([".", ",", ";", ":", "!", "?", "'", '"']);
const CLOSERS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function count(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

/** Drop trailing punctuation that's almost certainly not part of the URL. */
export function trimUrl(url: string): string {
  let u = url;
  for (;;) {
    const last = u.at(-1);
    if (last === undefined) return u;
    const opener = CLOSERS[last];
    if (TRAILING_PUNCT.has(last) || (opener !== undefined && count(u, opener) < count(u, last))) {
      u = u.slice(0, -1);
    } else {
      return u;
    }
  }
}

/** Only http(s) URLs become links. */
export function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

export function tokenizeLine(line: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  const pushText = (text: string): void => {
    if (text === "") return;
    const prev = out.at(-1);
    if (prev?.kind === "text") prev.text += text;
    else out.push({ kind: "text", text });
  };
  for (const m of line.matchAll(TOKEN_RE)) {
    const start = m.index;
    if (m[1] !== undefined) {
      pushText(line.slice(last, start));
      out.push({ kind: "code", text: m[1] });
      last = start + m[0].length;
    } else if (m[2] !== undefined) {
      const text = trimUrl(m[2]);
      const href = safeHref(text);
      if (href === null) continue;
      pushText(line.slice(last, start));
      out.push({ kind: "url", text, href });
      last = start + text.length;
    } else if (m[3] !== undefined) {
      pushText(line.slice(last, start));
      out.push({ kind: "quote", text: m[0], num: Number(m[3]) });
      last = start + m[0].length;
    }
  }
  pushText(line.slice(last));
  return out;
}

export function tokenize(body: string): Line[] {
  return body.split(/\r?\n/).map((line) => ({
    greentext: line.startsWith(">") && !/^>>\d/.test(line),
    tokens: tokenizeLine(line),
  }));
}
