import { TwakeMuiThemeProvider } from "@linagora/twake-mui";
import type { ReactNode } from "react";
import { I18n } from "twake-i18n";

import { lang } from "./i18n";

// The components of twake-mui carry their own locales; the page gives nothing more
const noDict = () => ({});

export const Providers = ({ children }: { children: ReactNode }) => (
  <TwakeMuiThemeProvider>
    <I18n lang={lang()} dictRequire={noDict} polyglot={null} context={null}>
      {children}
    </I18n>
  </TwakeMuiThemeProvider>
);
