# Decisions

Decisions taken on Grist in Twake Workplace (the extension, the front and the app gristng), oldest first. Append only: a decision that changes gets a new entry that replaces the old one and cites it. Entry format: the `twake-decisions` skill of [linagora/twake-guidelines](https://github.com/linagora/twake-guidelines/blob/main/skills/twake-decisions/SKILL.md).

Categories: UX, UI, Product, Architecture, Infra, Tech.

## 2026-12-29, [Tech] The options of an account are read without failing

- Decision: the queries of the extension that read a field of the options of an account first replace, in what they read, the escapes Postgres cannot turn into text. The stored options do not change.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO)
- Why: an account's options are read without failing.
- Scope: the SQL of the extension; Grist itself is not changed.
