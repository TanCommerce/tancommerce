import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const directory = new URL("../../docs/woocommerce-parity/", import.meta.url);
const index = JSON.parse(
  readFileSync(new URL("core-11-4-1-evidence-index.json", directory), "utf8"),
);
const targetIndex = JSON.parse(
  readFileSync(new URL("core-11-4-2-evidence-index.json", directory), "utf8"),
);

void test("records the versioned candidate inventory without claiming parity", () => {
  assert.equal(index.schemaVersion, 1);
  assert.equal(index.referenceVersion, "11.4.1");
  assert.equal(index.referenceCommit, "1a45846da638c3de37a684554d5331a704df73e1");
  assert.equal(index.inheritedBaseline.version, "11.3.2");
  assert.match(index.targetRevision, /^[a-f0-9]{40}$/);
  assert.equal(index.claim, "blocked");
  assert.equal(index.rows.length, 163);
  assert.equal(index.rows.filter((row) => row.countingRole === "overview").length, 14);
  assert.equal(new Set(index.rows.map((row) => row.id)).size, 163);
  assert.equal(index.rows.filter((row) => row.sourceVersion === "11.3.2").length, 153);
  assert.deepEqual(
    index.rows
      .filter((row) => row.sourceVersion === "11.4.1")
      .map((row) => row.id)
      .sort(),
    [
      "CAT-026",
      "CAT-027",
      "CAT-028",
      "CAT-029",
      "INT-021",
      "INT-022",
      "ORD-021",
      "PAY-020",
      "REP-02",
      "REP-03",
    ],
  );
});

void test("every row has traceable sources, acceptance and bounded evidence", () => {
  for (const row of index.rows) {
    assert.match(
      row.id,
      /^(CAT|PRICE|CPN|TAX|SHIP|PAY|REF|ORD|DIG|REV|MAIL|REP|PRIV|INT|POS)-\d+$/,
    );
    assert.ok(row.reference && row.boundary && row.acceptance && row.remainingGaps, row.id);
    assert.equal(row.requiredForCoreClaim, row.countingRole === "capability", row.id);
    assert.ok(["overview", "capability"].includes(row.countingRole), row.id);
    assert.equal(row.coveredBy.length > 0, row.countingRole === "overview", row.id);
    for (const child of row.coveredBy) {
      assert.ok(
        index.rows.some(
          (candidate) => candidate.id === child && candidate.countingRole === "capability",
        ),
        row.id + ": " + child,
      );
    }
    assert.ok(
      row.milestones.length && row.milestones.every((value) => /^M\d{2}$/.test(value)),
      row.id,
    );
    assert.ok(
      row.sourceUrls.length && row.sourceUrls.every((url) => new URL(url).protocol === "https:"),
      row.id,
    );
    assert.ok(
      row.historicalEvidenceLinks.every((url) =>
        /^https:\/\/github\.com\/TanCommerce\/tancommerce\/pull\/\d+$/.test(url),
      ),
      row.id,
    );
    assert.ok(
      ["assessment_pending", "bounded_local_evidence", "derived_overview"].includes(row.assessment),
      row.id,
    );
    assert.equal(row.assessment === "derived_overview", row.countingRole === "overview", row.id);
    if (row.assessmentRevision) {
      assert.match(row.assessmentRevision, /^[a-f0-9]{40}$/, row.id);
      assert.ok(["bounded_local_evidence", "derived_overview"].includes(row.assessment), row.id);
    }
    if (row.countingRole === "capability") {
      assert.equal(
        row.evidenceFiles.length > 0,
        row.assessment === "bounded_local_evidence",
        row.id,
      );
    }
    for (const file of row.evidenceFiles) {
      assert.match(file, /^m\d{2}-[a-z0-9-]+\.md$/);
      assert.ok(existsSync(new URL(file, directory)), row.id + ": " + file);
    }
  }
});

void test("11.4.2 target assessments carry per-row evidence and keep the parity claim closed", () => {
  assert.equal(targetIndex.schemaVersion, 2);
  assert.equal(targetIndex.referenceVersion, "11.4.2");
  assert.equal(targetIndex.claim, "not_claimed");
  assert.ok(targetIndex.rows.length > 0);
  assert.equal(new Set(targetIndex.rows.map((row) => row.id)).size, targetIndex.rows.length);

  for (const row of targetIndex.rows) {
    assert.ok(
      ["not_assessed", "bounded_local_evidence"].includes(row.targetAssessment11_4_2),
      row.id,
    );
    if (row.targetAssessment11_4_2 === "bounded_local_evidence") {
      assert.ok(row.targetEvidenceFiles11_4_2?.length, row.id);
      assert.ok(row.remainingGaps11_4_2, row.id);
      for (const file of row.targetEvidenceFiles11_4_2) {
        assert.ok(existsSync(new URL(`../../${file}`, directory)), `${row.id}: ${file}`);
      }
    }
  }

  const existingOrderPayment = targetIndex.rows.find((row) => row.id === "PAY-21");
  assert.equal(existingOrderPayment?.targetAssessment11_4_2, "bounded_local_evidence");
  assert.match(existingOrderPayment?.remainingGaps11_4_2 ?? "", /provider sandbox verification/);
});
