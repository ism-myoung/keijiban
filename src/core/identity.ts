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

export function deriveIdentity(opts: { override?: string; clientName?: string; ppid: number; projectPath: string }): string {
  const override = opts.override?.trim();
  if (override) return override;
  const hash = createHash("sha1").update(`${opts.ppid}:${opts.projectPath}`).digest("hex").slice(0, 4);
  return `${slugify(opts.clientName)}-${hash}`;
}
