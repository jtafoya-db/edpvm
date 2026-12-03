// @vitest-environment node
/**
 * In-app notifications (#101) at the DataStore seam, on both adapters.
 *
 * Notifications are created only as a side effect of an onboarding send-back
 * (to the request's provider) or resubmission (fanned out to each current
 * member of the EDP admin group, from the membership snapshot, #101 Q1).
 * Every read and mark is for the server-resolved signed-in person only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { GroupMembership, SnapshotRun } from "../group-membership";
import type { OnboardingIntake, OnboardingRequest } from "../onboarding";
import { COMPLETE_INTAKE_ANSWERS } from "../onboarding/intake.fixtures";
import { createMemoryNotifications } from "../notifications/memory";
import { resolveGroupRecipients, resolveNotificationRecipients } from "../notifications/recipients";
import {
  NOTIFICATION_KIND_SPECS,
  type NotificationKind,
  type NotificationKindSpec,
} from "../notifications/types";
import { NOTIFICATION_SOURCES, type NotificationSourceDefinition } from "../notifications/source";
import type { DataStore } from "../store";
import { insertNotifications } from "../../server/delta/areas/notifications-model.ts";
import {
  NOTIFICATION_SERVER_SOURCES,
  type NotificationServerSource,
} from "../../server/delta/areas/notification-sources.ts";
import type { UserProfile } from "../types";
import {
  NOTIFICATION_BACKENDS,
  createNotificationHarness,
  type NotificationHarness,
} from "./notification-backends";

const QUESTIONS = "Confirm the source system for the case signals.";
const ANSWER = "It is the Individual Master File, nightly.";
const ADMIN_GROUP = "grp-edp-admin";

const person = (principalId: string, name: string, admin = false): UserProfile => ({
  principalId,
  name,
  initials: name.slice(0, 2).toUpperCase(),
  title: "",
  tenant: "",
  email: `${principalId}@example.gov`,
  isOnboardingLead: false,
  isAdmin: admin,
  onboardingReviewerRoles: admin ? ["business-office", "ccb"] : [],
});
const PROVIDER = person("scim-provider", "Pat Provider");
const ADMIN_A = person("scim-admin-a", "Ana Admin", true);
const ADMIN_B = person("scim-admin-b", "Ben Admin", true);
const ADMIN_C = person("scim-admin-c", "Cy Admin", true);
const STRANGER = person("scim-stranger", "Sam Stranger");

const INTAKE: OnboardingIntake = {
  initiativeName: "Collections case signals",
  businessCase: "Prioritize balance-due cases across treatment streams.",
  annualBenefit: 1_250_000,
  levers: ["taxgap"],
  datasets: [
    {
      name: "Case signals",
      sourceSystem: "IMF / Individual Master File",
      domain: "individual-filing",
      ingestionMethod: "eftu",
      datasetTag: "case_signals",
      owners: [{ name: "Olive Owner", email: "olive.owner@example.gov" }],
    },
  ],
  workspaceNeeds: { isolation: "shared", teamSize: 6 },
  answers: { dataName: "Collections case signals", ...COMPLETE_INTAKE_ANSWERS },
  initiativeOwner: { kind: "self" },
};

/**
 * One row of the EDP admin group as the snapshot job writes it: the `admin`
 * kind, collected wherever EDP_ADMIN_GROUP_ID is set (product owner decision,
 * 2026-10-31; #148 decision 2, #226).
 */
const member = (userId: string, removedAt?: string): GroupMembership => ({
  groupName: "edp-admins",
  groupId: ADMIN_GROUP,
  kind: "admin",
  domain: "",
  managedBy: "scim",
  userId,
  email: `${userId}@example.gov`,
  displayName: userId,
  firstSeen: "2026-10-01T00:00:00.000Z",
  lastSeen: "2026-10-30T14:50:00.000Z",
  ...(removedAt ? { removedAt } : {}),
});

const freshRun = (overrides: Partial<SnapshotRun> = {}): SnapshotRun => ({
  runId: "run-1",
  startedAt: "2026-10-30T14:49:00.000Z",
  endedAt: "2026-10-30T14:50:00.000Z",
  status: "succeeded",
  groupsExpected: [ADMIN_GROUP],
  groupsRead: [ADMIN_GROUP],
  complete: true,
  ...overrides,
});

let clock: Date;
let signedIn: UserProfile;
let rows: GroupMembership[];
let run: SnapshotRun | null;
let adminGroupId: string | undefined;

