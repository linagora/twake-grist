import { createSdk, type Sdk } from "@linagora/twake-sdk";

/** What the extension gives the pages of Grist: the id token of the SSO and the Workplace of the person. */
export interface TwakeSession {
  sub: string | null;
  email: string;
  id_token: string;
  workplace_fqdn: string;
}

export type SessionResult =
  | { kind: "ready", session: TwakeSession }
  | { kind: "refresh" }
  | { kind: "off" };

export const SESSION_URL = "/twake-ui/api/session";

export async function fetchSession(fetchImpl: typeof fetch = fetch): Promise<SessionResult> {
  const res = await fetchImpl(SESSION_URL, { credentials: "same-origin", headers: { accept: "application/json" } });
  if (res.status === 401) { return { kind: "refresh" }; }
  if (!res.ok) { return { kind: "off" }; }
  return { kind: "ready", session: await res.json() as TwakeSession };
}

const RENEW_KEY = "twake-session-renew";
const RENEW_WINDOW_MS = 60_000;

/**
 * The id token has expired: signs in again through the SSO, once a minute at
 * most, and only in a page of its own (never in the frame of another app).
 */
export function renewSession(win: Window = window): boolean {
  if (win.self !== win.top) { return false; }
  const last = Number(win.sessionStorage.getItem(RENEW_KEY) ?? 0);
  if (Date.now() - last < RENEW_WINDOW_MS) { return false; }
  win.sessionStorage.setItem(RENEW_KEY, String(Date.now()));
  // Grist takes a path to come back to, not a URL
  const { pathname, search, hash } = win.location;
  win.location.assign(`/login?next=${encodeURIComponent(pathname + search + hash)}`);
  return true;
}

/** `${scheme}//${workplaceFqdn}`, with the scheme of the page: http on a stack of development. */
export const platformURLOf = (workplaceFqdn: string, protocol = window.location.protocol) =>
  `${protocol}//${workplaceFqdn}`;

let current: { platformURL: string, sdk: Sdk, signingIn: Promise<void> | null } | null = null;

/** One SDK client for the page, signed in once with the id token: its own token outlives the id token. */
export async function signedInSdk(session: TwakeSession): Promise<Sdk> {
  const platformURL = platformURLOf(session.workplace_fqdn);
  if (!current || current.platformURL !== platformURL) {
    current = { platformURL, sdk: createSdk({ platformURL }), signingIn: null };
  }
  const c = current;
  if (c.sdk.status !== "ready") {
    c.signingIn ??= c.sdk.login(session.id_token).finally(() => { c.signingIn = null; });
    await c.signingIn;
  }
  return c.sdk;
}
