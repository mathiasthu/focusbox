// Opening a payment page, the same way from every screen that sells the plan.
import { isTauri } from "./store";
import type { Plan } from "./syncManager";

/** Open a payment page in the browser. The sync manager has checked that it is Stripe's own
 * (stripeUrl.ts); this must stay exactly the address it returned. */
export async function openPayment(url: string): Promise<void> {
  if (isTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    // Web: the same tab. Stripe sends people back to app.focusbox.net, see billingReturn.ts.
    window.location.assign(url);
  }
}

/** Buy the plan: open the payment page, and keep looking for the payment until it is there. */
export async function buyPlan(
  sync: { startCheckout: (plan: Plan) => Promise<string>; cancelPaymentWait: () => void },
  plan: Plan,
): Promise<void> {
  const url = await sync.startCheckout(plan); // from here on it looks for the payment
  try {
    await openPayment(url);
  } catch (e) {
    sync.cancelPaymentWait();
    throw e;
  }
}
