const MAX_EXPRESSION_LENGTH = 512;
const MAX_TOKENS = 256;
const MAX_NESTING = 32;
const MAX_RATIONAL_BITS = 256;
const NUMBER_PATTERN = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

export type ShippingCostExpressionContext = {
  quantity: number;
  costMinor: number;
  currency: string;
};

type Rational = { numerator: bigint; denominator: bigint };
type FeeAttributes = {
  percent: string;
  minFee?: string;
  maxFee?: string;
};

function gcd(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a;
}

function rational(numerator: bigint, denominator = 1n): Rational | null {
  if (denominator === 0n) {
    return null;
  }
  const sign = denominator < 0n ? -1n : 1n;
  const divisor = gcd(numerator, denominator);
  const reducedNumerator = (numerator / divisor) * sign;
  const reducedDenominator = (denominator / divisor) * sign;
  if (
    reducedNumerator.toString(2).replace("-", "").length > MAX_RATIONAL_BITS ||
    reducedDenominator.toString(2).length > MAX_RATIONAL_BITS
  ) {
    return null;
  }
  return { numerator: reducedNumerator, denominator: reducedDenominator };
}

function parseDecimal(value: string): Rational | null {
  const normalized = value.replace(",", ".");
  if (!NUMBER_PATTERN.test(normalized)) {
    return null;
  }
  const [whole = "0", fraction = ""] = normalized.split(".");
  const denominator = 10n ** BigInt(fraction.length);
  const numerator = BigInt(`${whole || "0"}${fraction}` || "0");
  return rational(numerator, denominator);
}

