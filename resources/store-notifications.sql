-- Bundle-only provisioning: run by the provision_store job (task create_notifications_tables).
--
-- In-app notifications (#101, docs/data-model.md): notifications and
-- notification_actions. A notification is a reference only: no free text.
-- The reviewer's questions and the provider's answer stay on the source
-- action and are read when the recipient views the list.
--
-- Retention (#147, unresolved): kept indefinitely like every other
-- application table until #147 decides. That default is not IRS approval.
SELECT assert_true(:catalog_name RLIKE '^[A-Za-z_][A-Za-z0-9_]*$', 'catalog_name must be a plain identifier');
SELECT assert_true(:schema_prefix RLIKE '^([A-Za-z_][A-Za-z0-9_]*)?$', 'schema_prefix must be empty or a plain identifier');
USE CATALOG IDENTIFIER(:catalog_name);
CREATE SCHEMA IF NOT EXISTS IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications');

CREATE TABLE IF NOT EXISTS IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notifications') (
  id STRING NOT NULL COMMENT 'UUID: a follow-on ID of the source action',
  recipient_principal_id STRING NOT NULL COMMENT 'The one person it is for: the provider, or one reviewer-group member from the membership snapshot at write time',
  kind STRING NOT NULL COMMENT 'See the CHECK constraint; adding a kind is a constraint edit, not a table change',
  stage STRING NOT NULL COMMENT 'The review stage sent back from, or returned to',
  source_record_id STRING NOT NULL COMMENT 'The source record UUID (the onboarding request)',
  source_action_id STRING NOT NULL COMMENT 'The action that caused it; its note or payload holds the text shown',
  actor_principal_id STRING NOT NULL COMMENT 'Who took the source action; never the recipient',
  actor_app STRING NOT NULL COMMENT 'Which identity wrote the source action (ADR-0008 decision 5)',
  created_at TIMESTAMP NOT NULL,
  CONSTRAINT notifications_pk PRIMARY KEY (id)
)
COMMENT 'One row per recipient per source action. Append-only; no free text.'
TBLPROPERTIES ('delta.feature.catalogManaged' = 'supported');

CREATE TABLE IF NOT EXISTS IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notification_actions') (
  action_id STRING NOT NULL COMMENT 'UUID',
  notification_id STRING NOT NULL,
  action STRING NOT NULL COMMENT 'Past-tense verb: see the CHECK constraint',
  record_version BIGINT NOT NULL,
  actor_principal_id STRING NOT NULL COMMENT 'The recipient who read it',
  actor_display STRING NOT NULL,
  actor_app STRING NOT NULL,
  occurred_at TIMESTAMP NOT NULL,
  idempotency_key STRING NOT NULL,
  caused_by_action_id STRING,
  note STRING,
  payload STRING,
  command STRING,
  command_hash STRING,
  expected_effects STRING,
  result STRING,
  CONSTRAINT notification_actions_pk PRIMARY KEY (action_id)
)
COMMENT 'One row per action on a notification: read. Append-only.'
TBLPROPERTIES ('delta.feature.catalogManaged' = 'supported');

-- Enums are CHECK constraints. Delta has no ADD CONSTRAINT IF NOT EXISTS, so
-- each is dropped and re-added, which also lets a later kind (EIR send-back
-- #85, access-request decisions #91) be one edit here. actor_app takes every
-- ActorApp (write-helpers.ts), so a job-written kind needs no change; a wider
-- CHECK holds for every existing row, so re-adding it on a provisioned store is safe.
ALTER TABLE IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notifications') DROP CONSTRAINT IF EXISTS notifications_kind;
ALTER TABLE IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notifications') ADD CONSTRAINT notifications_kind CHECK (kind IN ('onboarding-send-back', 'onboarding-response'));
ALTER TABLE IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notifications') DROP CONSTRAINT IF EXISTS notifications_actor_app;
ALTER TABLE IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notifications') ADD CONSTRAINT notifications_actor_app CHECK (actor_app IN ('tenant', 'staff', 'job', 'system'));
ALTER TABLE IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notification_actions') DROP CONSTRAINT IF EXISTS notification_actions_action;
ALTER TABLE IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notification_actions') ADD CONSTRAINT notification_actions_action CHECK (action = 'read');
ALTER TABLE IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notification_actions') DROP CONSTRAINT IF EXISTS notification_actions_actor_app;
ALTER TABLE IDENTIFIER(:catalog_name || '.' || :schema_prefix || 'notifications.notification_actions') ADD CONSTRAINT notification_actions_actor_app CHECK (actor_app IN ('tenant', 'staff', 'job', 'system'));
