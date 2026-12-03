// DM-2 (#352) seam: light mode is unchanged by moving live UI from palette
// tokens to semantic roles. Renders the six live screens (the real legacy App
// on the memory store, as AdminEditor.browser.test.tsx does) in headless Chrome
// and compares what Chrome computes against a snapshot taken from `main`
// before the migration (`__snapshots__/light-colours.<screen>.json`).
//
// Two checks per screen, so a regression fails loudly and says where:
//   1. Named elements, found by role and accessible name or text, each of which
//      was painted with a direct palette token on `main`.
//   2. A histogram of the computed colours (text, fill, borders, gradients,
//      SVG fill and stroke) of every rendered element whose inline style sets a
//      colour. That is the surface DM-2 migrated, so a mis-mapped role anywhere
//      on the screen fails, not only on the named elements. Elements styled
//      only by class or by inheritance are left out, so unrelated markup
//      changes don't churn the snapshot.
// Each screen waits up to 10s for its own content before anything is read.
//
// Refreshing: the snapshots are evidence that light mode matches `main`. When
// a later PR changes colours or markup on these screens on purpose, re-capture
// them and review the JSON diff in that PR:
//   npx vitest run --config vitest.browser.config.ts src/design-system/light-colours -u
import "@/design-system/uswds-design-system-3f2f32/design-system/uswds/styles.css";

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createMemoryStore } from "@/data/adapters/memory";
import type { LegacyAppData } from "@/data/legacy-bridge";
import { readAppDataSeed } from "@/data/seed";
import { StoreProvider } from "@/data/store-provider";
import { loadApp } from "@/legacy/bootstrap.jsx";

const WAIT = { timeout: 10_000 };

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

async function renderShell(hash: string, { admin = false } = {}) {
  window.location.hash = hash;
  const App = await loadApp();
  window.React = React;
  const seed = readAppDataSeed();
  const data: LegacyAppData = {
    ...seed,
    user: { ...seed.user, isAdmin: admin },
    statuses: {},
    sys: (id) => seed.systems.find((system) => system.id === id),
    dom: (id) => seed.domains.find((domain) => domain.id === id),
    bun: (id) => seed.bundles.find((bundle) => bundle.id === id),
    ds: (id) => seed.datasets.find((dataset) => dataset.id === id),
  };
  const store = createMemoryStore(data, { currentUser: async () => data.user });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StoreProvider store={store}>
        <App data={data} submitRequest={() => undefined} />
      </StoreProvider>
    </QueryClientProvider>,
  );
}

const COLOUR_PROPERTIES = [
  "color",
  "background-color",
  "background-image",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "fill",
  "stroke",
] as const;

function colours(element: Element) {
  const style = getComputedStyle(element);
  return Object.fromEntries(
    COLOUR_PROPERTIES.map((property) => [property, style.getPropertyValue(property)]),
  );
}

/** Inline style declarations that set a colour (`color`, `background`, `border…`, `outline…`, `fill`, `stroke`). */
const COLOUR_DECLARATION =
  /(?:^|;)\s*(?:color|background[\w-]*|border[\w-]*|outline[\w-]*|fill|stroke)\s*:/i;

