/**
 * The notifications API's endpoint names (#101), shared by the server area
 * and the Delta adapter. Each app surface (ADR-0008) has its own: the
 * tenant's plain, the staff's prefixed, each listing only its own kinds.
 */
import { NOTIFICATION_KIND_SPECS, NOTIFICATION_KINDS, type NotificationKind } from "./types";

export type NotificationSurface = "tenant" | "staff";
export const NOTIFICATION_SURFACES: readonly NotificationSurface[] = ["tenant", "staff"];

export function notificationEndpoint(
  surface: NotificationSurface,
  name: "mine" | "unread-count" | "mark-read" | "mark-all-read",
): string {
  return surface === "tenant" ? name : `staff-${name}`;
}

/** The kinds a surface lists and marks. */
export function kindsFor(surface: NotificationSurface): NotificationKind[] {
  return NOTIFICATION_KINDS.filter((kind) => NOTIFICATION_KIND_SPECS[kind].app === surface);
}
