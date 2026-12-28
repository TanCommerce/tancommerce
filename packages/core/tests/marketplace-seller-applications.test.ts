import { commitDocument } from "@tanstack/cms-core/server";
import { z } from "zod";
import { expect, it } from "vite-plus/test";
import {
  op,
  owner,
  otherShopper,
  staff,
  editor,
  onboardingGrant,
  sellerApplicationFixture,
} from "./checkout-fixture.ts";

sellerApplicationFixture.enabled = true;
const application = { displayName: "Ceramics Studio", description: "Handmade stoneware" };
const scope = { marketplace: "market-a", account: "acct_platform", environment: "test" } as const;
const onboarding = { sellerId: "seller-a", providerId: "stripe", currency: "USD" };
const listSchema = z.object({
  result: z.object({
    total: z.int(),
    applications: z.array(
      z.object({ id: z.string(), revision: z.int(), status: z.string(), displayName: z.string() }),
    ),
  }),
});
const submit = (token: string | undefined, input: object = application, requestOrigin?: string) =>
  op("tancommerceSubmitSellerApplication", { token, input, method: "POST", requestOrigin });
const read = (token: string) => op("tancommerceGetSellerApplication", { token, input: {} });
const list = (token: string, status = "pending") =>
  op("tancommerceListSellerApplications", { token, input: { status } });
const begin = () =>
  op("tancommerceBeginSellerOnboarding", {
    token: staff,
    method: "POST",
    input: onboarding,
  });

const decide = (id: string, revision: number, status: "approved" | "declined") =>
  op("tancommerceDecideSellerApplication", {
    token: staff,
    method: "POST",
    input: { id, revision, status },
  });

it("requires a verified applicant and keeps applications private across shoppers", async () => {
  expect((await submit(undefined)).status).toBe(403);
  expect((await submit(owner, application, "https://other.example")).status).toBe(403);
  expect((await submit(owner, { ...application, status: "approved" })).status).toBe(400);
  const accepted = await submit(owner);
  expect(accepted.status).toBe(200);
  expect(accepted.headers.get("cache-control")).toContain("no-store");
  const body: unknown = await accepted.json();
  expect(body).toMatchObject({ result: { ...application, status: "pending" } });
  expect(JSON.stringify(body)).not.toContain("seller-a@example.test");
  expect(await (await submit(owner)).json()).toEqual(body);
  expect((await submit(owner, { ...application, description: "A new application" })).status).toBe(
    409,
  );
  expect(await (await read(otherShopper)).json()).toEqual({ result: null });
  expect((await list(owner)).status).toBe(403);
  expect((await list(editor)).status).toBe(403);
});

it("gates onboarding on a scoped staff approval and rejects stale or repeated decisions", async () => {
  onboardingGrant.mockResolvedValue({ scope, sellerSubject: "seller-subject-a" });
  expect((await begin()).status).toBe(403);
  expect((await submit(owner)).status).toBe(200);
  expect(
    (await submit(otherShopper, { ...application, displayName: "Second Studio" })).status,
  ).toBe(200);
  expect((await begin()).status).toBe(403);
  expect((await list(staff)).status).toBe(403);
  const foreignId = "f".repeat(64);
  await commitDocument("marketplace_seller_application", foreignId, {
    marketplaceId: "market-b",
    status: "pending",
    displayName: "Foreign Studio",
    application: {
      sellerSubject: "market-b-seller",
      verifiedEmail: "foreign@example.test",
      description: "Private market B application",
    },
    published: false,
  });
  sellerApplicationFixture.review.mockReturnValue(true);
  const response = await list(staff);
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    result: {
      total: 2,
      applications: expect.arrayContaining([
        expect.objectContaining({
          displayName: "Ceramics Studio",
          verifiedEmail: "seller-a@example.test",
        }),
      ]),
    },
  });
  const result = listSchema.parse(body).result;
  const first = result.applications.find((row) => row.displayName === application.displayName);
  const second = result.applications.find((row) => row.displayName === "Second Studio");
  if (!first || !second) {
    throw new Error("Missing pending seller application");
  }
  expect((await decide(foreignId, 1, "approved")).status).toBe(404);
  expect((await decide(first.id, first.revision + 1, "approved")).status).toBe(409);
  expect((await decide(second.id, second.revision, "declined")).status).toBe(200);
  expect((await begin()).status).toBe(403);
  expect((await decide(first.id, first.revision, "approved")).status).toBe(200);
  expect((await decide(first.id, first.revision + 1, "declined")).status).toBe(409);
  expect(await (await read(owner)).json()).toMatchObject({ result: { status: "approved" } });
  expect(await (await read(otherShopper)).json()).toMatchObject({ result: { status: "declined" } });
  expect((await begin()).status).toBe(200);
  onboardingGrant.mockResolvedValue({ scope, sellerSubject: "seller-subject-b" });
  expect((await begin()).status).toBe(403);
});
