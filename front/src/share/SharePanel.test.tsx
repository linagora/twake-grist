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

  it("says when the accesses cannot be read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 403 })));
    mount("alice@example.com");
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  });
});
