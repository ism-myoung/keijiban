import { describe, expect, it } from "vitest";
import {
  parseBlocks,
  parseBulletLine,
  parseDelimiterCell,
  parseDelimiterRow,
  splitTableCells,
  tokenize,
  tokenizeLine,
  type CodeBlock,
  type ListBlock,
  type TableBlock,
  type TextBlock,
} from "../../web/src/lib/body.js";

describe("splitTableCells", () => {
  it("splits simple cells with outer pipes", () => {
    expect(splitTableCells("| Issue | Agent | Worktree | State |")).toEqual([
      "Issue",
      "Agent",
      "Worktree",
      "State",
    ]);
  });

  it("splits cells without outer pipes", () => {
    expect(splitTableCells("Issue | Agent | Worktree | State")).toEqual([
      "Issue",
      "Agent",
      "Worktree",
      "State",
    ]);
  });

  it("handles empty cells", () => {
    expect(splitTableCells("| a | | c |")).toEqual(["a", "", "c"]);
  });

  it("handles escaped pipes inside cells", () => {
    expect(splitTableCells("| a \\| b | c |")).toEqual(["a | b", "c"]);
  });

  it("preserves pipes inside inline code spans", () => {
    expect(
      splitTableCells(
        "| task | `where('revokedAt','==',null)` query | `cat file | grep x` |",
      ),
    ).toEqual([
      "task",
      "`where('revokedAt','==',null)` query",
      "`cat file | grep x`",
    ]);
  });
});

describe("parseDelimiterCell", () => {
  it("identifies alignments", () => {
    expect(parseDelimiterCell("---")).toBe("none");
    expect(parseDelimiterCell(":---")).toBe("left");
    expect(parseDelimiterCell(":---:")).toBe("center");
    expect(parseDelimiterCell("---:")).toBe("right");
    expect(parseDelimiterCell(":-:")).toBe("center");
    expect(parseDelimiterCell("- - -")).toBe("none");
  });

  it("rejects invalid cells", () => {
    expect(parseDelimiterCell("abc")).toBeNull();
    expect(parseDelimiterCell(":::")).toBeNull();
    expect(parseDelimiterCell("")).toBeNull();
    expect(parseDelimiterCell(":--a:")).toBeNull();
  });
});

describe("parseDelimiterRow", () => {
  it("parses valid row", () => {
    expect(parseDelimiterRow(["---", ":---", ":---:", "---:"])).toEqual([
      "none",
      "left",
      "center",
      "right",
    ]);
  });

  it("returns null if any cell is invalid", () => {
    expect(parseDelimiterRow(["---", "invalid"])).toBeNull();
  });
});

