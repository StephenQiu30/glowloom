// Use a fresh, isolated browserqa team with GLOWLOOM_BROWSER_QA_TEAM_ACCESS=true.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import {
  fixture,
  openClient,
  load,
  move,
  inspect,
  waitFor,
  saved,
} from "./yjs-session.mjs";

const info = await fixture(process.argv[2]);
assert.equal(info.teamAccess, true, "use a new, role-enabled QA fixture");
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome",
});
try {
  const [owner, member] = await Promise.all(
    [0, 1].map((i) => openClient(browser, info, i)),
  );
  const { page, link } = member;
  const x = async (client) => (await inspect(client.page))[info.nodeID].x;
  const start = await x(member);
  const changeRole = async (role, revision) => {
    const status = await owner.page.evaluate(
      async ({ team, admin, other, role, revision }) => {
        const response = await fetch("/api/me");
        if (!response.ok) return response.status;
        const session = await response.json();
        const csrf = document.cookie
          .split("; ")
          .find((c) => c.startsWith("glowloom_qa_csrf="))
          ?.slice("glowloom_qa_csrf=".length);
        if (session.id !== admin || !csrf)
          throw new Error("incorrect QA owner");
        const update = await fetch(`/api/teams/${team}/members/${other}/role`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf,
            "Idempotency-Key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            expected_revision: String(revision),
            role,
            reason: "画布协作权限切换验收",
          }),
        });
        return update.status;
      },
      {
        team: info.teamID,
        admin: info.actors[0],
        other: info.actors[1],
        role,
        revision,
      },
    );
    assert.equal(status, 204, "change team role to " + role);
  };
  assert.deepEqual(link.roomAccess, ["edit"]);
  await changeRole("viewer", 1);
  try {
    await waitFor(() => link.roomAccess.at(-1) === "view", "read-only room");
    await move(page, info.nodeID, 31, 0);
    await delay(450);
    assert.equal(await x(owner), start);
    assert.equal(await x(member), start);
    assert.equal(link.submitted, 0);
  } finally {
    await changeRole("member", 2);
  }
  await waitFor(() => link.roomAccess.at(-1) === "edit", "editing restored");
  await move(page, info.nodeID, 28, 0);
  await saved(member);
  await waitFor(
    async () => link.accepted === 1 && (await x(owner)) === start + 28,
    "accepted edit",
  );
  assert.equal(await x(member), start + 28);
  await load(owner, info);
  assert.equal(await x(owner), start + 28);
  assert.equal(link.joins, 1);
  assert.deepEqual(link.roomAccess, ["edit", "view", "edit"]);
  assert.deepEqual(link.errors, []);
  assert.deepEqual(owner.link.errors, []);
  console.log(
    JSON.stringify({
      name: "team-role",
      joins: link.joins,
      access: link.roomAccess,
      start,
      final: await x(owner),
      accepted: link.accepted,
      reloaded: true,
    }),
  );
} finally {
  await browser.close();
}
