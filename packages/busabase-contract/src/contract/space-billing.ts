import { oc } from "@orpc/contract";
import { z } from "zod";

/**
 * What a space is on, when that ends, and where a person pays to renew or upgrade.
 * Cloud only, and read-only on purpose: no route here starts an order, charges, refunds or
 * cancels. The buyer picks the payment method and accepts the refund terms themselves, on
 * the checkout page `checkoutUrl` opens.
 *
 * Pure zod, no logic / db imports.
 */
export const SpaceBillingPriceSchema = z.object({
  paymentMethods: z.array(z.enum(["card", "alipay", "wechat_pay"])),
  currency: z.string(),
  perSeatCents: z.number().int().describe("Price of one seat for the interval, in cents."),
  seats: z.number().int().describe("Seats the checkout page starts from."),
  totalCents: z
    .number()
    .int()
    .describe("`perSeatCents` × `seats`: the list price, before any tax or discount."),
});

export const SpaceBillingVOSchema = z.object({
  spaceId: z.string(),
  spaceName: z.string(),
  plan: z.string().describe('The current plan\'s name, e.g. "Free" or "Plus".'),
  /** ISO 8601. `null`: nothing paid for, or no end date is known. */
  paidUntil: z.string().nullable(),
  /** A card subscription that charges again by itself at `paidUntil`. */
  renewsAutomatically: z.boolean(),
  members: z.number().int(),
  /** Seats a prepaid plan bought, its cap; `null` when seats follow the members. */
  purchasedSeats: z.number().int().nullable(),
  usage: z.array(
    z.object({
      type: z.string(),
      label: z.string(),
      used: z.number().describe("Bytes for `storage`, a count for the rest."),
      /** `null`: unlimited. */
      limit: z.number().nullable(),
    }),
  ),
  /** Whether the key's owner is an owner or admin, who alone may pay for the space. */
  canManage: z.boolean(),
  /** What can be bought for this space now. Empty when `canManage` is false or sales handles it. */
  options: z.array(
    z.object({
      plan: z.string(),
      interval: z.enum(["monthly", "yearly"]),
      prices: z.array(SpaceBillingPriceSchema),
      checkoutUrl: z
        .string()
        .describe(
          "Checkout page with this space and plan chosen. A person signs in and pays there.",
        ),
    }),
  ),
  /** The space's billing settings, where a card subscription is changed or canceled. */
  billingUrl: z.string(),
  /** Set when plans here are arranged with sales instead of bought online. */
  contactSalesUrl: z.string().nullable(),
});
export type SpaceBillingVO = z.infer<typeof SpaceBillingVOSchema>;

const ErrorResponseSchema = z.object({ error: z.string() });

export const cloudSpaceBillingRoutes = {
  get: oc
    .route({
      method: "GET",
      path: "/space-billing",
      tags: ["Space billing"],
      summary: "Get the space's plan, expiry, usage, and links to renew or upgrade",
      description:
        "What the space in `x-busabase-space` is on, until when, how much of it is used, and, for an owner or admin, what each plan costs with a checkout link for it. It changes nothing: a person opens the link, signs in and pays. Read it again afterwards to see the new plan and date.",
      successDescription: "The space's plan and how to change it.",
      spec: (operation) => ({ ...operation, security: [{ bearerAuth: [] }] }),
    })
    .errors({
      UNAUTHORIZED: { status: 401, message: "Unauthorized", data: ErrorResponseSchema },
      FORBIDDEN: { status: 403, message: "Forbidden", data: ErrorResponseSchema },
    })
    .output(SpaceBillingVOSchema),
};
