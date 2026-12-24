import { afterEach, describe, expect, it, vi } from "vitest";

import { isShareMode, openShareDialog, SHARE_MESSAGES } from "./shareMode";

const ORIGIN = "https://grist.example.com";
const sharePage = { origin: ORIGIN, pathname: "/twake/share/" };
const framed = (search: string, parent: object = { location: sharePage }) =>
  ({ self: {}, top: {}, parent, location: { origin: ORIGIN, search } }) as unknown as Window;

describe("the share mode of a page of Grist", () => {
  it("is on in a frame asked for it, and only there", () => {
    expect(isShareMode(framed("?twake-share=1"))).toBe(true);
    expect(isShareMode(framed("?twake-share=0"))).toBe(false);
    const top = { location: { origin: ORIGIN, search: "?twake-share=1" } } as unknown as Window;
    (top as any).self = top;
    (top as any).top = top;
    (top as any).parent = top;
    expect(isShareMode(top)).toBe(false);
  });

  it("is on only under the share page of the same Grist", () => {
    expect(isShareMode(framed("?twake-share=1", { location: { ...sharePage, pathname: "/o/acme/" } }))).toBe(false);
    expect(isShareMode(framed("?twake-share=1", { location: { ...sharePage, origin: "https://other.example.com" } })))
      .toBe(false);
    const otherOrigin = { get location(): Location { throw new DOMException("cross-origin", "SecurityError"); } };
    expect(isShareMode(framed("?twake-share=1", otherOrigin))).toBe(false);
  });
});

describe("opening the share dialog of Grist", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  // The menu of Grist: its button opens the menu, its option opens the dialog
  const grist = () => {
    document.body.innerHTML = `<div class="test-tb-share"></div>`;
    document.querySelector<HTMLElement>(".test-tb-share")!.onclick = () => {
      const option = document.createElement("div");
      option.className = "test-tb-share-option";
      option.onclick = () => {
        option.remove();
        document.body.insertAdjacentHTML("beforeend", `<div class="test-modal-dialog"><div class="test-um-members"></div></div>`);
      };
      document.body.append(option);
    };
  };

  it("clicks the menu, then its option, says the dialog is ready, then closed when it goes", async () => {
    grist();
    const tell = vi.fn();
    openShareDialog(document, tell);
    await vi.waitFor(() => expect(tell).toHaveBeenCalledWith(SHARE_MESSAGES.ready));
    document.querySelector(".test-modal-dialog")!.remove();
    await vi.waitFor(() => expect(tell).toHaveBeenLastCalledWith(SHARE_MESSAGES.closed));
    expect(tell).toHaveBeenCalledTimes(2);
  });

  it("waits for the menu, which Grist draws after the page", async () => {
    const tell = vi.fn();
    openShareDialog(document, tell);
    await new Promise((r) => setTimeout(r, 10));
    expect(tell).not.toHaveBeenCalled();
    grist();
    await vi.waitFor(() => expect(tell).toHaveBeenCalledWith(SHARE_MESSAGES.ready));
  });

  it("says it failed when the dialog does not show in time", async () => {
    const tell = vi.fn();
    openShareDialog(document, tell, 30);
    await vi.waitFor(() => expect(tell).toHaveBeenCalledWith(SHARE_MESSAGES.failed));
  });
});
