/** In-app notifications (#101): types, the recipient rule and the memory repository. */
export * from "./types";
export {
  resolveReviewerRecipients,
  UNDELIVERED_REASON_TEXT,
  type ReviewerGroupSnapshot,
  type ReviewerRecipients,
} from "./recipients";
export { notificationHref, notificationLink } from "./source";
export {
  createMemoryNotifications,
  type MemoryNotificationState,
  type MemoryNotificationsConfig,
  type NotificationOutbox,
} from "./memory";
export {
  notificationKeys,
  UNREAD_COUNT_POLL_MS,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
  useUnreadNotificationCount,
} from "./queries";
