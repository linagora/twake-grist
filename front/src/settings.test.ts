import { describe, expect, it, vi } from "vitest";

import { followWorkplace, HIDDEN_PICKERS, languageOf, themeOf } from "./settings";

/** A Grist answering from a small state, and the calls it got */
function fakeGrist(state: { locale: string | null, prefs: any }) {
  const calls: { method: string, path: string, body?: any }[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.replace("/o/docs/api", "");
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ method: init.method!, path, body });
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (path === "/profile/user") { return json({ locale: state.locale }); }
    if (path === "/profile/user/locale") { state.locale = body.locale; return json(null); }
    if (path === "/orgs") { return json([{ id: 4, owner: { id: 7 }, access: "owners" }, { id: 9, owner: null, access: "viewers" }]); }
    if (path === "/orgs/4" && init.method === "GET") { return json({ id: 4, userPrefs: state.prefs }); }
    if (path === "/orgs/4") { state.prefs = body.userPrefs; return json(null); }
    return new Response("{}", { status: 404 });
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

describe("Grist follows the settings of Workplace", () => {
  it("K1/K4: a language and a theme that differ are written, the other preferences kept", async () => {
    const state = { locale: "en", prefs: { dismissedPopups: ["x"], theme: themeOf("light") } };
    const grist = fakeGrist(state);
    expect(await followWorkplace({ locale: "fr-FR", colorScheme: "dark" }, grist.fetchImpl)).toBe(true);
    expect(state.locale).toBe("fr");
    expect(state.prefs).toEqual({ dismissedPopups: ["x"], theme: themeOf("dark") });
  });

  it("a dark appearance under the name of the light theme is no dark theme: it is written again", async () => {
    const state = { locale: "fr", prefs: { theme: { appearance: "dark", syncWithOS: false, colors: { light: "GristLight", dark: "GristDark" } } } };
    expect(await followWorkplace({ locale: "fr", colorScheme: "dark" }, fakeGrist(state).fetchImpl)).toBe(true);
    expect(state.prefs.theme).toEqual(themeOf("dark"));
  });

  it("nothing written, and no reload asked, when Grist already follows", async () => {
    const grist = fakeGrist({ locale: "fr", prefs: { theme: themeOf("auto") } });
    expect(await followWorkplace({ locale: "fr", colorScheme: "auto" }, grist.fetchImpl)).toBe(false);
    expect(grist.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("K5: auto follows the system of the person", () => {
    expect(themeOf("auto")).toMatchObject({ syncWithOS: true });
    // The name Grist shows is the one of colors.light
    expect(themeOf("dark")).toEqual({ appearance: "dark", syncWithOS: false, colors: { light: "GristDark", dark: "GristDark" } });
    expect(themeOf(undefined)).toMatchObject({ appearance: "light", syncWithOS: false });
  });

  it("a language is its first part", () => {
    expect(languageOf("fr-FR")).toBe("fr");
    expect(languageOf("")).toBeNull();
  });
});

describe("K7: the language and the theme are chosen in Workplace only", () => {
  // The account page of Grist 1.7.23: the section of the theme and the language, then that of accessibility
  const page = () => {
    document.body.innerHTML = `
      <div id="theme"><div class="title">Theme</div>
        <div class="test-theme-config-container"></div>
        <div class="sub">Language</div><div class="row test-account-page-language"></div>
      </div>
      <div id="a11y"><div class="test-accessibility-modal-high-contrast-theme-button"></div><input id="reader"></div>`;
  };

  it("hides the section of Grist where they are chosen, and its high contrast theme", () => {
    page();
    const hidden = (id: string) => document.querySelector(id)!.matches(HIDDEN_PICKERS);
    expect(hidden("#theme")).toBe(true);
    expect(hidden(".test-accessibility-modal-high-contrast-theme-button")).toBe(true);
    expect(hidden("#a11y")).toBe(false);
    expect(hidden("#reader")).toBe(false);
  });
});
