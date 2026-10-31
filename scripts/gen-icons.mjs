// Draws the app icon (two stacked index cards on the accent color) as PNG without dependencies.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
// palette of the app: deep ink background, paper card with faint rules and a muted red margin line
const BG = hex("#23395d"), BACK = hex("#5a6f92"), CARD = hex("#ffffff"), RULE = hex("#e3e8ef"), LINE = hex("#d9877f");

function inRound(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
/** scale < 1 shrinks the drawing toward the centre: maskable icons keep everything in the safe zone */
function draw(size, scale = 1) {
  const px = Buffer.alloc(size * size * 4);
  const s = size / 512;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const X = (x / s - 256) / scale + 256, Y = (y / s - 256) / scale + 256;
    let c = BG;
    if (inRound(X, Y, 150, 118, 402, 330, 26)) c = BACK;
    if (inRound(X, Y, 110, 170, 362, 394, 26)) {
      c = CARD;
      if (Y > 222 && Y < 230) c = LINE;
      else if (Y > 250 && (Y - 250) % 34 < 4) c = RULE;
    }
    const i = (y * size + x) * 4;
    px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
  }
  return px;
}
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, scale = 1) {
  const raw = draw(size, scale);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) { rows[y * (size * 4 + 1)] = 0; raw.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const out = process.argv[2] ?? "apps/web/public";
for (const n of [192, 512]) {
  writeFileSync(`${out}/icon-${n}.png`, png(n));
  writeFileSync(`${out}/icon-maskable-${n}.png`, png(n, 0.78));
}
writeFileSync(`${out}/icon-96.png`, png(96));
console.log("icons written to", out);
