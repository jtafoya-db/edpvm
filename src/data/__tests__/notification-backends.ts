/**
 * The two backends the notifications contract (#101) runs on, like
 * team-backends.ts:
 *
 * - `memory`: the memory adapter, as the app runs in local development;
 * - `delta`: the Delta adapter end to end — its HTTP transport, the API
 *   router, the transaction runner and the onboarding and notifications
 *   areas — over the SQLite fake warehouse built from the real DDL.
 *
 * Both get the same signed-in user, clock and group membership snapshot, and
 * must give the same results. The memory adapter reads the snapshot through
 * the memory reader. The Delta adapter reads it the way the deployed server
 * does: `configuredReviewerGroup` and the unscoped system reader's SQL over
 * the snapshot job's own tables (`membership.group_members`,
 * `membership.snapshot_runs`), which the harness writes from the test's
 * snapshot before every request. Nothing about the fan-out is injected.
 */
import { createDeltaStore, httpTransport } from "../adapters/delta";
import { createMemoryStore } from "../adapters/memory";
import type { MemoryNotificationState } from "../notifications/memory";
import {
  createMemoryGroupMembershipReader,
  type GroupMembership,
  type SnapshotRun,
} from "../group-membership";
import type { DataStore } from "../store";
import type { UserProfile } from "../types";
import { handleDeltaApiRequest, type DeltaApiDeps } from "../../server/delta/api.ts";
import { registerMembershipArea } from "../../server/delta/areas/membership.ts";
import { registerNotificationsArea } from "../../server/delta/areas/notifications.ts";
import {
  configuredReviewerGroup,
  registerOnboardingArea,
} from "../../server/delta/areas/onboarding.ts";
import type { SqlClient, SqlStatement } from "../../server/delta/sql-client.ts";
import { createRegistry, type Registry } from "../../server/delta/registry.ts";
import { createStoreNames } from "../../server/delta/sql-builder.ts";
import { createTransactionRunner } from "../../server/delta/transaction.ts";
import { createDeltaSnapshotCache } from "../../server/delta/snapshot-cache.ts";
import {
  createSqliteWarehouse,
  type SqliteWarehouse,
} from "../../server/delta/__tests__/sqlite-warehouse.ts";
import { makeSnapshot } from "./fixture";

export const NOTIFICATION_BACKENDS = ["memory", "delta", "delta-snapshot"] as const;
export type NotificationBackend = (typeof NOTIFICATION_BACKENDS)[number];

export interface NotificationHarness {
  store: DataStore;
  /** Every stored notification and read row, as the backend holds them. */
  storedRows: () => Record<string, unknown>[];
  /** Delta only: the warehouse, for a second app instance on the same store. */
  warehouse?: SqliteWarehouse;
  /** Delta only: the app's API, for checks on raw HTTP status. */
  fetch?: typeof fetch;
}

export interface NotificationHarnessOptions {
  currentUser: () => Promise<UserProfile>;
  now: () => Date;
  /** The deployment's EDP_ADMIN_GROUP_ID and what the snapshot job has written. */
  snapshot: () => {
    adminGroupId: string | undefined;
    rows: GroupMembership[];
    run: SnapshotRun | null;
  };
  /** Delta only: the surfaces this app serves (ADR-0008); both by default. */
  serves?: DeltaApiDeps["serves"];
  /** Delta only: share another harness's warehouse, as a second app on the same store. */
  warehouse?: SqliteWarehouse;
  /** Delta only: register test-only commands beside the real areas. */
  extraAreas?: (registry: Registry) => void;
}

