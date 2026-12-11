import { expect, it } from "vitest";

import { groupOfSuggestion } from "./SharePanel";
import { toSuggestions } from "./suggestions";

const label = (n: number) => `${n} members`;

it("P14: the groups of the organization first, then the people; a personal group is left out", () => {
  const suggestions = toSuggestions([
    { type: "io.cozy.contacts", attributes: { fullname: "Bob Durand", email: [{ address: "bob@example.com", primary: true }] } },
    { type: "io.cozy.contacts.groups", attributes: { name: "Équipe RH", member_count: 3, organization_id: "acme", external_id: "d6ae" } },
    { type: "io.cozy.contacts.groups", attributes: { name: "Mes amis", member_count: 2 } },
    { type: "io.cozy.contacts", attributes: { fullname: "Nobody" } },
  ], label);
  expect(suggestions).toEqual([
    { id: "group:acme:d6ae", name: "Équipe RH", isGroup: true, subtitle: "3 members" },
    { id: "bob@example.com", email: "bob@example.com", name: "Bob Durand" },
  ]);
});

it("a picked group gives back its entry in the directory; a person gives none", () => {
  expect(groupOfSuggestion({ id: "group:acme:d6ae", name: "Équipe RH" })).toEqual({ organizationId: "acme", externalId: "d6ae", name: "Équipe RH" });
  expect(groupOfSuggestion({ id: "bob@example.com", email: "bob@example.com" })).toBeNull();
});
