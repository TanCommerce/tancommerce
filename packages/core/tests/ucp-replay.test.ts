import { createHash } from "node:crypto";
import { publicContext, getAs } from "@tanstack/cms-core/server";
import { expect, it, vi } from "vite-plus/test";
import { executeUcpMutation } from "../src/ucp-replay.ts";
import { context } from "./checkout-fixture.ts";

const request = {
  store: "store",
  principal: "verified-platform-and-shopper",
  key: "request-123",
  method: "POST" as const,
  path: "/checkout-sessions/123/complete",
  body: new TextEncoder().encode('{"quantity":1}'),
};
const response = { status: 200, body: '{"status":"complete"}' };

it("replays the exact response and rejects a changed request for the same key", async () => {
  const execute = vi.fn(async () => response);
  expect(await executeUcpMutation(request, execute)).toEqual({ status: "executed", response });
  expect(await executeUcpMutation(request, execute)).toEqual({ status: "replayed", response });
  expect(await executeUcpMutation({ ...request, path: "/other" }, execute)).toEqual({
    status: "conflict",
  });
  expect(await executeUcpMutation({ ...request, body: new Uint8Array([1]) }, execute)).toEqual({
    status: "conflict",
  });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(await executeUcpMutation({ ...request, principal: "another-platform" }, execute)).toEqual({
    status: "executed",
    response,
  });
  expect(await executeUcpMutation({ ...request, store: "another-store" }, execute)).toEqual({
    status: "executed",
    response,
  });
}, 30_000);

it("keeps concurrent and interrupted operations pending without repeating their effects", async () => {
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const execute = vi.fn(async () => {
    started?.();
    await hold;
    return response;
  });
  const first = executeUcpMutation(request, execute);
  await startedPromise;
  expect(await executeUcpMutation(request, execute)).toEqual({ status: "in_progress" });
  release?.();
  expect(await first).toEqual({ status: "executed", response });
  expect(execute).toHaveBeenCalledTimes(1);
  const interrupted = { ...request, key: "interrupted" };
  await expect(
    executeUcpMutation(interrupted, async () => {
      throw new Error("unknown outcome");
    }),
  ).rejects.toThrow("unknown outcome");
  expect(await executeUcpMutation(interrupted, execute)).toEqual({ status: "in_progress" });
  expect(execute).toHaveBeenCalledTimes(1);
}, 30_000);

it("rejects invalid input and never stores an invalid response for replay", async () => {
  const execute = vi.fn(async () => response);
  expect(await executeUcpMutation({ ...request, key: "bad key" }, execute)).toEqual({
    status: "invalid_request",
  });
  expect(
    await executeUcpMutation({ ...request, body: new Uint8Array(1_048_577) }, execute),
  ).toEqual({ status: "invalid_request" });
  expect(execute).not.toHaveBeenCalled();
  await expect(
    executeUcpMutation(request, async () => ({ status: 200, body: "not JSON" })),
  ).rejects.toThrow("must contain JSON");
  expect(await executeUcpMutation(request, execute)).toEqual({ status: "in_progress" });
  const records = await getAs(context, {
    collection: "ucp_replay",
    id: "missing",
    populate: false,
  });
  expect(records).toBeNull();
  const id =
    "ucp-replay-" +
    createHash("sha256")
      .update(JSON.stringify([request.store, request.principal, request.key]))
      .digest("hex");
  expect(await getAs(context, { collection: "ucp_replay", id, populate: false })).not.toBeNull();
  expect(
    await getAs(publicContext(), { collection: "ucp_replay", id, populate: false }),
  ).toBeNull();
}, 30_000);
