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
- Scope: each grant keeps the members last reported for it (e-mail, instance and read only). The first list after an upgrade that changes what a grant keeps is reported on every document, and a member event before it leaves what each grant keeps as it is.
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

## 2026-12-24, [Architecture] One workspace of Grist per shared drive

- Decision: each shared drive has a workspace, known by the id of its sharing (`twake_drives`), made by the side service through `PUT /twake-service/drives/:sharing_id/` in the site of the organization of the owner of the drive, or in her personal site without organization. The account of the installation owns it in a team site, the owner in her personal site; the members of the drive reach it through the teams of the drive (writers as editors, readers as viewers), the same teams its grants use. A document created from a folder of the drive is moved into the workspace when its pointer lands there; a document made in the workspace in Grist asks for its pointer at the root of the drive, with a creation proof.
- Decided by: Crash-- (CTO), the personal site of an owner without organization included (2026-12-25)
- Why: the members of a drive find its documents together in Grist, and create there, as in the folder of the drive.
- Accesses in a personal site: the teams of the drive are its only way in. The members see the workspace among the workspaces of their own personal site, as shared with them; the other documents of the owner stay hers (another of her workspaces shows to a member only through a document she shared with him herself); a member who leaves the drive loses it.
- Scope: the grant of the drive stays on each document, for the pointers of its members. A member of another organization reaches the documents by their pointers, not by the site, of which she is not a guest. A document Grist refuses to move (its owner not yet in the teams of the drive) stays in her personal site. A document moved into the workspace in Grist gets no pointer. The instance of the owner is recorded at the first event about a drive, and the side service gives it on every call: a call from another instance is refused (409), except that a removal it left before any workspace does not stop the creation by the owner.

## 2026-12-24, [Product] The workspace of a removed drive goes to the trash of Grist, and is deleted with the drive

- Decision: a removed drive puts its workspace in the trash of Grist, a destroyed one (its folder purged from the trash of Drive) deletes it for good with its documents, through `POST /twake-service/drives/:sharing_id/remove` with `permanent`. The destruction is final. A removed drive whose root, folder or file, comes back from the trash of Drive (`drive.restored`) takes its workspace back out of the trash of Grist, through `POST /twake-service/drives/:sharing_id/restore`, when it is newer than the removal; a destroyed drive answers 409, a workspace Grist already purged 410 `purged`, and the drive stays removed. The restored root trashed again is told removed again, and so on: removals and restorations follow their dates (`at`), even delivered in the other order, as the stack publishes them from concurrent workers.
- Decided by: Crash-- (CTO), restoration included (2026-12-25)
- Why: Grist follows Drive, where the folder of the drive goes to the trash first and can come back from it; emptying the trash deletes the documents.
- Scope: the drive stays revoked in the stack when its root comes back, so no member comes back with the workspace: only later member events would give it members. Destroying the restored root still deletes the workspace. The documents of the drive outside its workspace (moved into the drive from a personal site) are not deleted with the workspace: they go with the destruction of their own pointers, which the pointer series of cozy-stack handles. Grist purges its own trash after 30 days (`Housekeeper`, `AGE_THRESHOLD_OFFSET`), while Drive purges only with `fs.auto_clean_trashed_after`, off by default: a workspace may be gone from Grist long before its drive is destroyed, and the destruction then has nothing left to delete. Only the account of the installation, or the owner of the personal site, can restore it from the trash of Grist.

## 2026-12-25, [Product] A document created from a shared drive is made in its workspace

- Decision: superseding the move of 2026-12-24, "Create > Grist" in a folder of a shared drive makes the document directly in the workspace of the drive, so that its page has its final address. The page knows the drive when Drive gives its id (`drive_id={driveId}` in the `create` route of the manifest) or when the folder is the root of the drive; the person must be allowed to add to the workspace, as Grist checks. Otherwise the document is made in her personal site and moved into the workspace when its pointer lands in the drive, as before.
- Decided by: Crash-- (CTO), 2026-12-25
- Why: a document made in the personal site, then moved to the site of the organization, was no longer found at the address its page had opened.
- Scope: until Drive gives the id of the drive, a creation from a subfolder of the drive still goes through the move.

## 2026-12-25, [Product] A root shared again keeps its workspace

