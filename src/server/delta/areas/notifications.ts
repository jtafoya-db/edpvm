/**
 * The notifications area (#101): the signed-in person's notifications, their
 * unread count, and marking them read.
 *
 * Every read and command is scoped to the server-resolved session's
 * principal: a notification addressed to anyone else is not found (404, never
 * 403, so an ID isn't confirmed). Rows are written only by the source
 * commands (`onboarding/decide` send-back, `onboarding/resubmit`), through
 * `insertNotifications` in their own blocks.
 *
 * Each kind belongs to one app surface (ADR-0008): the provider's send-backs
 * to the tenant app, the reviewers' responses to the staff app. Both surfaces
 * register the same reads and commands under their own names, each limited to
 * its kinds, so splitting the apps (#132) needs no change here. The staff
 * surface is EDP staff only, like every staff endpoint: someone who leaves the
 * EDP admin group keeps the rows they received (#101 Q1 decision) but can't
 * reach them until they're back. Whether a recipient may open a source is
 * decided per row, at read time, by the onboarding visibility rule.
 */
import { z } from "zod";

import {
  NOTIFICATION_NOT_FOUND,
  type Notification,
  type NotificationKind,
} from "../../../data/notifications/types.ts";
import { notificationSourceFor } from "../../../data/notifications/source.ts";
import { kindsFor, notificationEndpoint } from "../../../data/notifications/endpoints.ts";
import { DomainError } from "../errors.ts";
import {
  requireEdpStaff,
  type ReadFn,
  type Registry,
  type ResultRowContext,
  type SessionUser,
} from "../registry.ts";
import type { DeltaSnapshot } from "../snapshot-cache.ts";
import type { StoreNames } from "../sql-builder.ts";
import { followOn, insertAction, timestamp } from "../write-helpers.ts";
import {
  NOTIFICATION_SERVER_SOURCES,
  serverSourceFor,
  type NotificationRow,
} from "./notification-sources.ts";
import { NOTIFICATION_ACTIONS } from "./notifications-model.ts";

function iso(value: string): string {
  return new Date(value).toISOString();
}

function toNotification(user: SessionUser, row: NotificationRow): Notification {
  const sourceDefinition = serverSourceFor(row.kind);
  const open = sourceDefinition.canOpen(user, row) && row.request_id !== null;
  return {
    id: row.id,
    kind: row.kind,
    stage: row.stage,
    stageLabel: notificationSourceFor(row.kind).stageLabel(row.stage),
    sourceActionId: row.source_action_id,
    actorPrincipalId: row.actor_principal_id,
    actorApp: row.actor_app,
    createdAt: iso(row.created_at),
    readAt: row.read_at ? iso(row.read_at) : null,
    source: open ? sourceDefinition.toSource(row) : null,
  };
}

function kindList(kinds: NotificationKind[], bind: (value: string, i: number) => string): string {
  return kinds.map((kind, i) => bind(kind, i)).join(", ");
}

/** The recipient's notifications of `kinds`, newest first, with the source each points at. */
async function readMine(
  names: StoreNames,
  read: ReadFn,
  user: SessionUser,
  kinds: NotificationKind[],
): Promise<NotificationRow[]> {
  const t = (schema: string, table: string) => names.table(schema, table);
  const sources = [...new Set(kinds.map((kind) => serverSourceFor(kind)))];
  const grouped = await Promise.all(
    sources.map(async (source) => {
      const sourceKinds = kinds.filter((kind) => serverSourceFor(kind) === source);
      const parameters: Record<string, string> = { me: user.principalId };
      sourceKinds.forEach((kind, i) => (parameters[`kind_${i}`] = kind));
      const join = source.joinSql(names);
      return read<NotificationRow>({
        statement:
          `SELECT n.id, n.kind, n.stage, n.source_action_id, n.actor_principal_id, n.actor_app, ` +
          `CAST(n.created_at AS STRING) AS created_at, ` +
          `(SELECT CAST(min(r.occurred_at) AS STRING) FROM ${t("notifications", "notification_actions")} r WHERE r.notification_id = n.id AND r.actor_principal_id = :me) AS read_at, ` +
          `${join.columns} FROM ${t("notifications", "notifications")} n ${join.joins} ` +
          `WHERE n.recipient_principal_id = :me AND n.kind IN (${kindList(sourceKinds, (_, i) => `:kind_${i}`)})`,
        parameters,
      });
    }),
  );
  return grouped
    .flat()
    .sort(
      (a, b) =>
        Date.parse(b.created_at) - Date.parse(a.created_at) ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    );
}

/** The same rows from the per-instance snapshot, joined in memory. */
function mineFromSnapshot(
  snapshot: DeltaSnapshot,
  user: SessionUser,
  kinds: NotificationKind[],
): NotificationRow[] {
  const reads = new Map<string, string>();
  for (const row of snapshot.table<Record<string, unknown>>(
    "notifications",
    "notification_actions",
  )) {
    if (row["actor_principal_id"] !== user.principalId) continue;
    const id = String(row["notification_id"]);
    const at = String(row["occurred_at"]);
    const prior = reads.get(id);
    if (!prior || Date.parse(at) < Date.parse(prior)) reads.set(id, at);
  }
  return snapshot
    .table<Record<string, unknown>>("notifications", "notifications")
    .filter(
      (row) =>
        row["recipient_principal_id"] === user.principalId &&
        kinds.includes(row["kind"] as NotificationKind),
    )
    .map((row): NotificationRow => {
      const kind = row["kind"] as NotificationKind;
      const source = serverSourceFor(kind);
      return {
        id: String(row["id"]),
        kind,
        stage: String(row["stage"]),
        source_action_id: String(row["source_action_id"]),
        actor_principal_id: String(row["actor_principal_id"]),
        actor_app: row["actor_app"] as NotificationRow["actor_app"],
        created_at: String(row["created_at"]),
        read_at: reads.get(String(row["id"])) ?? null,
        request_id: null,
        title: null,
        provider_principal_id: null,
        request_stage: null,
        source_note: null,
        source_payload: null,
        source_actor_display: null,
        ...source.fromSnapshot(snapshot, row),
      };
    })
    .sort(
      (a, b) =>
        Date.parse(b.created_at) - Date.parse(a.created_at) ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    );
}

