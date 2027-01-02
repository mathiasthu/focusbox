// "Your payment is done", once, in the browser someone comes back to from the payment page. Apart
// from the app on purpose (main.tsx): it has to show in a browser where nobody is signed in, and it
// must not wait for the app or go down with it.
import { useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import type { BillingReturn as Back } from "../lib/billingReturn";
import "./BillingReturn.css";

const TEXT: Record<Back, { title: string; lines: string[] }> = {
  success: {
    title: "Your payment is done",
    lines: [
      "Thank you! If your plan starts with free days, you pay when those are over.",
      "Did you buy it in the Mac or Windows app? Go back to it. The plan opens there by itself, usually within a few seconds.",
      "Did you buy it here in the browser? Then sync starts by itself.",
    ],
  },
  cancel: {
    title: "No payment was made",
    lines: [
      "You can still get the plan later, in Settings under Account.",
      "Did you come from the Mac or Windows app? You can close this page and go back to it.",
    ],
  },
};

export function BillingReturnText({ back, onClose }: { back: Back; onClose: () => void }) {
  return (
    <>
      <header className="modal__head">
        <h2 className="modal__title">{TEXT[back].title}</h2>
      </header>
      {TEXT[back].lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <div className="account__row">
        <button type="button" className="account__btn account__btn--primary" onClick={onClose}>
          OK
        </button>
      </div>
    </>
  );
}

function BillingReturn({ back, onClose }: { back: Back; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="modal billing-return" aria-label={TEXT[back].title} onClose={onClose}>
      <BillingReturnText back={back} onClose={() => dialog.current?.close()} />
    </dialog>
  );
}

export function showBillingReturn(back: Back): void {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  root.render(
    <BillingReturn
      back={back}
      onClose={() => {
        root.unmount();
        host.remove();
      }}
    />,
  );
}
