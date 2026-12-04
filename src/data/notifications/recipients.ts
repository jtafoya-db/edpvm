/**
 * Who a resubmission's reviewer notifications go to (#101, Q1 decision): one
 * row for each current member of the stage's reviewer group, which is the EDP
 * admin group for every stage in the MVP (#148 decision 2, #226).
 *
 * Members come from the group membership snapshot (#115), read on the server
 * when the notification is written, never from the request: the rows of its
 * one `admin` group, which the snapshot job collects wherever
 * EDP_ADMIN_GROUP_ID is set (product owner decision, 2026-10-31). A row of
 * any other kind never counts, even under the admin group's ID. A member who
 * joins later gets nothing retroactively. The snapshot must be trustworthy:
 * the newest run complete, fresh by the same rule the change list uses, and
 * including the admin group. Otherwise nothing is written and the outcome is
 * `undelivered` with its reason, recorded on the resubmission, so a missing
 * or stale roster is never reported as delivered. The resubmission itself
 * still commits: the request is in the reviewers' inbox either way.
 */
import { isFreshCompleteRun } from "../change-list/snapshot-match";
import type { GroupMembershipReader } from "../group-membership";
import type { ReviewerNotificationDelivery } from "./types";

/** The reviewer group and an unscoped (server-side) reader of its snapshot. */
export interface ReviewerGroupSnapshot {
  /** The EDP admin group's SCIM id; unset means no staff group is configured. */
  adminGroupId: string | undefined;
  reader: Pick<GroupMembershipReader, "latestRun" | "listMemberships"> | undefined;
}

/** A server-side view of the allowlisted group-membership snapshot. */
export interface NotificationGroupSnapshot {
  reader: Pick<GroupMembershipReader, "latestRun" | "listMemberships"> | undefined;
}

export type NotificationRecipient =
  { type: "person"; principalId: string } | { type: "group"; groupId: string };

export interface ReviewerRecipients {
  delivery: ReviewerNotificationDelivery;
  /** Principal ids to notify, sorted; empty unless delivered. */
  recipients: string[];
}

const undelivered = (
  reason: Extract<ReviewerNotificationDelivery, { status: "undelivered" }>["reason"],
): ReviewerRecipients => ({ delivery: { status: "undelivered", reason }, recipients: [] });

/** The members to notify, never including the person who acted. */
export async function resolveReviewerRecipients(
  snapshot: ReviewerGroupSnapshot,
  { now, actorPrincipalId }: { now: Date; actorPrincipalId: string },
): Promise<ReviewerRecipients> {
  const groupId = snapshot.adminGroupId?.trim();
  if (!groupId) return undelivered("no-admin-group");
  return resolveGroupRecipients(groupId, snapshot, { now, actorPrincipalId }, "admin");
}

/** Resolve any group that the approved snapshot job actually collected. */
export async function resolveGroupRecipients(
  requestedGroupId: string,
  snapshot: NotificationGroupSnapshot,
  { now, actorPrincipalId }: { now: Date; actorPrincipalId: string },
  membershipKind?: string,
): Promise<ReviewerRecipients> {
  const groupId = requestedGroupId.trim();
  if (!groupId) return undelivered("group-not-in-snapshot");
  if (!snapshot.reader) return undelivered("snapshot-missing");
  const run = await snapshot.reader.latestRun().catch((error: unknown) => {
    console.warn("[notifications] membership snapshot metadata unavailable.", error);
    return undefined;
  });
  if (run === undefined || run === null) return undelivered("snapshot-missing");
  if (!isFreshCompleteRun(run, now)) return undelivered("snapshot-stale");
  if (!run.groupsRead.includes(groupId)) return undelivered("group-not-in-snapshot");
  const rows = await snapshot.reader.listMemberships().catch((error: unknown) => {
    console.warn("[notifications] membership snapshot rows unavailable.", error);
    return undefined;
  });
  if (!rows) return undelivered("snapshot-missing");
  const recipients = [
    ...new Set(
      rows
        .filter(
          (row) =>
            row.groupId === groupId &&
            !row.removedAt &&
            (membershipKind === undefined || row.kind === membershipKind),
        )
        .map((row) => row.userId?.trim() ?? "")
        .filter((userId) => userId && userId !== actorPrincipalId),
    ),
  ].sort();
  if (recipients.length === 0) return undelivered("no-recipients");
  return { delivery: { status: "delivered" }, recipients };
}

/** Resolve either a named person or an allowlisted group through one source-agnostic seam. */
export async function resolveNotificationRecipients(
  recipient: NotificationRecipient,
  snapshot: NotificationGroupSnapshot,
  context: { now: Date; actorPrincipalId: string },
): Promise<ReviewerRecipients> {
  if (recipient.type === "group") {
    return resolveGroupRecipients(recipient.groupId, snapshot, context);
  }
  const principalId = recipient.principalId.trim();
  return principalId && principalId !== context.actorPrincipalId
    ? { delivery: { status: "delivered" }, recipients: [principalId] }
    : undelivered("no-recipients");
}

/** What each undelivered reason means, in plain language for the request's history. */
export const UNDELIVERED_REASON_TEXT: Readonly<
  Record<Extract<ReviewerNotificationDelivery, { status: "undelivered" }>["reason"], string>
> = {
  "no-admin-group": "no EDP admin group is configured",
  "snapshot-missing": "the EDP admin group's member list isn't available",
  "snapshot-stale": "the EDP admin group's member list is out of date",
  "group-not-in-snapshot": "the EDP admin group's member list isn't being collected",
  "no-recipients": "no other EDP admin group member was found",
};
