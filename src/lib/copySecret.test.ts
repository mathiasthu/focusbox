import "./testDomShim";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rust = vi.hoisted(() => ({
  calls: [] as { cmd: string; args: unknown }[],
  answer: {} as Record<string, unknown>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: unknown) => {
    rust.calls.push({ cmd, args });
    if (!(cmd in rust.answer)) throw `Command ${cmd} not found`;
    return rust.answer[cmd];
  },
}));

const board = { text: "", reads: 0, refuseRead: false };
const page = { focused: true, onFocus: [] as (() => void)[] };

async function load(desktop: boolean) {
  vi.resetModules();
  const w = window as unknown as Record<string, unknown>;
  if (desktop) w.__TAURI_INTERNALS__ = {};
  else delete w.__TAURI_INTERNALS__;
  w.addEventListener = (_type: string, fn: () => void) => page.onFocus.push(fn);
  vi.stubGlobal("document", { hasFocus: () => page.focused, addEventListener: () => {} });
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: async (t: string) => void (board.text = t),
      readText: async () => {
        board.reads++;
        if (board.refuseRead || !page.focused) throw new Error("NotAllowedError");
        return board.text;
      },
    },
  });
  return import("./copySecret");
}

beforeEach(() => {
  vi.useFakeTimers();
  rust.calls = [];
  rust.answer = {};
  Object.assign(board, { text: "", reads: 0, refuseRead: false });
  Object.assign(page, { focused: true, onFocus: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("copySecret in a browser", () => {
  it("takes the text off the clipboard after 90 seconds, whatever screen is open by then", async () => {
    const { copySecret, CLIPBOARD_CLEAR_MS } = await load(false);
    await copySecret("RECOVERY-KEY");
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS - 1);
    expect(board.text).toBe("RECOVERY-KEY");
    await vi.advanceTimersByTimeAsync(1);
    expect(board.text).toBe("");
    expect(rust.calls).toEqual([]);
  });

  it("leaves what was copied since", async () => {
    const { copySecret, CLIPBOARD_CLEAR_MS } = await load(false);
    await copySecret("RECOVERY-KEY");
    board.text = "a shopping list";
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS);
    expect(board.text).toBe("a shopping list");
  });

  it("waits until the window is in front again, because only then it may look", async () => {
    const { copySecret, CLIPBOARD_CLEAR_MS } = await load(false);
    await copySecret("RECOVERY-KEY");
    page.focused = false; // in the password manager
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS);
    expect(board.text).toBe("RECOVERY-KEY");
    page.focused = true;
    page.onFocus.forEach((fn) => fn());
    await vi.advanceTimersByTimeAsync(0);
    expect(board.text).toBe("");
  });

  it("clears nothing when it isn't allowed to look", async () => {
    const { copySecret, CLIPBOARD_CLEAR_MS } = await load(false);
    await copySecret("RECOVERY-KEY");
    board.refuseRead = true;
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS);
    expect(board.text).toBe("RECOVERY-KEY");
  });

  it("counts from the last copy", async () => {
    const { copySecret, CLIPBOARD_CLEAR_MS } = await load(false);
    await copySecret("a password");
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS / 2);
    await copySecret("RECOVERY-KEY");
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS / 2);
    expect(board.text).toBe("RECOVERY-KEY");
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS / 2);
    expect(board.text).toBe("");
  });
});

describe("copySecret in the desktop app", () => {
  it("asks Rust, with the mark of this copy, and never reads the clipboard itself", async () => {
    rust.answer = { copied_text_mark: 7, clear_copied_text: true };
    const { copySecret, CLIPBOARD_CLEAR_MS } = await load(true);
    await copySecret("RECOVERY-KEY");
    page.focused = false;
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS);
    expect(rust.calls).toEqual([
      { cmd: "copied_text_mark", args: undefined },
      { cmd: "clear_copied_text", args: { text: "RECOVERY-KEY", mark: 7 } },
    ]);
    expect(board.reads).toBe(0);
  });

  it("accepts a no on the Mac: something newer is on the clipboard", async () => {
    rust.answer = { copied_text_mark: 7, clear_copied_text: false };
    const { copySecret, CLIPBOARD_CLEAR_MS } = await load(true);
    await copySecret("RECOVERY-KEY");
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS);
    expect(board.reads).toBe(0);
  });

  it("does it like a browser on Windows, where that command does nothing", async () => {
    rust.answer = { copied_text_mark: null, clear_copied_text: false };
    const { copySecret, CLIPBOARD_CLEAR_MS } = await load(true);
    await copySecret("RECOVERY-KEY");
    await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS);
    expect(board.text).toBe("");
  });
});
