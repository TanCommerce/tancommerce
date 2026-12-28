import { setMailAdapter } from "../src/mail.ts";
import type { MailMessage } from "../src/mail.ts";
import { commitDocument, runEventDispatch } from "@tanstack/cms-core/server";
import { z } from "zod";
import { afterEach, expect, it } from "vite-plus/test";
import {
  op,
  owner,
  otherShopper,
  staff,
  editor,
  onboardingGrant,
  onboardingVerifier,
  sellerApplicationFixture,
} from "./checkout-fixture.ts";

sellerApplicationFixture.enabled = true;
sellerApplicationFixture.emailNotifications = true;
sellerApplicationFixture.payoutCountries = ["US", "GB"];
sellerApplicationFixture.discoveryEnabled = true;
afterEach(() => setMailAdapter(null));
const application = {
  displayName: "Ceramics Studio",
  description: "Handmade stoneware",
  payoutCountry: "US",
  website: "https://studio.example",
};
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
  const start = await begin();
  expect(start.status).toBe(200);
  const challenge = z.object({ result: z.object({ token: z.string() }) }).parse(await start.json());
  const complete = () =>
    op("tancommerceCompleteSellerOnboarding", {
      token: staff,
      method: "POST",
      input: { ...onboarding, token: challenge.result.token },
    });
  const proof = {
    providerAccountRef: "acct_seller",
    country: "GB",
    currency: "USD",
    proofId: "verified",
  };
  onboardingVerifier.mockResolvedValue(proof);
  expect((await complete()).status).toBe(409);
  expect(onboardingVerifier).toHaveBeenCalledWith(expect.objectContaining({ payoutCountry: "US" }));
  onboardingVerifier.mockResolvedValue({ ...proof, country: "US" });
  expect((await complete()).status).toBe(200);
  onboardingGrant.mockResolvedValue({ scope, sellerSubject: "seller-subject-b" });
  expect((await begin()).status).toBe(403);
});

it("queues one receipt and one decision per applicant and reuses the mail key on retry", async () => {
  const delivered = new Map<string, MailMessage>();
  const attempts: Array<MailMessage> = [];
  setMailAdapter({
    async send(message) {
      attempts.push(message);
      const key = message.idempotencyKey;
      if (!key) {
        throw new Error("Missing mail key");
      }
      const first = !delivered.has(key);
      delivered.set(key, message);
      if (first && message.to === "seller-a@example.test" && message.subject.includes("received")) {
        throw new Error("Accepted by the mail adapter, but the acknowledgement was lost");
      }
      return {};
    },
  });
  expect((await submit(owner)).status).toBe(200);
  expect((await submit(owner)).status).toBe(200);
  expect(
    (await submit(otherShopper, { ...application, displayName: "Second Studio" })).status,
  ).toBe(200);
  sellerApplicationFixture.review.mockReturnValue(true);
  const listed = listSchema.parse(await (await list(staff)).json()).result;
  const first = listed.applications.find((row) => row.displayName === application.displayName);
  const second = listed.applications.find((row) => row.displayName === "Second Studio");
  if (!first || !second) {
    throw new Error("Missing fixture applications");
  }
  expect((await decide(first.id, first.revision, "approved")).status).toBe(200);
  expect((await decide(first.id, first.revision, "approved")).status).toBe(409);
  expect((await decide(second.id, second.revision, "declined")).status).toBe(200);
  expect(attempts).toHaveLength(0);
  const firstBatch = await runEventDispatch();
  await runEventDispatch({ now: new Date(Date.now() + 60_000).toISOString() });
  expect(firstBatch.retried).toBe(1);
  expect(attempts).toHaveLength(5);
  expect(delivered.size).toBe(4);
  const receipts = attempts.filter(
    (message) => message.to === "seller-a@example.test" && message.subject.includes("received"),
  );
  expect(receipts).toHaveLength(2);
  expect(receipts[0]?.idempotencyKey).toBe(receipts[1]?.idempotencyKey);
  expect([...delivered.values()]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        to: "seller-a@example.test",
        subject: "Your seller application was approved",
      }),
      expect.objectContaining({
        to: "seller-b@example.test",
        subject: "Your seller application was declined",
      }),
    ]),
  );
  for (const message of delivered.values()) {
    expect(message.text).toContain("https://store.example.test/seller/apply");
    expect(message.html).toContain('href="https://store.example.test/seller/apply"');
    expect(message.text).not.toContain("seller-subject");
  }
});

it("validates supported payout countries and websites and preserves submitted details", async () => {
  const { payoutCountry: _, ...missingCountry } = application;
  expect((await submit(owner, missingCountry)).status).toBe(400);
  expect((await submit(owner, { ...application, payoutCountry: "CA" })).status).toBe(400);
  for (const website of ["javascript:alert(1)", "https://user:password@studio.example"]) {
    expect((await submit(owner, { ...application, website })).status).toBe(400);
  }
  expect(await (await read(owner)).json()).toEqual({ result: null });
  expect((await submit(owner, { ...application, payoutCountry: "us" })).status).toBe(200);
  expect(await (await read(owner)).json()).toMatchObject({ result: application });
  expect((await submit(owner, { ...application, payoutCountry: "GB" })).status).toBe(409);
  sellerApplicationFixture.review.mockReturnValue(true);
  expect(await (await list(staff)).json()).toMatchObject({
    result: { applications: [application] },
  });
});

const discover = (token?: string) =>
  op("tancommerceListSellerApplicationPayoutCountries", { token, input: {} });

it("discovers eligible countries and rechecks changes before accepting an application", async () => {
  const provider = sellerApplicationFixture.discoverCountries;
  expect((await discover()).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
  provider.mockResolvedValue(["us", "US", "GB", "CA"]);
  expect(await (await discover(owner)).json()).toEqual({ result: ["US", "GB"] });
  provider.mockResolvedValue(["GB"]);
  expect((await submit(owner)).status).toBe(400);
  provider.mockRejectedValue(new Error("Private provider details"));
  const unavailable = await discover(owner);
  expect(unavailable.ok).toBe(false);
  expect(await unavailable.text()).not.toContain("Private provider details");
  expect((await submit(owner, { ...application, payoutCountry: "GB" })).ok).toBe(false);
  provider.mockResolvedValue([]);
  expect(await (await discover(owner)).json()).toEqual({ result: [] });
  provider.mockResolvedValue(["GB"]);
  expect((await submit(owner, { ...application, payoutCountry: "GB" })).status).toBe(200);
  provider.mockRejectedValue(new Error("Unavailable"));
  expect((await submit(owner, { ...application, payoutCountry: "GB" })).status).toBe(200);
});
