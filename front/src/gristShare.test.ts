import { afterEach, describe, expect, it, vi } from "vitest";

import type { Accesses } from "./share/access";
import { docIdOfAccessRequests, renderSources, watchShareDialog } from "./gristShare";

const accesses: Accesses = {
  people: [],
  link: null,
  sources: [
    { id: "d", kind: "shared_drive", name: "Équipe", role: "editors", memberCount: 2, members: [
      { email: "frank@example.com", name: "Frank Garcia", role: "editors" },
      { email: "gina@example.com", name: "Gina Lopez", role: "viewers" },
    ] },
    { id: "g", kind: "group", name: "Équipe RH", role: "viewers", memberCount: 3, members: [] },
  ],
};

describe("the document the share dialog of Grist is open for", () => {
  const entry = (path: string) => ({ name: `http://grist.example${path}` });

  it("is the one whose accesses Grist read last, from the list of documents too", () => {
    expect(docIdOfAccessRequests([entry("/o/docs/api/docs/AAAAAAAAAAAA/access"), entry("/api/docs/BBBBBBBBBBBB/access")]))
      .toBe("BBBBBBBBBBBB");
  });

  it("is none when the dialog is open for a workspace or a site", () => {
    expect(docIdOfAccessRequests([entry("/api/docs/AAAAAAAAAAAA/access"), entry("/api/workspaces/3/access")])).toBeNull();
    expect(docIdOfAccessRequests([entry("/api/orgs/2/access")])).toBeNull();
    expect(docIdOfAccessRequests([entry("/api/docs/AAAAAAAAAAAA/tables")])).toBeNull();
  });
});

describe("the drives and groups in the share dialog of Grist", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("lists the members of a drive with their role, and a group by its number, nothing to change", () => {
    const block = renderSources(document, accesses);
    expect(block.textContent).toContain("Équipe");
    expect(block.textContent).toContain("Frank Garcia");
    expect(block.textContent).toContain("Gina Lopez");
    expect(block.textContent).toContain("Équipe RH");
    expect(block.textContent).toContain("3");
    expect(block.querySelectorAll("button, input, select")).toHaveLength(0);
  });

  it("is nothing when no drive or group holds the document", () => {
    expect(renderSources(document, { ...accesses, sources: [] }).childElementCount).toBe(0);
  });

  it("is added once under the members, when the dialog opens on a document", async () => {
    const load = vi.fn(async () => accesses);
    const stop = watchShareDialog(document, () => "D", load);
    document.body.innerHTML = `<div class="modal"><div class="test-um-members"></div></div>`;
    await vi.waitFor(() => expect(document.querySelector("[data-twake-sources]")).not.toBeNull());
    expect(document.querySelector(".test-um-members")!.nextElementSibling!.hasAttribute("data-twake-sources")).toBe(true);
    document.querySelector(".modal")!.append(document.createElement("span"));
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelectorAll("[data-twake-sources]")).toHaveLength(1);
    expect(load).toHaveBeenCalledWith("D");
    stop();
  });

  it("is not added when the page names no document", async () => {
    const load = vi.fn(async () => accesses);
    const stop = watchShareDialog(document, () => null, load);
    document.body.innerHTML = `<div class="test-um-members"></div>`;
    await new Promise((r) => setTimeout(r, 20));
    expect(load).not.toHaveBeenCalled();
    stop();
  });
});
