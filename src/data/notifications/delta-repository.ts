/**
 * The notifications repository over the Delta API (#101). Each call goes to
 * both app surfaces' endpoints (ADR-0008) and merges them. A surface this app
 * doesn't serve answers 404, and the staff surface refuses anyone but EDP
 * staff with 403: either is nothing to show. The server scopes every row to
 * the signed-in session.
 */
import type { DeltaApiTransport } from "../adapters/delta";
import { DeltaApiError } from "../api-response";
import { NOTIFICATION_SURFACES, notificationEndpoint, type NotificationSurface } from "./endpoints";
import {
  NOTIFICATION_KIND_SPECS,
  NOTIFICATION_NOT_FOUND,
  NotificationRefusal,
  type Notification,
  type NotificationStore,
} from "./types";

const isStatus = (error: unknown, status: number, code?: string) =>
  error instanceof DeltaApiError && error.status === status && (!code || error.code === code);
/** Not served here (404) or not this person's surface (403). */
const isClosedSurface = (error: unknown) => isStatus(error, 404) || isStatus(error, 403);

export function createDeltaNotificationStore(options: {
  transport: DeltaApiTransport;
  newKey?: () => string;
}): NotificationStore {
  const { transport } = options;
  const newKey = options.newKey ?? (() => crypto.randomUUID());
  /** A surface's read; one closed to this person is nothing. */
  const fromSurface = async <T>(
    surface: NotificationSurface,
    name: "mine" | "unread-count",
    empty: T,
  ): Promise<T> => {
    try {
      return await transport.read<T>("notifications", notificationEndpoint(surface, name));
    } catch (error) {
      if (isClosedSurface(error)) return empty;
      throw error;
    }
  };
  const command = (
    surface: NotificationSurface,
    name: "mark-read" | "mark-all-read",
    payload: object,
  ) =>
    transport.command("notifications", notificationEndpoint(surface, name), {
      idempotencyKey: newKey(),
      expectedVersion: 0,
      payload,
    });
  /** The surface each listed notification came from, so marking one goes to its own. */
  const surfaces = new Map<string, NotificationSurface>();

  return {
    async list() {
      const lists = await Promise.all(
        NOTIFICATION_SURFACES.map((surface) => fromSurface<Notification[]>(surface, "mine", [])),
      );
      const all = lists.flat();
      for (const notification of all) {
        surfaces.set(notification.id, NOTIFICATION_KIND_SPECS[notification.kind].app);
      }
      return all.sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
    },
    async unreadCount() {
      const counts = await Promise.all(
        NOTIFICATION_SURFACES.map((surface) =>
          fromSurface<{ count: number }>(surface, "unread-count", { count: 0 }),
        ),
      );
      return counts.reduce((sum, { count }) => sum + count, 0);
    },
    async markRead(id) {
      const known = surfaces.get(id);
      const order = known ? [known] : NOTIFICATION_SURFACES;
      for (const surface of order) {
        try {
          await command(surface, "mark-read", { notificationId: id });
          return;
        } catch (error) {
          if (isStatus(error, 409, "already-read")) return;
          if (isClosedSurface(error)) continue;
          throw error;
        }
      }
      throw new NotificationRefusal("not-found", NOTIFICATION_NOT_FOUND);
    },
    async markAllRead() {
      for (const surface of NOTIFICATION_SURFACES) {
        try {
          await command(surface, "mark-all-read", {});
        } catch (error) {
          if (isStatus(error, 409, "nothing-to-mark") || isClosedSurface(error)) continue;
          throw error;
        }
      }
    },
  };
}
