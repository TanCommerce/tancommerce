import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { reconcileOrderPayments } from "./reconcile-order-payments.mjs";

function fixture() {
  const items = [{ variantId: "v1", quantity: 2, unitAmount: 125 }];
  return {
    plan: {
      referenceVersion: "11.4.1",
      orders: [
        { sourceOrderId: 1, sourceStatus: "processing", currency: "USD", total: 250, items },
      ],
      diagnostics: [{ sourceOrderId: 1, errors: [] }],
    },
    mappings: [
      {
        sourceOrderId: 1,
        sourceStatus: "processing",
        targetOrderId: "o1",
        expectedStatus: "processing",
      },
    ],
    targets: [
      {
        orderId: "o1",
        status: "processing",
        paymentStatus: "paid",
        currency: "USD",
        amount: 250,
        refundedAmount: 0,
        items: [{ ...items[0], refundedQuantity: 0 }],
      },
    ],
    observations: [
      {
        sourceOrderId: 1,
        status: "paid",
        kind: "provider",
        reference: "receipt-1",
        observedAt: "2026-12-26T12:00:00.000Z",
        currency: "USD",
        capturedAmount: 250,
      },
    ],
  };
}

function run(data) {
  return reconcileOrderPayments(data.plan, data.mappings, data.targets, data.observations);
}

void test("requires independent payment observations and never authorizes cutover", () => {
  const data = fixture();
  assert.equal(run(data).matches, true);
  assert.equal(run(data).canCutOver, false);
  data.targets[0].paymentStatus = "unpaid";
  assert.deepEqual(run(data).rows[0].differences, ["payment_status"]);
  data.observations = [];
  assert.deepEqual(run(data).rows[0].differences, ["missing_payment_observation"]);
});

void test("rejects unsupported amounts, currencies, duplicate references and invalid dates", () => {
  const data = fixture();
  data.observations[0].capturedAmount = 249;
  data.observations[0].currency = "EUR";
  assert.deepEqual(run(data).rows[0].differences, [
    "payment_currency",
    "unsupported_payment_observation",
  ]);
  data.observations.push({ ...data.observations[0] });
  assert.throws(() => run(data));
  data.observations.pop();
  data.observations[0].observedAt = "2026-02-31T12:00:00.000Z";
  assert.throws(() => run(data));
});

void test("accepts explicit zero-total evidence and rejects paid zero-total observations", () => {
  const data = fixture();
  data.plan.orders[0].total = 0;
  data.plan.orders[0].items[0].unitAmount = 0;
  data.targets[0].amount = 0;
  data.targets[0].items[0].unitAmount = 0;
  data.targets[0].paymentStatus = "no_payment_required";
  Object.assign(data.observations[0], {
    status: "no_payment_required",
    kind: "no_payment",
    capturedAmount: 0,
  });
  assert.equal(run(data).matches, true);
  Object.assign(data.observations[0], { status: "paid", kind: "provider" });
  assert.equal(run(data).matches, false);
});

void test("CLI distinguishes matched, incomplete and invalid evidence", () => {
  const directory = mkdtempSync(join(tmpdir(), "payment-reconciliation-"));
  try {
    const data = fixture();
    const files = ["plan", "mappings", "targets", "observations"].map((name) =>
      join(directory, name),
    );
    const write = () =>
      [data.plan, data.mappings, data.targets, data.observations].forEach((value, index) =>
        writeFileSync(files[index], JSON.stringify(value)),
      );
    const cli = fileURLToPath(new URL("./reconcile-order-payments.mjs", import.meta.url));
    const run = () => spawnSync(process.execPath, [cli, ...files], { encoding: "utf8" });
    write();
    const matched = run();
    assert.equal(matched.status, 0);
    assert.equal(matched.stdout.includes("receipt-1"), false);
    data.observations = [];
    write();
    assert.equal(run().status, 1);
    writeFileSync(files[3], "{");
    assert.equal(run().status, 2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
