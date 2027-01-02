import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, ConflictError, createHttpApi, REQUEST_TIMEOUT_MS, UnauthorizedError, type FetchImpl } from "./api";

type Init = RequestInit & { maxRedirections?: number };

/** A fetch that records what it was asked and answers with `make`. */
function fakeFetch(make: (url: string, init: Init) => Response | Promise<Response>) {
  const calls: { url: string; init: Init }[] = [];
  const impl = (async (url: string, init: Init) => {
    calls.push({ url, init: { ...init } }); // the desktop plugin deletes fields from init
    return make(url, init);
  }) as unknown as FetchImpl;
  return { calls, impl };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const BASE = "https://sync.example";

afterEach(() => {
  vi.useRealTimers();
});

describe("createHttpApi: what every request carries", () => {
  it("never follows a redirect", async () => {
    const f = fakeFetch(() => json(200, { blobs: [] }));
    const api = createHttpApi(BASE, f.impl);
    await api.getManifest("t");
    expect(f.calls[0].init.maxRedirections).toBe(0); // desktop plugin
    expect(f.calls[0].init.redirect).toBe("error"); // browser
  });

  it("reports a redirect answer as a server error and nothing else", async () => {
    const f = fakeFetch(() => new Response(null, { status: 307, headers: { Location: "https://elsewhere.example/x" } }));
    const api = createHttpApi(BASE, f.impl);
    await expect(api.getManifest("t")).rejects.toMatchObject({ name: "ApiError", status: 307 });
    expect(f.calls).toHaveLength(1);
  });
});

describe("createHttpApi: a connection that fails", () => {
  it("turns the desktop plugin's plain-text rejection into a TypeError, like a browser's", async () => {
    const impl = (async () => {
      throw "error sending request for url (https://sync.example/v1/sync)";
    }) as unknown as FetchImpl;
    await expect(createHttpApi(BASE, impl).getManifest("t")).rejects.toBeInstanceOf(TypeError);
  });

  it("treats a body that breaks off as a failed connection too", async () => {
    const f = fakeFetch(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('{"blobs": ['));
              c.error("connection reset"); // the plugin reports this as plain text as well
            },
          }),
          { status: 200 },
        ),
    );
    await expect(createHttpApi(BASE, f.impl).getManifest("t")).rejects.toBeInstanceOf(TypeError);
  });

  it("treats a page that isn't ours (hotel Wi-Fi log-in) as a failed connection", async () => {
    const f = fakeFetch(() => new Response("<html>Please log in</html>", { status: 200 }));
    await expect(createHttpApi(BASE, f.impl).getManifest("t")).rejects.toBeInstanceOf(TypeError);
  });

  it("doesn't take an answer that isn't about the account for a no", async () => {
    for (const body of [null, {}, { ok: true }, { sync_enabled: "yes", subscription_status: "none" }, { sync_enabled: true }]) {
      const f = fakeFetch(() => json(200, body));
      await expect(createHttpApi(BASE, f.impl).getAccount("t")).rejects.toBeInstanceOf(TypeError);
    }
    const ours = { email: "a@e.com", billing_enabled: true, sync_enabled: false, subscription_status: "none", current_period_end: null };
    await expect(createHttpApi(BASE, fakeFetch(() => json(200, ours)).impl).getAccount("t")).resolves.toEqual(ours);
  });

  it("gives up on a request that is never answered", async () => {
    vi.useFakeTimers();
    const impl = (() => new Promise(() => {})) as unknown as FetchImpl; // ignores the abort signal
    const p = createHttpApi(BASE, impl).getManifest("t");
    const seen = expect(p).rejects.toBeInstanceOf(TypeError);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await seen;
  });

  it("bounds idle checks separately from full downloads", async () => {
    vi.useFakeTimers();
    const f = fakeFetch(() => new Promise(() => {}));
    const pending = createHttpApi(BASE, f.impl).getManifest("t", 8000);
    const seen = expect(pending).rejects.toBeInstanceOf(TypeError);
    await vi.advanceTimersByTimeAsync(8000);
    expect(f.calls[0].init.signal?.aborted).toBe(true);
    await seen;
  });

  it("gives up when the answer starts and its body never ends", async () => {
    vi.useFakeTimers();
    const f = fakeFetch(() => new Response(new ReadableStream({ start() {} }), { status: 200 }));
    const p = createHttpApi(BASE, f.impl).getManifest("t");
    const seen = expect(p).rejects.toBeInstanceOf(TypeError);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await seen;
  });

  it("allows a large note on a slow line: two minutes, and no timer is left behind", async () => {
    expect(REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
    vi.useFakeTimers();
    const f = fakeFetch(() => json(200, { blobs: [] }));
    await createHttpApi(BASE, f.impl).getManifest("t");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("createHttpApi: the server's reasons", () => {
  it("only a version conflict is a ConflictError", async () => {
    const f = fakeFetch(() => json(409, { detail: { error: "version_conflict", current_version: 7 } }));
    const e = await createHttpApi(BASE, f.impl)
      .pushBlob("t", { key: "notes", ciphertext: "a", nonce: "b", base_version: 3 })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ConflictError);
    expect((e as ConflictError).currentVersion).toBe(7);
  });

  it("an existing subscription and a used address are not version conflicts", async () => {
    const paid = fakeFetch(() => json(409, { detail: { error: "already_subscribed" } }));
    const e1 = await createHttpApi(BASE, paid.impl).createCheckout("t", "annual").catch((x: unknown) => x);
    expect(e1).not.toBeInstanceOf(ConflictError);
    expect(e1).toMatchObject({ status: 409, code: "already_subscribed" });

    const used = fakeFetch(() => json(409, { detail: "email already registered" }));
    const e2 = await createHttpApi(BASE, used.impl)
      .signup("a@example.com", {} as never)
      .catch((x: unknown) => x);
    expect(e2).not.toBeInstanceOf(ConflictError);
    expect(e2).toBeInstanceOf(ApiError);
    expect(e2).toMatchObject({ status: 409 });
  });

  it("a wrong password for the recovery key keeps its reason and is not a signed-out answer", async () => {
    const f = fakeFetch(() => json(400, { detail: { error: "wrong_password" } }));
    const e = await createHttpApi(BASE, f.impl)
      .rotateRecovery("t", { auth_hash: "proof", recovery_wrapped_adk: "w", recovery_auth_hash: "h" })
      .catch((x: unknown) => x);
    expect(e).not.toBeInstanceOf(UnauthorizedError);
    expect(e).toMatchObject({ status: 400, code: "wrong_password" });
    expect(JSON.parse(f.calls[0].init.body as string)).toEqual({
      auth_hash: "proof",
      recovery_wrapped_adk: "w",
      recovery_auth_hash: "h",
    });
  });

  it("an error without a readable body is still an ApiError", async () => {
    const f = fakeFetch(() => new Response("Bad gateway", { status: 502 }));
    await expect(createHttpApi(BASE, f.impl).getAccount("t")).rejects.toMatchObject({ status: 502, code: null });
  });
});