- Decision: a new drive whose root, for the same owner instance, already had a drive with a workspace not destroyed (the root restored from the trash, then shared again) takes that workspace back, out of the trash if needed and under its new name, with the teams of the new drive in place of the old ones. The old drive keeps a tombstone (removed, without workspace), so that a late event about it leaves the workspace alone.
- Decided by: Crash-- (CTO), 2026-12-25
- Why: sharing the same folder again finds the same documents in Grist, instead of an empty second workspace.
- Scope: the documents already in the folder get the access of the new drive only when the stack tells them in the new drive (the indirect moves of the pointer series of cozy-stack); until then the grants of their documents still name the old drive.

## 2026-12-25, [Product] A drive its owner stops sharing leaves its workspace to her

- Decision: superseding the removal of 2026-12-24, `POST /twake-service/drives/:sharing_id/remove` reads the `reason` of `drive.removed`. `revoked` (the owner stops sharing, the folder stays in her Drive), or no reason: the workspace stays live and becomes the owner's alone, the teams of the drive leave it, and in a team site she gets it as an owner by the e-mail recorded at the creation of the drive (`owner_email`); the drive is `revoked`. `trashed` (the folder went to the trash of Drive), from live or revoked: the workspace goes to the trash of Grist, the drive is `removed`. `drive.restored` takes it back out, for the owner alone, only from `removed`, and the drive is `revoked` again. A destruction deletes it for good from any state. A root shared again takes the workspace of a revoked drive back too.
- Decided by: Crash-- (CTO), 2026-12-25
- Why: the folder stays in the Drive of its owner when she stops sharing it, so her Grist documents stay hers; she lost them (403) while she still had the folder.
- Scope: an event without reason, from a stack before the reason, keeps the workspace, so that no document is lost. A drive recorded before `owner_email` was kept gives no owner access in a team site: the account of the installation still owns the workspace. A document created in a revoked workspace gets no pointer at the root of the folder, which is no longer a drive.

## 2026-12-25, [Product] Renaming a drive renames its workspace

- Decision: `drive.renamed` renames the workspace of a live drive, through `POST /twake-service/drives/:sharing_id/rename` (`instance`, `name`, `at`), when it is newer than what Grist knows of the drive. A drive unknown answers 404 `no_drive`; a drive no longer shared keeps its name.
- Decided by: Crash-- (CTO), 2026-12-25
- Why: the members find the workspace of a drive under the name of the drive.
- Scope: a rename and a `drive.state` order by their dates, so a late one of either does not bring an old name back.

## 2026-12-26, [Product] A member who loses a drive loses the documents she made in its workspace

- Decision: when the workspace of a drive goes back to its owner alone (revoked, restored), and when a member leaves a drive still shared, the direct accesses to its documents are taken off, those of their creator included. The documents are in the workspace, which the owner of the drive and the account of the installation own, and inherit from it.
- Decided by: Crash-- (CTO), 2026-12-26, for the drive no longer shared and for the member who leaves a drive still shared
- Why: the documents of the workspace of a drive belong to the drive, whoever created them.
- Scope: a share by e-mail on such a document is taken off too, whoever made it. A team site knows the owner of the drive by `owner_email`, else by the one person on the instance of the drive (an agent session, to be confirmed by Crash-- (CTO)); the end of a drive waits for one. The grants of the drive on a document are closed by the member events.

## 2026-12-29, [Product] A document created from a drive enters its workspace when the workspace is born

- Decision: a document created from a shared drive whose workspace does not exist yet is made in the personal site of its creator, and moved into the workspace at the next state of the drive Grist gets (`PUT /twake-service/drives/:sharing_id/`), 20 documents at a time. Its id does not change, so its pointer still opens it.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO).
- Why: a drive older than `pointers.drive_events`, or whose `drive.created` was lost, gets its workspace after its first documents.
- Scope: documents created from the drive only, not those moved into it, and not those created before this change.

## 2026-12-29, [Architecture] A document enters or leaves a drive workspace under its lock

- Decision: what moves a document into or out of the workspace of a drive holds the lock of the document and reads its grant again under it. Entering also holds the lock of the drive. The creator of the document moves it in, not another of its owners.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO).
- Why: the workspace of a drive holds exactly the documents whose grant the drive gives. The creator writes to the drive, while another owner may be outside it, and Grist would refuse the move at every state of the drive.
- Scope: the grant route, the catch-up of pending documents and the move gesture. A creator who no longer writes to the drive leaves the document pending.