describe("parseBlocks", () => {
  it("parses pure text as a single TextBlock", () => {
    const body = "Line 1\n> greentext\nLine 3 >>2";
    const blocks = parseBlocks(body);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("text");
    const textBlock = blocks[0] as TextBlock;
    expect(textBlock.lines).toHaveLength(3);
    expect(textBlock.lines[1]?.greentext).toBe(true);
    expect(textBlock.lines[2]?.tokens[1]).toEqual({
      kind: "quote",
      text: ">>2",
      num: 2,
    });
  });

  it("parses a post with a markdown table and surrounding text", () => {
    const post = `Round 3 (milestone 1), started 2026-10-26. Round thread opened mid-round after the protocol change.

| Issue | Agent | Worktree | State |
|---|---|---|---|
| #101 project detail modal header | m1-101-task | ../app-wt/issue101 | Done, staged. Harvested to .issue/milestone1/101/ |
| #102 + #103 login history (one PR) | m1-102-task | ../app-wt/issue102 | Follow-up running: session cards get their own \`where('revokedAt','==',null)\` query; table keeps latest 20 |

Overlaps: none between the two tasks. Earlier thread #38 (#102 useLogin sign-out before re-login; independent of #104) is resolved and recorded in the status table.`;

    const blocks = parseBlocks(post);
    expect(blocks).toHaveLength(3);

    expect(blocks[0]?.kind).toBe("text");
    const intro = blocks[0] as TextBlock;
    expect(intro.lines).toHaveLength(1);
    expect(intro.lines[0]?.tokens[0]?.text).toContain("Round 3 (milestone 1)");

    expect(blocks[1]?.kind).toBe("table");
    const table = blocks[1] as TableBlock;
    expect(table.headers).toHaveLength(4);
    expect(table.headers.map((h) => h.tokens[0]?.text)).toEqual([
      "Issue",
      "Agent",
      "Worktree",
      "State",
    ]);
    expect(table.aligns).toEqual(["none", "none", "none", "none"]);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]?.[0]?.tokens[0]?.text).toBe(
      "#101 project detail modal header",
    );
    expect(table.rows[0]?.[1]?.tokens[0]?.text).toBe("m1-101-task");
    // Verify inline code token in row 1, col 3
    const cellTokens = table.rows[1]?.[3]?.tokens;
    expect(cellTokens).toBeDefined();
    expect(cellTokens?.some((t) => t.kind === "code" && t.text === "where('revokedAt','==',null)")).toBe(true);

    expect(blocks[2]?.kind).toBe("text");
    const outro = blocks[2] as TextBlock;
    expect(outro.lines).toHaveLength(1);
    expect(outro.lines[0]?.tokens[0]?.text).toContain("Overlaps: none");
  });

  it("parses a harvest summary table", () => {
    const post = `Harvest record (orchestrator), round 3 closed on the agent side.

| Issue | Saved | Status |
|---|---|---|
| #101 | .issue/milestone1/101/report.md, pr-body.md, screenshots/ | Done, staged. Fix only in DetailModal.vue; seed sample-long-header; max widths chosen by agent |
| #102 + #103 | .issue/milestone1/102/report.md, pr-body.md, screenshots/ | Done, staged. Table latest 20; cards own \`revokedAt == null\` query; re-login signs out previous session |

Status table in orchestrator.md updated.`;

    const blocks = parseBlocks(post);
    expect(blocks).toHaveLength(3);
    const table = blocks[1] as TableBlock;
    expect(table.headers).toHaveLength(3);
    expect(table.rows).toHaveLength(2);
  });

  it("handles tables with alignments", () => {
    const post = `| Left | Center | Right |
| :--- | :---: | ---: |
| L | C | R |`;

    const blocks = parseBlocks(post);
    expect(blocks).toHaveLength(1);
    const table = blocks[0] as TableBlock;
    expect(table.aligns).toEqual(["left", "center", "right"]);
    expect(table.rows[0]?.[0]?.tokens[0]?.text).toBe("L");
    expect(table.rows[0]?.[1]?.tokens[0]?.text).toBe("C");
    expect(table.rows[0]?.[2]?.tokens[0]?.text).toBe("R");
  });

  it("handles links and quotes inside table cells", () => {
    const post = `| Ref | Link |
| --- | --- |
| >>42 | https://example.com |`;

    const blocks = parseBlocks(post);
    const table = blocks[0] as TableBlock;
    expect(table.rows[0]?.[0]?.tokens[0]).toEqual({
      kind: "quote",
      text: ">>42",
      num: 42,
    });
    expect(table.rows[0]?.[1]?.tokens[0]).toEqual({
      kind: "url",
      text: "https://example.com",
      href: "https://example.com/",
    });
  });

  it("does not treat normal pipe lines without delimiters as tables", () => {
    const body = "echo foo | grep bar\nls -l | wc -l";
    const blocks = parseBlocks(body);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("text");
  });

  it("handles empty body", () => {
    const blocks = parseBlocks("");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("text");
  });

  it("maintains backwards compatibility with tokenize", () => {
    const body = "foo\nbar";
    const lines = tokenize(body);
    expect(lines).toHaveLength(2);
    expect(lines[0]?.tokens[0]?.text).toBe("foo");
    expect(lines[1]?.tokens[0]?.text).toBe("bar");
  });

  it("parses a post with bold markdown and bullet list", () => {
    const post = `**TC-CSV-007: customer CSV, unexpected header**
**Setup:** Staging env, log in as admin. Make a CSV from the latest template with one made-up extra column.
- **S01** Open 「顧客データインポート」 → the import screen shows.
- **S02** Pick the CSV, press 「インポート」 → error containing 「規定外のヘッダーがあります:」.
- **S03** Close the result, reopen the customer list → no customer was added.
- **S04** Open the import screen again → you can retry, and the old file isn't auto-submitted.
- **Fail if:** the import succeeds, or customers appear.`;

    const blocks = parseBlocks(post);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.kind).toBe("text");
    const textBlock = blocks[0] as TextBlock;
    expect(textBlock.lines).toHaveLength(2);

    expect(textBlock.lines[0]?.tokens).toEqual([
      {
        kind: "bold",
        text: "TC-CSV-007: customer CSV, unexpected header",
        tokens: [
          {
            kind: "text",
            text: "TC-CSV-007: customer CSV, unexpected header",
          },
        ],
      },
    ]);

    expect(textBlock.lines[1]?.tokens[0]).toEqual({
      kind: "bold",
      text: "Setup:",
      tokens: [{ kind: "text", text: "Setup:" }],
    });
    expect(textBlock.lines[1]?.tokens[1]?.text).toContain(" Staging env");

    expect(blocks[1]?.kind).toBe("list");
    const listBlock = blocks[1] as ListBlock;
    expect(listBlock.items).toHaveLength(5);

    expect(listBlock.items[0]).toEqual({
      level: 0,
      tokens: [
        {
          kind: "bold",
          text: "S01",
          tokens: [{ kind: "text", text: "S01" }],
        },
        {
          kind: "text",
          text: " Open 「顧客データインポート」 → the import screen shows.",
        },
      ],
    });

    expect(listBlock.items[4]).toEqual({
      level: 0,
      tokens: [
        {
          kind: "bold",
          text: "Fail if:",
          tokens: [{ kind: "text", text: "Fail if:" }],
        },
        {
          kind: "text",
          text: " the import succeeds, or customers appear.",
        },
      ],
    });
  });

  it("parses nested bullet lists and rejects non-bullet dashes", () => {
    expect(parseBulletLine("---")).toBeNull();
    expect(parseBulletLine("- - -")).toBeNull();
    expect(parseBulletLine("-")).toBeNull();
    expect(parseBulletLine("--flag")).toBeNull();

    const post = `## Status & Overview
- **Documentation**:
  - Phase 1 Archive: \`.issue/milestone1/orchestrator.md\`
  - Phase 2 Orchestrator: \`.issue/milestone1-phase2/orchestrator.md\`
    - Deep item`;

    const blocks = parseBlocks(post);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.kind).toBe("text");
    expect(blocks[1]?.kind).toBe("list");
    const list = blocks[1] as ListBlock;
    expect(list.items.map((item) => item.level)).toEqual([0, 1, 1, 2]);
    expect(list.items[1]?.tokens).toEqual([
      { kind: "text", text: "Phase 1 Archive: " },
      { kind: "code", text: ".issue/milestone1/orchestrator.md" },
    ]);
  });

  it("supports inline code, quotes, and URLs inside bold spans", () => {
    const tokens = tokenizeLine(
      "- **Round Threads (`[m1-p2 round <n>] Coordination & Tasks`)**: see **>>42 and https://example.com**",
    );
    expect(tokens).toEqual([
      { kind: "text", text: "- " },
      {
        kind: "bold",
        text: "Round Threads (`[m1-p2 round <n>] Coordination & Tasks`)",
        tokens: [
          { kind: "text", text: "Round Threads (" },
          { kind: "code", text: "[m1-p2 round <n>] Coordination & Tasks" },
          { kind: "text", text: ")" },
        ],
      },
      { kind: "text", text: ": see " },
      {
        kind: "bold",
        text: ">>42 and https://example.com",
        tokens: [
          { kind: "quote", text: ">>42", num: 42 },
          { kind: "text", text: " and " },
          {
            kind: "url",
            text: "https://example.com",
            href: "https://example.com/",
          },
        ],
      },
    ]);
  });

  it("parses fenced code blocks verbatim", () => {
    const post = "Try this:\n\n```ts\nconst x = **not bold** >>12 https://a.b\n| a | b |\n|---|---|\n- not a list\n```\n\nDone.";
    const blocks = parseBlocks(post);
    expect(blocks.map((b) => b.kind)).toEqual(["text", "codeblock", "text"]);
    expect(blocks[1]).toEqual({
      kind: "codeblock",
      lang: "ts",
      text: "const x = **not bold** >>12 https://a.b\n| a | b |\n|---|---|\n- not a list",
    });
    expect((blocks[0] as TextBlock).lines).toHaveLength(1);
    expect((blocks[2] as TextBlock).lines).toHaveLength(1);
  });

  it("handles tilde fences, longer closers, inner shorter fences, and unclosed fences", () => {
    expect(parseBlocks("~~~\na\n~~~~")).toEqual([{ kind: "codeblock", lang: "", text: "a" }]);
    expect(parseBlocks("````md\n```\ninner\n```\n````")).toEqual([
      { kind: "codeblock", lang: "md", text: "```\ninner\n```" },
    ]);
    const unclosed = parseBlocks("```\nline 1\n\nline 3");
    expect(unclosed).toEqual([{ kind: "codeblock", lang: "", text: "line 1\n\nline 3" }]);
    expect((parseBlocks("```\n```")[0] as CodeBlock).text).toBe("");
  });

  it("does not treat inline triple backticks as a fence", () => {
    const blocks = parseBlocks("use ```foo``` here\n```js `x`");
    expect(blocks.map((b) => b.kind)).toEqual(["text"]);
  });

  it("does not treat globs, code spans with **, or unclosed ** as bold", () => {
    expect(
      tokenizeLine(
        "sandbox error: /Users/me/projects/app/**: globs not supported.",
      ),
    ).toEqual([
      {
        kind: "text",
        text: "sandbox error: /Users/me/projects/app/**: globs not supported.",
      },
    ]);

    expect(
      tokenizeLine("「…/app/**」と**太字**"),
    ).toEqual([
      { kind: "text", text: "「…/app/**」と" },
      {
        kind: "bold",
        text: "太字",
        tokens: [{ kind: "text", text: "太字" }],
      },
    ]);

    expect(tokenizeLine("`foo ** bar` and **baz**")).toEqual([
      { kind: "code", text: "foo ** bar" },
      { kind: "text", text: " and " },
      {
        kind: "bold",
        text: "baz",
        tokens: [{ kind: "text", text: "baz" }],
      },
    ]);

    expect(tokenizeLine("**unclosed and **actual bold**")).toEqual([
      { kind: "text", text: "**unclosed and " },
      {
        kind: "bold",
        text: "actual bold",
        tokens: [{ kind: "text", text: "actual bold" }],
      },
    ]);
  });
});
