import type { Group } from "./access";

/** A suggested group carries its directory entry in its id: `group:<organization>:<id in the directory>` */
export const GROUP = "group:";
export const groupOfSuggestion = (m: { id: string, name?: string }): Group | null => {
  if (!m.id.startsWith(GROUP)) { return null; }
  const [organizationId, ...rest] = m.id.slice(GROUP.length).split(":");
  const externalId = rest.join(":");
  return organizationId && externalId ? { organizationId, externalId, name: m.name ?? externalId } : null;
};

/** A suggestion of `GET /contacts/suggest` of the Workplace: a person, or a group of the organization */
export interface ApiSuggestion {
  type: string;
  id?: string;
  attributes: {
    fullname?: string;
    email?: { address: string; primary?: boolean }[];
    name?: string;
    member_count?: number;
    organization_id?: string;
    external_id?: string;
  };
}

export interface SuggestedMember {
  id: string;
  name: string;
  email?: string;
  isGroup?: boolean;
  subtitle?: string;
}

/**
 * The groups of the organization first, then the people (P14). A group of the
 * contacts of the person alone has no entry in the directory: it is left out
 * until Common Contacts carries those groups (G10).
 */
export function toSuggestions(data: ApiSuggestion[], membersLabel: (n: number) => string): SuggestedMember[] {
  const groups: SuggestedMember[] = [];
  const people: SuggestedMember[] = [];
  for (const s of data) {
    const a = s.attributes;
    if (s.type === "io.cozy.contacts.groups") {
      if (a.organization_id && a.external_id) {
        groups.push({
          id: `${GROUP}${a.organization_id}:${a.external_id}`, name: a.name ?? a.external_id, isGroup: true,
          subtitle: membersLabel(a.member_count ?? 0),
        });
      }
      continue;
    }
    const emails = a.email ?? [];
    const email = emails.find((e) => e.primary)?.address ?? emails[0]?.address;
    if (s.type === "io.cozy.contacts" && email) { people.push({ id: email, email, name: a.fullname || email }); }
  }
  return [...groups, ...people];
}

/**
 * The groups with the number of people the directory gives them: the Workplace counts only the contacts of the
 * person who shares, without her. A number the directory does not give leaves the one of the Workplace.
 */
export async function withDirectoryCounts(suggestions: SuggestedMember[],
  count: (organizationId: string, externalId: string) => Promise<number | null>,
  membersLabel: (n: number) => string): Promise<SuggestedMember[]> {
  return Promise.all(suggestions.map(async (s) => {
    const group = s.isGroup ? groupOfSuggestion(s) : null;
    if (!group) { return s; }
    const n = await count(group.organizationId, group.externalId).catch(() => null);
    return n === null ? s : { ...s, subtitle: membersLabel(n) };
  }));
}
