import { describe, expect, it } from "vitest";
import { checkedStripeUrl } from "./stripeUrl";

describe("checkedStripeUrl", () => {
  it("accepts Stripe's own checkout and billing addresses", () => {
    expect(checkedStripeUrl("https://checkout.stripe.com/c/pay/cs_test_1#frag", "checkout")).toBe(
      "https://checkout.stripe.com/c/pay/cs_test_1#frag",
    );
    expect(checkedStripeUrl("https://billing.stripe.com/p/session/x", "portal")).toBe(
      "https://billing.stripe.com/p/session/x",
    );
  });

  it("refuses other Stripe pages, which anyone with a Stripe account can make", () => {
    for (const url of [
      "https://buy.stripe.com/abc",
      "https://stripe.com/x",
      "https://dashboard.stripe.com/x",
      "https://billing.stripe.com/p/session/x", // the right site for the other button
    ]) {
      expect(checkedStripeUrl(url, "checkout"), url).toBeNull();
    }
    expect(checkedStripeUrl("https://checkout.stripe.com/c/x", "portal")).toBeNull();
  });

  it("refuses look-alikes and other schemes", () => {
    for (const url of [
      "http://checkout.stripe.com/c/x",
      "https://checkout.stripe.com.example/c/x",
      "https://example.com/checkout.stripe.com/",
      "https://user@checkout.stripe.com/c/x",
      "https://checkout.stripe.com:8443/c/x",
      "javascript:alert(1)//checkout.stripe.com",
      "file:///checkout.stripe.com",
      "",
      "not a url",
    ]) {
      expect(checkedStripeUrl(url, "checkout"), url).toBeNull();
    }
    expect(checkedStripeUrl(undefined, "checkout")).toBeNull();
  });

  it("returns the address it checked, not the text it was given", () => {
    // Two readers can disagree about where this one goes; the rewritten form leaves no doubt.
    const url = checkedStripeUrl("https://checkout.stripe.com\\@other.example/.stripe.com/x", "checkout");
    expect(url).toBe("https://checkout.stripe.com/@other.example/.stripe.com/x");
  });
});
