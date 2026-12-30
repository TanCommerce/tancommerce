import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assessPayPalMigration } from "./assess-paypal-migration.mjs";

const cli = fileURLToPath(new URL("./assess-paypal-migration.mjs", import.meta.url));
const snapshot = (enabled, shouldLoad, methods = []) => ({
  woocommerceVersion: "11.4.1",
  paypal: { enabled, shouldLoad },
  orders: methods.map((payment_method, index) => ({ id: index + 1, payment_method })),
});

void test("matches the pinned Woo initial and stored loading policy", () => {
  for (const [enabled, policy, methods, expected, initial] of [
    ["no", "", [], false, "no"],
    ["yes", "", [], true, "yes"],
    ["no", "", ["paypal"], true, "yes"],
    ["no", "", ["stripe"], false, "no"],
    ["no", "no", ["paypal"], false, null],
    ["no", "yes", [], true, null],
    ["yes", "no", [], true, null],
  ]) {
    const report = assessPayPalMigration(snapshot(enabled, policy, methods));
    assert.equal(report.shouldLoad, expected);
    assert.equal(report.initialPolicy, initial);
    assert.equal(report.canCutOver, false);
  }
});

void test("retains historical reconciliation even when loading is disabled", () => {
  const input = snapshot("no", "no", ["paypal", "stripe", "paypal", ""]);
  input.orders[0].billing = { email: "private@example.test" };
  const report = assessPayPalMigration(input);
  assert.deepEqual(report.paypalOrderIds, [1, 3]);
  assert.ok(report.blockers.includes("historical_paypal_provider_reconciliation_required"));
  assert.ok(!report.blockers.includes("paypal_legacy_gateway_integration_unavailable"));
  assert.doesNotMatch(JSON.stringify(report), /private@example/);
  assert.equal(input.paypal.shouldLoad, "no");
});

void test("rejects ambiguous snapshots and fails closed at the CLI", () => {
  const input = snapshot("no", "", ["paypal"]);
  input.orders.push({ id: 1, payment_method: "stripe" });
  assert.throws(() => assessPayPalMigration(input));
  assert.throws(() => assessPayPalMigration({ ...input, orders: undefined }));
  assert.throws(() => assessPayPalMigration(snapshot(false, "")));
  assert.throws(() => assessPayPalMigration(snapshot("no", "unknown")));
  assert.throws(() => assessPayPalMigration(snapshot("no", "", [null])));
  assert.throws(() => assessPayPalMigration({ ...input, woocommerceVersion: "11.3.2" }));
  const invalid = spawnSync(process.execPath, [cli], {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  const blocked = spawnSync(process.execPath, [cli], {
    input: JSON.stringify(snapshot("yes", "", ["paypal"])),
    encoding: "utf8",
  });
  assert.equal(blocked.status, 1);
  assert.equal(JSON.parse(blocked.stdout).canCutOver, false);
  const clean = spawnSync(process.execPath, [cli], {
    input: JSON.stringify(snapshot("no", "")),
    encoding: "utf8",
  });
  assert.equal(clean.status, 0);
  assert.equal(JSON.parse(clean.stdout).canCutOver, false);
});
