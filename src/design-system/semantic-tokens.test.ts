// DM-2 (#352) seam: the dark-mode spike's inventory scripts, run as repo
// tests. Live UI references only semantic tokens (no direct `--color-*`
// palette references), and references no token that nothing defines. The
// gated mock screens, admin.jsx's gated operations tabs and the vendored USWDS
// bundle are exempt; the scripts report them separately. See
// docs/research/dark-mode-spike.md §2a, §2b and §6 DM-2.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

function inventory(script: string) {
  return execFileSync("python3", ["-I", `docs/research/dark-mode-spike/${script}`, "."], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
}

function headline(output: string) {
  const start = output.indexOf("== headline");
  expect(start, "script prints a headline section").toBeGreaterThanOrEqual(0);
  return output.slice(start);
}

describe("semantic colour tokens in live UI", () => {
  it("has no direct palette references", () => {
    const summary = headline(inventory("inventory-tokens.py"));
    const live = summary.match(/^\s*(\d+) in\s+(\d+) files\s+live UI$/m);
    expect(live, summary).not.toBeNull();
    expect({ references: Number(live![1]), files: Number(live![2]) }).toEqual({
      references: 0,
      files: 0,
    });
  });

  it("references no app-relevant undefined token", () => {
    const summary = headline(inventory("inventory-undefined.py"));
    expect(summary).toMatch(/^app-relevant undefined tokens: 0$/m);
  });

  it("splits the dual-role gray-cool-80 and gray-cool-30 into single-job roles", () => {
    const roles = roleUse();
    // gray-cool-80 was text and a fill; gray-cool-30 was a fill and a border.
    expect(only(roles, "--text-notice", "fg")).toBe(true);
    expect(only(roles, "--surface-inverse", "bg")).toBe(true);
    expect(only(roles, "--surface-disabled-strong", "bg")).toBe(true);
    // --border-strong also draws 2px divider lines as `background` in the gated
    // mock screens, so assert only what DM-2 relies on: it is never text.
    expect(roles.get("--border-strong")).toMatchObject({ fg: 0 });
    expect(roles.get("--border-strong")!.border).toBeGreaterThan(0);
  });

  it("uses every DM-2 role, each for one job only", () => {
    const roles = roleUse();
    const defined = appRoles();
    expect(defined.length).toBeGreaterThanOrEqual(28);
    const job = (name: string): Job =>
      name.startsWith("--surface-") ? "bg" : name.startsWith("--border-") ? "border" : "fg";
    const misused = defined.filter((name) => !only(roles, name, job(name)));
    expect(misused).toEqual([]);
  });
});

type Job = "fg" | "bg" | "border";
type Use = Record<Job | "svg" | "other", number>;

/** inventory-roles.py rows: which kind of property consumes each token. */
function roleUse() {
  const rows = new Map<string, Use>();
  for (const line of inventory("inventory-roles.py").split("\n")) {
    const match = line.match(
      /fg=\s*(\d+) bg=\s*(\d+) border=\s*(\d+) svg=\s*(\d+) other=\s*(\d+)\s+(--[a-z0-9-]+)$/,
    );
    if (!match) continue;
    const [fg, bg, border, svg, other] = match.slice(1, 6).map(Number) as number[];
    rows.set(match[6]!, { fg: fg!, bg: bg!, border: border!, svg: svg!, other: other! });
  }
  return rows;
}

/** Used at least once, and never as the other two jobs. `other` (status-map keys) is allowed. */
function only(roles: Map<string, Use>, name: string, job: Job) {
  const use = roles.get(name);
  if (!use || use[job] === 0) return false;
  return (["fg", "bg", "border"] as const).every((other) => other === job || use[other] === 0);
}

/** The role names in the "App roles (DM-2, #352)" block of the USWDS theme layer. */
function appRoles() {
  const sheet = readFileSync(
    "src/design-system/uswds-design-system-3f2f32/design-system/uswds/tokens/colors.css",
    "utf8",
  );
  const start = sheet.indexOf("App roles (DM-2, #352)");
  const end = sheet.indexOf("---- Focus ----", start);
  expect(start, "App roles block").toBeGreaterThanOrEqual(0);
  expect(end, "end of App roles block").toBeGreaterThan(start);
  return [...sheet.slice(start, end).matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((m) => m[1]!);
}
