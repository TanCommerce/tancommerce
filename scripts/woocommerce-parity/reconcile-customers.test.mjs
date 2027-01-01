import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { reconcileCustomers } from "./reconcile-customers.mjs";

function fixture() {
  return [
    { woocommerceVersion: "11.4.1", customers: [{ id: 12, email: "Buyer@Example.test" }] },
    { customers: [{ sourceId: 12, targetId: "host-user-1" }] },
    [
      {
        targetId: "host-user-1",
        email: "Buyer@example.test",
        emailVerified: true,
        observedAt: "2026-12-27T12:00:00.000Z",
        evidenceRef: "review-1",
      },
    ],
  ];
}

void test("compares explicit mappings and verified host observations without disclosing email", () => {
  const report = reconcileCustomers(...fixture());
  assert.equal(report.matches, true);
  assert.equal(report.canCutOver, false);
  assert.equal(JSON.stringify(report).includes("@"), false);
});

void test("reconciles 11.4.2 customer identity and reports the actual source version", () => {
  const [source, mapping, targets] = fixture();
  source.woocommerceVersion = "11.4.2";
  const report = reconcileCustomers(source, mapping, targets);
  assert.equal(report.matches, true);
  assert.equal(report.referenceVersion, "11.4.2");
  assert.equal(report.canCutOver, false);
});

void test("reports missing, unverified, mismatched and ambiguous identities", () => {
  const [source, mapping, targets] = fixture();
  targets[0].emailVerified = false;
  targets[0].email = "buyer@example.test";
  assert.deepEqual(reconcileCustomers(source, mapping, targets).rows[0].differences, [
    "target_email_unverified",
    "email_mismatch",
  ]);
  source.customers.push({ id: 13, email: source.customers[0].email });
  assert.ok(
    reconcileCustomers(source, mapping, targets).rows[0].differences.includes(
      "ambiguous_source_email",
    ),
  );
  assert.ok(
    reconcileCustomers(source, mapping, targets).rows[1].differences.includes("missing_mapping"),
  );
  targets.push({ targetId: "other", email: "other@example.test", emailVerified: true });
  assert.deepEqual(reconcileCustomers(source, mapping, targets).unmappedTargets, ["other"]);
  assert.ok(reconcileCustomers(source, mapping, []).rows[0].differences.includes("missing_target"));
});

void test("rejects duplicate or unsupported inputs", () => {
  const [source, mapping, targets] = fixture();
  mapping.customers.push({ sourceId: 13, targetId: "host-user-1" });
  assert.throws(() => reconcileCustomers(source, mapping, targets));
  mapping.customers.pop();
  targets.push({ ...targets[0] });
  assert.throws(() => reconcileCustomers(source, mapping, targets));
  source.woocommerceVersion = "other";
  assert.throws(() => reconcileCustomers(source, mapping, targets));
});

void test("CLI reports distinct match, difference and invalid-input exits without email", () => {
  const dir = mkdtempSync(join(tmpdir(), "tancommerce-customer-reconcile-"));
  const files = ["snapshot.json", "mapping.json", "observations.json"].map((name) =>
    join(dir, name),
  );
  const script = fileURLToPath(new URL("./reconcile-customers.mjs", import.meta.url));
  const data = fixture();
  const write = () =>
    files.forEach((file, index) => writeFileSync(file, JSON.stringify(data[index])));
  const run = () => spawnSync(process.execPath, [script, ...files], { encoding: "utf8" });
  try {
    write();
    const match = run();
    assert.equal(match.status, 0);
    assert.equal(match.stdout.includes("@"), false);
    data[2][0].observedAt = "2026-02-31T12:00:00.000Z";
    write();
    const mismatch = run();
    assert.equal(mismatch.status, 1);
    assert.ok(mismatch.stdout.includes("invalid_observation_evidence"));
    data[0].woocommerceVersion = "unsupported";
    write();
    const invalid = run();
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stderr.includes("@"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
