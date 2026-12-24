# Decisions

Decisions taken on Grist in Twake Workplace (the extension, the front and the app gristng), oldest first. Append only: a decision that changes gets a new entry that replaces the old one and cites it. Entry format: the `twake-decisions` skill of [linagora/twake-guidelines](https://github.com/linagora/twake-guidelines/blob/main/skills/twake-decisions/SKILL.md).

Categories: UX, UI, Product, Architecture, Infra, Tech.

## 2026-12-24, [Architecture] One team site of Grist per organization of the Workplace

- Decision: each organization of the Workplace has a team site in Grist, known by the id of the organization (`organizationId`, the `ou` of the organization in the directory), never by its name. The side service makes it and keeps its members from the events of the directory, through the `/twake-service/sites/` routes. The domain of a site is the id made readable, or a hash of it when Grist refuses that one, and never changes.
- Decided by: Crash-- (CTO)
- Why: Grist keeps organizations apart by itself, and the people of the site of a document are those its share dialog offers.
- Scope: a person without organization (a personal account) keeps her personal site.

## 2026-12-24, [Product] Sharing reaches other organizations, finding people does not

- Decision: the share dialog of Grist offers the members of the site of the document only; an e-mail typed by hand, of anyone, is still accepted, as a guest of the document. The extension filters nothing that is typed.
- Decided by: Crash-- (CTO), as for Docs (decision of 2026-12-01 in `src/twake/decisions.md` of linagora/twake-docs)
- Why: the same rule in every app of the Workplace.
- Scope: the people suggested are those of the site; a person of a shared drive from another organization comes as a guest.

## 2026-12-24, [Product] The people of an organization are members of its site, and see no document by it

- Decision: every person of an organization is `members` of its site, whatever her role in the organization; the account of the installation (`GRIST_DEFAULT_EMAIL`) makes the site and is its only owner.
- Decided by: not decided yet, agent default closest to Docs, to be confirmed by Crash-- (CTO)
- Why: a role above `members` gives every document of the site; an admin of an organization does not see the documents of the others in Docs.
- Scope: the account of the installation owns every site; a person who can sign in with it can change every site.

## 2026-12-24, [Architecture] The members of a site are written with a date, and an older change is ignored

- Decision: the side service dates each change, `at` on `POST members/` (the time of the event) and `as_of` on `PUT members/` (the time it read the directory). Grist keeps the last date per organization and e-mail (`twake_site_members`); an older change does nothing for that person. A missing site is answered 404 `{"reason":"no_site"}`, the only 404 the side service takes for one.
- Decided by: not decided yet, agent default closest to the grants of Docs, to be confirmed by Crash-- (CTO)
- Why: events are retried and arrive out of order, so a late "enabled" would bring back a person disabled after it. A 404 of a route Grist does not have must not acknowledge a removal.
- Scope: a list dates only the people it adds or removes. A person who joins at her creation (`user.created`) is dated by `at`, the time of the event; without it, at the epoch, so that she joins only a site that has no dated change about her. A removal for a site not made yet is dated all the same. A date more than five minutes ahead of the clock of Grist is refused (400), as are the other dates of the side service. A `PUT members/` with an empty list is refused while the site has members: an organization that exists empties its site by the events of its members. A deletion of the organization empties the site whatever the dates.
- Limits: a list that removes many people at once is applied as is; the side service is trusted to read a complete directory.

## 2026-12-24, [Product] A deleted organization empties its site and keeps it

- Decision: when an organization is deleted, its members leave its site and the site is marked; nothing is erased, and the documents keep their owners and their accesses. The site comes back with the organization.
- Decided by: not decided yet, agent default closest to Docs, to be confirmed by Crash-- (CTO)
- Why: Docs erases nothing when an organization goes.
- Scope: a person who leaves an organization leaves its site the same way; her documents do not move.

## 2026-12-29, [Tech] The options of an account are read without failing

- Decision: the queries of the extension that read a field of the options of an account first replace, in what they read, the escapes Postgres cannot turn into text. The stored options do not change.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO)
- Why: an account's options are read without failing.
- Scope: the SQL of the extension; Grist itself is not changed.

## 2026-12-30, [Architecture] A full list of members is reported on the documents whose members it changes