## 2026-12-29, [Architecture] A document stays in the workspace of a drive only when its pointer is in that drive

- Decision: when the pointer of a creation from Drive is written outside the drive the creation named, the document leaves the workspace of that drive for the personal site of its creator. A move Grist refuses leaves it there, inheriting nothing from the workspace, and logs a warning.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO).
- Why: Grist does not know the folders of a drive, so the drive named by the creation URL is checked against the place where the stack wrote the pointer.
- Scope: between the creation and the event of the pointer, the empty document is in the workspace. A creation whose pointer is never written stays there.

## 2026-12-29, [Product] A document moved out of a drive leaves its workspace

- Decision: a move of its pointer out of a shared drive takes the document out of the workspace of that drive, to the personal site of its creator. A move Grist refuses, because the creator lost the document or has no personal site, leaves it there, inheriting nothing from the workspace: it belongs to its direct owners, or, when it has none, to the owner of the workspace (the account of the installation in a team site, the owner of the drive in a personal site), and a warning is logged.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO).
- Why: the members of a drive reach the documents of its workspace, so a document that leaves the drive leaves the workspace too.
- Scope: moves of the pointer. A document moved from a drive to another goes to the personal site of its creator, not to the workspace of the other drive.

## 2026-12-29, [Product] A copy made in a shared drive is born in its workspace

- Decision: superseding the personal site of 2026-12-24 for copies made in a shared drive, such a copy goes to the workspace of the drive, at the grant of its pointer. A copy made elsewhere goes to the personal site of whoever copies.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO).
- Why: a Grist document made in a shared drive is born in the workspace of the drive (Crash-- (CTO), 2026-12-25), a copy included.
- Scope: the grant of a copy made in a shared drive.

## 2026-12-29, [Architecture] A grant delivered again does not move its document again

- Decision: the grant of a drive moves a document to the workspace of the drive when it is new, or when its move is still pending.
- Decided by: an agent session (Claude Code), 2026-12-29, to be confirmed by Crash-- (CTO).
- Why: the key of a copy can deliver its grant again, after a person moved the document within Grist. A first delivery whose move Grist refused still has to finish it.
- Scope: the grant route. A grant removed then posed again is new.

## 2026-12-29, [Product] Only its creator takes a document out of a drive

- Decision: a move of its pointer out of a shared drive, to a Drive or to another drive, is refused to anyone but the creator of the document. The side service puts the pointer back.
- Decided by: Crash-- (CTO), 2026-12-30
- Why: Docs refuses this move to the owner of the drive and to its editors. An owner named explicitly on the document may move it in Docs and not here.
- Scope: moves made by a person. In the drive of an organization nobody acts, as before.

## 2026-12-30, [Product] A drive whose removal is late stops when Grist learns of it

- Decision: completing the decisions of 2026-12-25, when an event that can only follow the removal of a drive comes first, the workspace goes back to the owner alone at once: a newer `drive.restored` on a live drive revokes it, and a new drive on the same root takes the workspace after giving it back to the owner, unless the old drive is already revoked.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: the events of a drive are retried and arrive out of order, and the late removal changes nothing any more.
- Scope: the restore route and the creation of a drive on a root Grist already knows.

## 2026-12-30, [Product] A document its creator cannot have back follows it into the other drive

- Decision: superseding, for this case only, the Scope of "A document moved out of a drive leaves its workspace" and, in "A document enters or leaves a drive workspace under its lock" (both 2026-12-29), that only the creator moves a document in: a document moved from a drive to another, which Grist cannot move back to its creator, goes to the workspace of the drive it enters, moved by the account that owns that workspace.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: left in the workspace of the drive it came from, it would be deleted with that drive, while the members of the other drive use it.
- Scope: a creator who can have the document back still gets it in her personal site. The document stays in the old workspace, cut from it, when the drive it enters has no live workspace at that moment, or has one in a site whose owner Grist does not let move it; nothing tries again later.

## 2026-12-30, [Product] The members of a drive without organization are direct users of its workspace

