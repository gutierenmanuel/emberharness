// Fuente de audio de prueba para el dictado por voz: en lugar del micrófono,
// reproduce un fichero (WAV PCM16 mono 16 kHz o PCM crudo) a ritmo real y, al
// acabar, sigue enviando silencio hasta que se detiene la grabación, como haría
// un micrófono abierto. Se activa con `FNHARNESS_VOICE_PCM_FILE=<ruta>`; sirve
// para probar el dictado de extremo a extremo sin micro (CI, sesiones aisladas).

import { readFileSync } from 'fs'

const CHUNK_BYTES = 3200 // 100 ms de PCM16 a 16 kHz
const CHUNK_MS = 100

/** Ruta del fichero de prueba si hay una configurada. */
export function getPcmFileSource(): string | undefined {
  const p = process.env.FNHARNESS_VOICE_PCM_FILE?.trim()
  return p ? p : undefined
}

/** PCM16 de un WAV (busca el chunk `data`) o el fichero entero si no es WAV. */
export function extractPcm(file: Buffer): Buffer {
  if (file.length < 12 || file.toString('ascii', 0, 4) !== 'RIFF' || file.toString('ascii', 8, 12) !== 'WAVE') {
    return file
  }
  let off = 12
  while (off + 8 <= file.length) {
    const id = file.toString('ascii', off, off + 4)
    const size = file.readUInt32LE(off + 4)
    if (id === 'data') return file.subarray(off + 8, Math.min(file.length, off + 8 + size))
    off += 8 + size + (size % 2)
  }
  return Buffer.alloc(0)
}

/** Empieza a emitir el fichero; devuelve la función que lo detiene. */
export function startPcmFileRecording(path: string, onData: (chunk: Buffer) => void): () => void {
  const pcm = extractPcm(readFileSync(path))
  let pos = 0
  const timer = setInterval(() => {
    if (pos < pcm.length) {
      onData(Buffer.from(pcm.subarray(pos, pos + CHUNK_BYTES)))
      pos += CHUNK_BYTES
    } else {
      onData(Buffer.alloc(CHUNK_BYTES))
    }
  }, CHUNK_MS)
  return () => clearInterval(timer)
}
