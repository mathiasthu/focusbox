import { useState } from "react";
import { copySecret } from "../lib/copySecret";

/** "Copy" for the recovery key or a suggested password. */
export default function CopyButton({ text, disabled }: { text: string; disabled?: boolean }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await copySecret(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the clipboard may be unavailable; the text is still shown to copy by hand */
    }
  }

  return (
    <button type="button" className="account__btn" onClick={() => void copy()} disabled={disabled}>
      {copied ? "Copied ✓" : "Copy"}
    </button>
  );
}