/** The deployment's EDP_ADMIN_GROUP_ID, and what the snapshot job has written. */
const snapshot = () => ({ adminGroupId, rows, run });

beforeEach(() => {
  clock = new Date("2026-10-30T15:00:00.000Z");
  signedIn = PROVIDER;
  rows = [
    member(ADMIN_A.principalId),
    member(ADMIN_B.principalId),
    member("scim-former", "2026-10-20T00:00:00.000Z"),
  ];
  run = freshRun();
  adminGroupId = ADMIN_GROUP;
});

describe.each(NOTIFICATION_BACKENDS)("notifications on the %s backend", (backend) => {
  let harness: NotificationHarness;
  let store: DataStore;
  const as = <T>(user: UserProfile, call: () => Promise<T>): Promise<T> => {
    signedIn = user;
    return call();
  };
  const tick = () => {
    clock = new Date(clock.getTime() + 60_000);
  };

  beforeEach(() => {
    harness = createNotificationHarness(backend, {
      currentUser: async () => structuredClone(signedIn),
      now: () => clock,
      snapshot,
    });
    store = harness.store;
  });

  const submitted = async (provider: UserProfile = PROVIDER): Promise<OnboardingRequest> => {
    const request = await as(provider, () => store.onboarding.submit(INTAKE));
    tick();
    return request;
  };
  const sentBack = async (
    request: OnboardingRequest,
    reviewer: UserProfile = ADMIN_A,
  ): Promise<OnboardingRequest> => {
    const result = await as(reviewer, () =>
      store.onboarding.decide(request.id, { type: "send-back", to: "submitted", note: QUESTIONS }),
    );
    tick();
    return result;
  };
  const resubmitted = async (
    request: OnboardingRequest,
    provider: UserProfile = PROVIDER,
  ): Promise<OnboardingRequest> => {
    const result = await as(provider, () =>
      store.onboarding.resubmit(request.id, { answer: ANSWER }),
    );
    tick();
    return result;
  };

  it("a send-back notifies the provider with the questions, the stage and a link to the request", async () => {
    const request = await submitted();
    const sentAt = clock.toISOString();
    const result = await sentBack(request);

    expect(result.decisions.at(-1)?.notificationDelivery).toEqual({ status: "delivered" });

    const list = await as(PROVIDER, () => store.notifications.list());
    expect(list).toEqual([
      {
        id: expect.any(String),
        kind: "onboarding-send-back",
        stage: "business-roi-review",
        stageLabel: "Business & ROI review",
        sourceActionId: expect.any(String),
        actorPrincipalId: ADMIN_A.principalId,
        actorApp: "staff",
        createdAt: sentAt,
        readAt: null,
        source: {
          requestId: request.id,
          title: "Collections case signals",
          actorName: "Ana Admin",
          message: QUESTIONS,
          link: { screen: "onboarding-requests", requestId: request.id },
        },
      },
    ]);
    expect(list[0]!.sourceActionId).not.toBe("");
    await expect(as(PROVIDER, () => store.notifications.unreadCount())).resolves.toBe(1);
    // The reviewer who acted is never notified of their own action.
    await expect(as(ADMIN_A, () => store.notifications.list())).resolves.toEqual([]);
  });

  it("records an undelivered outcome when a source action has no other recipient", async () => {
    const request = await submitted(ADMIN_A);
    const result = await sentBack(request, ADMIN_A);

    expect(result.decisions.at(-1)?.notificationDelivery).toEqual({
      status: "undelivered",
      reason: "no-recipients",
    });
    await expect(as(ADMIN_A, () => store.notifications.list())).resolves.toEqual([]);
  });

  it("registers a second source that emits, lists, opens and marks read through the same contract", async () => {
    const kind = "onboarding-send-back";
    const originalSpec = NOTIFICATION_KIND_SPECS[kind];
    const responseKind = "onboarding-response";
    const originalResponseSpec = NOTIFICATION_KIND_SPECS[responseKind];
    const displaySources = NOTIFICATION_SOURCES as unknown as Record<
      string,
      NotificationSourceDefinition
    >;
    const serverSources = NOTIFICATION_SERVER_SOURCES as unknown as Record<
      string,
      NotificationServerSource
    >;

    // A source used only by this contract test. No fake production kind ships:
    // the existing writer emits it, while this one registry entry owns its
    // read join, visibility, projection, stage words and destination.
    try {
      displaySources["contract-test"] = {
        stageLabel: (stage) => `Test stage: ${stage}`,
        link: (_kind, _stage, requestId) => ({ screen: "contract-test", requestId }) as never,
      };
      serverSources["contract-test"] = {
        dependsOn: ["onboarding"],
        joinSql(names) {
          const request = names.table("onboarding", "onboarding_requests");
          const action = names.table("onboarding", "onboarding_request_actions");
          return {
            columns:
              `coalesce(test_request.display_code, concat('ONB-', CAST(test_request.display_number AS STRING))) AS request_id, ` +
              `test_request.title, test_request.provider_principal_id, test_request.stage AS request_stage, ` +
              `test_action.note AS source_note, test_action.payload AS source_payload, ` +
              `test_action.actor_display AS source_actor_display`,
            joins:
              `LEFT JOIN ${request} test_request ON test_request.id = n.source_record_id ` +
              `LEFT JOIN ${action} test_action ON test_action.action_id = n.source_action_id`,
          };
        },
        fromSnapshot(snapshot, row) {
          const request = snapshot
            .table<Record<string, unknown>>("onboarding", "onboarding_requests")
            .find((candidate) => candidate["id"] === row["source_record_id"]);
          const action = snapshot
            .table<Record<string, unknown>>("onboarding", "onboarding_request_actions")
            .find((candidate) => candidate["action_id"] === row["source_action_id"]);
          const value = (field: string) =>
            request?.[field] === null || request?.[field] === undefined
              ? null
              : String(request[field]);
          const actionValue = (field: string) =>
            action?.[field] === null || action?.[field] === undefined
              ? null
              : String(action[field]);
          return {
            request_id: request
              ? (value("display_code") ?? `ONB-${value("display_number")}`)
              : null,
            title: value("title"),
            provider_principal_id: value("provider_principal_id"),
            request_stage: value("stage") as never,
            source_note: actionValue("note"),
            source_payload: actionValue("payload"),
            source_actor_display: actionValue("actor_display"),
          };
        },
        canOpen: (user, row) =>
          row.provider_principal_id === user.principalId && row.request_id !== null,
        toSource: (row) => ({
          requestId: row.request_id!,
          title: `Contract source: ${row.title ?? ""}`,
          actorName: row.source_actor_display ?? "",
          message: `Contract message: ${row.source_note ?? ""}`,
          link: { screen: "contract-test", requestId: row.request_id! } as never,
        }),
      };
      (NOTIFICATION_KIND_SPECS as unknown as Record<string, NotificationKindSpec>)[kind] = {
        ...originalSpec,
        source: "contract-test" as never,
      };
      (NOTIFICATION_KIND_SPECS as unknown as Record<string, NotificationKindSpec>)[responseKind] = {
        ...originalResponseSpec,
        source: "contract-test" as never,
      };

      const request = await submitted();
      const returned = await sentBack(request);

      await expect(as(PROVIDER, () => store.notifications.unreadCount())).resolves.toBe(1);
      const [notification] = await as(PROVIDER, () => store.notifications.list());
      expect(notification).toMatchObject({
        kind,
        stageLabel: "Test stage: business-roi-review",
        readAt: null,
        source: {
          requestId: request.id,
          title:
            backend === "memory"
              ? "Collections case signals"
              : "Contract source: Collections case signals",
          message: backend === "memory" ? QUESTIONS : `Contract message: ${QUESTIONS}`,
          link: { screen: "contract-test", requestId: request.id },
        },
      });

      // An onboarding reviewer could open this source under onboarding's rule,
      // but the synthetic source deliberately allows only the provider.
      const response = await resubmitted(returned);
      expect(response.decisions.at(-1)?.notificationDelivery).toEqual({ status: "delivered" });
      const [reviewerNotification] = await as(ADMIN_A, () => store.notifications.list());
      expect(reviewerNotification).toMatchObject({
        kind: responseKind,
        source: backend === "memory" ? expect.any(Object) : null,
      });

      await as(PROVIDER, () => store.notifications.markRead(notification!.id));
      await expect(as(PROVIDER, () => store.notifications.unreadCount())).resolves.toBe(0);
      await expect(as(PROVIDER, () => store.notifications.list())).resolves.toEqual([
        expect.objectContaining({ id: notification!.id, readAt: expect.any(String) }),
      ]);

      const selfRequest = await submitted(ADMIN_A);
      const undelivered = await sentBack(selfRequest, ADMIN_A);
      expect(undelivered.decisions.at(-1)?.notificationDelivery).toEqual({
        status: "undelivered",
        reason: "no-recipients",
      });
    } finally {
      (NOTIFICATION_KIND_SPECS as unknown as Record<string, NotificationKindSpec>)[kind] =
        originalSpec;
      (NOTIFICATION_KIND_SPECS as unknown as Record<string, NotificationKindSpec>)[responseKind] =
        originalResponseSpec;
      delete displaySources["contract-test"];
      delete serverSources["contract-test"];
    }
  });

  it("a resubmission notifies each current member of the EDP admin group, linking to the inbox item", async () => {
    const request = await sentBack(await submitted());
    const answeredAt = clock.toISOString();
    const result = await resubmitted(request);

    expect(result.decisions.at(-1)?.resubmission?.reviewerNotification).toEqual({
      status: "delivered",
    });
    expect(result.decisions.at(-1)?.notificationDelivery).toEqual({ status: "delivered" });
    for (const admin of [ADMIN_A, ADMIN_B]) {
      const list = await as(admin, () => store.notifications.list());
      expect(list).toEqual([
        expect.objectContaining({
          kind: "onboarding-response",
          stage: "business-roi-review",
          actorPrincipalId: PROVIDER.principalId,
          actorApp: "tenant",
          createdAt: answeredAt,
          readAt: null,
          source: {
            requestId: request.id,
            title: "Collections case signals",
            actorName: "Pat Provider",
            message: ANSWER,
            link: { screen: "edp-admin", section: "business-office", requestId: request.id },
          },
        }),
      ]);
    }
    // One source action for every member's row.
    const [a] = await as(ADMIN_A, () => store.notifications.list());
    const [b] = await as(ADMIN_B, () => store.notifications.list());
    expect(a!.id).not.toBe(b!.id);
    expect(a!.sourceActionId).toBe(b!.sourceActionId);
    // A removed member, the provider and a stranger get nothing for it.
    await expect(
      as(person("scim-former", "Former", true), () => store.notifications.list()),
    ).resolves.toEqual([]);
    expect((await as(PROVIDER, () => store.notifications.list())).map((n) => n.kind)).toEqual([
      "onboarding-send-back",
    ]);
    await expect(as(STRANGER, () => store.notifications.list())).resolves.toEqual([]);
  });

  it("gives each member their own read state", async () => {
    await resubmitted(await sentBack(await submitted()));
    const [mine] = await as(ADMIN_A, () => store.notifications.list());

    await as(ADMIN_A, () => store.notifications.markRead(mine!.id));

    await expect(as(ADMIN_A, () => store.notifications.unreadCount())).resolves.toBe(0);
    await expect(as(ADMIN_B, () => store.notifications.unreadCount())).resolves.toBe(1);
    const [read] = await as(ADMIN_A, () => store.notifications.list());
    expect(read!.readAt).toEqual(expect.any(String));
  });

  it("is recipient-scoped: nobody can read or mark another person's notification", async () => {
    await sentBack(await submitted());
    const [theirs] = await as(PROVIDER, () => store.notifications.list());

    await expect(as(STRANGER, () => store.notifications.list())).resolves.toEqual([]);
    await expect(as(STRANGER, () => store.notifications.unreadCount())).resolves.toBe(0);
    await expect(
      as(STRANGER, () => store.notifications.markRead(theirs!.id)),
    ).rejects.toMatchObject({
      code: "not-found",
    });
    // An admin can't mark the provider's either; they hold no row of it.
    await expect(as(ADMIN_B, () => store.notifications.markRead(theirs!.id))).rejects.toMatchObject(
      {
        code: "not-found",
      },
    );
    await as(STRANGER, () => store.notifications.markAllRead());
    await expect(as(PROVIDER, () => store.notifications.unreadCount())).resolves.toBe(1);
  });

  it("opening marks read, idempotently; mark all read clears the count", async () => {
    const first = await sentBack(await submitted());
    await resubmitted(first);
    await sentBack(first, ADMIN_B);
    const list = await as(PROVIDER, () => store.notifications.list());
    expect(list).toHaveLength(2);
    // Newest first.
    expect(list[0]!.actorPrincipalId).toBe(ADMIN_B.principalId);

    await as(PROVIDER, () => store.notifications.markRead(list[1]!.id));
    await as(PROVIDER, () => store.notifications.markRead(list[1]!.id));
    await expect(as(PROVIDER, () => store.notifications.unreadCount())).resolves.toBe(1);

    await as(PROVIDER, () => store.notifications.markAllRead());
    await expect(as(PROVIDER, () => store.notifications.unreadCount())).resolves.toBe(0);
    await as(PROVIDER, () => store.notifications.markAllRead());
    await expect(as(PROVIDER, () => store.notifications.unreadCount())).resolves.toBe(0);
  });

  it("writes no notification for a refused send-back", async () => {
    const request = await submitted();
    await expect(
      as(ADMIN_A, () =>
        store.onboarding.decide(request.id, { type: "send-back", to: "submitted", note: "  " }),
      ),
    ).rejects.toThrow(/needs questions/);
    // Nor for one by someone who can't review it.
    await expect(
      as(STRANGER, () =>
        store.onboarding.decide(request.id, {
          type: "send-back",
          to: "submitted",
          note: QUESTIONS,
        }),
      ),
    ).rejects.toThrow();

    await expect(as(PROVIDER, () => store.notifications.list())).resolves.toEqual([]);
    expect(harness.storedRows()).toEqual([]);
  });

  it("writes one notification for a replayed send-back", async () => {
    const request = await submitted();
    const intent = { key: "00000000-0000-4000-8000-000000000101", version: request.version };
    const decision = { type: "send-back", to: "submitted", note: QUESTIONS } as const;

    const first = await as(ADMIN_A, () => store.onboarding.decide(request.id, decision, intent));
    const replay = await as(ADMIN_A, () => store.onboarding.decide(request.id, decision, intent));

    expect(replay.version).toBe(first.version);
    await expect(as(PROVIDER, () => store.notifications.list())).resolves.toHaveLength(1);
  });

  it("writes one reviewer fan-out for a replayed resubmission", async () => {
    const request = await sentBack(await submitted());
    const intent = { key: "00000000-0000-4000-8000-000000000102", version: request.version };
    const resubmission = { answer: ANSWER };

    const first = await as(PROVIDER, () =>
      store.onboarding.resubmit(request.id, resubmission, intent),
    );
    const replay = await as(PROVIDER, () =>
      store.onboarding.resubmit(request.id, resubmission, intent),
    );

    expect(replay.version).toBe(first.version);
    expect(replay.decisions.filter((d) => d.kind === "resubmit")).toHaveLength(1);
    for (const admin of [ADMIN_A, ADMIN_B]) {
      await expect(as(admin, () => store.notifications.list())).resolves.toHaveLength(1);
    }
    // One row per member, however many times the intent is sent.
    expect(
      harness.storedRows().filter((row) => row["kind"] === "onboarding-response"),
    ).toHaveLength(2);
  });

  it("never notifies the actor: a provider who is also an EDP admin", async () => {
    const own = await sentBack(await submitted(ADMIN_A), ADMIN_B);
    expect((await as(ADMIN_A, () => store.notifications.list())).map((n) => n.kind)).toEqual([
      "onboarding-send-back",
    ]);

    await resubmitted(own, ADMIN_A);

    expect((await as(ADMIN_A, () => store.notifications.list())).map((n) => n.kind)).toEqual([
      "onboarding-send-back",
    ]);
    expect((await as(ADMIN_B, () => store.notifications.list())).map((n) => n.kind)).toEqual([
      "onboarding-response",
    ]);
  });

  it("gives a later joiner nothing retroactively", async () => {
    await resubmitted(await sentBack(await submitted()));
    rows = [...rows, member(ADMIN_C.principalId)];

    await expect(as(ADMIN_C, () => store.notifications.list())).resolves.toEqual([]);
  });

  it("keeps a former member's notification, reachable only while they are EDP staff", async () => {
    await resubmitted(await sentBack(await submitted()));
    const leftGroup = { ...ADMIN_B, isAdmin: false, onboardingReviewerRoles: [] };

    await expect(as(leftGroup, () => store.notifications.list())).resolves.toEqual([]);
    await expect(as(leftGroup, () => store.notifications.unreadCount())).resolves.toBe(0);
    expect(
      harness.storedRows().filter((row) => JSON.stringify(row).includes(ADMIN_B.principalId)),
    ).toHaveLength(1);
    // Back in the group: the same notification, never a new one.
    await expect(as(ADMIN_B, () => store.notifications.list())).resolves.toHaveLength(1);
  });

  it("shows no source text once the recipient can no longer open the request", async () => {
    const request = await resubmitted(await sentBack(await submitted()));
    const atCcb = await as(ADMIN_A, () =>
      store.onboarding.decide(request.id, { type: "approve", note: "" }),
    );
    // Past both review stages, only the provider can open it.
    await as(ADMIN_A, () => store.onboarding.decide(atCcb.id, { type: "approve", note: "" }));

    const [theirs] = await as(ADMIN_B, () => store.notifications.list());
    expect(theirs).toMatchObject({ kind: "onboarding-response", source: null });
    const [providers] = await as(PROVIDER, () => store.notifications.list());
    expect(providers!.source?.message).toBe(QUESTIONS);
  });

  it.each([
    [
      "the snapshot has never run",
      (): void => {
        run = null;
      },
      "snapshot-missing",
    ],
    [
      "the newest run is older than two cadences",
      (): void => {
        run = freshRun({ endedAt: "2026-10-30T14:00:00.000Z" });
      },
      "snapshot-stale",
    ],
    [
      "the newest run is partial",
      (): void => {
        run = freshRun({ status: "partial", groupsRead: [], complete: false });
      },
      "snapshot-stale",
    ],
    [
      "the admin group isn't in the snapshot",
      (): void => {
        run = freshRun({ groupsExpected: ["grp-other"], groupsRead: ["grp-other"] });
      },
      "group-not-in-snapshot",
    ],
    [
      "the admin group's ID is only on rows of another kind",
      (): void => {
        rows = rows.map((row) => ({ ...row, kind: "domain", domain: "edp" }));
      },
      "no-recipients",
    ],
    [
      "no admin group is configured",
      (): void => {
        adminGroupId = undefined;
      },
      "no-admin-group",
    ],
    [
      "the only member is the provider",
      (): void => {
        rows = [member(PROVIDER.principalId)];
      },
      "no-recipients",
    ],
  ] as const)(
    "records reviewer notifications as undelivered, never delivered, when %s",
    async (_case, arrange, reason) => {
      const request = await sentBack(await submitted());
      arrange();

      const result = await resubmitted(request);

      // The resubmission still commits: the request is back in the inbox.
      expect(result.stage).toBe("business-roi-review");
      expect(result.decisions.at(-1)?.resubmission?.reviewerNotification).toEqual({
        status: "undelivered",
        reason,
      });
      const reread = await as(ADMIN_A, () => store.onboarding.get(request.id));
      expect(reread?.decisions.at(-1)?.resubmission?.reviewerNotification).toEqual({
        status: "undelivered",
        reason,
      });
      for (const admin of [ADMIN_A, ADMIN_B]) {
        await expect(as(admin, () => store.notifications.list())).resolves.toEqual([]);
      }
    },
  );

  it("stores no free text on a notification or read row", async () => {
    await resubmitted(await sentBack(await submitted()));
    const [mine] = await as(ADMIN_A, () => store.notifications.list());
    await as(ADMIN_A, () => store.notifications.markRead(mine!.id));

    const stored = harness.storedRows();
    expect(stored.length).toBeGreaterThanOrEqual(4);
    const text = JSON.stringify(stored);
    expect(text).not.toContain(QUESTIONS);
    expect(text).not.toContain(ANSWER);
    expect(text).not.toContain("Collections case signals");
  });
});