/** The recipient's unread notifications of `kinds`, by id. */
async function unreadIds(
  names: StoreNames,
  read: ReadFn,
  user: SessionUser,
  kinds: NotificationKind[],
  id?: string,
): Promise<string[]> {
  const parameters: Record<string, string> = { me: user.principalId };
  kinds.forEach((kind, i) => (parameters[`kind_${i}`] = kind));
  if (id !== undefined) parameters["id"] = id;
  const rows = await read<{ id: string }>({
    statement:
      `SELECT n.id FROM ${names.table("notifications", "notifications")} n ` +
      `WHERE n.recipient_principal_id = :me AND n.kind IN (${kindList(kinds, (_, i) => `:kind_${i}`)})` +
      (id !== undefined ? ` AND n.id = :id` : "") +
      ` AND NOT EXISTS (SELECT 1 FROM ${names.table("notifications", "notification_actions")} r WHERE r.notification_id = n.id AND r.actor_principal_id = :me) ` +
      `ORDER BY n.created_at, n.id`,
    parameters,
  });
  return rows.map((row) => row.id);
}

const resultRow = ({ block, recordId, occurredAt }: ResultRowContext) =>
  `SELECT ${block.bind(recordId)} AS notification_id, ${block.bind(timestamp(occurredAt))} AS read_at`;

const markResult = (row: Record<string, unknown>) => ({
  notificationId: String(row["notification_id"]),
  readAt: iso(String(row["read_at"])),
});

export function registerNotificationsArea(registry: Registry): void {
  const dependsOn = [
    ...new Set(Object.values(NOTIFICATION_SERVER_SOURCES).flatMap((source) => source.dependsOn)),
  ];
  for (const app of ["tenant", "staff"] as const) {
    const kinds = kindsFor(app);
    const authorize = app === "staff" ? { authorize: requireEdpStaff } : {};

    registry.read({
      area: "notifications",
      name: notificationEndpoint(app, "mine"),
      app,
      dependsOn,
      query: z.object({}).strict(),
      ...authorize,
      run: async ({ user, names, read }) =>
        (await readMine(names, read, user, kinds)).map((row) => toNotification(user, row)),
      snapshot: ({ user, snapshot }) =>
        mineFromSnapshot(snapshot, user, kinds).map((row) => toNotification(user, row)),
    });

    registry.read({
      area: "notifications",
      name: notificationEndpoint(app, "unread-count"),
      app,
      query: z.object({}).strict(),
      ...authorize,
      run: async ({ user, names, read }) => ({
        count: (await unreadIds(names, read, user, kinds)).length,
      }),
      snapshot: ({ user, snapshot }) => ({
        count: mineFromSnapshot(snapshot, user, kinds).filter((row) => row.read_at === null).length,
      }),
    });

    registry.command({
      area: "notifications",
      name: notificationEndpoint(app, "mark-read"),
      app,
      payload: z.object({ notificationId: z.string().min(1).max(200) }).strict(),
      leadActionTable: NOTIFICATION_ACTIONS,
      ...authorize,
      async plan(ctx) {
        const id = ctx.payload.notificationId;
        const mine = await ctx.read<{ id: string }>({
          statement: `SELECT id FROM ${ctx.names.table("notifications", "notifications")} WHERE id = :id AND recipient_principal_id = :me AND kind IN (${kindList(kinds, (_, i) => `:kind_${i}`)})`,
          parameters: {
            id,
            me: ctx.user.principalId,
            ...Object.fromEntries(kinds.map((kind, i) => [`kind_${i}`, kind])),
          },
        });
        if (!mine[0]) throw new DomainError("not-found", NOTIFICATION_NOT_FOUND, 404);
        // Read once: a second open (or a race with mark all read) changes nothing.
        ctx.block.guard(
          `EXISTS (SELECT 1 FROM ${ctx.names.table("notifications", "notification_actions")} WHERE notification_id = ${ctx.block.bind(id)} AND actor_principal_id = ${ctx.block.bind(ctx.user.principalId)})`,
          new DomainError("already-read", "This notification is already read.", 409),
        );
        return { recordId: id, recordVersion: 1, leadAction: { action: "read" } };
      },
      resultRow,
      result: markResult,
    });

    registry.command({
      area: "notifications",
      name: notificationEndpoint(app, "mark-all-read"),
      app,
      payload: z.object({}).strict(),
      leadActionTable: NOTIFICATION_ACTIONS,
      ...authorize,
      async plan(ctx) {
        const [first, ...rest] = await unreadIds(ctx.names, ctx.read, ctx.user, kinds);
        if (!first) throw new DomainError("nothing-to-mark", "Every notification is read.", 409);
        for (const [index, id] of rest.entries()) {
          insertAction(ctx, NOTIFICATION_ACTIONS, {
            actionId: await followOn(ctx, index),
            recordId: id,
            action: "read",
            recordVersion: 1,
          });
        }
        return { recordId: first, recordVersion: 1, leadAction: { action: "read" } };
      },
      resultRow,
      result: markResult,
    });
  }
}
