import { writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';

// Small deterministic rasterizer for the three-bar mark in public/icon.svg.
// Keeping this dependency-free also makes Docker and offline builds predictable.
const background = [23, 79, 70];
const bars = [
  [14, 15, 9, 34, 3],
  [28, 15, 9, 23, 3],
  [42, 15, 9, 15, 3],
];
function rounded(x, y, [left, top, width, height, radius]) {
  if (x < left || y < top || x >= left + width || y >= top + height) return false;
  const dx = x - Math.max(left + radius, Math.min(x, left + width - radius));
  const dy = y - Math.max(top + radius, Math.min(y, top + height - radius));
  return dx * dx + dy * dy <= radius * radius;
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type);
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([name, data])), data.length + 8);
  return result;
}
function icon(size, opaque) {
  const pixels = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const total = [0, 0, 0];
      let coverage = 0;
      for (const sy of [0.25, 0.75])
        for (const sx of [0.25, 0.75]) {
          const px = ((x + sx) * 64) / size;
          const py = ((y + sy) * 64) / size;
          if (!opaque && !rounded(px, py, [0, 0, 64, 64, 16])) continue;
          const color = bars.some((bar) => rounded(px, py, bar)) ? [255, 255, 255] : background;
          for (let channel = 0; channel < 3; channel++) total[channel] += color[channel];
          coverage++;
        }
      const offset = y * (size * 4 + 1) + 1 + x * 4;
      for (let channel = 0; channel < 3; channel++)
        pixels[offset + channel] = coverage ? Math.round(total[channel] / coverage) : 0;
      pixels[offset + 3] = Math.round((coverage * 255) / 4);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
for (const [file, size, opaque] of [
  ['pwa-192.png', 192, false],
  ['pwa-512.png', 512, false],
  ['pwa-maskable-512.png', 512, true],
  ['apple-touch-icon.png', 180, true],
]) {
  await writeFile(new URL(`../public/${file}`, import.meta.url), icon(size, opaque));
}
console.info('PWA and Apple touch icons generated.');