describe("separate tenant and staff apps (ADR-0008): each lists and marks only its own kinds", () => {
  const options = () => ({
    currentUser: async () => structuredClone(signedIn),
    now: () => clock,
    snapshot,
  });
  const as = <T>(user: UserProfile, call: () => Promise<T>): Promise<T> => {
    signedIn = user;
    return call();
  };

  /** ADMIN_A holds a send-back (on their own request) and a response (on the provider's). */
  async function seeded() {
    const both = createNotificationHarness("delta", options());
    const tenant = createNotificationHarness("delta", {
      ...options(),
      serves: ["tenant"],
      warehouse: both.warehouse!,
    });
    const staff = createNotificationHarness("delta", {
      ...options(),
      serves: ["staff"],
      warehouse: both.warehouse!,
    });
    const store = both.store;
    const own = await as(ADMIN_A, () => store.onboarding.submit(INTAKE));
    await as(ADMIN_B, () =>
      store.onboarding.decide(own.id, { type: "send-back", to: "submitted", note: QUESTIONS }),
    );
    const theirs = await as(PROVIDER, () => store.onboarding.submit(INTAKE));
    await as(ADMIN_B, () =>
      store.onboarding.decide(theirs.id, { type: "send-back", to: "submitted", note: QUESTIONS }),
    );
    await as(PROVIDER, () => store.onboarding.resubmit(theirs.id, { answer: ANSWER }));
    const all = await as(ADMIN_A, () => store.notifications.list());
    const sendBack = all.find((n) => n.kind === "onboarding-send-back")!;
    const response = all.find((n) => n.kind === "onboarding-response")!;
    expect([sendBack, response].every(Boolean)).toBe(true);
    return { tenant, staff, sendBack, response };
  }

  it("the tenant app lists, counts and marks only send-backs", async () => {
    const { tenant, staff, sendBack, response } = await seeded();

    expect((await as(ADMIN_A, () => tenant.store.notifications.list())).map((n) => n.id)).toEqual([
      sendBack.id,
    ]);
    await expect(as(ADMIN_A, () => tenant.store.notifications.unreadCount())).resolves.toBe(1);
    await expect(
      as(ADMIN_A, () => tenant.store.notifications.markRead(response.id)),
    ).rejects.toMatchObject({ code: "not-found" });
    await as(ADMIN_A, () => tenant.store.notifications.markAllRead());
    await expect(as(ADMIN_A, () => tenant.store.notifications.unreadCount())).resolves.toBe(0);
    // The staff app's response is untouched.
    await expect(as(ADMIN_A, () => staff.store.notifications.unreadCount())).resolves.toBe(1);
    // The staff endpoints aren't mounted here at all.
    signedIn = ADMIN_A;
    const res = await tenant.fetch!("/api/reads/notifications/staff-mine");
    expect(res.status).toBe(404);
  });

  it("the staff app lists, counts and marks only responses", async () => {
    const { tenant, staff, sendBack, response } = await seeded();

    expect((await as(ADMIN_A, () => staff.store.notifications.list())).map((n) => n.id)).toEqual([
      response.id,
    ]);
    await expect(
      as(ADMIN_A, () => staff.store.notifications.markRead(sendBack.id)),
    ).rejects.toMatchObject({ code: "not-found" });
    await as(ADMIN_A, () => staff.store.notifications.markAllRead());
    await expect(as(ADMIN_A, () => staff.store.notifications.unreadCount())).resolves.toBe(0);
    await expect(as(ADMIN_A, () => tenant.store.notifications.unreadCount())).resolves.toBe(1);
    // A provider reaches nothing in the staff app.
    await expect(as(PROVIDER, () => staff.store.notifications.list())).resolves.toEqual([]);
    signedIn = ADMIN_A;
    const res = await staff.fetch!("/api/reads/notifications/mine");
    expect(res.status).toBe(404);
  });
});

