import "@testing-library/jest-dom/vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryStore, type DataStore, type OnboardingIntake, type UserProfile } from "@/data";
import { StoreProvider } from "@/data/store-provider";
import { makeSnapshot } from "@/data/__tests__/fixture";
import { createMemoryGroupMembershipReader } from "@/data/group-membership";
import { COMPLETE_INTAKE_ANSWERS } from "@/data/onboarding/intake.fixtures";
import { MyOnboardingRequests, OnboardingInbox } from "../Onboarding";
import { Notifications } from "./NotificationsScreen";
import { NotificationsNavButton } from "./NotificationsNavButton";

afterEach(cleanup);

const BASE = makeSnapshot().user;
const PROVIDER: UserProfile = {
  ...BASE,
  principalId: "scim-provider",
  name: "Pat Provider",
  isAdmin: false,
  onboardingReviewerRoles: [],
};
const ADMIN: UserProfile = {
  ...BASE,
  principalId: "scim-admin",
  name: "Ana Admin",
  isAdmin: true,
  onboardingReviewerRoles: ["business-office", "ccb"],
};
const STRANGER: UserProfile = {
  ...BASE,
  principalId: "scim-stranger",
  name: "Sam Stranger",
  isAdmin: false,
  onboardingReviewerRoles: [],
};
const QUESTIONS = "Confirm the source system.";

const INTAKE: OnboardingIntake = {
  initiativeName: "Collections case signals",
  businessCase: "Prioritize balance-due cases.",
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
  workspaceNeeds: { isolation: "Not sure", teamSize: 6 },
  answers: { ...COMPLETE_INTAKE_ANSWERS },
  initiativeOwner: { kind: "self" },
};

let signedIn: UserProfile = PROVIDER;
let withSnapshot = true;

function newStore(): DataStore {
  return createMemoryStore(makeSnapshot(), {
    currentUser: async () => structuredClone(signedIn),
    reviewerGroup: () => ({
      adminGroupId: withSnapshot ? "grp-admin" : undefined,
      // The EDP admin group as the snapshot job writes it: the `admin` kind.
      reader: createMemoryGroupMembershipReader(
        [
          {
            groupName: "edp-admins",
            groupId: "grp-admin",
            kind: "admin",
            domain: "",
            managedBy: "scim",
            userId: ADMIN.principalId,
            email: "ana@example.gov",
            displayName: "Ana Admin",
            firstSeen: new Date().toISOString(),
            lastSeen: new Date().toISOString(),
          },
        ],
        async () => ({ edpStaff: true }),
        {
          runId: "run",
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          status: "succeeded",
          groupsExpected: ["grp-admin"],
          groupsRead: ["grp-admin"],
          complete: true,
        },
      ),
    }),
  });
}

function renderAs(store: DataStore, user: UserProfile, ui: ReactNode) {
  signedIn = user;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StoreProvider store={store}>{ui}</StoreProvider>
    </QueryClientProvider>,
  );
}

async function as<T>(user: UserProfile, call: () => Promise<T>): Promise<T> {
  signedIn = user;
  return call();
}

/** A request the admin sent back to the provider. */
async function sentBack(store: DataStore) {
  const request = await as(PROVIDER, () => store.onboarding.submit(INTAKE));
  await as(ADMIN, () =>
    store.onboarding.decide(request.id, { type: "send-back", to: "submitted", note: QUESTIONS }),
  );
  return request;
}

beforeEach(() => {
  withSnapshot = true;
  window.location.hash = "";
});

describe("the nav's notifications indicator", () => {
  it("shows the signed-in person's unread count, and only theirs", async () => {
    const store = newStore();
    await sentBack(store);

    renderAs(store, PROVIDER, <NotificationsNavButton go={vi.fn()} active={false} />);
    expect(await screen.findByRole("link", { name: "1 unread notification" })).toHaveTextContent(
      "1",
    );
    cleanup();

    renderAs(store, STRANGER, <NotificationsNavButton go={vi.fn()} active={false} />);
    const link = await screen.findByRole("link", { name: "Notifications, none unread" });
    // No badge at zero.
    expect(link).toHaveTextContent("");
  });

  it("goes to the notifications list", async () => {
    const store = newStore();
    const go = vi.fn();
    renderAs(store, PROVIDER, <NotificationsNavButton go={go} active={false} />);

    fireEvent.click(await screen.findByRole("link", { name: /notification/i }));

    expect(go).toHaveBeenCalledWith("notifications");
  });
});

