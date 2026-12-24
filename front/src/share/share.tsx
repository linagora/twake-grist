import { Button } from "@linagora/twake-mui";
import { Intents } from "cozy-interapp";
import { createRoot } from "react-dom/client";

import { fetchSession, signedInSdk } from "../platform";
import { SHARE_MESSAGES, SHARE_PARAM } from "../shareMode";
import { t } from "./i18n";
import { Providers } from "./Providers";

const root = createRoot(document.getElementById("root")!);
const show = (node: React.ReactNode) =>
  root.render(<Providers><div style={{ padding: 16 }}>{node}</div></Providers>);

/**
 * The service of the intent SHARE: Drive frames this page, which frames the document in its site with
 * `?twake-share=1`, where the script of the bar opens the share dialog of Grist. The dialog closed, the intent is
 * cancelled, which removes the frame of Drive. No sign in happens in the frame of Drive.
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
  root.unmount();
  const frame = document.createElement("iframe");
  frame.title = "Grist";
  frame.src = `/twake-ui/open/${encodeURIComponent(data.externalId)}?${SHARE_PARAM}=1`;
  frame.setAttribute("style", "border:0;width:100%;height:100vh;display:block");
  document.body.append(frame);
  let ended = false;
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow) { return; }
    if (event.data === SHARE_MESSAGES.ready) {
      service.notifyReadyToUse();
    } else if ((event.data === SHARE_MESSAGES.closed || event.data === SHARE_MESSAGES.failed) && !ended) {
      ended = true;
      service.cancel();
    }
  });
}

start().catch((err) => {
  console.warn("Twake: the share page cannot start", err);
  show(<p>{t("unavailable")}</p>);
});