describe("the EDP admin group's ID never reaches a tenant (#101)", () => {
  it("is in the latest run for EDP staff only; a tenant gets its freshness without it", async () => {
    const delta = createNotificationHarness("delta", {
      currentUser: async () => structuredClone(signedIn),
      now: () => clock,
      snapshot,
    });
    signedIn = PROVIDER;
    const forProvider = await delta.store.groupMemberships.latestRun();
    expect(forProvider).toMatchObject({ status: "succeeded", complete: true, groupsRead: [] });
    expect(JSON.stringify(forProvider)).not.toContain(ADMIN_GROUP);
    // Nor in the member rows a tenant can read.
    const rowsForProvider = await delta.store.groupMemberships.listMemberships({
      includeRemoved: true,
    });
    expect(JSON.stringify(rowsForProvider)).not.toContain(ADMIN_GROUP);

    signedIn = ADMIN_A;
    await expect(delta.store.groupMemberships.latestRun()).resolves.toMatchObject({
      groupsRead: [ADMIN_GROUP],
      complete: true,
    });
    expect(
      (await delta.store.groupMemberships.listMemberships()).map((row) => row.userId).sort(),
    ).toEqual([ADMIN_A.principalId, ADMIN_B.principalId]);
  });
});

describe("one source action that writes two kinds gets distinct notifications (#101 reuse)", () => {
  it("on the memory backend: two deliveries from one action", async () => {
    signedIn = ADMIN_A;
    const { store, outbox } = createMemoryNotifications({
      currentUser: async () => structuredClone(signedIn),
      now: () => clock,
    });
    const emission = (kind: NotificationKind) => ({
      kind,
      stage: "business-roi-review",
      sourceRecordId: "ONB-TEST01",
      sourceActionId: "action-1",
      recipients: [ADMIN_A.principalId],
      actor: { principalId: PROVIDER.principalId, app: "job" as const },
      createdAt: clock.toISOString(),
      delivery: { status: "delivered" as const },
    });
    outbox.enqueue(emission("onboarding-send-back"), async () => null);
    outbox.enqueue(emission("onboarding-response"), async () => null);

    const list = await store.list();
    expect(list.map((n) => n.kind).sort()).toEqual(["onboarding-response", "onboarding-send-back"]);
    expect(new Set(list.map((n) => n.id)).size).toBe(2);
  });

  it("on the Delta backend: two insertNotifications calls in one atomic block", async () => {
    const delta = createNotificationHarness("delta", {
      currentUser: async () => structuredClone(signedIn),
      now: () => clock,
      snapshot,
      extraAreas: (registry) =>
        registry.command({
          area: "test",
          name: "notify-twice",
          app: "tenant",
          payload: z.object({ requestUuid: z.string() }).strict(),
          leadActionTable: {
            schema: "onboarding",
            table: "onboarding_request_actions",
            recordIdColumn: "onboarding_request_id",
          },
          async plan(ctx) {
            const recipients = [ADMIN_A.principalId, ADMIN_B.principalId];
            const common = {
              stage: "business-roi-review" as const,
              recipients,
              delivery: { status: "delivered" as const },
            };
            await insertNotifications(ctx, {
              ...common,
              kind: "onboarding-send-back",
              sourceRecordId: ctx.payload.requestUuid,
            });
            await insertNotifications(ctx, {
              ...common,
              kind: "onboarding-response",
              sourceRecordId: ctx.payload.requestUuid,
            });
            return {
              recordId: ctx.payload.requestUuid,
              recordVersion: 99,
              leadAction: { action: "sent-back", note: "" },
            };
          },
          resultRow: ({ block, recordId }) => `SELECT ${block.bind(recordId)} AS id`,
          result: (row) => row,
        }),
    });
    signedIn = PROVIDER;
    const request = await delta.store.onboarding.submit(INTAKE);
    const requestUuid = delta.warehouse!.query<{ id: string }>(
      "SELECT id FROM onboarding__onboarding_requests",
    )[0]!.id;
    expect(requestUuid).toBeTruthy();

    const response = await delta.fetch!("/api/commands/test/notify-twice", {
      method: "POST",
      body: JSON.stringify({
        idempotencyKey: "00000000-0000-4000-8000-000000000355",
        expectedVersion: request.version,
        payload: { requestUuid },
      }),
    });

    expect(response.status, await response.clone().text()).toBe(200);
    const stored = delta.storedRows().filter((row) => row["source_record_id"] === requestUuid);
    expect(stored).toHaveLength(4);
    expect(new Set(stored.map((row) => row["id"])).size).toBe(4);
    signedIn = ADMIN_A;
    expect((await delta.store.notifications.list()).map((n) => n.kind).sort()).toEqual([
      "onboarding-response",
      "onboarding-send-back",
    ]);
  });
});

