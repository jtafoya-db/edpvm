import { onboardingNotificationSource } from "../../../data/notifications/source.ts";
import {
  NOTIFICATION_KIND_SPECS,
  type Notification,
  type NotificationActorApp,
  type NotificationKind,
  type NotificationSource,
} from "../../../data/notifications/types.ts";
import { isReviewStage, REVIEWER_FOR_STAGE } from "../../../data/onboarding/lifecycle.ts";
import type { OnboardingRequestStage } from "../../../data/onboarding/types.ts";
import type { SessionUser } from "../registry.ts";
import type { DeltaSnapshot } from "../snapshot-cache.ts";
import type { StoreNames } from "../sql-builder.ts";

export interface NotificationRow {
  id: string;
  kind: NotificationKind;
  stage: string;
  source_action_id: string;
  actor_principal_id: string;
  actor_app: NotificationActorApp;
  created_at: string;
  read_at: string | null;
  request_id: string | null;
  title: string | null;
  provider_principal_id: string | null;
  request_stage: OnboardingRequestStage | null;
  source_note: string | null;
  source_payload: string | null;
  source_actor_display: string | null;
}

interface SourceJoin {
  columns: string;
  joins: string;
}

export interface NotificationServerSource {
  dependsOn: string[];
  joinSql(names: StoreNames): SourceJoin;
  fromSnapshot(snapshot: DeltaSnapshot, row: Record<string, unknown>): Partial<NotificationRow>;
  canOpen(user: SessionUser, row: NotificationRow): boolean;
  toSource(row: NotificationRow): NonNullable<Notification["source"]>;
}

function text(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function answerOf(payload: string | null): string {
  if (!payload) return "";
  const value = JSON.parse(payload) as { answer?: unknown };
  return typeof value.answer === "string" ? value.answer : "";
}

const snapshotMaps = new WeakMap<
  DeltaSnapshot,
  {
    requests: Map<string, Record<string, unknown>>;
    actions: Map<string, Record<string, unknown>>;
  }
>();

function onboardingMaps(snapshot: DeltaSnapshot) {
  const prior = snapshotMaps.get(snapshot);
  if (prior) return prior;
  const maps = {
    requests: new Map(
      snapshot
        .table<Record<string, unknown>>("onboarding", "onboarding_requests")
        .map((row) => [String(row["id"]), row]),
    ),
    actions: new Map(
      snapshot
        .table<Record<string, unknown>>("onboarding", "onboarding_request_actions")
        .map((row) => [String(row["action_id"]), row]),
    ),
  };
  snapshotMaps.set(snapshot, maps);
  return maps;
}

const onboarding: NotificationServerSource = {
  dependsOn: ["onboarding"],
  joinSql(names) {
    const request = names.table("onboarding", "onboarding_requests");
    const action = names.table("onboarding", "onboarding_request_actions");
    return {
      columns:
        `coalesce(q.display_code, concat('ONB-', CAST(q.display_number AS STRING))) AS request_id, ` +
        `q.title, q.provider_principal_id, q.stage AS request_stage, ` +
        `a.note AS source_note, a.payload AS source_payload, a.actor_display AS source_actor_display`,
      joins:
        `LEFT JOIN ${request} q ON q.id = n.source_record_id ` +
        `LEFT JOIN ${action} a ON a.action_id = n.source_action_id`,
    };
  },
  fromSnapshot(snapshot, row) {
    const maps = onboardingMaps(snapshot);
    const request = maps.requests.get(String(row["source_record_id"]));
    const action = maps.actions.get(String(row["source_action_id"]));
    const code = text(request?.["display_code"]);
    const number = text(request?.["display_number"]);
    return {
      request_id: request ? (code ?? `ONB-${number}`) : null,
      title: text(request?.["title"]),
      provider_principal_id: text(request?.["provider_principal_id"]),
      request_stage: (text(request?.["stage"]) as OnboardingRequestStage | null) ?? null,
      source_note: text(action?.["note"]),
      source_payload: text(action?.["payload"]),
      source_actor_display: text(action?.["actor_display"]),
    };
  },
  canOpen(user, row) {
    if (!row.request_stage) return false;
    return (
      row.provider_principal_id === user.principalId ||
      (isReviewStage(row.request_stage) &&
        user.onboardingReviewerRoles.includes(REVIEWER_FOR_STAGE[row.request_stage]))
    );
  },
  toSource(row) {
    return onboardingNotificationSource(
      row.kind,
      row.stage,
      { id: row.request_id!, title: row.title ?? "" },
      row.source_actor_display ?? "",
      row.kind === "onboarding-send-back" ? (row.source_note ?? "") : answerOf(row.source_payload),
    );
  },
};

export const NOTIFICATION_SERVER_SOURCES: Readonly<
  Record<NotificationSource, NotificationServerSource>
> = { onboarding };

export function serverSourceFor(kind: NotificationKind): NotificationServerSource {
  return NOTIFICATION_SERVER_SOURCES[NOTIFICATION_KIND_SPECS[kind].source];
}
