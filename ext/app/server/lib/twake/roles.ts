/**
 * The role a pointer carries, from the role Grist gives on a document. Grist
 * has three: owners (who also manage access), editors, viewers. A guest or a
 * member of a site sees a document as a viewer.
 */
const POINTER_ROLES: Record<string, string> = {
  owners: "owner",
  editors: "editor",
  viewers: "reader",
  guests: "reader",
  members: "reader",
};

export function roleOf(gristRole: string | null | undefined): string | null {
  return (gristRole && POINTER_ROLES[gristRole]) || null;
}
