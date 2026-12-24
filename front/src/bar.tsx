import { SdkProvider, TWAKE_BAR_HEIGHT, TwakeBar } from "@linagora/twake-bar";
import { TwakeMuiThemeProvider, useColorScheme } from "@linagora/twake-mui";
import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { I18n } from "twake-i18n";

import { type ContactFinder, watchShareDialog } from "./gristShare";
import { fetchSession, renewSession, type SessionResult, signedInSdk } from "./platform";
import { followWorkplace, HIDDEN_PICKERS, languageOf, reloadOnce } from "./settings";
import { memberCount } from "./share/access";
import { t } from "./share/i18n";
import { type ApiSuggestion, type SuggestedMember, toSuggestions, withDirectoryCounts } from "./share/suggestions";
import { isShareMode, openShareDialog } from "./shareMode";

/** The groups of the organization the Workplace suggests, for the share dialog of Grist; none off the platform */
function groupSuggester(result: SessionResult) {
  if (result.kind !== "ready") { return undefined; }
  const membersLabel = (n: number) => t("group.members").replace("{n}", String(n));
  // Signed in at the first suggestion: the dialog does not wait for the token exchange
  return async (text: string): Promise<SuggestedMember[]> => {
    const sdk = await signedInSdk(result.session);
    const res = await sdk.fetchJSON<{ data: ApiSuggestion[] }>(`/contacts/suggest?q=${encodeURIComponent(text)}&limit=10`);
    const groups = toSuggestions(res.data, membersLabel).filter((s) => s.isGroup);
    return withDirectoryCounts(groups, memberCount, membersLabel);
  };
}

/** The contacts of the person in the Workplace (Common Contacts), for the share dialog of Grist; none off the platform */
function contactFinder(result: SessionResult): ContactFinder | undefined {
  if (result.kind !== "ready") { return undefined; }
  return async (text: string) => {
    const sdk = await signedInSdk(result.session);
    const res = await sdk.fetchJSON<{ data: ApiSuggestion[] }>(`/contacts/suggest?q=${encodeURIComponent(text)}&limit=10`);
    return toSuggestions(res.data, (n) => String(n)).flatMap((s) => !s.isGroup && s.email ? [{ email: s.email, name: s.name }] : []);
  };
}

// shortcut: a text logo drawn here, until the designers give the one of Grist next to that of Docs
const APP = { slug: "gristng", name: "Grist", icon: "/twake-ui/static/icon.svg", textIcon: "/twake-ui/static/grist-text.svg" };

// The bar has its own locales; the page gives nothing more
const noDict = () => ({});

/** The bar takes the theme of Workplace, as Grist under it */
const ColorSchemeSync = ({ scheme }: { scheme: "light" | "dark" }) => {
  const { setMode } = useColorScheme();
  useLayoutEffect(() => { setMode(scheme); }, [scheme, setMode]);
  return null;
};

/**
 * The top bar of Twake Workplace on every page of Grist: the home of the
 * platform, the other apps and the account. Grist keeps its whole layout under
 * it. Off the platform (no Workplace for the person), nothing is shown.
 */
async function mount() {
  // The document framed by the share page of Drive: its share dialog only, under the bar of Drive
  if (isShareMode(window)) {
    openShareDialog(document, (message) => window.parent.postMessage(message, location.origin));
  }
  if (location.pathname.startsWith("/twake-ui/")) { return; }
  const result = await fetchSession();
  if (window.self !== window.top) {
    if (isShareMode(window)) { watchShareDialog(document, { suggestGroups: groupSuggester(result), findContacts: contactFinder(result) }); }
    return;
  }
  if (result.kind === "refresh") { renewSession(); return; }
  if (result.kind !== "ready") { return; }
  const sdk = await signedInSdk(result.session).catch((err) => {
    console.warn("Twake: token exchange failed, no bar", err);
    return null;
  });
  if (!sdk) { return; }
  const instance = await sdk.getInstance().catch(() => null);
  // The language and the theme of Workplace, written in Grist when they differ: shown at the next load, done once
  if (instance) {
    followWorkplace(instance)
      .then((changed) => { if (changed) { reloadOnce(); } })
      .catch((err) => console.warn("Twake: the settings of Workplace are not applied to Grist", err));
  }
  const scheme = instance?.colorScheme === "dark" ||
    (instance?.colorScheme === "auto" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) ? "dark" : "light";

  const style = document.createElement("style");
  // The layout of Grist is made of boxes absolutely placed at the top of the
  // page: the body, fixed under the bar, becomes the box they are placed in.
  // Grist gives the body the height of the window: auto lets top and bottom size it
  style.textContent = `
    #twake-bar { position: fixed; top: 0; left: 0; right: 0; height: ${TWAKE_BAR_HEIGHT}; z-index: 1100; }
    body { position: fixed !important; top: ${TWAKE_BAR_HEIGHT}; left: 0; right: 0; bottom: 0; height: auto !important; margin: 0; }
    /* The root boxes of Grist take the height of the window: under the bar, that of the body */
    body > div:not(#twake-bar) { max-height: 100%; }
    ${instance ? `${HIDDEN_PICKERS} { display: none !important; }` : ""}
  `;
  document.head.appendChild(style);
  watchShareDialog(document, { suggestGroups: groupSuggester(result), findContacts: contactFinder(result) });
  const host = document.createElement("div");
  host.id = "twake-bar";
  document.body.prepend(host);
  const lang = languageOf(instance?.locale) ?? (document.documentElement.lang || navigator.language || "en").split("-")[0];
  createRoot(host).render(
    <TwakeMuiThemeProvider>
      <ColorSchemeSync scheme={scheme} />
      <I18n lang={lang} dictRequire={noDict} polyglot={null} context={null}>
        <SdkProvider client={sdk}>
          <TwakeBar app={APP} onLogOut={() => { location.assign("/logout"); }} />
        </SdkProvider>
      </I18n>
    </TwakeMuiThemeProvider>,
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { void mount(); });
} else {
  void mount();
}
