import type { AcpUsage } from "@acp-ui/core/reduce";

/** Preserve the native currency and a real zero; unknown codes remain visible. */
export function formatAcpCost(cost: NonNullable<AcpUsage["cost"]>): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: cost.currency }).format(
      cost.amount,
    );
  } catch {
    return `${cost.amount} ${cost.currency}`;
  }
}
