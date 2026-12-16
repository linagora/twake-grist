-- Copied from migrations/workplace_locator.sql of linagora/twake-workplace-common-settings at v0.0.12:
-- the service does not migrate its database on start.
CREATE TABLE IF NOT EXISTS "workplace_locator" (
	"email" text PRIMARY KEY NOT NULL,
	"workplace_fqdn" text NOT NULL
);
