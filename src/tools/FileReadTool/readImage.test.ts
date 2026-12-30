import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { deflateSync } from 'zlib'
import { ImageResizeError, readImageDimensions } from '../../utils/imageResizer.js'
import { makeImage, makePng, pngFile, reachesCap } from '../../utils/testImages.js'
import { readImageWithTokenBudget } from './FileReadTool.js'

const dir = mkdtempSync(join(tmpdir(), 'fnh-img-'))
async function read(name: string, data: Buffer) {
  const path = join(dir, name)
  writeFileSync(path, data)
  const { file } = (await readImageWithTokenBudget(path, 25_000)) as {
    file: { base64: string; type: string; dimensions?: { originalWidth?: number } }
  }
  const buffer = Buffer.from(file.base64, 'base64')
  return { ...file, buffer, size: readImageDimensions(buffer)! }
}

/** Random pixels: nothing compresses, so any budget is blown. */
function noisePng(width: number, height: number, alpha: boolean): Buffer {
  const channels = alpha ? 4 : 3
  const raw = Buffer.alloc((width * channels + 1) * height)
  crypto.getRandomValues(raw.subarray(0, 65_536))
  for (let i = 65_536; i < raw.length; i++) raw[i] = (raw[i - 65_536]! * 31 + i) & 255
  for (let y = 0; y < height; y++) raw[y * (width * channels + 1)] = 0
  return pngFile(width, height, alpha ? 6 : 2, deflateSync(raw))
}

describe('leer una imagen', () => {
  test('una captura gigante llega dentro del límite y dice su tamaño original', async () => {
    const out = await read('gigante.jpg', await makeImage('jpeg', 3360, 1302))
    expect(reachesCap(out.size)).toBe(true)
    expect(out.dimensions?.originalWidth).toBe(3360)
  })

  test('una imagen pesada pierde peso pero no resolución', async () => {
    const heavy = noisePng(700, 500, false)
    const out = await read('pesada.png', heavy)
    expect(out.size).toEqual({ width: 700, height: 500 })
    expect(out.type).toBe('image/jpeg')
    expect(out.buffer.length).toBeLessThan(heavy.length / 2)
  })

  test('con transparencia no pasa a JPEG, que enseñaría el fondo ya borrado', async () => {
    const sprite = noisePng(700, 500, true)
    const out = await read('sprite.png', sprite)
    expect(out.type).toBe('image/png')
    expect(out.buffer.equals(sprite)).toBe(true)
  })

  test('una imagen ligera pasa tal cual', async () => {
    const small = makePng(64, 64)
    expect((await read('icono.png', small)).buffer.equals(small)).toBe(true)
  })

  test('un BMP con nombre de PNG se convierte: la API no admite ese formato', async () => {
    const bmp = Buffer.alloc(54 + 4 * 4 * 3)
    bmp.write('BM', 'latin1')
    bmp.writeUInt32LE(bmp.length, 2)
    bmp.writeUInt32LE(54, 10)
    bmp.writeUInt32LE(40, 14)
    bmp.writeInt32LE(4, 18)
    bmp.writeInt32LE(4, 22)
    bmp.writeUInt16LE(1, 26)
    bmp.writeUInt16LE(24, 28)
    const out = await read('disfrazado.png', bmp)
    expect(out.type).toBe('image/png')
    expect(out.size).toEqual({ width: 4, height: 4 })
  })

  test('una página de error guardada como imagen da un error claro', async () => {
    const html = Buffer.from('<!doctype html><title>403 Forbidden</title><p>Access denied</p>')
    await expect(read('bajada.png', html)).rejects.toBeInstanceOf(ImageResizeError)
  })
})
