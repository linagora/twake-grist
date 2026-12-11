import { describe, expect, it, vi } from "vitest";

import { AccessError, deltaOf, loadAccesses, setAccess, toAccesses } from "./access";

describe("the accesses Grist gives", () => {
  const body = {
    maxInheritedRole: "owners",
    users: [
      { id: 1, name: "Alice Martin", email: "alice@example.com", access: "owners", parentAccess: "owners" },
      { id: 2, name: "Bob Durand", email: "bob@example.com", access: "editors", parentAccess: null },
      { id: 3, name: "", email: "carol@example.com", access: null, parentAccess: null },
      { id: 4, name: "Everyone", email: "everyone@getgrist.com", access: "viewers", parentAccess: null },
      { id: 5, name: "Anonymous", email: "anon@getgrist.com", access: null, parentAccess: null },
    ],
  };

  it("the people with a role on the document or inherited, and the role of the link", () => {
    expect(toAccesses(body)).toEqual({
      people: [
        { email: "alice@example.com", name: "Alice Martin", role: "owners", inherited: "owners" },
        { email: "bob@example.com", name: "Bob Durand", role: "editors", inherited: null },
      ],
      link: "viewers",
      sources: [],
    });
  });

  it("the members of a shared drive that holds the document, apart", () => {
    const sources = toAccesses({
      users: [],
      twake_grants: [{ id: "g", source_kind: "shared_drive", name: "Équipe", role: "editors", members: [
        { email: "frank@example.com", name: "Frank Garcia", role: "editors" },
        { email: "gina@example.com", name: "", role: "viewers" },
        { email: "x@example.com", role: "nope" },
      ] }],
    }).sources;
    expect(sources).toEqual([{ id: "g", kind: "shared_drive", name: "Équipe", role: "editors", memberCount: 3, members: [
      { email: "frank@example.com", name: "Frank Garcia", role: "editors" },
      { email: "gina@example.com", name: "gina@example.com", role: "viewers" },
    ] }]);
  });

  it("a closed link, and nothing from a body that is not one", () => {
    expect(toAccesses({ users: [] }).link).toBeNull();
    expect(toAccesses(null)).toEqual({ people: [], link: null, sources: [] });
  });
});

describe("the calls to Grist", () => {
  it("reads through the extension, and writes one delta to Grist", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ users: [] }), { status: 200 }));
    await loadAccesses("D/1", fetchImpl as unknown as typeof fetch);
    await setAccess("D", "bob@example.com", null, fetchImpl as unknown as typeof fetch);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe("/twake-ui/api/documents/D%2F1/accesses");
    const [url, init] = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("/o/docs/api/docs/D/access");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual(deltaOf("bob@example.com", null));
  });

  it("says what Grist refused", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "No view access" }), { status: 403 }));
    await expect(loadAccesses("D", fetchImpl as unknown as typeof fetch)).rejects.toEqual(new AccessError(403, "No view access"));
  });
});
