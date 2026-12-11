// Guards the app icon margin. The macOS icon grid puts the artwork at
// 824x824 inside a transparent 1024x1024 canvas; full-bleed artwork makes the
// Dock icon look oversized next to other apps. This has regressed before, so
// the generated icon.png and the 1024 image inside icon.icns are checked here.
// Regenerate icons only from src-tauri/icons/source/AppIcon-1024-padded.png.
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const ICONS = new URL("../src-tauri/icons/", import.meta.url);
const ART_RATIO = 824 / 1024;

interface Rgba { w: number; h: number; px: Uint8Array }

function decodePng(buf: Buffer): Rgba {
  if (buf.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("not a PNG");
  let w = 0, h = 0, depth = 0, ctype = 0;
  const idat: Buffer[] = [];
  for (let off = 8; off < buf.length; ) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9];
      if (data[12] !== 0) throw new Error("interlaced PNG not supported");
    }
    if (type === "IDAT") idat.push(data);
    off += 12 + len;
  }
  if (depth !== 8 || (ctype !== 2 && ctype !== 6)) throw new Error(`unsupported PNG (depth ${depth}, type ${ctype})`);
  const bpp = ctype === 6 ? 4 : 3;
  const stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const rows = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? rows[y * stride + x - bpp] : 0;
      const b = y > 0 ? rows[(y - 1) * stride + x] : 0;
      const c = y > 0 && x >= bpp ? rows[(y - 1) * stride + x - bpp] : 0;
      let p = 0;
      if (filter === 1) p = a;
      else if (filter === 2) p = b;
      else if (filter === 3) p = (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      rows[y * stride + x] = (raw[src + x] + p) & 255;
    }
  }
  const px = new Uint8Array(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i++) for (let k = 0; k < bpp; k++) px[i * 4 + k] = rows[i * bpp + k];
  return { w, h, px };
}

/** The PNG images inside an .icns file, keyed by their OSType (ic10 = 1024). */
function icnsPngs(buf: Buffer): Map<string, Buffer> {
  if (buf.toString("ascii", 0, 4) !== "icns") throw new Error("not an icns file");
  const out = new Map<string, Buffer>();
  for (let off = 8; off + 8 <= buf.length; ) {
    const type = buf.toString("ascii", off, off + 4);
    const len = buf.readUInt32BE(off + 4);
    if (len < 8) throw new Error(`bad icns entry ${type}`);
    const data = buf.subarray(off + 8, off + len);
    if (data.subarray(0, 4).toString("hex") === "89504e47") out.set(type, data);
    off += len;
  }
  return out;
}

/** Bounding box of pixels that are not (nearly) transparent. */
function alphaBox({ w, h, px }: Rgba) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (px[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return { x0, y0, x1, y1 };
}

/** Problems with an icon's margin; empty when the artwork sits on the grid. */
function marginProblems(img: Rgba): string[] {
  const { w, h } = img;
  const { x0, y0, x1, y1 } = alphaBox(img);
  const problems: string[] = [];
  if (x1 < 0) return ["image is fully transparent"];
  if (x0 === 0 || y0 === 0 || x1 === w - 1 || y1 === h - 1) problems.push("artwork touches the edge");
  const want = ART_RATIO * w;
  const tol = Math.max(2, 0.01 * w);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  if (Math.abs(bw - want) > tol || Math.abs(bh - want) > tol) {
    problems.push(`artwork is ${bw}x${bh}, expected about ${Math.round(want)} (824/1024 of ${w})`);
  }
  const left = x0, right = w - 1 - x1, top = y0, bottom = h - 1 - y1;
  if (Math.abs(left - right) > tol || Math.abs(top - bottom) > tol) {
    problems.push(`artwork is off-centre (margins l${left} r${right} t${top} b${bottom})`);
  }
  return problems;
}

const read = (name: string) => readFileSync(new URL(name, ICONS));

describe("app icon margin (Apple icon grid: 824 artwork on 1024)", () => {
  it("the padded source is 1024 with the artwork at 824, centred", () => {
    const img = decodePng(read("source/AppIcon-1024-padded.png"));
    expect([img.w, img.h]).toEqual([1024, 1024]);
    expect(marginProblems(img)).toEqual([]);
  });

  it("icon.png keeps the margin", () => {
    expect(marginProblems(decodePng(read("icon.png")))).toEqual([]);
  });

  it("the 1024 image inside icon.icns keeps the margin", () => {
    const ic10 = icnsPngs(read("icon.icns")).get("ic10");
    expect(ic10, "icon.icns has no 1024 (ic10) image").toBeDefined();
    const img = decodePng(ic10!);
    expect([img.w, img.h]).toEqual([1024, 1024]);
    expect(marginProblems(img)).toEqual([]);
  });

  it("no image inside icon.icns touches the edge", () => {
    const pngs = icnsPngs(read("icon.icns"));
    expect(pngs.size).toBeGreaterThan(0);
    for (const [type, data] of pngs) {
      const img = decodePng(data);
      const { x0, y0, x1, y1 } = alphaBox(img);
      const { w, h } = img;
      expect(x0 > 0 && y0 > 0 && x1 < w - 1 && y1 < h - 1, `${type} touches the edge`).toBe(true);
    }
  });

  it("flags full-bleed artwork (the regression this guards)", () => {
    const w = 64;
    const full: Rgba = { w, h: w, px: new Uint8Array(w * w * 4).fill(255) };
    expect(marginProblems(full)).toContain("artwork touches the edge");
    const small: Rgba = { w, h: w, px: new Uint8Array(w * w * 4) };
    for (let y = 20; y < 44; y++) for (let x = 20; x < 44; x++) small.px[(y * w + x) * 4 + 3] = 255;
    expect(marginProblems(small).join()).toMatch(/expected about/);
  });
});
