import assert from "node:assert/strict";
import { test } from "node:test";

import { siteDomainsOf } from "../../ext/app/server/lib/twake/siteNames.ts";

const HASHED = /^t[0-9a-f]{16}$/;

test("an organization id that fits a domain is tried as is, then hashed", () => {
  const [readable, hashed] = siteDomainsOf("acme-42");
  assert.equal(readable, "acme-42");
  assert.match(hashed, HASHED);
});

test("the dots and capitals of an organization id become a readable domain", () => {
  assert.equal(siteDomainsOf("Acme.Example.COM")[0], "acme-example-com");
});

test("an id Grist would refuse gives only the hashed domain", () => {
  for (const id of ["ab", "docs-acme", "o-12", "_x", "v1-old", "-", "x".repeat(64)]) {
    const domains = siteDomainsOf(id);
    assert.equal(domains.length, 1, id);
    assert.match(domains[0], HASHED, id);
  }
});

test("the hashed domain is the same for the same organization, and differs between two", () => {
  assert.deepEqual(siteDomainsOf("acme.example.com"), siteDomainsOf(" acme.example.com "));
  assert.notEqual(siteDomainsOf("a.b")[1], siteDomainsOf("a-b")[1]);
});
