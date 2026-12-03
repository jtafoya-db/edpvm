/**
 * In-app notifications (#101): what the notifications repository stores and
 * returns.
 *
 * A stored notification is a reference, never a copy: its kind, the stage,
 * the source record and action, who it is for, who acted and when. It holds
 * no free text. The reviewer's questions or the provider's answer are read
 * from the source action when the recipient views the list, through the
 * onboarding read they are already authorized for (#141 FTI note).
 *
 * Adding a kind (EIR send-back #85/#345, access-request decisions #91)
 * needs no table or column change, but it is more than a type member: the
 * kind and its spec here, the DDL `kind` CHECK value, its link and screen
 * text (the compiler finds both), the source command that writes it, and,
 * for a new source, how its text and visibility are read. The steps are in
 * docs/data-model.md, "Adding a notification kind"; #355 gives the source
 * side one display entry and one server-only resolver entry.
 */
import type { OnboardingReviewerRole } from "../onboarding/types";

/** Every kind the app writes today. */
export type NotificationKind = "onboarding-send-back" | "onboarding-response";

/**
 * Which identity wrote the source action (ADR-0008 decision 5): the same set
 * as the server's `ActorApp`, so a job-emitted kind (an expiry, a
 * revocation) fits without a change.
 */
export type NotificationActorApp = "tenant" | "staff" | "job" | "system";

/** Which record a notification points at. EIRs and access requests are planned (#85, #91). */
export type NotificationSource = "onboarding";

/** Who a kind goes to, and which app (ADR-0008) the recipient reads it in. */
export interface NotificationKindSpec {
  source: NotificationSource;
  /** `provider`: the request's data provider. `reviewers`: each current member of the stage's reviewer group. */
  recipient: "provider" | "reviewers";
  app: "tenant" | "staff";
}

export const NOTIFICATION_KIND_SPECS: Readonly<Record<NotificationKind, NotificationKindSpec>> = {
  "onboarding-send-back": { source: "onboarding", recipient: "provider", app: "tenant" },
  "onboarding-response": { source: "onboarding", recipient: "reviewers", app: "staff" },
};

/** The kinds, in the order the DDL `kind` CHECK lists them. */
export const NOTIFICATION_KINDS = Object.keys(NOTIFICATION_KIND_SPECS) as NotificationKind[];

/** One stored notification: one recipient, one source action, no free text. */
export interface NotificationRecord {
  id: string;
  recipientPrincipalId: string;
  kind: NotificationKind;
  /** The review stage the request was sent back from, or returned to. */
  stage: string;
  /** The source record's key: the onboarding request. */
  sourceRecordId: string;
  /** The action that caused the notification. */
  sourceActionId: string;
  actorPrincipalId: string;
  /** Which identity wrote the source action (ADR-0008 decision 5). */
  actorApp: NotificationActorApp;
  createdAt: string;
}

/** Where opening a notification goes. Hash routes in the app shell. */
export type NotificationLink =
  | { screen: "onboarding-requests"; requestId: string }
  | { screen: "edp-admin"; section: OnboardingReviewerRole; requestId: string };

/** A notification as its recipient sees it. */
export interface Notification {
  id: string;
  kind: NotificationKind;
  stage: string;
  /** Source-owned plain-language label for `stage`. */
  stageLabel: string;
  sourceActionId: string;
  actorPrincipalId: string;
  actorApp: NotificationActorApp;
  createdAt: string;
  /** When the recipient first opened it or marked it read; null while unread. */
  readAt: string | null;
  /**
   * The source as the recipient may see it now, read at view time. Null when
   * they can no longer open the request (it moved on, or they left the group).
   */
  source: {
    requestId: string;
    title: string;
    actorName: string;
    /** The reviewer's questions (send-back) or the provider's answer (response). */
    message: string;
    link: NotificationLink;
  } | null;
}

/**
 * Whether a resubmission's reviewer notifications were written. `undelivered`
 * is recorded, never hidden, when the reviewer group's members can't be
 * confirmed from a fresh, complete membership snapshot (#101 Q1 decision).
 */
export type ReviewerNotificationDelivery =
  | { status: "delivered" }
  | {
      status: "undelivered";
      reason:
        | "no-admin-group"
        | "snapshot-missing"
        | "snapshot-stale"
        | "group-not-in-snapshot"
        | "no-recipients";
    };

/** The notifications repository on the DataStore seam. Every call is for the signed-in person only. */
export interface NotificationStore {
  /** The signed-in person's notifications, newest first. */
  list(): Promise<Notification[]>;
  unreadCount(): Promise<number>;
  /** Mark one of the signed-in person's notifications read. Idempotent; anyone else's is not found. */
  markRead(id: string): Promise<void>;
  /** Mark every one of the signed-in person's notifications read. */
  markAllRead(): Promise<void>;
}

/** A refusal with a machine-readable code, as the Delta API's error codes. */
export class NotificationRefusal extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "NotificationRefusal";
    this.code = code;
  }
}

export const NOTIFICATION_NOT_FOUND = "Notification not found.";
