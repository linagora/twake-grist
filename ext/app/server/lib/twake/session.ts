/**
 * The id token of the SSO that Grist keeps in its session, for the Twake bar
 * and the share page: they exchange it for a token of the gristng app on the
 * Workplace of the person. The SSO gives id tokens of one hour and Grist does
 * not renew them: one about to expire is not given, the page signs in again.
 */

/** Seconds of life an id token must still have to be given */
export const ID_TOKEN_MARGIN_SECONDS = 120;

export function idTokenExpiry(idToken: unknown): number | null {
  if (typeof idToken !== "string") { return null; }
  try {
    const claims = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof claims.exp === "number" ? claims.exp : null;
  } catch {
    return null;
  }
}

export type SessionReply =
  | { status: 200, body: { sub: string | null, email: string, id_token: string, workplace_fqdn: string } }
  | { status: 401, body: { refresh: true } }
  | { status: 404, body: { reason: "not_on_the_platform" } };

export function sessionReply(
  idToken: unknown, person: { sub?: unknown, workplaceFqdn?: unknown } | undefined, nowSeconds: number, email = "",
): SessionReply {
  const workplaceFqdn = person?.workplaceFqdn;
  if (typeof workplaceFqdn !== "string" || !workplaceFqdn) {
    return { status: 404, body: { reason: "not_on_the_platform" } };
  }
  const expiry = idTokenExpiry(idToken);
  if (expiry === null || expiry - nowSeconds < ID_TOKEN_MARGIN_SECONDS) {
    return { status: 401, body: { refresh: true } };
  }
  return {
    status: 200,
    body: {
      sub: typeof person?.sub === "string" ? person.sub : null, email, id_token: idToken as string,
      workplace_fqdn: workplaceFqdn,
    },
  };
}
