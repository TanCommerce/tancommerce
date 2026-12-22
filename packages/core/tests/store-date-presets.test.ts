import { expect, it } from "vite-plus/test";
import { resolveProductSalesDatePreset } from "../src/store-date-presets.ts";

const utcNow = new Date("2026-12-22T02:00:00.000Z");

it("resolves today and yesterday using the store-local calendar date", () => {
  expect(
    resolveProductSalesDatePreset({
      preset: "today",
      timeZone: "America/Los_Angeles",
      now: utcNow,
    }),
  ).toEqual({ startDate: "2026-12-21", endDate: "2026-12-21" });
  expect(
    resolveProductSalesDatePreset({
      preset: "yesterday",
      timeZone: "America/Los_Angeles",
      now: utcNow,
    }),
  ).toEqual({ startDate: "2026-12-20", endDate: "2026-12-20" });
});

it("uses the configured first weekday for week to date and last week", () => {
  expect(
    resolveProductSalesDatePreset({
      preset: "week_to_date",
      timeZone: "UTC",
      weekStartsOn: 0,
      now: utcNow,
    }),
  ).toEqual({ startDate: "2026-12-20", endDate: "2026-12-22" });
  expect(
    resolveProductSalesDatePreset({
      preset: "last_week",
      timeZone: "UTC",
      weekStartsOn: 0,
      now: utcNow,
    }),
  ).toEqual({ startDate: "2026-12-13", endDate: "2026-12-19" });
});

it("resolves month, quarter, and year presets across calendar boundaries", () => {
  const now = new Date("2026-01-15T12:00:00.000Z");
  expect(resolveProductSalesDatePreset({ preset: "month_to_date", timeZone: "UTC", now })).toEqual({
    startDate: "2026-01-01",
    endDate: "2026-01-15",
  });
  expect(resolveProductSalesDatePreset({ preset: "last_month", timeZone: "UTC", now })).toEqual({
    startDate: "2025-12-01",
    endDate: "2025-12-31",
  });
  expect(
    resolveProductSalesDatePreset({ preset: "quarter_to_date", timeZone: "UTC", now }),
  ).toEqual({ startDate: "2026-01-01", endDate: "2026-01-15" });
  expect(resolveProductSalesDatePreset({ preset: "last_quarter", timeZone: "UTC", now })).toEqual({
    startDate: "2025-10-01",
    endDate: "2025-12-31",
  });
  expect(resolveProductSalesDatePreset({ preset: "year_to_date", timeZone: "UTC", now })).toEqual({
    startDate: "2026-01-01",
    endDate: "2026-01-15",
  });
  expect(resolveProductSalesDatePreset({ preset: "last_year", timeZone: "UTC", now })).toEqual({
    startDate: "2025-01-01",
    endDate: "2025-12-31",
  });
});

it("rejects invalid time zones and week-start values", () => {
  expect(
    resolveProductSalesDatePreset({ preset: "today", timeZone: "Mars/Olympus_Mons", now: utcNow }),
  ).toBeNull();
  expect(
    resolveProductSalesDatePreset({
      preset: "last_week",
      timeZone: "UTC",
      weekStartsOn: 7,
      now: utcNow,
    }),
  ).toBeNull();
});
