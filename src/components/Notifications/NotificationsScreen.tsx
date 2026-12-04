// The notifications list (#101): the signed-in person's notifications, newest
// first. Opening one marks it read and goes to the request it links to; each
// can be marked read on its own, or all at once. What a notification says is
// read from its source action when the list loads, and only while the person
// can still open that request.
import { notificationHref } from "@/data/notifications/source";
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
} from "@/data/notifications/queries";
import type { Notification } from "@/data/notifications/types";
import { FeatureGate } from "@/features/FeatureGate";

import { ChromeProvider, useChrome, type OnboardingChrome } from "../Onboarding/chrome";
import { ActionFailedNotice, Notice, PageHeader } from "../Onboarding/shared";
import { iconSquare, linkBtn, muted, outlineBtn, primaryBtn } from "../Onboarding/styles";

/**
 * What each kind says, from the recipient's side: what happened, what its
 * text is, and what opening it does. Keyed by every kind, so a new one
 * doesn't compile until it has its words.
 */
const KIND_TEXT: Record<
  Notification["kind"],
  { heading: string; message: string; icon: string; open: (requestId: string) => string }
> = {
  "onboarding-send-back": {
    heading: "Sent back with questions",
    message: "Questions",
    icon: "help",
    open: (requestId) => `Open ${requestId} to answer`,
  },
  "onboarding-response": {
    heading: "The data provider answered",
    message: "Answer",
    icon: "description",
    open: (requestId) => `Open ${requestId} in the inbox`,
  },
};

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function NotificationItem({ notification }: { notification: Notification }) {
  const { Panel, Icon } = useChrome();
  const markRead = useMarkNotificationRead();
  const text = KIND_TEXT[notification.kind];
  const unread = notification.readAt === null;
  const headingId = `notification-${notification.id}`;
  const { source } = notification;
  const open = () => {
    if (!source) return;
    if (unread) markRead.mutate(notification.id);
    window.location.hash = notificationHref(source.link);
  };
  return (
    <li style={{ listStyle: "none" }}>
      <article aria-labelledby={headingId}>
        <Panel
          pad={0}
          style={{
            overflow: "hidden",
            borderLeft: unread ? "4px solid var(--theme-primary)" : "4px solid transparent",
          }}
        >
          <div style={{ display: "flex", gap: 16, padding: "18px 22px", alignItems: "flex-start" }}>
            <div style={iconSquare(unread ? "var(--surface-selected)" : "var(--surface-muted)")}>
              <Icon name={text.icon} size={22} color="var(--theme-primary)" />
            </div>
            <div style={{ flex: 1, minWidth: 0, display: "grid", gap: 6 }}>
              <h2
                id={headingId}
                style={{
                  fontFamily: "var(--font-sans)",
                  fontSize: "var(--font-size-sm)",
                  fontWeight: unread ? 700 : 600,
                  margin: 0,
                }}
              >
                {unread ? <span style={{ color: "var(--theme-primary)" }}>Unread: </span> : null}
                {text.heading}
                {source ? ` — ${source.requestId} ${source.title}` : null}
              </h2>
              <div style={muted}>
                {notification.stageLabel}
                {source ? ` · ${source.actorName}` : null} ·{" "}
                <time dateTime={notification.createdAt}>{when(notification.createdAt)}</time>
              </div>
              {source ? (
                <p style={{ margin: 0, color: "var(--text-default)" }}>
                  <strong>{text.message}:</strong> “{source.message}”
                </p>
              ) : (
                <p style={{ ...muted, margin: 0 }}>
                  You can no longer open this request, so its details aren&apos;t shown.
                </p>
              )}
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 6 }}>
                {source ? (
                  <button type="button" style={primaryBtn} onClick={open}>
                    {text.open(source.requestId)}
                  </button>
                ) : null}
                {unread ? (
                  <button
                    type="button"
                    style={linkBtn}
                    onClick={() => markRead.mutate(notification.id)}
                  >
                    Mark as read
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </Panel>
      </article>
    </li>
  );
}

function NotificationsBody() {
  const notifications = useNotifications();
  const markAll = useMarkAllNotificationsRead();
  if (notifications.isPending) return <Notice>Loading your notifications…</Notice>;
  if (notifications.isError) return <ActionFailedNotice error={notifications.error} />;
  const list = notifications.data;
  const unread = list.filter((n) => n.readAt === null).length;
  return (
    <div style={{ display: "grid", gap: 16, paddingBottom: 24 }}>
      {markAll.isError ? <ActionFailedNotice error={markAll.error} /> : null}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <p role="status" style={{ ...muted, margin: 0 }}>
          {list.length === 0
            ? "No notifications yet."
            : unread === 0
              ? "Everything is read."
              : unread === 1
                ? "1 unread notification."
                : `${unread} unread notifications.`}
        </p>
        {unread > 0 ? (
          <button type="button" style={outlineBtn} onClick={() => markAll.mutate()}>
            Mark all read
          </button>
        ) : null}
      </div>
      {list.length === 0 ? (
        <Notice>
          You&apos;ll be notified here when something on a request you&apos;re part of needs you: a
          reviewer&apos;s questions, or an answer waiting on your review.
        </Notice>
      ) : (
        <ul aria-label="Notifications" style={{ margin: 0, padding: 0, display: "grid", gap: 12 }}>
          {list.map((notification) => (
            <NotificationItem key={notification.id} notification={notification} />
          ))}
        </ul>
      )}
    </div>
  );
}

export function Notifications({
  go,
  chrome,
}: {
  go?: ((name: string) => void) | undefined;
  chrome?: Partial<OnboardingChrome> | undefined;
}) {
  return (
    <ChromeProvider chrome={chrome}>
      <NotificationsPage go={go} />
    </ChromeProvider>
  );
}

function NotificationsPage({ go }: { go?: ((name: string) => void) | undefined }) {
  const { Page } = useChrome();
  return (
    <Page>
      <PageHeader
        title="Notifications"
        crumb="Notifications"
        go={go}
        intro="What's happened on the requests you're part of, newest first. Opening one marks it read."
      />
      <FeatureGate id="in-app-notifications">
        <NotificationsBody />
      </FeatureGate>
    </Page>
  );
}

/** Hash-route entry: `#notifications`. */
export function NotificationsScreen({
  ctx,
  chrome,
}: {
  ctx?: { go?: (name: string) => void };
  chrome?: Partial<OnboardingChrome>;
}) {
  return <Notifications go={ctx?.go} chrome={chrome} />;
}
