import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchSession, platformURLOf, renewSession } from "./platform";

const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe("the session of the page", () => {
  it("gives the id token and the workplace", async () => {
    const session = { sub: "alice", email: "alice@example.com", id_token: "t", workplace_fqdn: "alice.example" };
    expect(await fetchSession(reply(200, session) as unknown as typeof fetch)).toEqual({ kind: "ready", session });
  });
  it("asks for a new sign in on 401, and stays off the platform otherwise", async () => {
    expect(await fetchSession(reply(401, { refresh: true }) as unknown as typeof fetch)).toEqual({ kind: "refresh" });
    expect(await fetchSession(reply(404, {}) as unknown as typeof fetch)).toEqual({ kind: "off" });
  });
});

describe("signing in again", () => {
  afterEach(() => sessionStorage.clear());
  const win = (framed: boolean) => {
    const assign = vi.fn();
    const w = { self: {}, top: {}, sessionStorage, location: { href: "http://g/doc/1", assign } } as unknown as Window;
    if (!framed) { (w as any).top = (w as any).self; }
    return { w, assign };
  };
  it("goes to the login of Grist once a minute at most, back to the page", () => {
    const { w, assign } = win(false);
    expect(renewSession(w)).toBe(true);
    expect(assign).toHaveBeenCalledWith("/login?next=http%3A%2F%2Fg%2Fdoc%2F1");
    expect(renewSession(w)).toBe(false);
  });
  it("never in the frame of another app", () => {
    const { w, assign } = win(true);
    expect(renewSession(w)).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });
});

it("the platform takes the scheme of the page", () => {
  expect(platformURLOf("alice.example:4680", "http:")).toBe("http://alice.example:4680");
});
