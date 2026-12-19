import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { z } from "zod";
import { readProductReviewRequest, submitProductReviewRequest } from "./review-request.ts";

const tokenSchema = z.string().min(40).max(100);
const readInput = z.strictObject({ token: tokenSchema });
const submitInput = z.strictObject({
  token: tokenSchema,
  finishRemaining: z.boolean().optional(),
  items: z
    .array(
      z.strictObject({
        variantId: z.string().trim().min(1).max(200),
        rating: z.int().min(1).max(5),
        body: z.string().trim().max(10_000).optional(),
      }),
    )
    .max(100),
});

function requireReviewLink(context: CmsOpContext) {
  if (
    !context.request ||
    !["api", "human"].includes(context.actor) ||
    context.session.agent ||
    context.session.scope?.apiKeyId
  ) {
    throw new CmsError("A customer review link is required.", "UNAUTHORIZED");
  }
}

export function productReviewRequestOps(storeId: string) {
  return [
    defineOp({
      name: "tancommerceGetOrderReviewRequest",
      method: "POST",
      access: "public",
      description: "Read reviewable items from the single order authorized by a review link.",
      input: readInput,
      async run(input, context) {
        requireReviewLink(context);
        const { token } = readInput.parse(input);
        return readProductReviewRequest(storeId, token);
      },
    }),
    defineOp({
      name: "tancommerceSubmitOrderReviews",
      method: "POST",
      access: "public",
      description:
        "Submit selected product ratings and reviews for the order authorized by a review link.",
      input: submitInput,
      async run(input, context) {
        requireReviewLink(context);
        const data = submitInput.parse(input);
        const variants = data.items.map((item) => item.variantId);
        if (new Set(variants).size !== variants.length) {
          throw new CmsError("Choose each purchased product variation only once.", "BAD_REQUEST");
        }
        return submitProductReviewRequest(
          storeId,
          data.token,
          data.items,
          data.finishRemaining ?? false,
        );
      },
    }),
  ] as const;
}
