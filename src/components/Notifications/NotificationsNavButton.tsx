// The top nav's notifications indicator (#101): a button to the notifications
// list, with the signed-in person's unread count. The count comes from the
// store, which scopes it to the server-resolved session; it is hidden at 0.
import { Icon } from "@/design-system/uswds-design-system-3f2f32";
import { useUnreadNotificationCount } from "@/data/notifications/queries";

import { NOTIFICATIONS_ROUTE, unreadLabel } from "./route";

export function NotificationsNavButton({
  go,
  active,
}: {
  go: (name: string) => void;
  active: boolean;
}) {
  const unread = useUnreadNotificationCount();
  const count = unread.data ?? 0;
  return (
    <a
      href={`#${NOTIFICATIONS_ROUTE.name}`}
      aria-label={unreadLabel(count)}
      aria-current={active ? "page" : undefined}
      title="Notifications"
      onClick={(event) => {
        event.preventDefault();
        go(NOTIFICATIONS_ROUTE.name);
      }}
      style={{
        position: "relative",
        width: 40,
        height: 40,
        borderRadius: "var(--radius-pill)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--theme-primary)",
        background: active ? "var(--surface-selected)" : "transparent",
        textDecoration: "none",
      }}
    >
      <Icon name="notifications" size={22} color="var(--theme-primary)" />
      {count > 0 ? (
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 2,
            right: 0,
            minWidth: 18,
            height: 18,
            padding: "0 5px",
            boxSizing: "border-box",
            borderRadius: "var(--radius-pill)",
            background: "var(--theme-error-dark)",
            color: "#fff",
            fontFamily: "var(--font-sans)",
            fontSize: "var(--font-size-micro)",
            fontWeight: 700,
            lineHeight: "18px",
            textAlign: "center",
          }}
        >
          {count > 99 ? "99+" : count}
        </span>
      ) : null}
    </a>
  );
}
