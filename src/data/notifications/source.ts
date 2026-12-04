/**
 * How a notification's source shows to its recipient, the same in both
 * adapters: the link for its kind, and the text read from the source action.
 */
import { onboardingStageLabel, REVIEWER_FOR_STAGE } from "../onboarding/lifecycle";
import type { OnboardingReviewStage } from "../onboarding/types";
import {
  NOTIFICATION_KIND_SPECS,
  type Notification,
  type NotificationKind,
  type NotificationLink,
  type NotificationSource,
} from "./types";

export interface NotificationSourceDefinition {
  link(kind: NotificationKind, stage: string, recordId: string): NotificationLink;
  stageLabel(stage: string): string;
}

/** Source-owned display behavior. Server-side joins and visibility use the same source key. */
export const NOTIFICATION_SOURCES: Readonly<
  Record<NotificationSource, NotificationSourceDefinition>
> = {
  onboarding: {
    link: notificationLink,
    stageLabel: (stage) => onboardingStageLabel(stage as OnboardingReviewStage),
  },
};

export function notificationSourceFor(kind: NotificationKind): NotificationSourceDefinition {
  return NOTIFICATION_SOURCES[NOTIFICATION_KIND_SPECS[kind].source];
}

/** Where opening a notification of `kind` goes: the provider's request, or the reviewer's inbox item. */
export function notificationLink(
  kind: NotificationKind,
  stage: string,
  requestId: string,
): NotificationLink {
  // Exhaustive: a new kind doesn't compile until it says where it goes.
  switch (kind) {
    case "onboarding-send-back":
      return { screen: "onboarding-requests", requestId };
    case "onboarding-response":
      if (!(stage in REVIEWER_FOR_STAGE)) throw new Error(`Unknown onboarding stage ${stage}.`);
      return {
        screen: "edp-admin",
        section: REVIEWER_FOR_STAGE[stage as keyof typeof REVIEWER_FOR_STAGE],
        requestId,
      };
    default:
      return assertNever(kind);
  }
}

function assertNever(kind: never): never {
  throw new Error(`No link for notification kind ${String(kind)}.`);
}

/** The hash route a link opens in the app shell. */
export function notificationHref(link: NotificationLink): string {
  const id = encodeURIComponent(link.requestId);
  return link.screen === "onboarding-requests"
    ? `#onboarding-requests/${id}`
    : `#edp-admin/${link.section}/${id}`;
}

export function onboardingNotificationSource(
  kind: NotificationKind,
  stage: string,
  request: { id: string; title: string },
  actorName: string,
  message: string,
): NonNullable<Notification["source"]> {
  return {
    requestId: request.id,
    title: request.title,
    actorName,
    message,
    link: notificationSourceFor(kind).link(kind, stage, request.id),
  };
}
