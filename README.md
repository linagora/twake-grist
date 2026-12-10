# twake-grist

Grist for Twake Workplace: grist-core built with the `ext/` of this repository, which adds what Drive and the side service need without changing the files of Grist.

Licensed under the GNU Affero General Public License v3.0; grist-core, under the Apache License 2.0 (see `NOTICE`).

- `GRIST_CORE_SHA`: the commit of grist-core the image is built from (v1.7.23).
- `./build.sh [tag]`: builds `twake-grist:<tag>`.

## What ext/ adds

- Events: the changes of a document (created, renamed, trashed, restored, deleted, access changed) are published as CloudEvents `com.twake.grist.*` on the `activity` exchange of `TWAKE_AMQP_URL`, after the change. A publish that fails is logged.
- `POST /twake/users/` (bearer `TWAKE_ADMIN_TOKEN`): a person made in advance, with her `sub`, instance and organization.
- `GET /twake/new?instance=&dir_id=`: "Create > Grist" from a folder of Drive. The document goes in the Home workspace of the person, and its created event carries the folder.

Grist keeps the claims listed in `GRIST_IDP_EXTRA_PROPS` (`sub,workplaceFqdn,organizationId`) at each login.

## Tests

- `npm run test:unit`
- `npm run test:stack`: against a running stack of Grist with a Workplace, named by the environment (`STACK_ENV`, `GRIST_URL`, `AUTH_URL`, `INSTANCE_SUFFIX`, `RABBIT_API`, see `test/stack/helpers.ts`).
