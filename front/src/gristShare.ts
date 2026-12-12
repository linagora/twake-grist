/**
 * The share dialog of Grist itself ("Manage users") lists the people Grist
 * knows. Those who have the document through a shared drive or a group of the
 * organization are shown under them, read only, as in the share dialog of
 * Drive: they change in the drive or in the directory.
 *
 * shortcut: the dialog is found by the test ids of Grist 1.7.23 (`test-um-members`), checked on each upgrade; it is
 * completed on the page of a document only, not when opened from the list of documents (no document in the URL).
 */
import { type Accesses, loadAccesses } from "./share/access";
import { t } from "./share/i18n";

const NOT_A_DOCUMENT = new Set(["ws", "p", "welcome", "account", "admin", "billing", "forms"]);

/** The document a page of Grist shows: `/o/<site>/<doc>/…` or `/doc/<doc>` */
export function docIdOfPath(path: string): string | null {
  const parts = path.split("/").filter(Boolean);
  const rest = parts[0] === "o" ? parts.slice(2) : parts;
  const id = rest[0] === "doc" ? rest[1] : rest[0];
  if (!id || NOT_A_DOCUMENT.has(id) || (rest[0] !== "doc" && parts[0] !== "o")) { return null; }
  return /^[\w-]{8,}$/.test(id) ? id : null;
}

const el = (doc: Document, tag: string, style: string, text?: string) => {
  const node = doc.createElement(tag);
  node.setAttribute("style", style);
  if (text !== undefined) { node.textContent = text; }
  return node;
};

const ROW = "display:flex;justify-content:space-between;gap:12px;padding:4px 0;font-size:13px";
const MUTED = "opacity:0.7";

/** The block of the drives and groups of a document, empty when there is none */
export function renderSources(doc: Document, accesses: Accesses): HTMLElement {
  const block = el(doc, "div", "padding:8px 24px 0");
  block.setAttribute("data-twake-sources", "");
  for (const s of accesses.sources) {
    const section = el(doc, "section", "padding:8px 0;border-top:1px solid rgba(128,128,128,0.25)");
    if (s.kind === "group") {
      const row = el(doc, "div", ROW);
      row.append(el(doc, "strong", "", t("source.group").replace("{name}", s.name)),
        el(doc, "span", MUTED, `${t("group.members").replace("{n}", String(s.memberCount))} · ${t(`role.${s.role}`)}`));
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

/**
 * Watches the page for the share dialog of Grist and adds the block under its members, once per dialog. Returns
 * the function that stops watching.
 */
export function watchShareDialog(doc: Document, docIdOf: () => string | null = () => docIdOfPath(location.pathname),
  load: (docId: string) => Promise<Accesses> = loadAccesses) {
  const done = new WeakSet<Element>();
  const decorate = () => {
    const members = doc.querySelector(".test-um-members");
    if (!members || done.has(members)) { return; }
    const docId = docIdOf();
    if (!docId) { return; }
    done.add(members);
    load(docId).then((accesses) => {
      if (accesses.sources.length && members.isConnected) { members.after(renderSources(doc, accesses)); }
    }, (err) => console.warn("Twake: the drives and groups of the document are not shown", err));
  };
  const observer = new MutationObserver(decorate);
  observer.observe(doc.body, { childList: true, subtree: true });
  decorate();
  return () => observer.disconnect();
}
