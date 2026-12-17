import { z } from "zod";

const emailSchema = z.email().max(254);

export function isValidCouponBillingEmailPattern(value: unknown): value is string {
  const pattern = z.string().trim().max(254).safeParse(value);
  return (
    pattern.success &&
    pattern.data.length > 0 &&
    emailSchema.safeParse(pattern.data.replaceAll("*", "wildcard")).success
  );
}

function escapePatternPart(value: string) {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

export function matchesCouponBillingEmail(
  candidate: string | undefined,
  allowedBillingEmails: ReadonlyArray<string>,
) {
  if (allowedBillingEmails.length === 0) {
    return true;
  }
  const email = emailSchema.safeParse(candidate?.trim());
  if (!email.success) {
    return false;
  }
  const normalizedEmail = email.data.toLowerCase();
  return allowedBillingEmails.some((pattern) => {
    const expression = `^${pattern
      .trim()
      .toLowerCase()
      .split("*")
      .map(escapePatternPart)
      .join(".*")}$`;
    return new RegExp(expression).test(normalizedEmail);
  });
}