- Decision: applying "One workspace of Grist per shared drive" (2026-12-24, decided by Crash-- (CTO)), by which the members of a drive find its workspace in their own personal site: in the personal site of an owner, the members of a drive are also direct users of its workspace, editors or viewers as their role in the drive. They are taken off when they leave the drive, when it ends and when it goes to the trash. The owner keeps her role.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO), for the means.
- Why: Grist lists the workspaces of a personal site to its direct users only, not through teams.
- Scope: personal sites only; this completes "the teams of the drive are its only way in" of the 2026-12-24 entry.
- Limit: the owner sees the members as direct collaborators of the workspace and can change them until the next event about its members. A share she makes by hand on that workspace, with a member or a former member, is replaced. A drive that already has its workspace catches up at its next state. `GRIST_DEFAULT_PRODUCT` stays at `Free`, the server default. With a product that limits workspace sharing, only the listing is lost: Grist's refusal is logged, and teams, accesses and removals still apply.

## 2026-12-30, [Product] A document waits for the workspace of the drive it moved to

- Decision: superseding "nothing tries again later" of "A document its creator cannot have back follows it into the other drive" (2026-12-30): its move into the drive it arrived in stays due, and each state of that drive tries it again, as for a document created before the workspace.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: left in the old workspace, it would be deleted with the old drive.
- Limit: until that move is made, the document is deleted with the drive it left. This is the case when the drive it arrived in gets no workspace in time, or Grist does not let it in, as it may with a drive in another site or without organization. A warning with the ids is logged at the deletion. A move still due is also tried when a person has moved the document by hand in Grist meanwhile, at the next state of the drive it is due to.

## 2026-12-30, [Product] The workspace of a root goes to the more recent drive

- Decision: a drive Grist is told of for the first time, on a root that already has a drive as recent or more recent, gets no workspace: it is recorded as removed. The drive in place keeps its workspace. This completes "A drive whose removal is late stops when Grist learns of it": a new drive takes the workspace of a root only from a less recent one.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: a root goes to one drive after another, and the events of the earlier one can come last.
- Limit: no state of a drive carries its creation date, so the earliest date of its states stands for it (`twake_drives.made_at`), from the one that made its workspace. A drive whose creation was lost looks as recent as the first state received, and a drive dated before it on the same root then gets no workspace for good. A drive refused while a newer one was dated by its first state stays refused when that one's creation comes later and older. Drives recorded before the column have no such date and are treated as older. Two drives of one root told at the same moment are not serialized.

## 2026-12-30, [Product] A deleted drive of an organization goes to the trash of Grist

- Decision: when a drive of an organization is deleted, its workspace goes to the trash of Grist, and all its members lose access, the documents they created in it included. Grist empties its trash after 30 days.
- Decided by: Crash-- (CTO), 2026-12-30
- Scope: drives of an organization. The purge is that of Grist (`app/gen-server/lib/Housekeeper.ts`, `AGE_THRESHOLD_OFFSET`).

## 2026-12-30, [Architecture] How Grist knows a drive of an organization, and applies its end

