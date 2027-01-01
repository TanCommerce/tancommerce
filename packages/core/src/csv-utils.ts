export type CsvFieldValue = string | number | boolean | null | undefined;

export function csvField(value: CsvFieldValue) {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value !== "string") {
    return String(value);
  }
  let firstVisibleCharacter = 0;
  while (firstVisibleCharacter < value.length && value.charCodeAt(firstVisibleCharacter) <= 0x20) {
    firstVisibleCharacter += 1;
  }
  const safeValue = "=+-@".includes(value[firstVisibleCharacter] ?? " ") ? `'${value}` : value;
  const escaped = /[",\r\n]/.test(safeValue) ? `"${safeValue.replaceAll('"', '""')}"` : safeValue;
  return escaped.replaceAll(/[;\r\n](?=[ "]*[=+\-@\t\r])/gu, (separator) => `${separator}'`);
}

export function csvRow(values: ReadonlyArray<CsvFieldValue>) {
  return values.map(csvField).join(",");
}
