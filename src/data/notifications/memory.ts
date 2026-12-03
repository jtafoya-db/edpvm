/**
 * The in-memory notifications repository (#101), and the outbox the memory
 * onboarding store writes to.
 *
 * Rows are written only by an onboarding send-back or resubmission, in the
 * same call as the transition, after every refusal check has passed: a
 * refused write leaves no row, and a replayed intent replays the stored
 * result without writing again (the onboarding store's `once`). Reads and
 * mark-read resolve the signed-in user on every call; another person's
 * notification is not found.
 */
import type { UserProfile } from "../types";
import {
  NOTIFICATION_KIND_SPECS,
  NOTIFICATION_NOT_FOUND,
  NotificationRefusal,
  type Notification,
  type NotificationRecord,
  type NotificationStore,
} from "./types";
import {
  resolveNotificationRecipients,
  resolveReviewerRecipients,
  type NotificationRecipient,
  type ReviewerGroupSnapshot,
  type ReviewerRecipients,
} from "./recipients";
import { notificationSourceFor } from "./source";

/** The source as the signed-in viewer may see it now; null once they can't open the request. */
export type NotificationSourceView = () => Promise<Notification["source"]>;

export interface NotificationEmission {
  kind: NotificationRecord["kind"];
  stage: string;
  sourceRecordId: string;
  sourceActionId: string;
  recipients: string[];
  actor: { principalId: string; app: NotificationRecord["actorApp"] };
  createdAt: string;
  delivery: ReviewerRecipients["delivery"];
}

/** What the memory onboarding store writes notifications through. */
export interface NotificationOutbox {
  /** Resolve a named person or any snapshot-collected group. */
  recipients(
    recipient: NotificationRecipient,
    actorPrincipalId: string,
  ): Promise<ReviewerRecipients>;
  /** The reviewer group's members to notify, resolved from the snapshot at write time. */
  reviewerRecipients(actorPrincipalId: string): Promise<ReviewerRecipients>;
  /** Build and store one row per recipient through the shared memory write path. */
  enqueue(
    emission: NotificationEmission,
    source: NotificationSourceView,
  ): ReviewerRecipients["delivery"];
}

/** The repository's raw state. Tests inject it to inspect exactly what is stored. */
export interface MemoryNotificationState {
  rows: NotificationRecord[];
  reads: { notificationId: string; principalId: string; at: string }[];
}

export interface MemoryNotificationsConfig {
  currentUser: () => Promise<UserProfile>;
  now?: () => Date;
  /** The reviewer group's snapshot. Unset: no snapshot, so reviewer notifications are undelivered. */
  reviewerGroup?: () => ReviewerGroupSnapshot;
  state?: MemoryNotificationState;
}

export function createMemoryNotifications(config: MemoryNotificationsConfig): {
  store: NotificationStore;
  outbox: NotificationOutbox;
} {
  const now = config.now ?? (() => new Date());
  const state = config.state ?? { rows: [], reads: [] };
  const sources = new Map<string, NotificationSourceView>();

  /**
   * The signed-in person's rows they can reach: a staff kind only while they
   * are EDP staff, as the server's staff surface (ADR-0008). Rows are kept
   * either way.
   */
  const mine = async () => {
    const { principalId, isAdmin } = await config.currentUser();
    return {
      principalId,
      rows: state.rows.filter(
        (row) =>
          row.recipientPrincipalId === principalId &&
          (NOTIFICATION_KIND_SPECS[row.kind].app === "tenant" || isAdmin),
      ),
    };
  };
  const readAt = (id: string, principalId: string): string | null =>
    state.reads.find((read) => read.notificationId === id && read.principalId === principalId)
      ?.at ?? null;
  const markRead = (id: string, principalId: string) => {
    if (readAt(id, principalId) === null) {
      state.reads.push({ notificationId: id, principalId, at: now().toISOString() });
    }
  };

  const store: NotificationStore = {
    list: async () => {
      const { principalId, rows } = await mine();
      const views = await Promise.all(
        rows.map(async (row): Promise<Notification> => ({
          id: row.id,
          kind: row.kind,
          stage: row.stage,
          stageLabel: notificationSourceFor(row.kind).stageLabel(row.stage),
          sourceActionId: row.sourceActionId,
          actorPrincipalId: row.actorPrincipalId,
          actorApp: row.actorApp,
          createdAt: row.createdAt,
          readAt: readAt(row.id, principalId),
          source: structuredClone((await sources.get(row.id)?.()) ?? null),
        })),
      );
      return views.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : -1));
    },
    unreadCount: async () => {
      const { principalId, rows } = await mine();
      return rows.filter((row) => readAt(row.id, principalId) === null).length;
    },
    markRead: async (id) => {
      const { principalId, rows } = await mine();
      if (!rows.some((row) => row.id === id)) {
        throw new NotificationRefusal("not-found", NOTIFICATION_NOT_FOUND);
      }
      markRead(id, principalId);
    },
    markAllRead: async () => {
      const { principalId, rows } = await mine();
      for (const row of rows) markRead(row.id, principalId);
    },
  };

  const outbox: NotificationOutbox = {
    recipients: (recipient, actorPrincipalId) =>
      resolveNotificationRecipients(
        recipient,
        config.reviewerGroup?.() ?? { adminGroupId: undefined, reader: undefined },
        { now: now(), actorPrincipalId },
      ),
    reviewerRecipients: (actorPrincipalId) =>
      resolveReviewerRecipients(
        config.reviewerGroup?.() ?? { adminGroupId: undefined, reader: undefined },
        { now: now(), actorPrincipalId },
      ),
    enqueue: (emission, source) => {
      const recipients = [...new Set(emission.recipients)].filter(
        (principalId) => principalId && principalId !== emission.actor.principalId,
      );
      for (const recipientPrincipalId of recipients) {
        const row: NotificationRecord = {
          id: globalThis.crypto.randomUUID(),
          recipientPrincipalId,
          kind: emission.kind,
          stage: emission.stage,
          sourceRecordId: emission.sourceRecordId,
          sourceActionId: emission.sourceActionId,
          actorPrincipalId: emission.actor.principalId,
          actorApp: emission.actor.app,
          createdAt: emission.createdAt,
        };
        state.rows.push(structuredClone(row));
        sources.set(row.id, source);
      }
      return emission.delivery;
    },
  };

  return { store, outbox };
}
