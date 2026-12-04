/**
 * TanStack Query hooks in front of the notifications repository (#101). Reads
 * go through the seam. The unread count also re-reads every minute while the
 * app is open, so a send-back or answer shows in the nav without a reload
 * (no push: #101 out of scope). Marking read updates the cache at once and
 * re-reads both keys.
 */
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import { useStore } from "../store-context";
import type { Notification } from "./types";

export const notificationKeys = {
  all: ["notifications"] as const,
  list: () => ["notifications", "list"] as const,
  unreadCount: () => ["notifications", "unread-count"] as const,
};

/** How often the nav's unread count re-reads while the app is open. */
export const UNREAD_COUNT_POLL_MS = 60_000;

/** The signed-in person's notifications, newest first. */
export function useNotifications(): UseQueryResult<Notification[]> {
  const store = useStore();
  return useQuery({ queryKey: notificationKeys.list(), queryFn: () => store.notifications.list() });
}

/** How many of the signed-in person's notifications are unread. */
export function useUnreadNotificationCount(): UseQueryResult<number> {
  const store = useStore();
  return useQuery({
    queryKey: notificationKeys.unreadCount(),
    queryFn: () => store.notifications.unreadCount(),
    refetchInterval: UNREAD_COUNT_POLL_MS,
  });
}

/** A mark write: the listed notifications it covers show read at once, then both keys re-read. */
function useMarkWrite<I>(
  write: (input: I) => Promise<void>,
  covers: (notification: Notification, input: I) => boolean,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onMutate: (input: I) => {
      const list = queryClient.getQueryData<Notification[]>(notificationKeys.list());
      if (!list) return;
      const readAt = new Date().toISOString();
      const next = list.map((n) => (n.readAt === null && covers(n, input) ? { ...n, readAt } : n));
      queryClient.setQueryData(notificationKeys.list(), next);
      queryClient.setQueryData(
        notificationKeys.unreadCount(),
        next.filter((n) => n.readAt === null).length,
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    },
  });
}

/** Mark one notification read: opening it, or its own button. */
export function useMarkNotificationRead() {
  const store = useStore();
  return useMarkWrite(
    (id: string) => store.notifications.markRead(id),
    (notification, id) => notification.id === id,
  );
}

/** Mark every one of the signed-in person's notifications read. */
export function useMarkAllNotificationsRead() {
  const store = useStore();
  return useMarkWrite(
    () => store.notifications.markAllRead(),
    () => true,
  );
}