- Decision: `PUT /twake-service/grants/members/` reports a document when the members of the source are not those last reported for it (a document new to the source included), and again when the same list, of the same date, is delivered again, with the members it removed. A member event is still reported on every document of the source.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO)
- Why: the side service brings the pointers in step on each reported document, so a list that changed nothing cost it a pass over the whole drive. Docs reports the changed documents only.
- Scope: each grant keeps the members last reported for it (e-mail and read only). The first list after the upgrade is reported on every document.
- Limit: once a later list was handled, an earlier one delivered again is refused as older, and a later one that changes nothing is not reported again. A side service stopped before its commands left is then caught up by its night pass.

## 2026-12-24, [Product] A document made from Drive goes to the personal site of its creator

- Decision: "Create > Grist" and the copy of a pointer put the document in the Home workspace of the personal site of its creator, in B2C as in B2B. Made in a shared drive, it reaches the members of the drive through its grant. A pointer opens `/twake/open/{externalId}`, which leads to the document in its site, personal or team.
- Decided by: Crash-- (CTO)
- Why: the owner of a document is its creator, and Drive is where a person finds it; the site of the organization is for those who work in Grist directly.
- Scope: Grist sends `/doc/<id>` to the merged site, which does not find a document of a team site by its short id.

## 2026-12-24, [Product] Groups of the organization are shared with from the dialog of Grist

- Decision: under the people of the share dialog of Grist, an owner finds a field that shares the document with a group of the organization (as reader or editor), and takes a group away.
- Decided by: Crash-- (CTO), as for Docs (one share dialog, the app's, shares with groups too)
- Why: Grist knows the people of a site, not the groups of the directory.
- Scope: the role of a group changes by taking it away and adding it again.

## 2026-12-24, [UX] Share from Drive opens the share dialog of Grist

- Decision: "Share" on a pointer of Grist in Drive starts the intent SHARE of gristng, as for Docs. Its page frames the document in its site and opens the share dialog of Grist itself; closing it cancels the intent. The share dialog of the extension, made with twake-mui, is removed.
- Decided by: Crash-- (CTO), as for Docs (the app serves its own share dialog through the intent SHARE)
- Why: with a site per organization, the dialog of Grist knows the right people, and a second dialog would show the same accesses twice.
- Scope: someone not signed in to Grist gets a button that opens Grist in a tab, as before; the sign in of Grist does not open in a frame.

## 2026-12-24, [Infra] A dedicated account owns the sites, and the members are known by the mail of the directory

- Decision: `GRIST_DEFAULT_EMAIL` is `admin@twake.app`, an account kept for the installation, that nobody signs in with as a person. The e-mail Grist knows a person by at her login is the `mail` the directory publishes in `b2b.member.*`. This completes the decision "The people of an organization are members of its site, and see no document by it" of the same day, for the account and the e-mail.
- Decided by: Crash-- (CTO)
- Why: the account of the installation owns every site; a person signing in with it would control them all.
- Scope: each deployment sets `GRIST_DEFAULT_EMAIL=admin@twake.app` and keeps its sign in closed.

## 2026-12-24, [UX] The share dialog of Grist offers the contacts of the person

- Decision: above the e-mail field of the share dialog of Grist, the bar script offers the contacts of the person in the Workplace (`GET /contacts/suggest`, Common Contacts), as the share dialog of Docs does. Picking one writes her e-mail in the field of Grist, which goes on as if it were typed.
- Decided by: Crash-- (CTO), as for Docs
- Why: Grist offers only the people who already have the document, and a document made from Drive is in the personal site of its creator. Common Contacts keeps the suggestions to the domain of the e-mail, which is the organization.
- Scope: in B2C as in B2B; the groups of the organization stay in the field under the people.

## 2026-12-24, [Architecture] The browser reaches /twake/, the side service /twake-service/

- Decision: the routes of the browser (the bar, creation, opening, the share page and their API) are under `/twake/`, and those of the side service under `/twake-service/`, closed without `TWAKE_ADMIN_TOKEN` and refused under `/o/<site>/`.
- Decided by: Crash-- (CTO)
- Why: the names say who calls them.
- Scope: the ingress keeps `/twake-service/` out of the public routes; `GRIST_INCLUDE_CUSTOM_SCRIPT_URL` is `/twake/static/bar.js`. The image, the side service and the manifest of gristng move together.
