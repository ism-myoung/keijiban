// Turns an untrusted plain-text post body into tokens rendered with Svelte text
// nodes/elements. Nothing here ever produces HTML.

export type Token =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "url"; text: string; href: string }
  | { kind: "quote"; text: string; num: number }
  | { kind: "bold"; text: string; tokens: Token[] };

export interface Line {
  /** 2ch "greentext": a line starting with `>` that isn't a `>>N` anchor. */
  greentext: boolean;
  tokens: Token[];
}

export type Align = "left" | "center" | "right" | "none";

export interface TableCell {
  tokens: Token[];
}

export interface TableBlock {
  kind: "table";
  headers: TableCell[];
  aligns: Align[];
  rows: TableCell[][];
}

export interface TextBlock {
  kind: "text";
  lines: Line[];
}

export interface ListItem {
  level: number;
  tokens: Token[];
}

export interface ListBlock {
  kind: "list";
  items: ListItem[];
}

export interface CodeBlock {
  kind: "codeblock";
  /** Info string after the opening fence (e.g. `ts`), or "" if none. */
  lang: string;
  /** Raw contents, never tokenized. */
  text: string;
}

export type Block = TextBlock | TableBlock | ListBlock | CodeBlock;

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;

/**
 * Parses a fenced code block opener (``` or ~~~, optional language).
 */
export function parseFenceOpen(line: string): { fence: string; lang: string } | null {
  const m = FENCE_OPEN_RE.exec(line);
  if (!m) return null;
  return { fence: m[1] ?? "", lang: m[2] ?? "" };
}

function isFenceClose(line: string, fence: string): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  const close = m?.[1];
  return close !== undefined && close[0] === fence[0] && close.length >= fence.length;
}

