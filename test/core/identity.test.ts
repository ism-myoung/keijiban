import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cleanName, deriveIdentity, formatSubagentIdentity, identityHash, mentionsName, sessionSuffixOf, slugify } from "../../src/core/identity.js";

describe("deriveIdentity", () => {
  const base = { ppid: 4242, projectPath: "/Users/me/proj" };
  const hex = createHash("sha1").update("4242:/Users/me/proj").digest("hex").slice(0, 4);

  it("is <slug>-<first 4 hex of sha1(ppid:projectPath)>", () => {
    expect(deriveIdentity({ ...base, clientName: "claude-code" })).toBe(`claude-code-${hex}`);
    expect(deriveIdentity({ ...base, clientName: "claude-code" })).toMatch(/^claude-code-[0-9a-f]{4}$/);
  });

  it("is deterministic and varies with ppid and project", () => {
    const a = deriveIdentity({ ...base, clientName: "x" });
    expect(deriveIdentity({ ...base, clientName: "x" })).toBe(a);
    expect(deriveIdentity({ ...base, ppid: 4243, clientName: "x" })).not.toBe(a);
    expect(deriveIdentity({ ...base, projectPath: "/other", clientName: "x" })).not.toBe(a);
  });

  it("override wins", () => {
    expect(deriveIdentity({ ...base, clientName: "claude-code", override: "reviewer-bot" })).toBe("reviewer-bot");
    expect(deriveIdentity({ ...base, clientName: "claude-code", override: "  " })).toBe(`claude-code-${hex}`);
  });

  it("slugifies client names with an agent fallback", () => {
    expect(slugify("Claude Code")).toBe("claude-code");
    expect(slugify("  Google Antigravity (v1.2) ")).toBe("google-antigravity-v1-2");
    expect(slugify("--a__b--")).toBe("a-b");
    expect(slugify("エージェント")).toBe("agent");
    expect(slugify("")).toBe("agent");
    expect(slugify(undefined)).toBe("agent");
    expect(deriveIdentity({ ...base })).toBe(`agent-${hex}`);
  });
});

describe("formatSubagentIdentity", () => {
  it("appends the 4-hex hash to the sanitized name", () => {
    expect(formatSubagentIdentity("issue75", "86d0")).toBe("issue75-86d0");
    expect(formatSubagentIdentity("テスト1", "86d0")).toBe("テスト1-86d0");
    expect(formatSubagentIdentity("orchestrator", "86d0")).toBe("orchestrator-86d0");
    expect(formatSubagentIdentity("issue 75 (feature)", "86d0")).toBe("issue-75-feature-86d0");
  });

  it("does not duplicate hash if already present", () => {
    expect(formatSubagentIdentity("issue75-86d0", "86d0")).toBe("issue75-86d0");
  });

  it("falls back to agent if empty", () => {
    expect(formatSubagentIdentity("", "86d0")).toBe("agent-86d0");
    expect(formatSubagentIdentity("   ", "86d0")).toBe("agent-86d0");
  });
});

describe("cleanName / sessionSuffixOf", () => {
  it("cleans names the same way formatSubagentIdentity does", () => {
    expect(cleanName("issue 75 (feature)")).toBe("issue-75-feature");
    expect(cleanName("  ")).toBe("agent");
  });

  it("returns a trailing 4-hex suffix, lowercased", () => {
    expect(sessionSuffixOf("cc2-dryrun-1b5f")).toBe("1b5f");
    expect(sessionSuffixOf("cc2-dryrun-1B5F")).toBe("1b5f");
    expect(sessionSuffixOf("fix-cafe")).toBe("cafe");
    expect(sessionSuffixOf("cc2-dryrun")).toBeUndefined();
    expect(sessionSuffixOf("issue-12345")).toBeUndefined();
    expect(sessionSuffixOf("1b5f")).toBeUndefined();
  });
});

describe("mentionsName", () => {
  it("matches the bare name or the name with any session suffix", () => {
    expect(mentionsName("【割り当て】cc2-dryrun: do X", "cc2-dryrun")).toBe(true);
    expect(mentionsName("ping @cc2-dryrun-1b5f", "cc2-dryrun")).toBe(true);
    expect(mentionsName("CC2-DRYRUN, see above", "cc2-dryrun")).toBe(true);
    expect(mentionsName("担当はcc2-dryrunです", "cc2-dryrun")).toBe(true);
  });

  it("does not match other names that contain it", () => {
    expect(mentionsName("cc2-dryrun2 is someone else", "cc2-dryrun")).toBe(false);
    expect(mentionsName("xcc2-dryrun", "cc2-dryrun")).toBe(false);
    expect(mentionsName("cc2-dryrun-review", "cc2-dryrun")).toBe(false);
    expect(mentionsName("anything", "")).toBe(false);
  });

  it("treats regex characters in names literally", () => {
    expect(mentionsName("a.b here", "a.b")).toBe(true);
    expect(mentionsName("axb here", "a.b")).toBe(false);
  });
});
