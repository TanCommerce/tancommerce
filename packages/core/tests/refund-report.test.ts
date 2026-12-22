import { CmsError } from "@tanstack/cms-core";
import { describe, expect, it } from "vite-plus/test";
import { buildRefundActivityReport } from "../src/refund-report.ts";

describe("buildRefundActivityReport", () => {
  it("groups recorded refund outflows by store-local event date and currency", () => {
    const report = buildRefundActivityReport({
      refunds: [
        {
          orderId: "order-la-1",
          requestId: "refund-la-1",
          createdAt: Date.parse("2026-01-02T07:30:00.000Z"),
          status: "recorded",
          amount: 2500,
          currency: "USD",
        },
        {
          orderId: "order-la-2",
          requestId: "refund-la-2",
          createdAt: Date.parse("2026-01-02T08:30:00.000Z"),
          status: "recorded",
          amount: 750,
          currency: "USD",
        },
        {
          orderId: "order-eur-1",
          requestId: "refund-eur-1",
          createdAt: Date.parse("2026-01-02T08:30:00.000Z"),
          status: "recorded",
          amount: 1200,
          currency: "EUR",
        },
      ],
      startDate: "2026-01-01",
      endDate: "2026-01-02",
      timeZone: "America/Los_Angeles",
    });

    expect(report).toEqual({
      startDate: "2026-01-01",
      endDate: "2026-01-02",
      timeZone: "America/Los_Angeles",
      dateBasis: "refund_entry_created_at",
      recordedRefundCount: 3,
      providerOutcomesExcludedByStatus: {
        provider_pending: 0,
        provider_unknown: 0,
        provider_failed: 0,
      },
      totalsByCurrency: [
        { currency: "EUR", amount: 1200, refunds: 1 },
        { currency: "USD", amount: 3250, refunds: 2 },
      ],
      byDate: [
        { date: "2026-01-01", currency: "USD", amount: 2500, refunds: 1 },
        { date: "2026-01-02", currency: "EUR", amount: 1200, refunds: 1 },
        { date: "2026-01-02", currency: "USD", amount: 750, refunds: 1 },
      ],
    });
  });

  it("excludes refunds outside the selected period and unconfirmed provider outcomes", () => {
    const report = buildRefundActivityReport({
      refunds: [
        {
          orderId: "order-confirmed",
          requestId: "refund-confirmed",
          createdAt: Date.parse("2026-01-05T12:00:00.000Z"),
          status: "recorded",
          amount: 2500,
          currency: "USD",
        },
        {
          orderId: "order-before",
          requestId: "refund-before",
          createdAt: Date.parse("2026-01-04T23:59:59.999Z"),
          status: "recorded",
          amount: 200,
          currency: "USD",
        },
        {
          orderId: "order-pending",
          requestId: "refund-pending",
          createdAt: Date.parse("2026-01-05T12:00:00.000Z"),
          status: "provider_pending",
          amount: 100,
          currency: "USD",
        },
        {
          orderId: "order-unknown",
          requestId: "refund-unknown",
          createdAt: Date.parse("2026-01-05T12:00:00.000Z"),
          status: "provider_unknown",
          amount: 300,
          currency: "USD",
        },
        {
          orderId: "order-failed",
          requestId: "refund-failed",
          createdAt: Date.parse("2026-01-05T12:00:00.000Z"),
          status: "provider_failed",
          amount: 400,
          currency: "USD",
        },
      ],
      startDate: "2026-01-05",
      endDate: "2026-01-05",
      timeZone: "UTC",
    });

    expect(report.recordedRefundCount).toBe(1);
    expect(report.providerOutcomesExcludedByStatus).toEqual({
      provider_pending: 1,
      provider_unknown: 1,
      provider_failed: 1,
    });
    expect(report.totalsByCurrency).toEqual([{ currency: "USD", amount: 2500, refunds: 1 }]);
    expect(report.byDate).toEqual([
      { date: "2026-01-05", currency: "USD", amount: 2500, refunds: 1 },
    ]);
  });

  it("rejects duplicate event identities and malformed amounts", () => {
    const duplicate = {
      orderId: "order-duplicate",
      requestId: "same-refund",
      createdAt: Date.parse("2026-01-05T12:00:00.000Z"),
      status: "recorded" as const,
      amount: 100,
      currency: "USD",
    };
    const input = {
      startDate: "2026-01-05",
      endDate: "2026-01-05",
      timeZone: "UTC",
    };

    expect(() => buildRefundActivityReport({ ...input, refunds: [duplicate, duplicate] })).toThrow(
      CmsError,
    );
    expect(() =>
      buildRefundActivityReport({
        ...input,
        refunds: [{ ...duplicate, requestId: "bad-amount", amount: Number.MAX_SAFE_INTEGER + 1 }],
      }),
    ).toThrow(CmsError);
  });
});
