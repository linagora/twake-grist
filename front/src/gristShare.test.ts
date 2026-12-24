import { afterEach, describe, expect, it, vi } from "vitest";

import type { Accesses } from "./share/access";
import { docIdOfAccessRequests, renderGroupField, renderSources, watchShareDialog } from "./gristShare";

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
    const stop = watchShareDialog(document, { docIdOf: () => "D", load });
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
    const stop = watchShareDialog(document, { docIdOf: () => null, load });
    document.body.innerHTML = `<div class="test-um-members"></div>`;
    await new Promise((r) => setTimeout(r, 20));
    expect(load).not.toHaveBeenCalled();
    stop();
  });

  it("gives an owner the field of the groups and a way to take a group away, and nobody else", async () => {
    const suggestGroups = vi.fn(async () => []);
    const removeGroup = vi.fn(async () => null);
    const stop = watchShareDialog(document, { docIdOf: () => "D", load: async () => accesses, suggestGroups, removeGroup });
    document.body.innerHTML = `<div><div class="test-um-members"></div><button class="test-um-confirm"></button></div>`;
    await vi.waitFor(() => expect(document.querySelector("[data-twake-group-field]")).not.toBeNull());
    document.querySelector<HTMLButtonElement>("[data-twake-sources] button")!.click();
    expect(removeGroup).toHaveBeenCalledWith("D", "g");
    stop();
    document.body.innerHTML = "";
    const stopReader = watchShareDialog(document, { docIdOf: () => "D", load: async () => accesses, suggestGroups });
    document.body.innerHTML = `<div><div class="test-um-members"></div></div>`;
    await vi.waitFor(() => expect(document.querySelector("[data-twake-sources]")).not.toBeNull());
    expect(document.querySelector("[data-twake-group-field]")).toBeNull();
    expect(document.querySelectorAll("[data-twake-sources] button")).toHaveLength(0);
    stopReader();
  });
});

describe("sharing with a group from the share dialog of Grist", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("suggests the groups of the organization and shares with the one picked, in the role chosen", async () => {
    const suggest = vi.fn(async () => [{ id: "group:acme:rh", name: "Équipe RH", isGroup: true, subtitle: "3 members" }]);
    const add = vi.fn(async () => null);
    const onAdded = vi.fn();
    const field = renderGroupField(document, "D", suggest, onAdded, add);
    document.body.append(field);
    field.querySelector("select")!.value = "editors";
    const input = field.querySelector("input")!;
    input.value = "Équipe";
    input.dispatchEvent(new Event("input"));
    await vi.waitFor(() => expect(field.querySelector("li button")).not.toBeNull());
    expect(field.querySelector("li button")!.textContent).toContain("Équipe RH");
    field.querySelector<HTMLButtonElement>("li button")!.click();
    await vi.waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(add).toHaveBeenCalledWith("D", { organizationId: "acme", externalId: "rh", name: "Équipe RH" }, "editors");
  });

  it("asks nothing under two letters", async () => {
    const suggest = vi.fn(async () => []);
    const field = renderGroupField(document, "D", suggest, () => {});
    const input = field.querySelector("input")!;
    input.value = "É";
    input.dispatchEvent(new Event("input"));
    expect(suggest).not.toHaveBeenCalled();
  });
});