function add(left: Rational, right: Rational): Rational | null {
  return rational(
    left.numerator * right.denominator + right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}

function subtract(left: Rational, right: Rational): Rational | null {
  return rational(
    left.numerator * right.denominator - right.numerator * left.denominator,
    left.denominator * right.denominator,
  );
}

function multiply(left: Rational, right: Rational): Rational | null {
  return rational(left.numerator * right.numerator, left.denominator * right.denominator);
}

function divide(left: Rational, right: Rational): Rational | null {
  return right.numerator === 0n
    ? null
    : rational(left.numerator * right.denominator, left.denominator * right.numerator);
}

function roundHalfUp(value: Rational): bigint {
  const negative = value.numerator < 0n;
  const numerator = negative ? -value.numerator : value.numerator;
  const quotient = (2n * numerator + value.denominator) / (2n * value.denominator);
  return negative ? -quotient : quotient;
}

function currencyFractionDigits(currency: string): number | null {
  if (!/^[A-Z]{3}$/.test(currency)) {
    return null;
  }
  try {
    return (
      new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? null
    );
  } catch {
    return null;
  }
}

function minorToMajorDecimal(amountMinor: number, fractionDigits: number): string {
  const scale = 10n ** BigInt(fractionDigits);
  const amount = BigInt(amountMinor);
  const whole = amount / scale;
  const fractional = amount % scale;
  if (fractionDigits === 0 || fractional === 0n) {
    return String(whole);
  }
  return `${whole}.${fractional.toString().padStart(fractionDigits, "0").replace(/0+$/, "")}`;
}

function decimalToMinor(value: string, fractionDigits: number): bigint | null {
  const parsed = parseDecimal(value);
  if (!parsed || parsed.numerator < 0n) {
    return null;
  }
  const scaled = rational(parsed.numerator * 10n ** BigInt(fractionDigits), parsed.denominator);
  return scaled ? roundHalfUp(scaled) : null;
}

function parseFeeAttributes(input: string): FeeAttributes | null {
  let remaining = input.trim();
  if (!remaining.startsWith("fee")) {
    return null;
  }
  remaining = remaining.slice(3).trim();
  const attributes = new Map<string, string>();

  while (remaining.length > 0) {
    const match = /^(percent|min_fee|max_fee)\s*=\s*(["'])([^"']*)\2(?:\s+|$)/.exec(remaining);
    if (!match || attributes.has(match[1] ?? "")) {
      return null;
    }
    const value = match[3] ?? "";
    const parsedValue = parseDecimal(value);
    if (!parsedValue || parsedValue.numerator < 0n) {
      return null;
    }
    attributes.set(match[1] ?? "", value);
    remaining = remaining.slice(match[0].length).trim();
  }

  return {
    percent: attributes.get("percent") ?? "0",
    ...(attributes.has("min_fee") ? { minFee: attributes.get("min_fee") } : null),
    ...(attributes.has("max_fee") ? { maxFee: attributes.get("max_fee") } : null),
  };
}

function feeValueMinor(
  attributes: FeeAttributes,
  costMinor: number,
  fractionDigits: number,
): bigint | null {
  const percent = parseDecimal(attributes.percent);
  if (!percent) {
    return null;
  }
  const fee = rational(BigInt(costMinor) * percent.numerator, percent.denominator * 100n);
  if (!fee) {
    return null;
  }
  let calculated = roundHalfUp(fee);
  if (attributes.minFee && (parseDecimal(attributes.minFee)?.numerator ?? 0n) > 0n) {
    const minimum = decimalToMinor(attributes.minFee, fractionDigits);
    if (minimum === null) {
      return null;
    }
    if (calculated < minimum) {
      calculated = minimum;
    }
  }
  if (attributes.maxFee && (parseDecimal(attributes.maxFee)?.numerator ?? 0n) > 0n) {
    const maximum = decimalToMinor(attributes.maxFee, fractionDigits);
    if (maximum === null) {
      return null;
    }
    if (calculated > maximum) {
      calculated = maximum;
    }
  }
  return calculated;
}

function expandPlaceholders(
  expression: string,
  context: ShippingCostExpressionContext,
  fractionDigits: number,
): string | null {
  if (expression.length === 0 || expression.length > MAX_EXPRESSION_LENGTH) {
    return null;
  }
  let expanded = "";
  let cursor = 0;

  while (cursor < expression.length) {
    const character = expression[cursor] ?? "";
    if (character === "[") {
      const closing = expression.indexOf("]", cursor + 1);
      if (closing === -1) {
        return null;
      }
      const placeholder = expression.slice(cursor + 1, closing).trim();
      if (placeholder === "qty") {
        expanded += String(context.quantity);
      } else if (placeholder === "cost") {
        expanded += minorToMajorDecimal(context.costMinor, fractionDigits);
      } else if (placeholder.startsWith("fee")) {
        const attributes = parseFeeAttributes(placeholder);
        const amountMinor = attributes
          ? feeValueMinor(attributes, context.costMinor, fractionDigits)
          : null;
        if (
          amountMinor === null ||
          amountMinor < 0n ||
          amountMinor > BigInt(Number.MAX_SAFE_INTEGER)
        ) {
          return null;
        }
        expanded += minorToMajorDecimal(Number(amountMinor), fractionDigits);
      } else {
        // Weight placeholders and third-party placeholders are unsupported until their
        // catalog and host contracts can provide a verified value.
        return null;
      }
      cursor = closing + 1;
      continue;
    }
    if (character === "]") {
      return null;
    }
    if (!/[\d.,\s+*/()-]/.test(character)) {
      return null;
    }
    expanded += character;
    cursor += 1;
  }

  // WooCommerce normalizes the configured price decimal separator and commas after
  // placeholder expansion, before evaluating the arithmetic expression.
  return expanded.replaceAll(",", ".");
}

function parseArithmetic(expression: string): Rational | null {
  let cursor = 0;
  let tokenCount = 0;
  let nesting = 0;

  function skipWhitespace() {
    while (/\s/.test(expression[cursor] ?? "")) {
      cursor += 1;
    }
  }

  function takeToken(): string | null {
    skipWhitespace();
    const remaining = expression.slice(cursor);
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(remaining)?.[0];
    if (number) {
      cursor += number.length;
      tokenCount += 1;
      return number;
    }
    const operator = expression[cursor];
    if (operator && "+-*/()".includes(operator)) {
      cursor += 1;
      tokenCount += 1;
      return operator;
    }
    return null;
  }

  let lookahead: string | null | undefined;
  function peek(): string | null {
    if (lookahead === undefined) {
      lookahead = takeToken();
    }
    return lookahead;
  }
  function consume(): string | null {
    const token = peek();
    lookahead = undefined;
    return token;
  }

  function factor(): Rational | null {
    const token = consume();
    if (token === "+" || token === "-") {
      nesting += 1;
      if (nesting > MAX_NESTING) {
        return null;
      }
      const value = factor();
      nesting -= 1;
      return value && token === "-" ? rational(-value.numerator, value.denominator) : value;
    }
    if (token === "(") {
      nesting += 1;
      if (nesting > MAX_NESTING) {
        return null;
      }
      const value = addSubtract();
      nesting -= 1;
      if (consume() !== ")") {
        return null;
      }
      return value;
    }
    return token === null || token === undefined ? null : parseDecimal(token);
  }

  function multiplyDivide(): Rational | null {
    let value = factor();
    while (value !== null && (peek() === "*" || peek() === "/")) {
      const operator = consume();
      const right = factor();
      if (right === null) {
        return null;
      }
      value = operator === "*" ? multiply(value, right) : divide(value, right);
    }
    return value;
  }

  function addSubtract(): Rational | null {
    let value = multiplyDivide();
    while (value !== null && (peek() === "+" || peek() === "-")) {
      const operator = consume();
      const right = multiplyDivide();
      if (right === null) {
        return null;
      }
      value = operator === "+" ? add(value, right) : subtract(value, right);
    }
    return value;
  }

  if (expression.length > MAX_EXPRESSION_LENGTH) {
    return null;
  }
  const value = addSubtract();
  const trailingToken = peek();
  if (
    value === null ||
    trailingToken !== null ||
    cursor !== expression.length ||
    tokenCount === 0 ||
    tokenCount > MAX_TOKENS
  ) {
    return null;
  }
  return value;
}

/** Return whether a formula uses only the supported WooCommerce flat-rate syntax. */
export function isSupportedShippingCostExpression(expression: string): boolean {
  if (typeof expression !== "string" || expression.length > MAX_EXPRESSION_LENGTH) {
    return false;
  }
  const expanded = expandPlaceholders(
    expression,
    { quantity: 1, costMinor: 100, currency: "USD" },
    2,
  );
  return expanded !== null && parseArithmetic(expanded) !== null;
}

/** Formula costs require a line allocation when the host applies a non-coupon discount. */
export function shippingCostExpressionUsesMerchandiseCost(expression: string): boolean {
  return /\[(?:cost|fee)(?:\s|\])/.test(expression);
}

/** Evaluate the supported flat-rate formula into currency minor units, failing closed. */
export function evaluateShippingCostExpression(
  expression: string,
  context: ShippingCostExpressionContext,
): number | null {
  if (
    !Number.isSafeInteger(context.quantity) ||
    context.quantity < 0 ||
    !Number.isSafeInteger(context.costMinor) ||
    context.costMinor < 0
  ) {
    return null;
  }
  const fractionDigits = currencyFractionDigits(context.currency);
  if (fractionDigits === null) {
    return null;
  }
  const expanded = expandPlaceholders(expression, context, fractionDigits);
  const parsed = expanded === null ? null : parseArithmetic(expanded);
  if (!parsed || parsed.numerator < 0n) {
    return null;
  }
  const scaled = rational(parsed.numerator * 10n ** BigInt(fractionDigits), parsed.denominator);
  if (!scaled) {
    return null;
  }
  const amountMinor = roundHalfUp(scaled);
  if (amountMinor < 0n || amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  return Number(amountMinor);
}
