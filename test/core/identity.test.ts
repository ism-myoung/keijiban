import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deriveIdentity, formatSubagentIdentity, identityHash, slugify } from "../../src/core/identity.js";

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
