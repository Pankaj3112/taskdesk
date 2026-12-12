import { test } from "node:test";
import assert from "node:assert/strict";
import { matches, partOf, sortSecrets } from "./secretlist.ts";

const row = (name: string, more: Record<string, unknown> = {}) => ({ name, title: name, service: "taskdesk", usedBy: [] as { kind: "connector"; label: string; to: string }[], ...more });

test("what needs you: a missing key, a failed check, a key Taskdesk cannot open at its level", () => {
  assert.equal(partOf(row("A", { missing: true })), "needs");
  assert.equal(partOf(row("B", { check: { ok: false, at: 1 } })), "needs");
  assert.equal(partOf(row("C", { conflict: { at: 1, from: "kit" } })), "needs");
  assert.equal(partOf(row("C", { serverCannot: true })), "needs");
  assert.equal(partOf(row("D", { check: { ok: null, at: 1 } })), "agents");
  assert.equal(partOf(row("E", { usedBy: [{ kind: "connector", label: "linear connector", to: "connectors" }] })), "used");
});

test("the list: needs you first, then in use, then agents and scripts; the kit's own keys before other services, A–Z", () => {
  const used = { usedBy: [{ kind: "connector", label: "x", to: "connectors" }] };
  const out = sortSecrets([row("Z_KEY"), row("B_USED", used), row("deploy", { service: "acme" }), row("A_KEY"), row("Y_MISSING", { missing: true }), row("A_USED", used)]);
  assert.deepEqual(out.map((r) => r.name), ["Y_MISSING", "A_USED", "B_USED", "A_KEY", "Z_KEY", "deploy"]);
});

test("the filter: name, title, service and what uses it", () => {
  const r = row("STRIPE_KEY", { title: "Stripe restricted key", usedBy: [{ kind: "connector", label: "stripe connector", to: "connectors" }] });
  assert.ok(matches(r, ""));
  assert.ok(matches(r, "stripe_k"));
  assert.ok(matches(r, "restricted"));
  assert.ok(matches(r, "CONNECTOR"));
  assert.ok(!matches(r, "linear"));
});
