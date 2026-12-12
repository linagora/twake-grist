/**
 * Grist follows the settings of the Workplace of the person: her language and
 * her theme (light, dark, or the one of her system). They live on her
 * instance; the bar writes them in Grist when they differ, and the page loads
 * again once to show them.
 */

export type ColorScheme = "light" | "dark" | "auto";

export interface ThemePrefs {
  appearance: "light" | "dark";
  syncWithOS: boolean;
  colors: { light: string; dark: string };
}

export function themeOf(scheme: unknown): ThemePrefs {
  const dark = scheme === "dark";
  // Grist reads the name of the theme in colors.light, and keeps the same name in both
  const name = dark ? "GristDark" : "GristLight";
  return { appearance: dark ? "dark" : "light", syncWithOS: scheme === "auto", colors: { light: name, dark: name } };
}

const sameTheme = (a: Partial<ThemePrefs> | undefined, b: ThemePrefs) =>
  !!a && a.appearance === b.appearance && a.syncWithOS === b.syncWithOS && a.colors?.light === b.colors.light;

/**
 * As in Docs, the language and the theme are chosen in Workplace, so Grist does not show where it chooses them (a
 * choice made there would be undone at the next load). shortcut: the test ids of Grist 1.7.23, checked on each upgrade.
 */
export const HIDDEN_PICKERS = [
  ":has(> .test-theme-config-container)",
  ":has(> .test-account-page-language)",
  ".test-accessibility-modal-high-contrast-theme-button",
].join(", ");

/** The language of Grist from the one of Workplace: "fr-FR" and "fr" are the same language */
export const languageOf = (locale: unknown) => (typeof locale === "string" && locale ? locale.split(/[-_]/)[0] : null);

const API = "/o/docs/api";
const headers = { "content-type": "application/json", "x-requested-with": "XMLHttpRequest", accept: "application/json" };

/** Writes in Grist the settings of Workplace that differ; true when something changed. */
export async function followWorkplace(
  instance: { locale?: unknown, colorScheme?: unknown },
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetchImpl(`${API}${path}`, {
      method, credentials: "same-origin", headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) { throw new Error(`${method} ${path}: ${res.status}`); }
    return res.json().catch(() => null);
  };
  let changed = false;

  const language = languageOf(instance.locale);
  if (language) {
    const profile = await call("GET", "/profile/user");
    if (languageOf(profile?.locale) !== language) {
      await call("POST", "/profile/user/locale", { locale: language });
      changed = true;
    }
  }

  if (instance.colorScheme !== undefined) {
    const theme = themeOf(instance.colorScheme);
    // The preferences of a person are written whole: the theme goes in with the others
    const orgs: any[] = await call("GET", "/orgs");
    const personal = orgs.find((o) => o.owner && o.access === "owners");
    if (personal) {
      const org = await call("GET", `/orgs/${personal.id}`);
      const prefs = org?.userPrefs ?? {};
      if (!sameTheme(prefs.theme, theme)) {
        await call("PATCH", `/orgs/${personal.id}`, { userPrefs: { ...prefs, theme } });
        changed = true;
      }
    }
  }
  return changed;
}

const RELOAD_KEY = "twake-settings-reload";

/** Loads the page again to show the new settings, once a minute at most */
export function reloadOnce(win: Window = window): boolean {
  const last = Number(win.sessionStorage.getItem(RELOAD_KEY) ?? 0);
  if (Date.now() - last < 60_000) { return false; }
  win.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  win.location.reload();
  return true;
}