/** Count of every `property: value` pair across rendered elements with an inline colour. */
function histogram(root: Element) {
  const counts: Record<string, number> = {};
  for (const element of root.querySelectorAll("[style]")) {
    if (!COLOUR_DECLARATION.test(element.getAttribute("style") ?? "")) continue;
    if (element.getClientRects().length === 0) continue;
    for (const [property, value] of Object.entries(colours(element))) {
      const key = `${property}: ${value}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

/** The nearest ancestor (or self) that carries an inline style. */
function styled(element: HTMLElement) {
  return (element.closest("[style]") as HTMLElement | null) ?? element;
}

const nav = () => within(screen.getByRole("navigation", { name: /primary/i }));
const footerText = (text: string) => styled(screen.getByText(text));

type Probe = [label: string, find: () => HTMLElement];

const SHELL: Probe[] = [
  [
    "banner section",
    () => screen.getByRole("region", { name: "Official government website banner" }),
  ],
  ["footer tagline", () => footerText("A Databricks App · Enterprise Data Platform")],
  ["footer heading", () => footerText("Get started")],
];

const SCREENS: Array<{
  hash: string;
  admin?: boolean;
  ready: () => Promise<unknown>;
  probes: Probe[];
}> = [
  {
    hash: "#home",
    ready: () => screen.findByRole("button", { name: "Start the onboarding wizard" }, WAIT),
    probes: [
      ["inactive nav link", () => nav().getByRole("link", { name: "Datasets" })],
      ["hero lede", () => screen.getByText(/^The onboarding wizard walks a data product owner/)],
      ["step description", () => screen.getByText(/^Source system, sensitivity, domain/)],
      ["step number chip", () => styled(screen.getByText("1"))],
      [
        "wizard call-out panel",
        () =>
          styled(screen.getByText(/^Ready to onboard a dataset\?/)).parentElement!.closest(
            "[style]",
          ) as HTMLElement,
      ],
      ["call-out body", () => screen.getByText(/^The wizard is the featured capability/)],
    ],
  },
  {
    hash: "#onboarding",
    ready: () => screen.findByRole("heading", { name: "Onboard new data into EDP" }, WAIT),
    probes: [
      ["inactive nav link", () => nav().getByRole("link", { name: "Datasets" })],
      ["data provider pill", () => styled(screen.getByText("Data provider"))],
      ["intro paragraph", () => screen.getByText(/^Describe the initiative and its datasets/)],
      ["FTI note", () => styled(screen.getByText(/^Federal tax information \(FTI\) follows/))],
      ["cancel button", () => screen.getByRole("button", { name: "Cancel" })],
    ],
  },
  {
    hash: "#eir",
    ready: () => screen.findByRole("button", { name: "Acknowledge and continue" }, WAIT),
    probes: [
      ["inactive nav link", () => nav().getByRole("link", { name: "Datasets" })],
      [
        "page canvas",
        () =>
          styled(
            screen.getByRole("button", { name: "Acknowledge and continue" }).closest("main") ??
              document.body,
          ),
      ],
    ],
  },
  {
    hash: "#datasets",
    ready: () => screen.findAllByText("refund_anomaly_scores", {}, WAIT),
    probes: [
      ["inactive nav link", () => nav().getByRole("link", { name: "Home" })],
      ["table head row", () => screen.getAllByRole("row")[0]!],
      ["domain code chip", () => screen.getAllByText("individual-filing")[0]!],
      ["owner role pill", () => styled(screen.getAllByText("Owner").find((e) => e.closest("td"))!)],
      [
        "maintainer role pill",
        () => styled(screen.getAllByText("Maintainer").find((e) => e.closest("td"))!),
      ],
    ],
  },
  {
    hash: "#access-requests",
    ready: () => screen.findByText(/^Owner inbox \(2\)/, {}, WAIT),
    probes: [
      ["inactive nav link", () => nav().getByRole("link", { name: "Home" })],
      ["inactive tab", () => styled(screen.getByText(/^Owner inbox \(2\)/))],
      ["table head row", () => screen.getAllByRole("row")[0]!],
      ["domain code chip", () => screen.getAllByText("individual-filing")[0]!],
    ],
  },
  {
    hash: "#onboarding-requests",
    ready: () => screen.findByText(/^You haven't submitted an onboarding request/, {}, WAIT),
    probes: [
      ["inactive nav link", () => nav().getByRole("link", { name: "Home" })],
      [
        "session note",
        () =>
          screen.getByText(/^Held in this browser session/).closest("[role=status]") as HTMLElement,
      ],
      [
        "empty state",
        () =>
          screen
            .getByText(/^You haven't submitted an onboarding request/)
            .closest("[role=status]") as HTMLElement,
      ],
    ],
  },
  {
    // Admin console: the header's "Elevated access" pill and tab bar, and the
    // live Intake form editor tab (admin.jsx above its mock operations tabs).
    hash: "#admin",
    admin: true,
    ready: () => screen.findByRole("button", { name: "Option lists" }, WAIT),
    probes: [
      ["elevated access pill", () => styled(screen.getByText("Elevated access"))],
      ["intake form editor tab", () => screen.getByRole("button", { name: "Intake form editor" })],
      ["inactive editor section", () => screen.getByRole("button", { name: "Option lists" })],
    ],
  },
];

describe("light mode computed colours match main", () => {
  it.each(SCREENS)(
    "$hash",
    async ({ hash, admin, ready, probes }) => {
      await renderShell(hash, { admin });
      await ready();
      const named = Object.fromEntries(
        [...SHELL, ...probes].map(([label, find]) => {
          const element = find();
          expect(element, label).toBeInstanceOf(HTMLElement);
          return [label, colours(element)];
        }),
      );
      const name = hash.slice(1);
      await expect(JSON.stringify(named, null, 2) + "\n").toMatchFileSnapshot(
        `./__snapshots__/light-colours.${name}.named.json`,
      );
      await expect(JSON.stringify(histogram(document.body), null, 2) + "\n").toMatchFileSnapshot(
        `./__snapshots__/light-colours.${name}.histogram.json`,
      );
    },
    30_000,
  );
});
