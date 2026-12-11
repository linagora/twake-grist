import { Alert, Button, MemberAutocomplete, MemberList, Switch } from "@linagora/twake-mui";
import { useCallback, useEffect, useState } from "react";

import {
  Accesses, addGroup, EVERYONE, Group, loadAccesses, removeGroup, Role, ROLES, setAccess, setGroupRole,
} from "./access";
import { t } from "./i18n";

type Member = Parameters<typeof MemberList>[0]["members"][number];

/** The rows of the dialog that are grants of a group, not people */
const GRANT = "grant:";
/** A suggested group carries its directory entry in its id: `group:<organization>:<id in the directory>` */
export const GROUP = "group:";
export const groupOfSuggestion = (m: Member): Group | null => {
  if (!m.id.startsWith(GROUP)) { return null; }
  const [organizationId, ...rest] = m.id.slice(GROUP.length).split(":");
  const externalId = rest.join(":");
  return organizationId && externalId ? { organizationId, externalId, name: m.name ?? externalId } : null;
};

export interface SharePanelProps {
  docId: string;
  /** The e-mail of the person sharing, to tell what she may do */
  me: string;
  /** The people Common Contacts shows her, from her Workplace */
  suggest?: (text: string) => Promise<Member[]>;
  onLoaded?: () => void;
  onClose: () => void;
}

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const membersFromText = (text: string): Member[] =>
  text.split(/[\s,;]+/).filter((e) => EMAIL.test(e)).map((email) => ({ id: email, email, name: email }));

/**
 * The share dialog of a Grist document: the people who have it, with the
 * roles of Grist, the link, and who to add. Grist decides: only an owner
 * changes the accesses, the others read them.
 */
export function SharePanel({ docId, me, suggest, onLoaded, onClose }: SharePanelProps) {
  const [accesses, setAccesses] = useState<Accesses | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Member[]>([]);
  const [role, setRole] = useState<Role>("viewers");
  const [busy, setBusy] = useState(false);
  const roles = ROLES.map((value) => ({ value, label: t(`role.${value}`) }));

  const reload = useCallback(async () => {
    try {
      setAccesses(await loadAccesses(docId));
    } catch (err) {
      setError(t("error.load"));
      throw err;
    }
  }, [docId]);

  useEffect(() => { reload().then(onLoaded, () => {}); }, [reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await reload();
    } catch (err) {
      setError(`${t("error.change")} ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const change = (email: string, next: Role | null) => act(() => setAccess(docId, email, next));
  const isGrant = (m: Member) => m.id.startsWith(GRANT);
  const grantIdOf = (m: Member) => m.id.slice(GRANT.length);

  if (!accesses) {
    return error ? <Alert severity="error">{error}</Alert> : <p>…</p>;
  }
  const mine = accesses.people.find((p) => p.email.toLowerCase() === me.toLowerCase());
  const manages = (mine?.role ?? mine?.inherited) === "owners";
  const members: Member[] = accesses.people.map((p) => {
    const isMe = p.email.toLowerCase() === me.toLowerCase();
    // A role received from the site or the workspace is changed there, not on the document; an owner does not take
    // her own access away from here, which could leave the document without one
    const editable = manages && p.role !== null && !isMe;
    return {
      id: p.email,
      name: p.name,
      email: p.email,
      role: (p.role ?? p.inherited) as string,
      isCurrentUser: isMe,
      canChangeRole: editable,
      canRemove: editable,
      subtitle: p.role === null ? t("inherited") : undefined,
    };
  });

  // A group gives one line, whatever its number of members (G1); a group reads or edits, it owns nothing
  const groupRoles = roles.filter((r) => r.value !== "owners");
  const groups: Member[] = accesses.sources.filter((s) => s.kind === "group").map((s) => ({
    id: `${GRANT}${s.id}`, name: s.name, isGroup: true, role: s.role, roles: groupRoles,
    subtitle: t("group.members").replace("{n}", String(s.memberCount)),
    canChangeRole: manages, canRemove: manages,
  }));

  const add = async () => {
    for (const m of picked) {
      const group = groupOfSuggestion(m);
      if (group) {
        await act(() => addGroup(docId, group, role === "owners" ? "editors" : role));
      } else if (m.email) {
        await change(m.email, role);
      }
    }
    setPicked([]);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {error && <Alert severity="error">{error}</Alert>}
      {manages && (
        <MemberAutocomplete
          value={picked}
          roles={roles}
          role={role}
          title={t("add")}
          placeholder={t("add.placeholder")}
          disabled={busy}
          fetchSuggestions={suggest}
          getMembersFromText={membersFromText}
          onChange={setPicked}
          onRoleChange={(r) => setRole(r as Role)}
          onSubmit={() => { void add(); }}
        />
      )}
      <MemberList
        members={[...groups, ...members]}
        roles={roles}
        onRoleChange={(m, r) => {
          void (isGrant(m) ? act(() => setGroupRole(docId, grantIdOf(m), r as Role)) : change(m.email!, r as Role));
        }}
        onRemove={(m) => { void (isGrant(m) ? act(() => removeGroup(docId, grantIdOf(m))) : change(m.email!, null)); }}
      />
      {accesses.sources.filter((s) => s.kind === "shared_drive").map((s) => (
        <section key={s.id} aria-label={s.name}>
          <h3 style={{ margin: "8px 0", fontSize: 14 }}>{t(`source.${s.kind}`).replace("{name}", s.name)}</h3>
          <MemberList
            members={s.members.map((m) => ({
              id: `${s.id}:${m.email}`, name: m.name, email: m.email, role: m.role,
              isCurrentUser: m.email.toLowerCase() === me.toLowerCase(), canChangeRole: false, canRemove: false,
            }))}
            roles={roles}
            onRoleChange={() => {}}
            onRemove={() => {}}
          />
        </section>
      ))}
      <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Switch
          checked={accesses.link !== null}
          disabled={!manages || busy}
          onChange={(_e: unknown, on: boolean) => { void change(EVERYONE, on ? "viewers" : null); }}
        />
        {accesses.link === null ? t("link.closed") : t(`link.${accesses.link}`)}
      </label>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <Button variant="secondary" onClick={onClose}>{t("close")}</Button>
      </div>
    </div>
  );
}
