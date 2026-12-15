import { Button } from "@linagora/twake-mui";
import { Intents } from "cozy-interapp";
import { createRoot } from "react-dom/client";

import { fetchSession, signedInSdk } from "../platform";
import { t } from "./i18n";
import { Providers } from "./Providers";
import { SharePanel } from "./SharePanel";
import { memberCount } from "./access";
import { ApiSuggestion, toSuggestions, withDirectoryCounts } from "./suggestions";

const root = createRoot(document.getElementById("root")!);
const show = (node: React.ReactNode) =>
  root.render(<Providers><div style={{ padding: 16 }}>{node}</div></Providers>);

/**
 * The share dialog of a Grist document as the service of the intent SHARE:
 * Drive frames this page, the page reads the id of the document in the data
 * of the intent and shows the dialog. Closing it cancels the intent, which
 * removes the frame. No sign in happens in the frame of Drive.
 */
async function start() {
  const result = await fetchSession();
  if (result.kind !== "ready") {
    show(<>
      <p>{t("signin")}</p>
      <Button onClick={() => window.open("/", "_blank", "noopener")}>{t("signin.open")}</Button>
    </>);
    return;
  }
  const sdk = await signedInSdk(result.session);
  const service = await new Intents({ client: sdk }).createService(null, window, { requireFrameAncestors: true });
  const data = service.getData() as { externalId?: string } | null;
  if (!data?.externalId) {
    service.throw(new Error("The intent names no document"));
    show(<p>{t("unavailable")}</p>);
    return;
  }
  const membersLabel = (n: number) => t("group.members").replace("{n}", String(n));
  const suggest = async (text: string) => {
    const res = await sdk.fetchJSON<{ data: ApiSuggestion[] }>(`/contacts/suggest?q=${encodeURIComponent(text)}&limit=10`);
    return withDirectoryCounts(toSuggestions(res.data, membersLabel), memberCount, membersLabel);
  };
  let ended = false;
  show(<SharePanel
    docId={data.externalId}
    me={result.session.email}
    suggest={suggest}
    onLoaded={() => service.notifyReadyToUse()}
    onClose={() => { if (!ended) { ended = true; service.cancel(); } }}
  />);
}

start().catch((err) => {
  console.warn("Twake: the share page cannot start", err);
  show(<p>{t("unavailable")}</p>);
});