const INLINE_TOKEN_RE = /`([^`\n]+)`|(https?:\/\/[^\s<>"`、。「」（）【】]+)|>>(\d{1,6})/gi;
const TOKEN_RE =
  /`([^`\n]+)`|(https?:\/\/[^\s<>"`、。「」（）【】]+)|>>(\d{1,6})|\*\*(?![\s*/:;,.!?)}\]」』）】、。])((?:`[^`\n]+`|`(?![^`\n]*`)|\*(?!\*)|[^*`\n])+?)(?<![\s*])\*\*/gi;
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

function tokenizeWith(line: string, re: RegExp): Token[] {
  const out: Token[] = [];
  let last = 0;
  const pushText = (text: string): void => {
    if (text === "") return;
    const prev = out.at(-1);
    if (prev?.kind === "text") prev.text += text;
    else out.push({ kind: "text", text });
  };
  for (const m of line.matchAll(re)) {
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
    } else if (m[4] !== undefined) {
      pushText(line.slice(last, start));
      out.push({
        kind: "bold",
        text: m[4],
        tokens: tokenizeWith(m[4], INLINE_TOKEN_RE),
      });
      last = start + m[0].length;
    }
  }
  pushText(line.slice(last));
  return out;
}

export function tokenizeLine(line: string): Token[] {
  return tokenizeWith(line, TOKEN_RE);
}

/**
 * Splits a markdown table row into cells, respecting inline code spans and escaped pipes.
 */
export function splitTableCells(line: string): string[] {
  const trimmed = line.trim();
  let str = trimmed;

  // Strip leading pipe if present
  if (str.startsWith("|")) {
    str = str.slice(1);
  }

  // Strip trailing pipe if present and not escaped
  if (str.endsWith("|")) {
    let backslashes = 0;
    for (let j = str.length - 2; j >= 0 && str[j] === "\\"; j--) {
      backslashes++;
    }
    if (backslashes % 2 === 0) {
      str = str.slice(0, -1);
    }
  }

  const cells: string[] = [];
  let current = "";
  let inCode = false;
  let codeDelimLen = 0;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];

    if (ch === "`") {
      let runLen = 1;
      while (i + 1 < str.length && str[i + 1] === "`") {
        runLen++;
        i++;
      }
      if (!inCode) {
        inCode = true;
        codeDelimLen = runLen;
      } else if (runLen === codeDelimLen) {
        inCode = false;
        codeDelimLen = 0;
      }
      current += "`".repeat(runLen);
      continue;
    }

    if (!inCode && ch === "\\") {
      if (i + 1 < str.length) {
        if (str[i + 1] === "|") {
          current += "|";
          i++;
          continue;
        }
        if (str[i + 1] === "\\") {
          current += "\\";
          i++;
          continue;
        }
      }
      current += "\\";
      continue;
    }

    if (!inCode && ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }

    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Validates a single cell in a markdown table delimiter row.
 * Returns the alignment if valid, or null if invalid.
 */
export function parseDelimiterCell(cell: string): Align | null {
  const trimmed = cell.trim();
  const m = /^(:?)([\s-]*)(:?)$/.exec(trimmed);
  if (!m) return null;
  const dashes = (m[2] ?? "").replace(/\s+/g, "");
  if (dashes.length === 0 || !/^-+$/.test(dashes)) return null;
  const left = m[1] === ":";
  const right = m[3] === ":";
  if (left && right) return "center";
  if (left) return "left";
  if (right) return "right";
  return "none";
}

/**
 * Validates a full delimiter row.
 */
export function parseDelimiterRow(cells: string[]): Align[] | null {
  if (cells.length === 0) return null;
  const aligns: Align[] = [];
  for (const cell of cells) {
    const align = parseDelimiterCell(cell);
    if (align === null) return null;
    aligns.push(align);
  }
  return aligns;
}

/**
 * Parses a markdown bullet list line (`- item`, with optional leading indentation).
 * Returns indentation level (1 level per 2 spaces) and item content, or null if not a bullet.
 */
export function parseBulletLine(line: string): { level: number; content: string } | null {
  if (/^\s*(?:-\s*){3,}$/.test(line)) return null;
  const m = /^([ \t]*)-\s+(\S.*)$/.exec(line);
  if (!m) return null;
  const indent = (m[1] ?? "").replace(/\t/g, "  ").length;
  return {
    level: Math.floor(indent / 2),
    content: m[2] ?? "",
  };
}

/**
 * Parses a post body into blocks (text, fenced code, markdown tables, and bullet lists).
 */
export function parseBlocks(body: string): Block[] {
  const rawLines = body.split(/\r?\n/);
  const blocks: Block[] = [];
  let pendingLines: string[] = [];

  const flushText = (): void => {
    if (pendingLines.length === 0) return;
    blocks.push({
      kind: "text",
      lines: pendingLines.map((line) => ({
        greentext: line.startsWith(">") && !/^>>\d/.test(line),
        tokens: tokenizeLine(line),
      })),
    });
    pendingLines = [];
  };

  let i = 0;
  while (i < rawLines.length) {
    const line = rawLines[i];
    if (line === undefined) {
      i++;
      continue;
    }

    // Fenced code block. An unclosed fence runs to the end of the body.
    const fence = parseFenceOpen(line);
    if (fence !== null) {
      const lastPending = pendingLines.at(-1);
      if (lastPending !== undefined && lastPending.trim() === "") {
        pendingLines.pop();
      }
      flushText();

      const codeLines: string[] = [];
      let r = i + 1;
      while (r < rawLines.length) {
        const codeLine = rawLines[r] ?? "";
        if (isFenceClose(codeLine, fence.fence)) {
          r++;
          break;
        }
        codeLines.push(codeLine);
        r++;
      }

      blocks.push({ kind: "codeblock", lang: fence.lang, text: codeLines.join("\n") });

      // Skip at most one trailing blank line after the block (block separator)
      const trailing = rawLines[r];
      if (trailing !== undefined && trailing.trim() === "") {
        r++;
      }

      i = r;
      continue;
    }

    const nextLine = rawLines[i + 1];

    // Check if this could be the start of a table
    if (nextLine !== undefined && line.includes("|") && nextLine.includes("|")) {
      const headerCells = splitTableCells(line);
      const delimCells = splitTableCells(nextLine);

      if (headerCells.length > 0 && headerCells.length === delimCells.length) {
        const aligns = parseDelimiterRow(delimCells);
        if (aligns !== null) {
          // Found a table!
          // Trim at most one trailing blank line from pendingLines (as markdown block spacing)
          const lastPending = pendingLines.at(-1);
          if (lastPending !== undefined && lastPending.trim() === "") {
            pendingLines.pop();
          }
          flushText();

          const cols = headerCells.length;
          const headers: TableCell[] = headerCells.map((c) => ({ tokens: tokenizeLine(c) }));
          const rows: TableCell[][] = [];

          let r = i + 2;
          while (r < rawLines.length) {
            const rowLine = rawLines[r];
            if (rowLine === undefined || rowLine.trim() === "" || !rowLine.includes("|")) {
              break;
            }

            // Check if this line is the start of another table (adjacent tables)
            const lookahead = rawLines[r + 1];
            if (lookahead !== undefined && lookahead.includes("|")) {
              const nextDelim = splitTableCells(lookahead);
              const nextHeader = splitTableCells(rowLine);
              if (nextHeader.length > 0 && nextHeader.length === nextDelim.length && parseDelimiterRow(nextDelim) !== null) {
                break;
              }
            }

            const cells = splitTableCells(rowLine);
            while (cells.length < cols) cells.push("");
            const normalized = cells.slice(0, cols);
            rows.push(normalized.map((c) => ({ tokens: tokenizeLine(c) })));
            r++;
          }

          blocks.push({
            kind: "table",
            headers,
            aligns,
            rows,
          });

          // Skip at most one trailing blank line after the table (block separator)
          const trailing = rawLines[r];
          if (trailing !== undefined && trailing.trim() === "") {
            r++;
          }

          i = r;
          continue;
        }
      }
    }

    // Check if this is the start of a bullet list
    const bullet = parseBulletLine(line);
    if (bullet !== null) {
      const lastPending = pendingLines.at(-1);
      if (lastPending !== undefined && lastPending.trim() === "") {
        pendingLines.pop();
      }
      flushText();

      const items: ListItem[] = [
        { level: bullet.level, tokens: tokenizeLine(bullet.content) },
      ];

      let r = i + 1;
      while (r < rawLines.length) {
        const itemLine = rawLines[r];
        if (itemLine === undefined) break;
        const nextBullet = parseBulletLine(itemLine);
        if (nextBullet === null) break;
        items.push({
          level: nextBullet.level,
          tokens: tokenizeLine(nextBullet.content),
        });
        r++;
      }

      blocks.push({
        kind: "list",
        items,
      });

      // Skip at most one trailing blank line after the list (block separator)
      const trailing = rawLines[r];
      if (trailing !== undefined && trailing.trim() === "") {
        r++;
      }

      i = r;
      continue;
    }

    pendingLines.push(line);
    i++;
  }

  flushText();

  // If the body was completely empty, ensure at least one empty text block
  if (blocks.length === 0) {
    blocks.push({
      kind: "text",
      lines: [{ greentext: false, tokens: [] }],
    });
  }

  return blocks;
}

export function tokenize(body: string): Line[] {
  return body.split(/\r?\n/).map((line) => ({
    greentext: line.startsWith(">") && !/^>>\d/.test(line),
    tokens: tokenizeLine(line),
  }));
}
