import {
  isSupportedStoreTimeZone,
  saleMetadataDates,
} from "../../packages/core/src/sale-pricing.ts";

export const saleScheduleFields = [
  "date_on_sale_from",
  "date_on_sale_to",
  "date_on_sale_from_gmt",
  "date_on_sale_to_gmt",
];

function localTimestamp(instant, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA-u-ca-gregory-nu-latn", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instant));
  const part = (name) => parts.find((entry) => entry.type === name)?.value;
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}`;
}

const present = (value) => value !== null && value !== undefined && value !== "";

/** Accept only whole store-local days representable by TanCommerce sale dates. */
export function productSaleSchedule(product, timeZone, required) {
  if (
    required &&
    ["date_on_sale_from", "date_on_sale_to"].some((key) => !Object.hasOwn(product ?? {}, key))
  ) {
    return null;
  }
  const from = product?.date_on_sale_from;
  const to = product?.date_on_sale_to;
  const gmtFrom = product?.date_on_sale_from_gmt;
  const gmtTo = product?.date_on_sale_to_gmt;
  if (![from, to, gmtFrom, gmtTo].some(present)) {
    return { start: "", end: "" };
  }
  if (
    product?.type !== "simple" ||
    !product?.sale_price ||
    typeof timeZone !== "string" ||
    !isSupportedStoreTimeZone(timeZone)
  ) {
    return null;
  }
  const validate = (local, gmt, side) => {
    if (!present(local)) {
      return present(gmt) ? null : "";
    }
    const suffix = side === "start" ? "T00:00:00" : "T23:59:59";
    if (
      typeof local !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(local) ||
      !local.endsWith(suffix)
    ) {
      return null;
    }
    const date = local.slice(0, 10);
    const instant = saleMetadataDates({
      startsOn: side === "start" ? date : undefined,
      endsOn: side === "end" ? date : undefined,
      timeZone,
    })[side];
    if (!instant || localTimestamp(instant, timeZone) !== local) {
      return null;
    }
    if (present(gmt) && (typeof gmt !== "string" || instant.replace("+00:00", "") !== gmt)) {
      return null;
    }
    return date;
  };
  const start = validate(from, gmtFrom, "start");
  const end = validate(to, gmtTo, "end");
  return start === null || end === null || (start && end && start > end) ? null : { start, end };
}
