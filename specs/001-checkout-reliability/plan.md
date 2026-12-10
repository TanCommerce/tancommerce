# Implementation Plan: Private Cart

**Date** 2026-12-10

**Input** [Checkout reliability specification](./spec.md), User Story 1 and FR-001.

## Summary

Enable a persistent cart for a TanStack CMS host with a server-verified shopper identity. The
shopper can read their cart and set a variant quantity. Verify that public CMS reads expose no cart
records and that another shopper can act only on their own cart. Price changes at checkout, stock
reservations, payment confirmation, and order creation remain later slices of the specification.

## Technical Context

- TypeScript on Node 22.18+ with Vite+ and pnpm.
- TanStack CMS at `41e86d5baadbfb75f15354a5ce45a790b9bb54e6` and its public definition,
  runtime operation, HTTP, and storage APIs.
- Use the host's CMS document storage. Integrate PGlite with the CMS HTTP handler in tests.
- The host resolves sessions. Registered shoppers and guests can each own carts when the host
  supplies a stable, verified identifier. Opt-in configuration preserves existing catalog hosts.

## Constitution Check

- Use public CMS exports for the collection, operations, and writes. Keep the schema build-safe.
- Verify identity in the runtime. Commit carts unpublished and deny generic collection actions.
- Read prices and availability from published catalog documents. Quantities describe selections
  before checkout reserves any stock.
- Verify an owner, a second shopper, and an anonymous caller against the real CMS HTTP handler
  with a persisted cart. Verify that cart edits commit directly.

## Project Structure

- `packages/core/src/cart.ts` implements the operations and validates stored lines.
- `packages/core/src/collections/index.ts` declares the opt-in cart collection.
- `packages/core/src/plugin/` connects the definition and runtime options.
- `packages/core/tests/cart.test.ts` exercises the real CMS HTTP and storage paths.

[Research](./research.md) · [Data model](./data-model.md) · [Operation contract](./contracts/cart.md) · [Validation guide](./quickstart.md)
