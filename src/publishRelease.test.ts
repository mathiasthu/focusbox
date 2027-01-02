// The last step of a release (scripts/publish-release.sh), run against a stand-in for GitHub's
// `gh` that serves files from a folder and writes down what would be published.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const TAG = "v9.9.9";
const FAKE_GH = `#!/bin/bash
for a in "$@"; do case "$a" in
  repos/*/assets/*) cat "$FAKE/asset-\${a##*/}"; exit;;
  repos/*) [[ " $* " == *" PATCH "* ]] && { printf '%s\\n' "$@" > "$FAKE/patch"; exit; }; cat "$FAKE/release"; exit;;
esac; done
exit 1
`;

/** A signature file as the updater gets it: base64 of minisign's text. */
const signature = (version: string | null) =>
  Buffer.from(
    `untrusted comment: signature from tauri secret key\nRUQ=\ntrusted comment: timestamp:1\tfile:x${version ? `\tversion:${version}` : ""}\nAAA=\n`,
  ).toString("base64");

function publish(o: { mac?: string | null; macApp?: string | null; win?: string | null; digest?: string; body?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "focusbox-publish-"));
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const url = (name: string) => `https://github.com/o/r/releases/download/${TAG}/${name}`;
  const files: [number, string, string][] = [
    [1, "Focusbox_9.9.9_aarch64.dmg", "the mac download"],
    [2, "Focusbox_9.9.9_x64-setup.exe", "the windows download"],
    [3, "Focusbox_aarch64.app.tar.gz", "the mac update"],
    [
      4,
      "latest.json",
      JSON.stringify({
        version: "9.9.9",
        platforms: {
          "darwin-aarch64": { url: url("Focusbox_aarch64.app.tar.gz"), signature: signature(o.mac === undefined ? "9.9.9" : o.mac) },
          "darwin-aarch64-app": { url: url("Focusbox_aarch64.app.tar.gz"), signature: signature(o.macApp === undefined ? "9.9.9" : o.macApp) },
          "windows-x86_64": { url: url("Focusbox_9.9.9_x64-setup.exe"), signature: signature(o.win === undefined ? "9.9.9" : o.win) },
        },
      }),
    ],
  ];
  for (const [id, , text] of files) writeFileSync(join(dir, `asset-${id}`), text);
  writeFileSync(
    join(dir, "release"),
    JSON.stringify({
      tag_name: TAG,
      body: o.body ?? "What is new.\n",
      // GitHub's own checksum is there for the first file only.
      assets: files.map(([id, name, text]) => ({ id, name, state: "uploaded", ...(id === 1 && { digest: o.digest ?? `sha256:${sha(text)}` }) })),
    }),
  );
  writeFileSync(join(dir, "gh"), FAKE_GH);
  chmodSync(join(dir, "gh"), 0o755);
  const r = spawnSync("bash", ["scripts/publish-release.sh", TAG, "1"], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE: dir, GITHUB_REPOSITORY: "o/r" },
  });
  let sent = "";
  try {
    sent = readFileSync(join(dir, "patch"), "utf8");
  } catch {
    // Nothing was published.
  }
  return { ok: r.status === 0, sent, error: r.stderr, sums: [sha("the mac download"), sha("the windows download")] };
}

describe.skipIf(process.platform === "win32")("publishing a release", () => {
  it("makes a complete release public and lists the checksums of the two downloads", () => {
    const r = publish();
    expect(r.error).toBe("");
    expect(r.sent).toContain("draft=false");
    expect(r.sent).toContain("body=What is new.\n\n**Checksums (SHA-256)**");
    expect(r.sent).toContain(`${r.sums[0]}  Focusbox_9.9.9_aarch64.dmg\n${r.sums[1]}  Focusbox_9.9.9_x64-setup.exe\n`);
    expect(r.sent).not.toContain("app.tar.gz");
  });

  it("replaces the list when it runs a second time", () => {
    const r = publish({ body: "What is new.\n\n**Checksums (SHA-256)**\n\n```\nold  list\n```\n" });
    expect(r.sent.match(/Checksums/g)).toHaveLength(1);
    expect(r.sent).not.toContain("old  list");
  });

  it("keeps a release hidden when a build isn't signed for its version", () => {
    for (const wrong of [{ mac: null }, { win: null }, { mac: "9.9.8" }, { win: "9.9.8" }, { macApp: null }, { macApp: "9.9.8" }]) {
      const r = publish(wrong);
      expect(r).toMatchObject({ ok: false, sent: "" });
      expect(r.error).toMatch(/signed for version/);
    }
  });

  it("keeps a release hidden when a download came down damaged", () => {
    expect(publish({ digest: "sha256:0" })).toMatchObject({ ok: false, sent: "" });
  });
});

describe("the text on the download page", () => {
  const yml = readFileSync(".github/workflows/build-apps.yml", "utf8");
  const text = /^ {2}RELEASE_BODY: \|\n((?: {4}.*\n|\n)+)/m.exec(yml)![1].replace(/^ {4}/gm, "").trim();

  it("says what it is, then how to open it on a Mac and on Windows, and why there is a warning", () => {
    const order = [
      "focus timer", "Is this part of the task?", "$7 a month or $60 a year", "drag Focusbox to Applications", "Click Done", "Privacy & Security", "Open Anyway", "password",
      "Windows 11", "More info, then Run anyway", "Smart App Control", "isn't registered with Apple or Microsoft", "updates itself", "https://app.focusbox.net",
    ].map((part) => text.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Apple took this way out in macOS Sequoia.
    expect(text).not.toMatch(/right.click/i);
  });

  it("the checksums go under it", () => {
    const r = publish({ body: text });
    expect(r.ok).toBe(true);
    expect(r.sent).toContain(`${text}\n\n**Checksums (SHA-256)**`);
  });
});
