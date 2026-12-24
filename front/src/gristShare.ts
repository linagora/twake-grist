/**
 * The share dialog of Grist itself ("Manage users") lists the people Grist
 * knows. Those who have the document through a shared drive or a group of the
 * organization are shown under them, as in the share dialog of Drive: their
 * members change in the drive or in the directory. An owner shares with a group
 * there too.
 *
 * shortcut: the dialog is found by the test ids of Grist 1.7.23 (`test-um-members`), and what it is open for by the
 * route of the accesses it reads; both checked on each upgrade.
 */
import { type Accesses, addGroup, type Group, loadAccesses, removeGroup, type Role } from "./share/access";
import { t } from "./share/i18n";
import { groupOfSuggestion, type SuggestedMember } from "./share/suggestions";

const ACCESS_REQUEST = /\/api\/(docs|workspaces|orgs)\/([^/?#]+)\/access(?:[?#]|$)/;

/**
 * The document the dialog is open for: Grist reads the accesses of what it shares when it opens it, a document, a
 * workspace or a site. The last of those reads tells, on the page of a document as in the list of documents.
 */
export function docIdOfAccessRequests(entries: { name: string }[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const match = ACCESS_REQUEST.exec(new URL(entries[i].name, "http://x").pathname);
    if (match) { return match[1] === "docs" ? decodeURIComponent(match[2]) : null; }
  }
  return null;
}

/** The last read of accesses of the page, followed as it goes: the buffer of the browser drops entries once full */
let lastAccessRead: { name: string }[] = [];
const followAccessReads = (onRead: () => void) => {
  if (typeof PerformanceObserver === "undefined") { return; }
  new PerformanceObserver((list) => {
    const reads = list.getEntries().filter((e) => ACCESS_REQUEST.test(new URL(e.name, "http://x").pathname));
    if (reads.length) {
      lastAccessRead = [reads[reads.length - 1]];
      onRead();
    }
  }).observe({ type: "resource", buffered: true });
};
const fromRequests = () => docIdOfAccessRequests(lastAccessRead);

const el = (doc: Document, tag: string, style: string, text?: string) => {
  const node = doc.createElement(tag);
  node.setAttribute("style", style);
  if (text !== undefined) { node.textContent = text; }
  return node;
};

const ROW = "display:flex;justify-content:space-between;gap:12px;padding:4px 0;font-size:13px";
const MUTED = "opacity:0.7";

/**
 * The block of the drives and groups of a document, empty when there is none. With `onRemove`, an owner takes a
 * group away; a drive changes in Drive.
 */
export function renderSources(doc: Document, accesses: Accesses, onRemove?: (grantId: string) => void): HTMLElement {
  const block = el(doc, "div", "padding:8px 24px 0");
  block.setAttribute("data-twake-sources", "");
  for (const s of accesses.sources) {
    const section = el(doc, "section", "padding:8px 0;border-top:1px solid rgba(128,128,128,0.25)");
    if (s.kind === "group") {
      const row = el(doc, "div", ROW);
      const name = t("source.group").replace("{name}", s.name);
      row.append(el(doc, "strong", "", name),
        el(doc, "span", MUTED, `${t("group.members").replace("{n}", String(s.memberCount))} · ${t(`role.${s.role}`)}`));
      if (onRemove) {
        const remove = el(doc, "button", "background:none;border:0;cursor:pointer", "✕") as HTMLButtonElement;
        remove.type = "button";
        remove.setAttribute("aria-label", t("group.remove").replace("{name}", s.name));
        remove.addEventListener("click", () => onRemove(s.id));
        row.append(remove);
      }
      section.append(row);
    } else {
      section.append(el(doc, "div", "font-weight:600;padding:4px 0", t(`source.${s.kind}`).replace("{name}", s.name)));
      for (const m of s.members) {
        const row = el(doc, "div", ROW);
        row.append(el(doc, "span", "", m.name === m.email ? m.email : `${m.name} (${m.email})`),
          el(doc, "span", MUTED, t(`role.${m.role}`)));
        section.append(row);
      }
    }
    block.append(section);
  }
  return block;
}

export type GroupSuggester = (text: string) => Promise<SuggestedMember[]>;

/**
 * The field that shares the document with a group of the organization, under the drives and groups: the share
 * dialog of Grist knows the people of the site, not the groups of the directory. Only an owner shares, as Grist
 * says it by its confirm button; the extension checks it again.
 */
export function renderGroupField(doc: Document, docId: string, suggest: GroupSuggester, onAdded: () => void,
  add: (docId: string, group: Group, role: Role) => Promise<unknown> = addGroup) {
  const field = el(doc, "div", "padding:8px 24px 0;font-size:13px");
  field.setAttribute("data-twake-group-field", "");
  const input = el(doc, "input", "width:100%;box-sizing:border-box;padding:6px 8px") as HTMLInputElement;
  input.placeholder = t("group.add");
  input.setAttribute("aria-label", t("group.add"));
  const role = el(doc, "select", "margin-top:4px") as HTMLSelectElement;
  role.setAttribute("aria-label", t("group.role"));
  for (const r of ["viewers", "editors"] as Role[]) {
    const option = el(doc, "option", "", t(`role.${r}`)) as HTMLOptionElement;
    option.value = r;
    role.append(option);
  }
  const list = el(doc, "ul", "list-style:none;margin:4px 0;padding:0");
  list.setAttribute("role", "listbox");
  const status = el(doc, "div", MUTED);
  status.setAttribute("role", "status");
  let asked = 0;
  input.addEventListener("input", () => {
    const text = input.value.trim();
    const mine = ++asked;
    list.replaceChildren();
    if (text.length < 2) { return; }
    suggest(text).then((groups) => {
      if (mine !== asked) { return; }
      for (const s of groups) {
        const group = groupOfSuggestion(s);
        if (!group) { continue; }
        const item = el(doc, "li", "");
        const button = el(doc, "button", "width:100%;text-align:left;padding:4px 8px;background:none;border:0;cursor:pointer",
          s.subtitle ? `${s.name} · ${s.subtitle}` : s.name) as HTMLButtonElement;
        button.type = "button";
        button.setAttribute("role", "option");
        button.addEventListener("click", () => {
          add(docId, group, role.value as Role).then(() => {
            input.value = "";
            list.replaceChildren();
            status.textContent = "";
            onAdded();
          }, () => { status.textContent = t("group.refused"); });
        });
        item.append(button);
        list.append(item);
      }
    }, () => { status.textContent = t("group.unavailable"); });
  });
  field.append(input, role, list, status);
  return field;
}

export interface Contact { email: string, name: string }

export type ContactFinder = (text: string) => Promise<Contact[]>;

/**
 * The contacts of the person, offered above the e-mail field of the share dialog of Grist, which offers only the
 * people who already have the document. Picking one writes her e-mail in the field, as typing it would: Grist goes
 * on from there. Returns the function that removes them.
 */
export function offerContacts(doc: Document, input: HTMLInputElement, find: ContactFinder) {
  const list = el(doc, "ul", "list-style:none;margin:4px 0;padding:0;font-size:13px");
  list.setAttribute("data-twake-contacts", "");
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", t("contacts"));
  // Above the field, aligned with it: the menu of Grist opens under it, over anything placed there
  const field = input.closest<HTMLElement>(".test-um-member-new") ?? input;
  field.before(list);
  const { marginLeft, marginRight } = doc.defaultView?.getComputedStyle(field) ?? {};
  Object.assign(list.style, { marginLeft, marginRight });
  let asked = 0;
  let writing = false;
  const onInput = () => {
    if (writing) { return; }
    const text = input.value.trim();
    const mine = ++asked;
    list.replaceChildren();
    if (text.length < 2) { return; }
    find(text).then((contacts) => {
      if (mine !== asked) { return; }
      for (const c of contacts) {
        const item = el(doc, "li", "");
        const button = el(doc, "button", "width:100%;text-align:left;padding:4px 8px;background:none;border:0;cursor:pointer",
          c.name === c.email ? c.email : `${c.name} (${c.email})`) as HTMLButtonElement;
        button.type = "button";
        button.setAttribute("role", "option");
        button.addEventListener("click", () => {
          // The setter of the prototype, which the observable of Grist listens to through the input event
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, c.email);
          writing = true;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          writing = false;
          list.replaceChildren();
          input.focus();
        });
        item.append(button);
        list.append(item);
      }
    }, () => list.replaceChildren());
  };
  input.addEventListener("input", onInput);
  return () => { input.removeEventListener("input", onInput); list.remove(); };
}

export interface WatchOptions {
  /** The groups the Workplace suggests; without it, the drives and groups are only shown */
  suggestGroups?: GroupSuggester;
  docIdOf?: () => string | null;
  load?: (docId: string) => Promise<Accesses>;
  /** The contacts of the person, from the Workplace; without it, Grist offers only who has the document */
  findContacts?: ContactFinder;
  removeGroup?: (docId: string, grantId: string) => Promise<unknown>;
}

/**
 * Watches the page for the share dialog of Grist and adds the block under its members, once per dialog, with the
 * field of the groups for an owner. Returns the function that stops watching.
 */
export function watchShareDialog(doc: Document, options: WatchOptions = {}) {
  const docIdOf = options.docIdOf ?? fromRequests;
  const load = options.load ?? loadAccesses;
  const remove = options.removeGroup ?? removeGroup;
  const done = new WeakSet<Element>();
  const show = (members: Element, docId: string) => {
    load(docId).then((accesses) => {
      if (!members.isConnected) { return; }
      members.parentElement?.querySelectorAll("[data-twake-sources], [data-twake-group-field]").forEach((n) => n.remove());
      // Grist shows its confirm button to whoever may change the accesses: an owner
      const owner = Boolean(doc.querySelector(".test-um-confirm"));
      const added: Element[] = [];
      if (accesses.sources.length) {
        added.push(renderSources(doc, accesses, owner && options.suggestGroups ?
          (grantId) => { remove(docId, grantId).then(() => show(members, docId), () => show(members, docId)); } :
          undefined));
      }
      if (owner && options.suggestGroups) {
        added.push(renderGroupField(doc, docId, options.suggestGroups, () => show(members, docId)));
      }
      members.after(...added);
    }, (err) => console.warn("Twake: the drives and groups of the document are not shown", err));
  };
  const decorate = () => {
    const members = doc.querySelector(".test-um-members");
    if (!members || done.has(members)) { return; }
    const docId = docIdOf();
    if (!docId) { return; }
    done.add(members);
    show(members, docId);
    const input = doc.querySelector<HTMLInputElement>(".test-um-member-new input");
    if (input && options.findContacts) { offerContacts(doc, input, options.findContacts); }
  };
  const observer = new MutationObserver(decorate);
  observer.observe(doc.body, { childList: true, subtree: true });
  if (docIdOf === fromRequests) { followAccessReads(decorate); }
  decorate();
  return () => observer.disconnect();
}

