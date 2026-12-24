/** Stripe's own page for each button. Nothing else on stripe.com: anyone with a Stripe account
 * can make a payment page there (buy.stripe.com), so the rest proves nothing about who is paid. */
const HOSTS = { checkout: "checkout.stripe.com", portal: "billing.stripe.com" } as const;

/**
 * The address to open for a billing button, or null when it isn't Stripe's page for it.
 *
 * Returns the parsed address written out again, never the text it was given. Two readers can
 * disagree about where an odd address leads, and then the one that was checked is not the one
 * that opens.
 */
export function checkedStripeUrl(url: unknown, kind: keyof typeof HOSTS): string | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    // `host` includes a port, so an odd port is refused too.
    return u.protocol === "https:" && u.host === HOSTS[kind] && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}
