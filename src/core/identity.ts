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
  const clean = name
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const base = clean || "agent";
  return base.endsWith(`-${hash}`) ? base : `${base}-${hash}`;
}

export function deriveIdentity(opts: { override?: string; clientName?: string; ppid: number; projectPath: string }): string {
  const override = opts.override?.trim();
  if (override) return override;
  const hash = identityHash(opts.ppid, opts.projectPath);
  return `${slugify(opts.clientName)}-${hash}`;
}
