// Makes the app icons (a white shield on blue). Run: node scripts/make-icons.mjs
// No packages needed: it writes PNG files by hand using Node's built-in zlib.
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'

const BLUE = [0x25, 0x57, 0xd6]
const WHITE = [0xff, 0xff, 0xff]

// u and v run from 0 to 1 across the picture. The shield stays in the middle
// so phones can crop the icon into a circle without cutting it.
function isShield(u, v) {
  if (v < 0.25 || v > 0.75) return false
  const half = v < 0.5 ? 0.2 : (0.2 * (0.75 - v)) / 0.25
  return Math.abs(u - 0.5) < half
}

function isKeyhole(u, v) {
  const round = (u - 0.5) ** 2 + (v - 0.45) ** 2 < 0.04 ** 2
  const stem = Math.abs(u - 0.5) < 0.015 && v >= 0.45 && v < 0.6
  return round || stem
}

function crc32(buf) {
  let c = ~0
  for (const byte of buf) {
    c ^= byte
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}

function makePng(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size) // each row starts with filter byte 0
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size
      const v = (y + 0.5) / size
      const white = isShield(u, v) && !isKeyhole(u, v)
      const [r, g, b] = white ? WHITE : BLUE
      const i = y * (size * 3 + 1) + 1 + x * 3
      raw[i] = r
      raw[i + 1] = g
      raw[i + 2] = b
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // 8 bits per color
  header[9] = 2 // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

for (const size of [192, 512]) {
  writeFileSync(new URL(`../src/web/public/icon-${size}.png`, import.meta.url), makePng(size))
}
console.log('Wrote icon-192.png and icon-512.png')
