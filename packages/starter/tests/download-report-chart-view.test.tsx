// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vite-plus/test";
import { DownloadReportChart } from "../src/download-report-chart-view.tsx";

it("lets staff switch a one-day report to an accessible store-local hourly chart", () => {
  render(
    <DownloadReportChart
      startDate="2026-03-08"
      endDate="2026-03-08"
      timeZone="America/New_York"
      byDate={[{ date: "2026-03-08", downloadAuthorizations: 3 }]}
      byHour={[
        { hour: 1, downloadAuthorizations: 2 },
        { hour: 3, downloadAuthorizations: 1 },
      ]}
    />,
  );

  fireEvent.change(screen.getByLabelText("Chart interval"), { target: { value: "hour" } });

  const chart = screen.getByRole("img", {
    name: "Download authorizations by hour from 2026-03-08 through 2026-03-08 in America/New_York",
  });
  expect(chart.querySelectorAll("rect")).toHaveLength(24);
  fireEvent.click(screen.getByText("View chart data"));
  const table = screen.getByRole("table", {
    name: "Download authorizations by store-local hour",
  });
  expect(within(table).getByRole("row", { name: "00:00 0" })).toBeTruthy();
  expect(within(table).getByRole("row", { name: "01:00 2" })).toBeTruthy();
  expect(within(table).getByRole("row", { name: "02:00 0" })).toBeTruthy();
  expect(within(table).getByRole("row", { name: "03:00 1" })).toBeTruthy();
});
