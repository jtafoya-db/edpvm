/**
 * The notifications tables (#101) and the helper a source command writes its
 * notification rows with, in its own `BEGIN ATOMIC` block (ADR-0007): a
 * refused or rolled-back source writes none, and a replayed intent replays
 * the stored result without planning again.
 *
 * - `notifications.notifications`: one row per recipient per source action.
 *   A reference only: no free text (the questions and answers stay on the
 *   source action and are read at view time).
 * - `notifications.notification_actions`: the action table; one `read` row
 *   when a recipient opens a notification or marks it read.
 */
import type { NotificationActorApp, NotificationKind } from "../../../data/notifications/types.ts";
import type { ReviewerNotificationDelivery } from "../../../data/notifications/types.ts";
import type { AtomicBlock } from "../sql-builder.ts";
import {
  expectRow,
  followOn,
  insertRow,
  timestamp,
  type ActionTableRef,
  type ActorApp,
  type TableRef,
  type WriteContext,
} from "../write-helpers.ts";

/** The browser's notification actor apps are exactly the server's (and the DDL CHECK's). */
const SAME_ACTOR_APPS: [ActorApp] extends [NotificationActorApp]
  ? [NotificationActorApp] extends [ActorApp]
    ? true
    : never
  : never = true;
void SAME_ACTOR_APPS;

export const NOTIFICATIONS: TableRef = { schema: "notifications", table: "notifications" };
export const NOTIFICATION_ACTIONS: ActionTableRef = {
  schema: "notifications",
  table: "notification_actions",
  recordIdColumn: "notification_id",
};

/**
 * Follow-on positions for notification IDs. Far above the onboarding
 * commands' own (from 10, one per intake row), so they never collide.
 */
const FIRST_POSITION = 10_000;

/**
 * The next notification position in each block, so a command that writes
 * notifications more than once (two kinds, say) never reuses an ID. Like the
 * write helpers' inserted rows, it lives and dies with the block; a retried
 * attempt plans a new block and starts again, so its IDs are the same.
 */
const nextPosition = new WeakMap<AtomicBlock, number>();

/** Insert one notification per recipient for the command's lead action. The actor is never a recipient. Callable more than once per command. */
export async function insertNotifications(
  ctx: WriteContext,
  notification: {
    kind: NotificationKind;
    stage: string;
    /** The source record's key (the onboarding request's UUID). */
    sourceRecordId: string;
    recipients: string[];
    delivery: ReviewerNotificationDelivery;
  },
): Promise<ReviewerNotificationDelivery> {
  const recipients = [...new Set(notification.recipients)].filter(
    (recipient) => recipient && recipient !== ctx.actor.principalId,
  );
  for (const recipient of recipients) {
    const position = nextPosition.get(ctx.block) ?? FIRST_POSITION;
    nextPosition.set(ctx.block, position + 1);
    const id = await followOn(ctx, position);
    insertRow(ctx, NOTIFICATIONS, {
      id,
      recipient_principal_id: recipient,
      kind: notification.kind,
      stage: notification.stage,
      source_record_id: notification.sourceRecordId,
      source_action_id: ctx.actionId,
      actor_principal_id: ctx.actor.principalId,
      actor_app: ctx.actor.app,
      created_at: timestamp(ctx.occurredAt),
    });
    expectRow(ctx, NOTIFICATIONS, "id", id);
  }
  return notification.delivery;
}
