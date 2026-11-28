import { mkdirSync, writeFileSync } from "node:fs"
import { deflateSync } from "node:zlib"

function pngChunk(type, bytes) {
  const payload = Buffer.concat([Buffer.from(type, "ascii"), bytes])
  let crc = 0xffffffff
  for (const byte of payload) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
    }
  }
  const length = Buffer.alloc(4)
  const checksum = Buffer.alloc(4)
  length.writeUInt32BE(bytes.length)
  checksum.writeUInt32BE((~crc) >>> 0)
  return Buffer.concat([length, payload, checksum])
}

function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  const dx = Math.max(left + radius - x, 0, x - right + radius)
  const dy = Math.max(top + radius - y, 0, y - bottom + radius)
  return dx * dx + dy * dy <= radius * radius
}

function draw(x, y) {
  if (!insideRoundedRect(x, y, 1, 1, 31, 31, 7.5)) return null
  const paper = insideRoundedRect(x, y, 8, 6, 24, 26, 2.5)
  if (!paper) return [4, 120, 87]
  const spine = x < 11
  const lines = (y >= 12 && y <= 14 && x >= 14 && x <= 21) ||
    (y >= 17 && y <= 19 && x >= 14 && x <= 19)
  return spine || lines ? [167, 243, 208] : [250, 250, 249]
}

function iconPng(size) {
  const samples = 4
  const stride = size * 4 + 1
  const rows = Buffer.alloc(stride * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const rgb = [0, 0, 0]
      let coverage = 0
      for (let dy = 0; dy < samples; dy++) {
        for (let dx = 0; dx < samples; dx++) {
          const color = draw((x + (dx + .5) / samples) * 32 / size, (y + (dy + .5) / samples) * 32 / size)
          if (!color) continue
          coverage++
          color.forEach((channel, index) => { rgb[index] += channel })
        }
      }
      if (!coverage) continue
      const pixel = y * stride + 1 + x * 4
      rgb.forEach((value, index) => { rows[pixel + index] = Math.round(value / coverage) })
      rows[pixel + 3] = Math.round(coverage * 255 / samples ** 2)
    }
  }

  const header = Buffer.alloc(13)
  header.writeUInt32BE(size)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0))
  ])
}

const directory = new URL("../icons/", import.meta.url)
mkdirSync(directory, { recursive: true })
for (const size of [16, 32, 48, 128]) {
  writeFileSync(new URL(size + ".png", directory), iconPng(size))
}
