/**
 * Helpers for the tests that run against a stack of Grist with a Workplace
 * (cozy-stack, the SSO, RabbitMQ, the side service). The stack is named by
 * the environment:
 * - STACK_ENV: its file of secrets (TWAKE_ADMIN_TOKEN, USER_PASSWORD…);
 * - GRIST_URL and AUTH_URL: Grist and the portal of the SSO;
 * - INSTANCE_SUFFIX: what follows the name of a person in her instance, "example.net:4680";
 * - RABBIT_API: the management API of its RabbitMQ;
 * - GRIST_PSQL: how to open psql on the database of Grist, by default the postgres of stack/compose.yml.
 */
import { readFileSync } from "node:fs";

export const required = (name: string) => {
  const value = process.env[name];
  if (!value) { throw new Error(`${name} names the stack the tests run against`); }
  return value;
};

export const env: Record<string, string> = Object.fromEntries(
  readFileSync(required("STACK_ENV"), "utf8").split("\n").filter((l) => l.includes("=")).map((l) => {
    const i = l.indexOf("=");
    return [l.slice(0, i), l.slice(i + 1)];
  }),
);

export const GRIST = required("GRIST_URL");
export const AUTH = required("AUTH_URL");
export const INSTANCE = (uid: string) => `${uid}.${required("INSTANCE_SUFFIX")}`;
export const ADMIN = { authorization: `Bearer ${env.TWAKE_ADMIN_TOKEN}` };

/**
 * "Create > Grist" from a folder of Drive, as the page of /twake/new does
 * it once loaded: signs in if needed, then posts from Grist itself.
 */
export async function createFromDrive(browser: Browser, uid: string, dirId: string) {
  const instance = INSTANCE(uid);
  const page = await browser.login(`${GRIST}/twake/new?instance=${instance}&dir_id=${dirId}`, uid);
  const res = await browser.request(`${GRIST}/twake/api/documents`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
    body: JSON.stringify({ instance, dir_id: dirId }),
  });
  return { page: page.res, res, body: res.ok ? await res.json() as { id: string, url: string } : null };
}

/** A browser in a few lines: a cookie jar per host, redirects followed by hand. */
export class Browser {
  private jar = new Map<string, Map<string, string>>();

  private cookiesFor(url: URL) {
    return [...(this.jar.get(url.host) ?? new Map()).entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  private keep(url: URL, res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      const domain = /;\s*domain=\.?([^;]+)/i.exec(c)?.[1];
      // A cookie for a parent domain goes to every host of it the tests use
      const hosts = domain ? [url.host, new URL(AUTH).host, new URL(GRIST).host] : [url.host];
      for (const h of hosts) {
        if (!this.jar.has(h)) { this.jar.set(h, new Map()); }
        this.jar.get(h)!.set(pair.slice(0, i).trim(), pair.slice(i + 1));
      }
    }
  }

  /** One request, no redirect followed. */
  async request(url: string | URL, init: RequestInit = {}) {
    const u = new URL(url);
    const headers = new Headers(init.headers);
    const cookie = this.cookiesFor(u);
    if (cookie) { headers.set("cookie", cookie); }
    const res = await fetch(u, { ...init, headers, redirect: "manual" });
    this.keep(u, res);
    return res;
  }

  /** Follows the redirects; returns the last response and its URL. */
  async go(url: string | URL, init: RequestInit = {}) {
    let u = new URL(url);
    let res = await this.request(u, init);
    for (let i = 0; i < 15 && res.status >= 300 && res.status < 400; i++) {
      u = new URL(res.headers.get("location")!, u);
      res = await this.request(u);
    }
    return { res, url: u };
  }

  /**
   * Logs in at the SSO: starts at a page of Grist, fills the portal form, ends
   * back in Grist. Right after Grist starts, its OIDC callback may not find the
   * state of the login in the session ("Missing OIDC information"): one more try.
   */
  async login(start: string, user: string, password = env.USER_PASSWORD) {
    const first = await this.loginOnce(start, user, password);
    if (first.res.status !== 500 || !first.url.pathname.startsWith("/oauth2/callback")) { return first; }
    return this.loginOnce(start, user, password);
  }

  private async loginOnce(start: string, user: string, password: string) {
    let { res, url } = await this.go(start);
    if (url.host !== new URL(AUTH).host) { return { res, url }; }
    const html = await res.text();
    const fields = new URLSearchParams();
    for (const m of html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
      const name = /name="([^"]+)"/.exec(m[0])?.[1];
      const value = /value="([^"]*)"/.exec(m[0])?.[1] ?? "";
      if (name) { fields.set(name, value); }
    }
    fields.set("user", user);
    fields.set("password", password);
    const action = /<form[^>]*action="([^"]*)"/.exec(html)?.[1] || url.href;
    return this.go(new URL(action, url), {
      method: "POST", body: fields, headers: { "content-type": "application/x-www-form-urlencoded" },
    });
  }
}
