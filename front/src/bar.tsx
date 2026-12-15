import { SdkProvider, TWAKE_BAR_HEIGHT, TwakeBar } from "@linagora/twake-bar";
import { TwakeMuiThemeProvider } from "@linagora/twake-mui";
import { createRoot } from "react-dom/client";
import { I18n } from "twake-i18n";

import { fetchSession, renewSession, signedInSdk } from "./platform";

const APP = { slug: "gristng", name: "Grist", icon: "/twake-ui/static/icon.svg" };

// The bar has its own locales; the page gives nothing more
const noDict = () => ({});

/**
 * The top bar of Twake Workplace on every page of Grist: the home of the
 * platform, the other apps and the account. Grist keeps its whole layout under
 * it. Off the platform (no Workplace for the person), nothing is shown.
 */
async function mount() {
  // The share page is framed by Drive, under the bar of Drive
  if (window.self !== window.top || location.pathname.startsWith("/twake-ui/")) { return; }
  const result = await fetchSession();
  if (result.kind === "refresh") { renewSession(); return; }
  if (result.kind !== "ready") { return; }
  const sdk = await signedInSdk(result.session).catch((err) => {
    console.warn("Twake: token exchange failed, no bar", err);
    return null;
  });
  if (!sdk) { return; }

  const style = document.createElement("style");
  // The layout of Grist is made of boxes absolutely placed at the top of the
  // page: the body, fixed under the bar, becomes the box they are placed in
  style.textContent = `
    #twake-bar { position: fixed; top: 0; left: 0; right: 0; height: ${TWAKE_BAR_HEIGHT}; z-index: 1100; }
    body { position: fixed !important; top: ${TWAKE_BAR_HEIGHT}; left: 0; right: 0; bottom: 0; margin: 0; }
  `;
  document.head.appendChild(style);
  const host = document.createElement("div");
  host.id = "twake-bar";
  document.body.prepend(host);
  const lang = (document.documentElement.lang || navigator.language || "en").split("-")[0];
  createRoot(host).render(
    <TwakeMuiThemeProvider>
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