describe("actor_app (#101 reuse)", () => {
  it("lets a job or the system write a notification, as ActorApp allows", () => {
    const text = readFileSync(join(process.cwd(), "resources/store-notifications.sql"), "utf8");
    for (const table of ["notifications", "notification_actions"]) {
      expect(text).toContain(
        `ADD CONSTRAINT ${table}_actor_app CHECK (actor_app IN ('tenant', 'staff', 'job', 'system'));`,
      );
    }
  });
});

describe("generic notification recipients (#355)", () => {
  it("passes through a named person unless that person performed the action", async () => {
    const directory = { adminGroupId: ADMIN_GROUP, reader: undefined };

    await expect(
      resolveNotificationRecipients(
        { type: "person", principalId: ADMIN_A.principalId },
        directory,
        { now: clock, actorPrincipalId: PROVIDER.principalId },
      ),
    ).resolves.toEqual({ delivery: { status: "delivered" }, recipients: [ADMIN_A.principalId] });
    await expect(
      resolveNotificationRecipients(
        { type: "person", principalId: PROVIDER.principalId },
        directory,
        { now: clock, actorPrincipalId: PROVIDER.principalId },
      ),
    ).resolves.toEqual({
      delivery: { status: "undelivered", reason: "no-recipients" },
      recipients: [],
    });
  });

  it("resolves any allowlisted snapshot group instead of assuming the EDP admin group", async () => {
    const otherGroup = "grp-safeguards";
    const otherMember = {
      ...member(ADMIN_C.principalId),
      groupId: otherGroup,
      kind: "domain" as const,
      domain: "safeguards",
    };
    const reader = {
      latestRun: async () => freshRun({ groupsExpected: [otherGroup], groupsRead: [otherGroup] }),
      listMemberships: async () => [otherMember],
    };

    await expect(
      resolveGroupRecipients(
        otherGroup,
        { reader },
        { now: clock, actorPrincipalId: PROVIDER.principalId },
      ),
    ).resolves.toEqual({ delivery: { status: "delivered" }, recipients: [ADMIN_C.principalId] });
  });
});
