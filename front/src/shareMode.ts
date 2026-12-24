/**
 * The share dialog of Grist itself, opened for Drive. The share page of the intent SHARE frames the document with
 * `?twake-share=1`: on that page, the script of the bar opens "Manage users" (or "Access details" for someone who is
 * not an owner), and tells the share page when the dialog is open and when it is closed.
 *
 * shortcut: the menu and the dialog are found by the test ids of Grist 1.7.23 (`test-tb-share`,
 * `test-tb-share-option`, `test-um-members`), checked on each upgrade, as in gristShare.ts.
 */

export const SHARE_PARAM = "twake-share";

export const SHARE_MESSAGES = {
  ready: "twake-share:ready",
  closed: "twake-share:closed",
  failed: "twake-share:failed",
} as const;

export type ShareMessage = typeof SHARE_MESSAGES[keyof typeof SHARE_MESSAGES];

export const SHARE_PAGE_PATH = "/twake/share/";

/** A page of a document framed by the share page of this Grist, which asks for the dialog */
export function isShareMode(win: Window): boolean {
  if (win.self === win.top || new URLSearchParams(win.location.search).get(SHARE_PARAM) !== "1") { return false; }
  try {
    const parent = win.parent.location;
    return parent.origin === win.location.origin && parent.pathname === SHARE_PAGE_PATH;
  } catch {
    // A parent of another origin cannot be read
    return false;
  }
}

/**
 * Opens the share dialog of the document of the page, and calls `tell` with `ready` once it shows, `closed` once it
 * is gone, or `failed` when it did not show within `timeoutMs`. Returns the function that stops.
 */
export function openShareDialog(doc: Document, tell: (message: ShareMessage) => void, timeoutMs = 20_000) {
  let state: "menu" | "option" | "dialog" | "open" | "done" = "menu";
  const finish = (message: ShareMessage) => {
    state = "done";
    observer.disconnect();
    clearTimeout(timer);
    tell(message);
  };
  const step = () => {
    if (state === "menu") {
      const menu = doc.querySelector<HTMLElement>(".test-tb-share");
      if (menu) { state = "option"; menu.click(); }
    }
    if (state === "option") {
      const option = doc.querySelector<HTMLElement>(".test-tb-share-option");
      if (option) { state = "dialog"; option.click(); }
    }
    if (state === "dialog" && doc.querySelector(".test-um-members")) {
      state = "open";
      clearTimeout(timer);
      tell(SHARE_MESSAGES.ready);
    } else if (state === "open" && !doc.querySelector(".test-um-members")) {
      finish(SHARE_MESSAGES.closed);
    }
  };
  const observer = new MutationObserver(step);
  observer.observe(doc.body, { childList: true, subtree: true });
  const timer = setTimeout(() => { if (state !== "open" && state !== "done") { finish(SHARE_MESSAGES.failed); } }, timeoutMs);
  step();
  return () => { state = "done"; observer.disconnect(); clearTimeout(timer); };
}
