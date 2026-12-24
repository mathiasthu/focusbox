// Copying the recovery key or a suggested password, and taking it off the clipboard again.
//
// The recovery key alone is enough to take over the account. Every app on the computer can read
// the clipboard, and with Universal Clipboard it also goes to the user's other Apple devices.
//
// The timer lives here and not in the screen with the Copy button: people copy the key, click
// "I've saved it" and close Settings, and the clean-up has to go on after that.
import { isTauri } from "./store";

export const CLIPBOARD_CLEAR_MS = 90_000;

let timer: ReturnType<typeof setTimeout> | undefined;

/** Rejects when the clipboard can't be used; the text is on screen to copy by hand. */
export async function copySecret(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
  const mark = await copiedMark();
  clearTimeout(timer);
  timer = setTimeout(() => void clearCopied(text, mark), CLIPBOARD_CLEAR_MS);
}

/** On the Mac: which copy this was. It tells later whether something else was copied since,
 * without reading the clipboard, for which macOS may ask the user. Null everywhere else. */
async function copiedMark(): Promise<number | null> {
  if (!isTauri) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<number | null>("copied_text_mark");
  } catch {
    return null;
  }
}

/** Only while the clipboard still holds this text: what the user copied since stays. */
async function clearCopied(text: string, mark: number | null): Promise<void> {
  try {
    if (isTauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      const cleared = await invoke<boolean>("clear_copied_text", { text, mark }).catch(() => false);
      if (cleared || mark !== null) return;
      // On Windows that command does nothing; go on like a browser.
    }
    if (!document.hasFocus()) {
      // A browser lets only the window in front read the clipboard, and by now that is often
      // the password manager.
      window.addEventListener("focus", () => void clearCopied(text, mark), { once: true });
      return;
    }
    if ((await navigator.clipboard.readText()) === text) await navigator.clipboard.writeText("");
  } catch {
    // Not allowed to read: leave it, rather than destroy something the user copied since.
  }
}
