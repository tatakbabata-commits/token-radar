// Generate the three pipeline placeholders. The output directory is optional.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const width = 1365;
const height = 900;
const stride = width * 3 + 1;
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const palette = {
  background: [10, 15, 13],
  panel: [16, 23, 19],
  raised: [21, 29, 24],
  line: [36, 49, 41],
  green: [47, 230, 168],
  amber: [255, 180, 84],
  text: [147, 168, 155],
};

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  }
  return value;
});

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, body, checksum]);
}

function render(layout) {
  // Leave the first byte of each scanline at zero for PNG's None filter.
  const pixels = Buffer.alloc(height * stride);
  function rectangle(left, top, right, bottom, rgb) {
    const color = Buffer.from(rgb);
    for (let y = top; y < Math.min(bottom, height); y++) {
      const start = y * stride + 1;
      pixels.fill(color, start + left * 3, start + Math.min(right, width) * 3);
    }
  }

  rectangle(0, 0, width, height, palette.background);
  rectangle(0, 0, width, 64, palette.panel);
  rectangle(28, 24, 44, 40, palette.green);
  rectangle(58, 26, 320, 38, palette.text);
  rectangle(58, 44, 520, 52, palette.line);
  if (layout === 'detail') {
    rectangle(28, 120, width - 28, 400, palette.raised);
    rectangle(52, 144, 420, 160, palette.green);
    for (let index = 0; index < 6; index++) {
      const y = 190 + index * 32;
      rectangle(52, y, 640 + (index * 67) % 200, y + 12, palette.line);
      rectangle(700, y, 1240 - (index * 41) % 160, y + 12, palette.text);
    }
  }

  const counts = { board: 9, detail: 14, filtered: 5 };
  const firstRow = layout === 'detail' ? 420 : 150;
  for (let index = 0; index < counts[layout]; index++) {
    const y = firstRow + index * 52;
    rectangle(28, y, width - 28, y + 40, index % 2 ? palette.panel : palette.raised);
    rectangle(48, y + 14, 300, y + 24, palette.text);
    rectangle(1050, y + 13, 1090 + (index * 53) % 120, y + 25, index % 4 ? palette.green : palette.amber);
  }
  rectangle(28, height - 60, width - 28, height - 58, palette.line);

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const output = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../screenshots', import.meta.url));
mkdirSync(output, { recursive: true });
for (const [index, layout] of ['board', 'detail', 'filtered'].entries()) {
  const file = join(output, `${index + 1}-${layout}.png`);
  writeFileSync(file, render(layout));
  console.log(`wrote ${file}`);
}
