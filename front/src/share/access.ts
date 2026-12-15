/**
 * The accesses of a document, through the API of Grist with the session of the
 * person (same origin as the share page). Grist is the only source of rights:
 * this page shows them and asks Grist for the changes.
 */

export type Role = "owners" | "editors" | "viewers";
export const ROLES: Role[] = ["viewers", "editors", "owners"];

/** The pseudo-person of Grist that stands for "anyone with the link" */
export const EVERYONE = "everyone@getgrist.com";
const HIDDEN = new Set([EVERYONE, "anon@getgrist.com"]);

export interface Person {
  email: string;
  name: string;
  /** The role given on the document itself, null when it is only inherited */
  role: Role | null;
  /** The role received from the site or the workspace */
  inherited: Role | null;
}

/** A shared drive or a group that holds the document: its members are changed there, not here */
export interface Source {
  id: string;
  kind: string;
  name: string;
  /** The role the grant gives: that of a group, the strongest for a drive */
  role: Role;
  /** How many people it holds: a group gives its number, not its members */
  memberCount: number;
  members: { email: string, name: string, role: Role }[];
}

export interface Accesses {
  people: Person[];
  /** The role anyone with the link has, null when the link is closed */
  link: Role | null;
  sources: Source[];
}

const asRole = (r: unknown): Role | null => (r === "owners" || r === "editors" || r === "viewers" ? r : null);

export function toAccesses(body: any): Accesses {
  const users: any[] = Array.isArray(body?.users) ? body.users : [];
  const everyone = users.find((u) => u.email === EVERYONE);
  const grants: any[] = Array.isArray(body?.twake_grants) ? body.twake_grants : [];
  return {
    people: users
      .filter((u) => typeof u.email === "string" && !HIDDEN.has(u.email))
      .map((u) => ({ email: u.email, name: u.name || u.email, role: asRole(u.access), inherited: asRole(u.parentAccess) }))
      .filter((p) => p.role || p.inherited),
    link: everyone ? asRole(everyone.access) : null,
    sources: grants.map((g) => ({
      id: String(g.id), kind: String(g.source_kind), name: g.name || "", role: asRole(g.role) ?? "viewers",
      memberCount: typeof g.member_count === "number" ? g.member_count : (Array.isArray(g.members) ? g.members.length : 0),
      members: (Array.isArray(g.members) ? g.members : []).flatMap((m: any) => {
        const role = asRole(m.role);
        return typeof m.email === "string" && role ? [{ email: m.email, name: m.name || m.email, role }] : [];
      }),
    })),
  };
}

/** The delta of Grist for one person (or the link): a role, or null to take it back */
export const deltaOf = (email: string, role: Role | null) => ({ delta: { users: { [email]: role } } });

const headers = { "content-type": "application/json", "x-requested-with": "XMLHttpRequest", accept: "application/json" };

/** The API of Grist through the merged site of the person: it reaches the documents shared with her too */
const API = "/o/docs/api";

export class AccessError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

async function call(fetchImpl: typeof fetch, method: string, url: string, body?: unknown) {
  const res = await fetchImpl(url, {
    method, credentials: "same-origin", headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => null) as { error?: string } | null;
    throw new AccessError(res.status, detail?.error ?? `${res.status}`);
  }
  return res.json().catch(() => null);
}

// Read through the extension, which gives them to anyone who has the document; Grist gives them whole to owners only
export const loadAccesses = async (docId: string, fetchImpl: typeof fetch = fetch) =>
  toAccesses(await call(fetchImpl, "GET", `/twake-ui/api/documents/${encodeURIComponent(docId)}/accesses`));

export const setAccess = (docId: string, email: string, role: Role | null, fetchImpl: typeof fetch = fetch) =>
  call(fetchImpl, "PATCH", `${API}/docs/${encodeURIComponent(docId)}/access`, deltaOf(email, role));

/** A group of the organization, as the suggestions of the Workplace name it */
export interface Group { organizationId: string, externalId: string, name: string }

const grantsUrl = (docId: string, grantId?: string) =>
  `/twake-ui/api/documents/${encodeURIComponent(docId)}/grants${grantId ? `/${encodeURIComponent(grantId)}` : ""}`;

/** The groups of a document go through the extension: Grist has no sharing with a group of the directory */
export const addGroup = (docId: string, group: Group, role: Role, fetchImpl: typeof fetch = fetch) =>
  call(fetchImpl, "POST", grantsUrl(docId),
    { organization_id: group.organizationId, external_id: group.externalId, name: group.name, role });
export const setGroupRole = (docId: string, grantId: string, role: Role, fetchImpl: typeof fetch = fetch) =>
  call(fetchImpl, "PATCH", grantsUrl(docId, grantId), { role });
export const removeGroup = (docId: string, grantId: string, fetchImpl: typeof fetch = fetch) =>
  call(fetchImpl, "DELETE", grantsUrl(docId, grantId));

/** How many people a group of the organization holds, as the directory counts them */
export const memberCount = async (organizationId: string, externalId: string, fetchImpl: typeof fetch = fetch) =>
  (await call(fetchImpl, "GET",
    `/twake-ui/api/groups/${encodeURIComponent(organizationId)}/${encodeURIComponent(externalId)}/member-count`) as
    { member_count: number }).member_count;
