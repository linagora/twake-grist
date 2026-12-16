# Stack grist-drive

A throwaway Twake Workplace around Grist, to try Grist in Drive by hand and run the tests that need a real stack: Grist built with the `ext/` of this repository, its side service, cozy-stack with the pointers of the apps, Drive, LemonLDAP, OpenLDAP, ldap-rest, the workplace locator, RabbitMQ. Ports 4680 to 4689. The CI does not start it.

## What it needs

- A cozy-stack binary built from a branch that has the pointers of the apps (`deploy/docs-in-drive-dev` of linagora/cozy-stack), in `COZY_BIN_DIR`. The story « S3 race » also needs a cozy-stack that dates a pointer by its move, not merged yet: it fails on that branch.
- A build of Drive that reads the pointers (`drive.docs-v2.enabled`), in `DRIVE_BUILD_DIR`. Its checkout, next to this repository as `twake-drive`, also gives Playwright to `scripts/accept-drives.cjs`.
- A checkout of linagora/twake-grist-side-service (`SIDE_SERVICE_DIR`) and one of linagora/twake-workplace-docker for the LemonLDAP template (`LEMONLDAP_TEMPLATE`).
- The image of Grist with the extension: `./build.sh` at the root of this repository.

The defaults are in `.env.example`. Hosts live under `STACK_DOMAIN` (`g.127.0.0.1.nip.io`), which must resolve every subdomain to `STACK_BIND`.

## Start it

```bash
./init-env.sh            # .env (random secrets, settings), LemonLDAP and RabbitMQ config, test.env
docker compose up -d
./setup.sh               # instances, flags, contacts, shared drives, user.created, groups
```

Give other settings through the environment the first time: `STACK_DOMAIN=… STACK_BIND=… ./init-env.sh`. A new run of `init-env.sh` renews the OIDC signing keys: restart lemonldap and grist after it.

OpenLDAP keeps its data in its container: a recreated openldap loses the groups. Run `./setup.sh` again; the groups come back under new ids, and a grant given to an old one makes the night pass (F4) fail until its `b2b.group.deleted` is published (`scripts/rabbit-publish.sh`).

- Grist: `http://grist.g.127.0.0.1.nip.io:4681`
- Drive of alice: `http://alice.g.127.0.0.1.nip.io:4680`
- SSO: `http://auth.g.127.0.0.1.nip.io:4682` (password `USER_PASSWORD` of `.env`)
- RabbitMQ: `http://127.0.0.1:4684`

## Tests

- From this folder, the stories of Docs in Drive (C1, P1, R1…) played with Grist: `node --env-file=test.env --test --test-concurrency=1 e2e/*.test.ts`
- From the root of the repository, the tests of the extension against the stack: `node --env-file=stack/test.env --test --test-concurrency=1 test/stack/*.test.ts`
