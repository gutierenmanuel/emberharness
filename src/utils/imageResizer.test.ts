import { describe, expect, test } from 'bun:test'
import {
  compressImageBuffer,
  detectImageFormatFromBuffer,
  ImageResizeError,
  maybeResizeAndDownsampleImageBuffer,
  readImageDimensions,
} from './imageResizer.js'
import { makeGif, makeImage, makePng, reachesCap } from './testImages.js'

const samples: [string, (w: number, h: number) => Promise<Buffer>][] = [
  ['png', async (w, h) => makePng(w, h)],
  ['jpeg', (w, h) => makeImage('jpeg', w, h)],
  ['webp', (w, h) => makeImage('webp', w, h)],
  ['gif', async (w, h) => makeGif(w, h)],
]

describe('readImageDimensions', () => {
  for (const [format, make] of samples) {
    test(`lee el tamaño de un ${format} sin decodificarlo`, async () => {
      expect(readImageDimensions(await make(2400, 60))).toEqual({ width: 2400, height: 60 })
    })
  }

  test('salta los segmentos que van antes del tamaño en un JPEG', async () => {
    const jpeg = await makeImage('jpeg', 640, 480)
    const exif = Buffer.alloc(40_000, 0x20)
    exif.set([0xff, 0xe1])
    exif.writeUInt16BE(exif.length - 2, 2)
    const conExif = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)])
    expect(readImageDimensions(conExif)).toEqual({ width: 640, height: 480 })
  })

  test('lo que no es una imagen, o está cortado, no tiene tamaño', async () => {
    expect(readImageDimensions(Buffer.from('<html><body>404 Not Found</body></html>'))).toBeNull()
    expect(readImageDimensions((await makeImage('jpeg', 640, 480)).subarray(0, 40))).toBeNull()
    expect(readImageDimensions(Buffer.alloc(3))).toBeNull()
  })
})

describe('maybeResizeAndDownsampleImageBuffer', () => {
  for (const [format, make] of samples) {
    test(`un ${format} de más de 2000px sale dentro del límite y con su tipo real`, async () => {
      const big = await make(3360, 130)
      const out = await maybeResizeAndDownsampleImageBuffer(big, big.length, format)
      expect(reachesCap(readImageDimensions(out.buffer))).toBe(true)
      expect(`image/${out.mediaType}`).toBe(detectImageFormatFromBuffer(out.buffer))
      expect(out.dimensions).toEqual({ originalWidth: 3360, originalHeight: 130, displayWidth: 2000, displayHeight: 77 })
    })
  }

  test('una imagen dentro del límite pasa sin tocar', async () => {
    const small = await makeImage('jpeg', 1200, 300)
    const out = await maybeResizeAndDownsampleImageBuffer(small, small.length, 'jpeg')
    expect(out.buffer).toBe(small)
  })

  test('si no se puede reducir, una imagen pasada de tamaño da error en vez de entrar entera', async () => {
    for (const [format, make] of samples) {
      const whole = await make(3360, 130)
      // Cabecera buena y datos cortados: se sabe el tamaño pero no se puede decodificar.
      const broken = whole.subarray(0, Math.min(whole.length - 1, 700))
      expect(readImageDimensions(broken)).toEqual({ width: 3360, height: 130 })
      const got = await maybeResizeAndDownsampleImageBuffer(broken, broken.length, format)
        .then(r => readImageDimensions(r.buffer), e => e)
      // El códec puede recuperar parte de un fichero cortado; entera no pasa nunca.
      if (!(got instanceof ImageResizeError)) expect(reachesCap(got)).toBe(true)
    }
  })

  test('un fichero que no es una imagen no entra en la conversación', async () => {
    const html = Buffer.from('<html><body>404 Not Found: esto no es un PNG</body></html>')
    await expect(maybeResizeAndDownsampleImageBuffer(html, html.length, 'png')).rejects.toBeInstanceOf(ImageResizeError)
  })
})

describe('compressImageBuffer', () => {
  test('pocos bytes no quieren decir pocos píxeles: también respeta los 2000px', async () => {
    const flat = makeGif(3000, 40)
    expect(flat.length).toBeLessThan(150_000)
    const out = await compressImageBuffer(flat, 150_000, 'image/gif')
    const size = readImageDimensions(Buffer.from(out.base64, 'base64'))!
    expect(size.width).toBeLessThanOrEqual(2000)
  })
})
