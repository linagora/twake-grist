# Decisions

Decisions taken on Grist in Twake Workplace (the extension, the front and the app gristng), oldest first. Append only: a decision that changes gets a new entry that replaces the old one and cites it. Entry format: the `twake-decisions` skill of [linagora/twake-guidelines](https://github.com/linagora/twake-guidelines/blob/main/skills/twake-decisions/SKILL.md).

Categories: UX, UI, Product, Architecture, Infra, Tech.

## 2026-12-29, [Tech] The options of an account are read without failing

- Decision: the queries of the extension that read a field of the options of an account first replace, in what they read, the escapes Postgres cannot turn into text. The stored options do not change.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO)
- Why: an account's options are read without failing.
- Scope: the SQL of the extension; Grist itself is not changed.

## 2026-12-30, [Architecture] A full list of members is reported on the documents whose members it changes

- Decision: `PUT /twake/grants/members/` reports a document when the members of the source are not those last reported for it (a document new to the source included), and again when the same list, of the same date, is delivered again, with the members it removed. A member event is still reported on every document of the source.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO)
- Why: the side service brings the pointers in step on each reported document, so a list that changed nothing cost it a pass over the whole drive. Docs reports the changed documents only.
- Scope: each grant keeps the members last reported for it (e-mail and read only). The first list after the upgrade is reported on every document.
- Limit: once a later list was handled, an earlier one delivered again is refused as older, and a later one that changes nothing is not reported again. A side service stopped before its commands left is then caught up by its night pass.