export function createNotificationHarness(
  backend: NotificationBackend,
  options: NotificationHarnessOptions,
): NotificationHarness {
  if (backend === "memory") {
    const state: MemoryNotificationState = { rows: [], reads: [] };
    const store = createMemoryStore(makeSnapshot(), {
      currentUser: options.currentUser,
      now: options.now,
      reviewerGroup: () => {
        const { adminGroupId, rows, run } = options.snapshot();
        return {
          adminGroupId,
          reader: createMemoryGroupMembershipReader(rows, async () => ({ edpStaff: true }), run),
        };
      },
      notificationState: state,
    });
    return {
      store,
      storedRows: () => [...state.rows, ...state.reads] as unknown as Record<string, unknown>[],
    };
  }
  const warehouse: SqliteWarehouse =
    options.warehouse ??
    createSqliteWarehouse({
      files: [
        "store-admin.sql",
        "store-teams.sql",
        "store-onboarding.sql",
        "store-notifications.sql",
      ],
      now: options.now,
    });
  if (!options.warehouse) createSnapshotTables(warehouse);
  const names = createStoreNames("edp_test", "");
  const registry = createRegistry();
  registerOnboardingArea(registry, {
    reviewerGroup: configuredReviewerGroup(
      { catalog: "edp_test", schema: "membership" },
      () => options.snapshot().adminGroupId,
    ),
  });
  registerNotificationsArea(registry);
  registerMembershipArea(registry, { catalog: "edp_test", schema: "membership" });
  options.extraAreas?.(registry);
  const runner = createTransactionRunner({
    client: withArrays(warehouse.client),
    names,
    now: options.now,
    sleep: async () => undefined,
  });
  const snapshotCache =
    backend === "delta-snapshot"
      ? createDeltaSnapshotCache({
          tables: [
            { area: "notifications", schema: "notifications", table: "notifications" },
            {
              area: "notifications",
              schema: "notifications",
              table: "notification_actions",
            },
            { area: "onboarding", schema: "onboarding", table: "onboarding_requests" },
            {
              area: "onboarding",
              schema: "onboarding",
              table: "onboarding_request_actions",
            },
          ],
          pollIntervalMs: 60_000,
          maxStaleMs: 60_000,
          setTimer: () => undefined,
        })
      : undefined;
  let snapshotStarted = false;
  const deltaReader = runner.reader({ readId: "notification-contract-snapshot" });
  const snapshotReader = async <T extends object>(statement: SqlStatement): Promise<T[]> => {
    if (
      statement.statement.includes(" AS area, concat_ws('|',") &&
      statement.statement.includes(" AS version")
    ) {
      return [
        { area: "notifications", version: "notification-contract" },
        { area: "onboarding", version: "notification-contract" },
      ] as T[];
    }
    return deltaReader<T>(statement);
  };
  const deps: DeltaApiDeps = {
    registry,
    runner,
    names,
    serves: options.serves ?? ["tenant", "staff"],
    resolveUser: async () => {
      const user = await options.currentUser();
      return {
        principalId: user.principalId,
        displayName: user.name,
        email: user.email,
        isAdmin: user.isAdmin,
        onboardingReviewerRoles: [...(user.onboardingReviewerRoles ?? [])],
      };
    },
    requirePrivacyAcknowledgment: async () => undefined,
    ...(snapshotCache ? { snapshotCache } : {}),
  };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    writeSnapshot(warehouse, options.snapshot());
    if (snapshotCache) {
      if (!snapshotStarted) {
        await snapshotCache.start(snapshotReader, names);
        snapshotStarted = true;
      } else {
        await snapshotCache.reload(snapshotReader, names);
      }
    }
    return handleDeltaApiRequest(new Request(new URL(url, "http://edp.test"), init), deps);
  }) as typeof fetch;
  const store = createDeltaStore({
    transport: httpTransport(fetchImpl),
    accessStores: { currentUser: options.currentUser, now: options.now },
  });
  return {
    store,
    warehouse,
    fetch: fetchImpl,
    storedRows: () => [
      ...warehouse.query("SELECT * FROM notifications__notifications"),
      ...warehouse.query("SELECT * FROM notifications__notification_actions"),
    ],
  };
}

/** The snapshot job's two tables (resources/membership-schema.sql), as SQLite holds them. */
function createSnapshotTables(warehouse: SqliteWarehouse): void {
  warehouse.query(
    `CREATE TABLE "membership__group_members" (group_name TEXT, group_id TEXT, kind TEXT, domain TEXT, dataset_tag TEXT, managed_by TEXT, user_id TEXT, email TEXT, display_name TEXT, first_seen TEXT, last_seen TEXT, removed_at TEXT)`,
  );
  warehouse.query(
    `CREATE TABLE "membership__snapshot_runs" (run_id TEXT, started_at TEXT, ended_at TEXT, status TEXT, groups_expected TEXT, groups_read TEXT, unresolved_members TEXT, message TEXT)`,
  );
}

/** Replace the snapshot tables' rows with what the job would have written. */
function writeSnapshot(
  warehouse: SqliteWarehouse,
  { rows, run }: ReturnType<NotificationHarnessOptions["snapshot"]>,
): void {
  warehouse.query(`DELETE FROM "membership__group_members"`);
  warehouse.query(`DELETE FROM "membership__snapshot_runs"`);
  for (const row of rows) {
    warehouse.query(
      `INSERT INTO "membership__group_members" VALUES (:group_name, :group_id, :kind, :domain, :dataset_tag, :managed_by, :user_id, :email, :display_name, :first_seen, :last_seen, :removed_at)`,
      {
        group_name: row.groupName,
        group_id: row.groupId,
        kind: row.kind,
        // The job writes NULL for the admin group, which has no domain.
        domain: row.kind === "admin" ? null : row.domain,
        dataset_tag: row.datasetTag ?? null,
        managed_by: row.managedBy,
        user_id: row.userId,
        email: row.email,
        display_name: row.displayName,
        first_seen: row.firstSeen,
        last_seen: row.lastSeen,
        removed_at: row.removedAt ?? null,
      },
    );
  }
  if (run) {
    warehouse.query(
      `INSERT INTO "membership__snapshot_runs" VALUES (:run_id, :started_at, :ended_at, :status, :groups_expected, :groups_read, NULL, NULL)`,
      {
        run_id: run.runId,
        started_at: run.startedAt,
        ended_at: run.endedAt,
        status: run.status,
        groups_expected: JSON.stringify(run.groupsExpected),
        groups_read: JSON.stringify(run.groupsRead),
      },
    );
  }
}

/**
 * The warehouse's ARRAY columns decoded, as the real SQL client does
 * (`sql-client.ts`: an ARRAY cell is JSON); SQLite returns them as text.
 */
function withArrays(client: SqlClient): SqlClient {
  return {
    execute: (async (statement, tag) => {
      const result = await client.execute(statement, tag);
      return {
        ...result,
        rows: result.rows.map((row) => {
          const out: Record<string, unknown> = { ...row };
          for (const column of ["groups_expected", "groups_read"]) {
            if (typeof out[column] === "string") out[column] = JSON.parse(out[column] as string);
          }
          return out;
        }),
      };
    }) as SqlClient["execute"],
  };
}
