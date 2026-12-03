// The notifications list's hash route (#101), and what the nav indicator says.
export const NOTIFICATIONS_ROUTE = { name: "notifications", section: "notifications" } as const;

/** What a screen reader hears for the button. */
export function unreadLabel(count: number): string {
  if (count === 0) return "Notifications, none unread";
  return count === 1 ? "1 unread notification" : `${count} unread notifications`;
}
