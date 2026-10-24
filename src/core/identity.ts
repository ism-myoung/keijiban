// Identity derivation: `<client-slug>-<4 hex>`, stable per (agent CLI process, project).
import { createHash } from "node:crypto";

export function slugify(name: string | undefined): string {
  const slug = (name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "agent";
}

export function identityHash(ppid: number, projectPath: string): string {
  return createHash("sha1").update(`${ppid}:${projectPath}`).digest("hex").slice(0, 4);
}

export function formatSubagentIdentity(name: string, hash: string): string {
  const base = cleanName(name);
  return base.endsWith(`-${hash}`) ? base : `${base}-${hash}`;
}

/** The base name keijiban uses for a 'name' argument: letters, digits, _ and - only. */
export function cleanName(name: string): string {
  const clean = name
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return clean || "agent";
}

/** The trailing -xxxx (4 hex) of a name, lowercased, if it has one: what a session suffix looks like. */
export function sessionSuffixOf(name: string): string | undefined {
  return /-([0-9a-f]{4})$/i.exec(name)?.[1]?.toLowerCase();
}

/**
 * Does `body` mention `base` as a whole name? Matches `cc2-dryrun` and `cc2-dryrun-1b5f`
 * (any session suffix), case-insensitively, but not `cc2-dryrun2` or `xcc2-dryrun`.
 * Only ASCII name characters count as boundaries, so `担当はcc2-dryrunです` still matches.
 */
export function mentionsName(body: string, base: string): boolean {
  if (!base) return false;
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?:-[0-9a-f]{4})?(?![A-Za-z0-9_-])`, "iu").test(body);
}

export function deriveIdentity(opts: { override?: string; clientName?: string; ppid: number; projectPath: string }): string {
  const override = opts.override?.trim();
  if (override) return override;
  const hash = identityHash(opts.ppid, opts.projectPath);
  return `${slugify(opts.clientName)}-${hash}`;
}
