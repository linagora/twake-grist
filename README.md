# twake-grist

Grist for Twake Workplace: grist-core built with the `ext/` of this repository, which adds what Drive and the side service need without changing the files of Grist.

Licensed under the GNU Affero General Public License v3.0; grist-core, under the Apache License 2.0 (see `NOTICE`).

- `GRIST_CORE_SHA`: the commit of grist-core the image is built from (v1.7.23).
- `./build.sh [tag]`: builds `twake-grist:<tag>`.
- `manifest/`: the cozy app `gristng` (pointers of Grist, the routes that open and create them, the SHARE intent).

## What ext/ adds

The extension speaks the contract of the app `twake` of Docs, so that the side service reads both alike. A document of Grist has no sub-pages: the tree of a document is the document alone.

- Events: the changes of a document are published as CloudEvents `com.twake.grist.*` on the `activity` exchange of `TWAKE_AMQP_URL`, after the change: `document.created|updated|trashed|restored|deleted` (by `id`, with `creator`), `access.updated|deleted` (one per person, with her `sub` and instance), `grant.created|updated|deleted` (with the members it gives the document). An event the broker does not take waits in an outbox file (`TWAKE_OUTBOX_FILE`, by default `twake-outbox.jsonl` in `GRIST_INST_DIR`) and is sent again, in order.
- Grants: a shared drive or a group of an organization reaches a document through two team groups of Grist (writers, readers) tied to the groups of the document. Grist still decides who gets in, and the strongest role wins. Grist rebuilds the groups of a document when its owner limits what it inherits or moves it to another workspace; the extension ties the teams back right after. A document deleted for good leaves its drives.
- A rename, trash or restore made in Grist dates its field, so that an older gesture from Drive does not undo it.
- Routes of the side service, bearer `TWAKE_ADMIN_TOKEN` (closed when it is not set), never published:
  - `POST /twake-service/users/`: a person made in advance, with her `sub`, instance and organization; she joins the site of her organization when it exists, dated by `at` like the member routes;
  - `PUT|GET|DELETE /twake-service/sites/:organization/`: the team site of an organization of the Workplace, made by the account of the installation (`GRIST_DEFAULT_EMAIL`), renamed, read with its members, or emptied and marked when the organization is deleted;
  - `PUT|POST /twake-service/sites/:organization/members/`: its members by e-mail, whole (`PUT`, read at `as_of`) or who joined and who left (`POST`, at `at`), as `members` of the site, who see no document by it; a change older than the last one about a person is ignored. Without a site, every route but the `PUT` that makes it answers 404 `{"reason":"no_site"}`;
  - `GET /twake-service/users/`: every person the Workplace knows;
  - `POST /twake-service/entry-points/`: the documents of up to 200 people (`people`, `instances`, `within`);
  - `GET /twake-service/documents/:id/`: a document, its owners, its people (members of a grant marked `managed`) and its grants;
  - `POST /twake-service/documents/:id/gestures/apply/`: title, trash, restore and move between drives, dated (409 when older); a move by the owner only, or proven by a drive the document is in;
  - `POST|DELETE /twake-service/documents/:id/grants/…`: a grant posed with the proof of a creation from Drive or the key of a copy made in Drive (409 when the document was moved since), or taken back;
  - `/twake-service/grants/…`: the grants of a source, and its members, whole (`PUT`, 409 when older) or changed (`POST`);
  - `POST /twake-service/documents/:id/copies/`: a copy in the personal site of whoever copies, once per key; refused when she has no role of her own, or when the access rules of the document keep part of it from her (as the download of Grist).
- Routes of the browser, under `/twake/` (published):
  - `GET /twake/new?instance=&dir_id=`: "Create > Grist" from a folder of Drive. The page posts to `POST /twake/api/documents` from Grist itself (origin and `X-Requested-With` checked): the document goes in the Home workspace of the personal site of the person, and its created event carries the folder and a creation proof;
  - `GET /twake/open/:id`: the address a pointer opens; it leads to the document in its site (Grist sends `/doc/<id>` to the merged site, which does not find a document of a team site);
  - `GET /twake/api/session`: the id token of the SSO, the e-mail and the instance of the person, for the Twake bar and the share page; 401 when the id token is about to expire;
  - `GET /twake/api/documents/:id/accesses`: the accesses of a document, for anyone who has it (Grist gives them whole to owners only), with its drives and their members, and its groups by their number of members. The id may be the urlId Grist puts in its addresses;
  - `POST|PATCH|DELETE /twake/api/documents/:id/grants/…`: an owner shares with a group of her organization, from Grist itself; the group is checked with the side service (`TWAKE_SIDE_SERVICE_URL`, `TWAKE_SIDE_SERVICE_TOKEN`);
  - `GET /twake/api/groups/:organization/:id/member-count`: how many people a group of her organization holds, as the directory counts them through the side service, for the suggestions of the share dialog;
  - `GET /twake/share/`: the service of the intent SHARE that Drive frames (`frame-ancestors`: `TWAKE_SHARE_FRAME_ANCESTORS`, none when it is not set). It frames the document in its site with `?twake-share=1`, where the bar script opens the share dialog of Grist, and cancels the intent when the dialog closes;
  - `/twake/static/`: the front (`bar.js`, `share.js`).

Grist keeps the claims listed in `GRIST_IDP_EXTRA_PROPS` (`sub,workplaceFqdn,organizationId`) at each login. The state of the extension (`twake_gestures`, `twake_sources`, `twake_source_members`, `twake_grants`, `twake_copies`, `twake_sites`, `twake_site_members`) is made at startup, on Postgres only.

Before deploying an image with `/twake-service/`, change the ingress so that it does not publish `/twake-service/`. While the old image still runs, keep `/twake/` hidden too, then publish `/twake/` once the new image is up.

Set `GRIST_DEFAULT_EMAIL=admin@twake.app`, an account nobody signs in with, which owns every site. Set `GRIST_ORG_CREATION_ANYONE=false` and `GRIST_PERSONAL_ORGS=true`: only the side service makes team sites, and a personal account keeps her personal site. Leave `GRIST_SINGLE_ORG` unset, and `GRIST_DEFAULT_PRODUCT` at `Free`, the server default: with a product that limits workspace sharing, a drive without organization only loses its listing for its members.

## Front

`front/`: the Twake bar, loaded by Grist on all its pages (`GRIST_INCLUDE_CUSTOM_SCRIPT_URL=/twake/static/bar.js`), and the page of the intent SHARE. `build.sh` builds them into `ext/assets`, which the image keeps.

On the platform, the bar script also:

- hides where Grist chooses the language and the theme (the theme card of the account page, the high contrast theme): Workplace chooses them, as for Docs;
- completes the share dialog of Grist ("Manage users"), on the page of a document: the contacts of the person in the Workplace (`/contacts/suggest`, Common Contacts) above its e-mail field, the drives and groups that hold the document under its people, and for an owner, a field that shares with a group of the organization and a way to take a group away;
- on a document framed with `?twake-share=1`, opens that dialog and tells the page of the intent when it is open and when it is closed.

All of it relies on the test ids of Grist 1.7.23: check them on each upgrade.

## Tests

- `npm run test:unit`
- `npm run test:stack`: against a running stack of Grist with a Workplace, named by the environment (`STACK_ENV`, `GRIST_URL`, `AUTH_URL`, `INSTANCE_SUFFIX`, `RABBIT_API`, `GRIST_PSQL`, see `test/stack/helpers.ts`).
- `cd front && npx vitest run`
- `test/image/`: run by the CI inside the built image, for what the extension reads of grist-core without an interface.
