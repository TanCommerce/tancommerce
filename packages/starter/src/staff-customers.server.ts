import type { CmsSession } from "@tanstack/cms-core";
import { requirePermission } from "@tanstack/cms-core/server";
import { z } from "zod";
import { staffCustomerSearch } from "./staff-customer-search.ts";

const reference = z.uuid();
const customer = z.object({
  reference,
  email: z.email(),
  name: z.string().max(256).optional(),
  joinedAt: z.iso.datetime(),
  kind: z.enum(["account", "guest"]),
  orderCount: z.int().nonnegative(),
});
const page = z.object({
  items: z.array(customer).max(25),
  nextCursor: reference.nullable(),
});
const details = z.object({
  customer,
  orders: z
    .array(
      z.object({
        orderId: z.string().trim().min(1).max(256),
        orderNumber: z.string().trim().min(1).max(256),
      }),
    )
    .max(25),
  subscriptions: z
    .array(
      z.object({
        reference,
        provider: z.enum(["stripe", "paystack", "flutterwave"]),
        status: z.string().regex(/^[a-z][a-z_-]{0,39}$/),
      }),
    )
    .max(25),
});

type StaffCustomerContext = {
  request: Request;
  session: CmsSession;
};

/** Supply verified customer records scoped to the staff member's current store. */
export type StaffCustomerDirectory = {
  list: (
    input: StaffCustomerContext & {
      limit: number;
      cursor?: string;
      search?: string;
      from?: string;
      to?: string;
    },
  ) => Promise<z.input<typeof page>>;
  /** Return the customer and up to 25 authorized orders and verified subscriptions. */
  read: (
    input: StaffCustomerContext & { reference: string },
  ) => Promise<z.input<typeof details> | null>;
};

let directory: StaffCustomerDirectory | undefined;

export function configureStaffCustomers(options?: StaffCustomerDirectory) {
  directory = options;
}

export async function readStaffCustomers(
  request: Request,
  input: z.input<typeof staffCustomerSearch>,
) {
  try {
    const session = await requirePermission("content.read", request).catch(() => null);
    if (
      !session?.user ||
      (!session.isAdmin && session.role !== "editor") ||
      session.agent ||
      session.scope?.apiKeyId ||
      session.scope?.collections
    ) {
      return { kind: "forbidden" as const };
    }
    if (!directory) {
      return { kind: "unconfigured" as const };
    }
    const { customer: reference, search, from, to, cursor } = staffCustomerSearch.parse(input);
    if (from && to && from > to) {
      return { kind: "invalid-dates" as const };
    }
    if (reference) {
      const result = details.safeParse(await directory.read({ request, session, reference }));
      if (!result.success || result.data.customer.reference !== reference) {
        return { kind: "unavailable" as const };
      }
      return { kind: "customer" as const, detail: result.data };
    }
    const result = page.parse(
      await directory.list({
        request,
        session,
        limit: 25,
        cursor,
        search: search || undefined,
        from,
        to,
      }),
    );
    if (
      new Set(result.items.map((row) => row.reference)).size !== result.items.length ||
      (result.nextCursor !== null && (result.nextCursor === cursor || result.items.length === 0))
    ) {
      return { kind: "unavailable" as const };
    }
    return { kind: "list" as const, page: result };
  } catch {
    return { kind: "unavailable" as const };
  }
}
