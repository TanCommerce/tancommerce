export function normalizeCouponCode(value: string) {
  return value.normalize("NFKC").trim().toUpperCase();
}

export function isValidCouponCode(value: string) {
  return value.length > 0 && value.length <= 64 && !/[\p{Cc}]/u.test(value);
}
