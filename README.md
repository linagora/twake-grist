# twake-grist

Grist for Twake Workplace: grist-core built with the `ext/` of this repository, which adds what Drive and the side service need without changing the files of Grist.

Licensed under the GNU Affero General Public License v3.0; grist-core, under the Apache License 2.0 (see `NOTICE`).

- `GRIST_CORE_SHA`: the commit of grist-core the image is built from (v1.7.23).
- `./build.sh [tag]`: builds `twake-grist:<tag>`.
- `manifest/`: the cozy app `gristng` (pointers of Grist, the routes that open and create them, the SHARE intent).

## What ext/ adds

The extension speaks the contract of the app `twake` of Docs, so that the side service reads both alike. A document of Grist has no sub-pages: the tree of a document is the document alone.

- Events: the changes of a document are published as CloudEvents `com.twake.grist.*` on the `activity` exchange of `TWAKE_AMQP_URL`, after the change: `document.created|updated|trashed|restored|deleted` (by `id`, with `creator`), `access.updated|deleted` (one per person, with her `sub` and instance). A publish that fails is logged.
- A rename, trash or restore made in Grist dates its field, so that an older gesture from Drive does not undo it.
- Routes of the side service, bearer `TWAKE_ADMIN_TOKEN` (closed when it is not set), never published:
  - `POST /twake/users/`: a person made in advance, with her `sub`, instance and organization;
  - `GET /twake/users/`: every person the Workplace knows;
  - `POST /twake/entry-points/`: the documents of up to 200 people (`people`, `instances`, `within`);
  - `GET /twake/documents/:id/`: a document, its owners and its people;
  - `POST /twake/documents/:id/gestures/apply/`: title, trash, restore, dated (409 when older); a move between drives is refused until the groups of Grist (403);
  - `POST /twake/documents/:id/grants/`: uses the proof of a creation from Drive up;
  - `/twake/grants/…`: Grist has no grants yet, every source has none;
  - `POST /twake/documents/:id/copies/`: not made yet (404).
- Routes of the browser, under `/twake-ui/` (published):
  - `GET /twake-ui/new?instance=&dir_id=`: "Create > Grist" from a folder of Drive. The page posts to `POST /twake-ui/api/documents` from Grist itself (origin and `X-Requested-With` checked): the document goes in the Home workspace of the personal site, and its created event carries the folder and a creation proof;
  - `GET /twake-ui/api/session`: the id token of the SSO, the e-mail and the instance of the person, for the Twake bar and the share page; 401 when the id token is about to expire;
  - `GET /twake-ui/api/documents/:id/accesses`: the accesses of a document, for anyone who has it (Grist gives them whole to owners only);
  - `GET /twake-ui/share/`: the share dialog, the service of the intent SHARE that Drive frames (`frame-ancestors`: `TWAKE_SHARE_FRAME_ANCESTORS`, none when it is not set);
  - `/twake-ui/static/`: the front (`bar.js`, `share.js`).

Grist keeps the claims listed in `GRIST_IDP_EXTRA_PROPS` (`sub,workplaceFqdn,organizationId`) at each login. The state of the extension (`twake_gestures`) is made at startup, on Postgres only.

## Front

`front/`: the Twake bar, loaded by Grist on all its pages (`GRIST_INCLUDE_CUSTOM_SCRIPT_URL=/twake-ui/static/bar.js`), and the share dialog, made with the share components of twake-mui. `build.sh` builds them into `ext/assets`, which the image keeps.

## Tests

- `npm run test:unit`
- `npm run test:stack`: against a running stack of Grist with a Workplace, named by the environment (`STACK_ENV`, `GRIST_URL`, `AUTH_URL`, `INSTANCE_SUFFIX`, `RABBIT_API`, see `test/stack/helpers.ts`).
- `cd front && npx vitest run`