- Decision: Grist records the kind of a drive (`twake_drives.of_organization`). The `org_drive` the stack gives in the state of a drive (linagora/cozy-stack#5773) wins, at any time. Without it, the kind is derived when the drive is made, with the test the stack makes (of an organization when the slug of the owner instance is the id of the organization). A drive that gets no workspace is recorded with its kind the same way. An `org_drive` that is not a boolean is refused (400). The accesses of an organization drive are taken off at the first message of its end, whichever of `drive.removed`, the empty list of members or the trash of its folder arrives first. A restoration received on a drive still live, and a root shared again before the removal of its old drive, are read as ends of that drive too. Its workspace, restored from the trash, has no member; destroyed, it is deleted.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: no member owns the drive of an organization, and the messages of its end come in any order. Its workspace goes to the trash of Grist because Grist follows Drive, where the folder of a deleted drive goes to the trash.
- Scope: a drive of a person is under the decision of 2026-12-26. The column is added at start. To go back, deploy the previous code, which ignores it, then `ALTER TABLE twake_drives DROP COLUMN IF EXISTS of_organization`.
- Terms: an organization drive is one recorded `of_organization`. It is not the same as a site without owner (a team site), where the workspace of a drive of a person may be too. "In an organization", about the documents left behind, means a team site: the account of the installation cuts the document of a drive of a person there as well, which changes nobody's access.
- Supersedes, for an organization drive: "goes back to the owner alone" of "A drive whose removal is late stops when Grist learns of it". There is no owner, so the workspace goes back to nobody.
- Limit: the workspace goes to the trash of Grist on `drive.removed` only. When that message is lost, the accesses are still taken off by the empty member list, and the workspace stays out of the trash.
- Limit: `of_organization` is null for the drives recorded before the column, until an `org_drive` fills it, and for a removal received before any workspace.
- Limit: on a root shared again, the documents that come with the workspace lose the direct accesses of their creators: the first drive is over, so its documents go back to its owner, or to nobody for an organization drive.

## 2026-12-30, [Architecture] The end of a drive of a person leaves its owner an access of her own

- Decision: the ended state of a drive of a person lists no member and names its owner apart (`owner`, linagora/cozy-stack#5773). When the empty list takes her off the teams of the drive, she gets a direct access to the documents that carried the drive, with the role of the drive, and its workspace in a team site. This is done once: a later state gives back nothing she lost since. An `owner` named with members, or with an organization drive, is ignored.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: the drive is over, so nobody reaches a document through it, and the pointers of its folder are personal ones again.
- Scope: drives of a person. A state without `owner`, from an older stack, is applied as before.

## 2026-12-30, [Architecture] An owner unknown at the removal of her drive gets it from the ended state

- Decision: when `drive.removed` could name no owner (team site, no `owner_email`, instance unknown), the ended state that names her gives her the workspace and takes off the others' direct accesses, as the removal would have. An owner no list of members ever named gets it too. This is done once.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: the ended state is the first message that says who owns the drive.
- Scope: drives of a person that are no longer live. Docs differs here: an owner no list ever named gets nothing from the end of her drive there (an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO)).

## 2026-12-30, [Architecture] A kind told after the end of a drive is applied

- Decision: a removal that says `org_drive` for a drive already revoked or in the trash takes its accesses off again, as for a drive of an organization, the workspace of a recorded `owner_email` included.
- Decided by: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: a drive made without its kind may have been treated as one of a person at its removal.
- Scope: `POST /twake-service/drives/:sharing_id/remove`. A restoration reads no `org_drive`: it applies the kind recorded.

## 2026-12-30, [Product] The public links of an organization drive end with it

- Decision: when a drive of an organization ends, the public links of its Grist documents are closed.
- Decided by: Crash-- (CTO), 2026-12-30.
- Scope: organization drives, Grist documents only.

## 2026-12-30, [Architecture] How the public links of an organization drive are closed

- Decision: applying "The public links of an organization drive end with it", the links of the documents of the workspace of the drive are closed by `drive.removed`, and by the two other ends read in "How Grist knows a drive of an organization, and applies its end": a restoration received on a drive still live, and a root shared again. A restoration from the trash does not reopen them.
- Decided by: a restoration from the trash does not reopen them: Crash-- (CTO), 2026-12-31. The rest: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: the drive has no owner and no member left to manage them.
- Limit: a document that only has the grant of the drive, and lives elsewhere, is not concerned. A drive whose kind is not known is treated as a drive of a person.
- Limit: the empty list of members leaves the links, as a drive still shared whose members all left sends one too. At the end of a drive the revocation closes them: the side service tries it again when Grist fails, then at its nightly pass for a drive whose documents have pointers.

## 2026-12-30, [Product] The forms of an organization drive end with it

- Decision: when a drive of an organization ends, the published forms of its Grist documents are unpublished, on the same documents as its public links.
- Decided by: Crash-- (CTO), 2026-12-30.
- Scope: organization drives, Grist documents only.

## 2026-12-30, [Architecture] How the forms of an organization drive are unpublished

- Decision: applying "The forms of an organization drive end with it", each form is unpublished in its document, as Unpublish does it in Grist: the share and the form stay, and whoever may edit the document can publish it again. The documents are the ones the closing of the public links reads, those in the trash of Grist too, found by the shares Grist keeps in its home database. They are queued in the transaction of the end, under the drive that ends, then opened one at a time once it is committed, by the server, with no transaction held while one opens. A document that fails does not stop the others. On a removal, an ended state or a restoration, the answer is then a 503: the side service sends the event again, and the replay only does the documents left. A root shared again makes its new drive whatever the forms of the old one do: the new drive gets its usual answer, and what is left waits for the next end the old drive is told, its removal or its ended state, which the night pass asks the stack for again while the old drive has a grant; otherwise they stay published. A restoration from the trash does not publish them again.
- Decided by: a restoration from the trash does not publish them again: Crash-- (CTO), 2026-12-31. The rest: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: the published state lives in the document; taking off the share in the home database alone would be put back by Grist at the next opening of the document.
- Cost: one opening of each document of the drive with a published form, under a second for a small document. A document the end opened is closed once its forms are, unless it was open before or someone opened it meanwhile: the memory of Grist does not grow with the number of documents. The side service waits 30 s per call: a drive with many such documents may take several deliveries of its end, each one going on from where the last stopped.
- Limit: a document deleted since its end is not opened, as opening it would make an empty one.
- Limit: a document that never opens keeps its form published, and the event of the end goes to the dead letter queue after its tries.
- Limit: on a root shared again, a form left for the old drive and published again since in the new one is unpublished when the old drive's next end comes.

## 2026-12-28, [Architecture] A member of a drive is recognised by their instance, then by their e-mail

- Decision: a member of a shared drive is matched by the host of their instance, then by their e-mail when one of the two has no instance; a member without an e-mail gets the documents too, and an e-mail never gives access to the account of another instance. A removal takes the row of its e-mail and leaves the one the same instance has under another e-mail. An e-mail told on another instance takes the access of the former one. The address of an instance is never given to another person, so the row of a member stands for one person only.
- Decided by: the instance, then the e-mail, and the removal of each revoked e-mail: Crash-- (CTO), [linagora/cozy-stack#5754](https://github.com/linagora/cozy-stack/pull/5754#issuecomment-8163047182) and [linagora/cozy-stack#5768](https://github.com/linagora/cozy-stack/pull/5768). The e-mail told on another instance: an e-mail is unique, Crash-- (CTO), 2026-12-30. The address never given again: Crash-- (CTO), 2026-12-30.
- Why: a member invited by their Twake address alone has no e-mail, and an e-mail is unique: told on another instance, it is the same person, who changed instance.
- Scope: the grants of shared drives in the Grist extension and the tables that record their members.
- Limit: the address of an instance is treated as fixed, a change of it is not handled (Crash-- (CTO), 2026-12-30). If one changes, a drive that names its person at the new address gives her nothing while Grist knows her at the former one, since her e-mail is then that of an account on another instance. Once she has signed in at the new address, she gets the documents of that drive at its next full list, or at the next user event that names her there. A drive that still names her at the former address gives her nothing once she has signed in at the new one.

## 2026-12-30, [Architecture] Grist keeps the e-mails a person left and reads every member list at the current one

- Decision: the route `POST /twake-service/users/email/` (`previous_email`, `email`, `as_of`) moves the account of a person to her new e-mail, as the core's own change of e-mail does, and moves her rows of drives and groups with it. The table `twake_email_changes` keeps each e-mail left, with the one taken and its date, and every member list or change read afterwards is read at the current e-mail. A change older than the one known is ignored, so a replay changes nothing, and a change back to a former e-mail makes it current again. Once the change is recorded, the sessions open under the former e-mail take the new one, so the person stays signed in; if the session store fails, the change stays, a warning is logged, and she sees her documents once she signs in again. When the new e-mail already has another account, the route answers 409 and writes nothing.
- Decided by: Docs, Grist and the drives follow a change of e-mail, announced by the existing member updated message (`b2b.member.updated`), which carries the former e-mail (`previousEmail`); an e-mail is held by one person at a time, and an instance address is never given again: Crash-- (CTO), 2026-12-30. The table, the routes, the change of the open sessions, the 409 on an account creation at a former e-mail and the limit below: an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO).
- Why: the lists of the drives and the groups come from other services, and one sent before the change, or replayed after it, still names the former e-mail: read as it is, it would make an account at that e-mail and take the access away from the person.
- Limit: an account creation whose e-mail leads through a change to the account of another person (another instance, or none known on either side) is refused (409), logged, and writes nothing. What to do then is not decided yet. The `sub` is not compared: Grist keeps the one the SSO gives at each sign-in, which need not be the identifier of the directory. An account creation at a current e-mail is taken whatever its `sub`.
- Limit: an account already at the new e-mail is never merged: the change answers 409 and writes nothing. What to do then is not decided yet.
- Limit: a request on a session still at the former e-mail, between the change and the rename of the sessions or after a failed rename, makes an empty account at the former e-mail; the person sees her documents again once she signs out and in. A later change back to that e-mail then gets the 409.
- Limit: the teams of a drive tied again after an account creation are not serialised with a change of e-mail. What to do is not decided yet.
- Limit: once a change is known, a removal that names the former e-mail alone takes the person out of the drive under the new one too, even when the drive also listed both: the removal wins, and the next full list gives the access back.
- Limit: the members a grant was last reported with keep the former e-mail, so the documents of a source are reported once more at its next list.
- Scope: the members of shared drives and groups, the owner named at the end of a drive and the one a drive is recorded with, the creation of an account (`POST /twake-service/users/`), which finds her account at the current e-mail, the author of a gesture or a copy, and the members of the team sites, which an event retried after the change may still name at the former e-mail, read at the current e-mail; the date of the last change about a person in a site moves to the new e-mail with her. Only the routes of the side service (`/twake-service/`) read the table; a route a person calls in her session never does, so whoever types a former e-mail neither learns the new one nor gives an access to someone she did not name (an agent session (Claude Code), 2026-12-30, to be confirmed by Crash-- (CTO)).

## 2026-12-31, [Product] The e-mail of a person never changes and is never given to another person

- Decision: the e-mail of a person never changes, and a new address becomes an alias of the person. The e-mail of a deleted account is never given to another person: it is blocked, and active again if the same person comes back.
- Decided by: the e-mail of a person never changes, a new address becomes an alias; the e-mail of a deleted account is never given to another person, it is blocked and active again if the same person comes back: Crash-- (CTO), 2026-12-31.
- Why: Grist finds an account by its e-mail, so the account at an e-mail stays that of the same person.
- Open: the form of the alias.
- Scope: the accounts of Grist and the members of drives, groups and team sites, all read by e-mail.

## 2027-01-02, [Product] A person who leaves an organization is disabled in Grist until she comes back

- Decision: superseding the scope of "A deleted organization empties its site and keeps it" (2026-12-24): a person who leaves an organization, or whose organization is deleted, has her account disabled in Grist: while she is away she keeps none of her documents, yet nothing is deleted, so her documents, her roles and the shares she gave or was given wait for her return. Grist shows her the reason `account disabled by the organization`. When she comes back with the same e-mail, her account is enabled again and she finds everything as it was, the workspace of a drive she no longer shares included, as long as that drive still exists. An organization that has no site in Grist disables and enables the account the same way.
- Decided by: the documents belong to the e-mail the organization gave, and the person who leaves keeps none of them; the workspace of a drive she no longer shares is hers again at her return if she still has that drive: Crash-- (CTO), 2027-01-02. Everything kept for her return, the same rule for a deleted organization and for an organization without a site, and the reason shown: an agent session (Claude Code), 2027-01-02, to be confirmed by Crash-- (CTO).
- Why: the documents stay at the e-mail of the organization, and none goes to the account of the installation.
- Scope: the team sites of the organizations, and the account of the person in the whole of Grist, her personal site included. A person belongs to one organization only, so her departure from it leaves her in no other site.

## 2027-01-02, [Architecture] How a person leaves a site and comes back

- Decision: applying "A person who leaves an organization is disabled in Grist until she comes back", a departure deletes only her membership of the site, if she has one, and disables her account with the reason `account disabled by the organization`, in the transaction that dates the change; an account already disabled keeps its own reason. A return adds her membership through Grist's change of rights and enables her account only when it carries that reason, so an account an administrator of Grist disabled stays disabled. A member still disabled by a departure counts as away, so the next list that holds her finishes a return cut midway, and a departure or a list without her still takes her membership. The deletion of an organization disables its members and marks its site in one transaction. Without a site, a departure or a return is dated as with one and only disables or enables the account, and the answer stays `404 no_site`.
- Decided by: an agent session (Claude Code), 2027-01-02, to be confirmed by Crash-- (CTO).
- Why: Grist's own change of rights gives what she owns to the account of the installation and takes her other roles, while a disabled account is already blocked by Grist itself.