describe("the notifications list", () => {
  it("shows the questions, stage and time, and opening one marks it read and goes to the request", async () => {
    const store = newStore();
    const request = await sentBack(store);
    renderAs(store, PROVIDER, <Notifications />);

    const list = await screen.findByRole("list", { name: "Notifications" });
    const item = within(list).getByRole("article");
    expect(item).toHaveTextContent(`Unread: Sent back with questions — ${request.id}`);
    expect(item).toHaveTextContent(`Questions: “${QUESTIONS}”`);
    expect(item).toHaveTextContent("Business & ROI review");
    expect(item).toHaveTextContent("Ana Admin");

    fireEvent.click(within(item).getByRole("button", { name: `Open ${request.id} to answer` }));

    expect(window.location.hash).toBe(`#onboarding-requests/${request.id}`);
    await waitFor(async () =>
      expect(await as(PROVIDER, () => store.notifications.unreadCount())).toBe(0),
    );
    await waitFor(() => expect(item).not.toHaveTextContent("Unread:"));
  });

  it("marks one read, or all read", async () => {
    const store = newStore();
    const first = await sentBack(store);
    await sentBack(store);
    renderAs(store, PROVIDER, <Notifications />);

    expect(await screen.findByText("2 unread notifications.")).toBeInTheDocument();
    const items = within(screen.getByRole("list", { name: "Notifications" })).getAllByRole(
      "article",
    );
    const older = items.find((item) => item.textContent?.includes(first.id))!;
    fireEvent.click(within(older).getByRole("button", { name: "Mark as read" }));
    expect(await screen.findByText("1 unread notification.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));

    expect(await screen.findByText("Everything is read.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark all read" })).not.toBeInTheDocument();
    await expect(as(PROVIDER, () => store.notifications.unreadCount())).resolves.toBe(0);
  });

  it("shows a reviewer the provider's answer, linking to the inbox item", async () => {
    const store = newStore();
    const request = await sentBack(store);
    await as(PROVIDER, () => store.onboarding.resubmit(request.id, { answer: "It is the IMF." }));
    renderAs(store, ADMIN, <Notifications />);

    const item = await screen.findByRole("article");
    expect(item).toHaveTextContent("The data provider answered");
    expect(item).toHaveTextContent("Answer: “It is the IMF.”");
    fireEvent.click(within(item).getByRole("button", { name: `Open ${request.id} in the inbox` }));
    expect(window.location.hash).toBe(`#edp-admin/business-office/${request.id}`);
  });

  it("says when there are none", async () => {
    renderAs(newStore(), STRANGER, <Notifications />);
    expect(await screen.findByText("No notifications yet.")).toBeInTheDocument();
  });
});

describe("a resubmission whose reviewers weren't notified", () => {
  it("says so on the provider's request and in the reviewer's inbox", async () => {
    withSnapshot = false;
    const store = newStore();
    const request = await sentBack(store);
    await as(PROVIDER, () => store.onboarding.resubmit(request.id, { answer: "It is the IMF." }));

    renderAs(store, PROVIDER, <MyOnboardingRequests />);
    expect(
      await screen.findByText(
        /They weren.t sent an in-app notification because no EDP admin group is configured/,
      ),
    ).toBeInTheDocument();
    cleanup();

    renderAs(store, ADMIN, <OnboardingInbox role="business-office" />);
    expect(
      await screen.findByText(/No in-app notification went out for this answer/),
    ).toBeInTheDocument();
  });

  it("says nothing when they were", async () => {
    const store = newStore();
    const request = await sentBack(store);
    await as(PROVIDER, () => store.onboarding.resubmit(request.id, { answer: "It is the IMF." }));

    renderAs(store, ADMIN, <OnboardingInbox role="business-office" />);
    await screen.findByText(/new response from the data provider/);
    expect(screen.queryByText(/No in-app notification went out/)).not.toBeInTheDocument();
  });
});

describe("a notification's link", () => {
  it("opens the provider's list at the request", async () => {
    const store = newStore();
    const request = await sentBack(store);
    renderAs(store, PROVIDER, <MyOnboardingRequests focusId={request.id} />);

    const card = await screen.findByRole("article", { name: new RegExp(request.id) });
    await waitFor(() => expect(card).toHaveFocus());
  });

  it("opens the reviewer's inbox at the request", async () => {
    const store = newStore();
    const request = await sentBack(store);
    await as(PROVIDER, () => store.onboarding.resubmit(request.id, { answer: "It is the IMF." }));
    renderAs(store, ADMIN, <OnboardingInbox role="business-office" focusId={request.id} />);

    const card = await screen.findByRole("article", { name: new RegExp(request.id) });
    await waitFor(() => expect(card).toHaveFocus());
  });
});
