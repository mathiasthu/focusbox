// The payment page sends people back to app.focusbox.net with ?billing=success or ?billing=cancel.
// Someone who bought the plan in the Mac or Windows app lands there too, in a browser where they may
// never have signed in.

export type BillingReturn = "success" | "cancel";

let back: BillingReturn | null = null;

/** Reads it once, at load, and takes it out of the address: a reload or a bookmark says nothing. */
export function takeBillingReturn(): BillingReturn | null {
  const url = new URL(window.location.href);
  const said = url.searchParams.get("billing");
  if (said === null) return null;
  url.searchParams.delete("billing");
  try {
    // The state stays: a web update keeps the place in the list there (webUpdates.ts).
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  } catch {
    /* a locked history: then it shows once more after a reload */
  }
  back = said === "success" || said === "cancel" ? said : null;
  return back;
}

/** What it said at this load. useSync looks for the payment after a success. */
export const billingReturn = (): BillingReturn | null => back;
