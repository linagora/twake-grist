import { Alert, Button, MemberAutocomplete, MemberList, Switch } from "@linagora/twake-mui";
import { useCallback, useEffect, useState } from "react";

import { Accesses, EVERYONE, loadAccesses, Role, ROLES, setAccess } from "./access";
import { t } from "./i18n";

type Member = Parameters<typeof MemberList>[0]["members"][number];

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

  const change = async (email: string, next: Role | null) => {
    setBusy(true);
    setError(null);
    try {
      await setAccess(docId, email, next);
      await reload();
    } catch (err) {
      setError(`${t("error.change")} ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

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

  const add = async () => {
    for (const m of picked) {
      if (m.email) { await change(m.email, role); }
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
        members={members}
        roles={roles}
        onRoleChange={(m, r) => { void change(m.email!, r as Role); }}
        onRemove={(m) => { void change(m.email!, null); }}
      />
      {accesses.sources.map((s) => (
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
