import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, commitDocument, getStorage } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createTancommerceDefinition, tancommerce } from "tancommerce";

const origin = "https://review-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-review-host-"));
function moderate(input, staff = false) {
  return createCmsApiHandler()(
    new Request(`${origin}/api/cms/v1/ops/tancommerceModerateProductReviews`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(staff ? { cookie: "staff=admin" } : null),
      },
      body: JSON.stringify(input),
    }),
  );
}
try {
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir: directory,
    storage: createPgliteStorage,
    auth: {
      getUser: ({ request }) =>
        request.headers.get("cookie") === "staff=admin"
          ? { id: "staff-admin", name: "Test staff", email: "staff@example.test", role: "admin" }
          : null,
    },
    plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
  });
  await commitDocument("product", "mug", { title: "Mug", published: true });
  for (const id of ["first", "second"]) {
    await commitDocument("review", id, {
      product: "mug",
      title: id,
      body: "Review",
      rating: 5,
      status: "pending",
      published: false,
    });
  }
  const storage = await getStorage();
  const first = await storage.getDocument("review", "first");
  const second = await storage.getDocument("review", "second");
  assert.ok(first && second);
  const input = {
    status: "approved",
    reviews: [
      { id: "first", revision: first.doc._revision },
      { id: "second", revision: second.doc._revision + 1 },
      { id: "absent", revision: 1 },
    ],
  };
  assert.ok([401, 403].includes((await moderate(input)).status));
  const response = await moderate(input, true);
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual((await response.json()).result, {
    updated: 1,
    skipped: 2,
    results: [
      { id: "first", status: "updated" },
      { id: "second", status: "changed" },
      { id: "absent", status: "unavailable" },
    ],
  });
  assert.equal((await storage.getDocument("review", "first")).doc.published, true);
  assert.equal((await storage.getDocument("review", "second")).doc.published, false);
  const replay = await moderate(input, true);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).result.results[0].status, "changed");
  process.stdout.write("Review moderation CMS host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}
