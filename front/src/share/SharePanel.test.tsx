import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Providers } from "./Providers";
import { SharePanel } from "./SharePanel";

const accesses = {
  users: [
    { id: 1, name: "Alice Martin", email: "alice@example.com", access: "owners", parentAccess: "owners" },
    { id: 2, name: "Bob Durand", email: "bob@example.com", access: "editors", parentAccess: null },
  ],
};

const mount = (me: string) => render(
  <Providers>
    <SharePanel docId="D" me={me} onClose={() => {}} />
  </Providers>,
);

describe("the share dialog", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lists the people of the document; the owner may add people and open the link", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(accesses), { status: 200 })));
    mount("alice@example.com");
    await waitFor(() => expect(screen.getByText("Bob Durand")).toBeTruthy());
    expect(screen.getByText("Share with")).toBeTruthy();
    // One remove button: bob's, not her own
    expect(screen.getAllByRole("button", { name: /remove|retirer/i })).toHaveLength(1);
    expect((screen.getByRole("switch") as HTMLInputElement).disabled).toBe(false);
  });

  it("an editor only reads them", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(accesses), { status: 200 })));
    mount("bob@example.com");
    await waitFor(() => expect(screen.getByText("Alice Martin")).toBeTruthy());
    expect(screen.queryByText("Share with")).toBeNull();
    expect((screen.getByRole("switch") as HTMLInputElement).disabled).toBe(true);
  });

  it("S8: the members of a shared drive are shown apart, and are not changed here", async () => {
    const withDrive = { ...accesses, twake_grants: [{ id: "g", source_kind: "shared_drive", name: "Équipe",
      members: [{ email: "frank@example.com", name: "Frank Garcia", role: "editors" }] }] };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(withDrive), { status: 200 })));
    mount("alice@example.com");
    await waitFor(() => expect(screen.getByText("Frank Garcia")).toBeTruthy());
    expect(screen.getByText("Members of Équipe, changed in the shared drive")).toBeTruthy();
    // Still one remove button: bob's
    expect(screen.getAllByRole("button", { name: /remove|retirer/i })).toHaveLength(1);
  });

  it("G1: a group is one line with its number of members, which the owner changes or removes", async () => {
    const withGroup = { ...accesses, twake_grants: [{ id: "7", source_kind: "group", name: "Équipe RH",
      role: "viewers", member_count: 3, members: [] }] };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(withGroup), { status: 200 })));
    mount("alice@example.com");
    await waitFor(() => expect(screen.getByText("Équipe RH")).toBeTruthy());
    expect(screen.getByText("3 members")).toBeTruthy();
    // bob's and the group's
    expect(screen.getAllByRole("button", { name: /remove|retirer/i })).toHaveLength(2);
  });

  it("says when the accesses cannot be read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
    mount("alice@example.com");
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  });
});
