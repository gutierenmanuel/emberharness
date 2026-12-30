/** Synthetic images for tests: no binary fixtures and no external tools. */

import { deflateSync } from 'zlib'

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4)
  return out
}

/** PNG file around already deflated scanlines (colour type 2 RGB, 6 RGBA). */
export function pngFile(width: number, height: number, colorType: 2 | 6, idat: Buffer): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, colorType, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

/** RGB PNG with a gradient, so encoders have something to compress. */
export function makePng(width: number, height: number): Buffer {
  const stride = width * 3 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      raw.set([x & 255, y & 255, (x + y) & 255], y * stride + 1 + x * 3)
    }
  }
  return pngFile(width, height, 2, deflateSync(raw))
}

type Encoded = { toBuffer(): Promise<Buffer> }
type Encoder = { jpeg(): Encoded; webp(): Encoded }

/** The same picture encoded as JPEG or WebP by the runtime's codec. */
export async function makeImage(
  format: 'jpeg' | 'webp',
  width: number,
  height: number,
): Promise<Buffer> {
  const { Image } = Bun as unknown as { Image: new (b: Buffer) => Encoder }
  return new Image(makePng(width, height))[format]().toBuffer()
}

/** The longest side is the 2000px cap, give or take the codec's rounding. */
export function reachesCap(size: { width: number; height: number } | null): boolean {
  const longest = Math.max(size?.width ?? 0, size?.height ?? 0)
  return longest <= 2000 && longest >= 1960
}

/** One-colour GIF; a clear code every 126 pixels keeps every LZW code 8 bits. */
export function makeGif(width: number, height: number): Buffer {
  const header = Buffer.alloc(13)
  header.write('GIF89a', 'latin1')
  header.writeUInt16LE(width, 6)
  header.writeUInt16LE(height, 8)
  header[10] = 0x80 | 6 // 128-colour global table
  const palette = Buffer.alloc(128 * 3, 0x66)
  const descriptor = Buffer.alloc(10)
  descriptor[0] = 0x2c
  descriptor.writeUInt16LE(width, 5)
  descriptor.writeUInt16LE(height, 7)
  const codes: number[] = []
  for (let i = 0; i < width * height; i++) {
    if (i % 126 === 0) codes.push(128)
    codes.push(1)
  }
  codes.push(129)
  const blocks: Buffer[] = [Buffer.from([7])]
  for (let i = 0; i < codes.length; i += 255) {
    const part = codes.slice(i, i + 255)
    blocks.push(Buffer.from([part.length, ...part]))
  }
  return Buffer.concat([
    header,
    palette,
    descriptor,
    ...blocks,
    Buffer.from([0, 0x3b]),
  ])
}
