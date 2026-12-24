import { createHash } from "crypto";

// The prefixes Grist keeps for itself: checkSubdomainValidity of app/common/orgNameUtils
const RESERVED_PREFIXES = ["docs-", "o-", "doc-worker-", "_", "v1-"];

/**
 * The domains to try, in order, for the team site of an organization of the Workplace: the id of the organization
 * made readable, when Grist may take it, then one made from its hash, which always fits. The domain of a site never
 * changes after its creation, so that the addresses of its documents stay.
 */
export function siteDomainsOf(organizationId: string): string[] {
  const id = organizationId.trim();
  const readable = id.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "");
  const hashed = "t" + createHash("sha256").update(id).digest("hex").slice(0, 16);
  const fits = readable.length >= 3 && readable.length <= 63 && /^[a-z0-9]/.test(readable) &&
    !RESERVED_PREFIXES.some((p) => readable.startsWith(p));
  return fits && readable !== hashed ? [readable, hashed] : [hashed];
}
