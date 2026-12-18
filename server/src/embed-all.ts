import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { CACHE_FILE, VECTORS_FILE, saveVectors, type ContentCache } from './content.js'
import { DIM, embed } from './embed.js'
import { UPLOADS_FILE } from './uploads.js'

// Builds the meaning-search vectors for extracted passages (no PDF downloads, no SQL).
// Run with: npm run embed   (also runs automatically at the end of npm run ingest)
//
// It only embeds passages it hasn't seen before: vectors from the previous build are reused by
// the hash of the passage text, and identical passages are embedded once.

const hash = (text: string) => createHash('sha1').update(text).digest('hex')

export type PreviousVectors = Map<string, Float32Array>

// Reads the vectors currently on disk (if they match their passages) so they can be reused.
// Call this BEFORE the passages file is overwritten.
export function loadPreviousVectors(cacheFile: string, vectorsFile: string): PreviousVectors {
  const previous: PreviousVectors = new Map()
  if (!existsSync(cacheFile) || !existsSync(vectorsFile)) return previous
  const { chunks } = JSON.parse(readFileSync(cacheFile, 'utf8')) as ContentCache
  const buf = readFileSync(vectorsFile)
  if (buf.byteLength !== chunks.length * DIM * 4) return previous // misaligned: don't trust it
  const all = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  chunks.forEach((c, i) => previous.set(hash(c.text), all.subarray(i * DIM, (i + 1) * DIM)))
  return previous
}

export async function buildVectors(
  cacheFile: string,
  vectorsFile: string,
  previous: PreviousVectors = loadPreviousVectors(cacheFile, vectorsFile),
): Promise<number> {
  if (!existsSync(cacheFile)) return 0
  const { chunks } = JSON.parse(readFileSync(cacheFile, 'utf8')) as ContentCache
  if (!chunks.length) return 0

  const started = Date.now()
  const hashes = chunks.map((c) => hash(c.text))
  const fresh = new Map<string, string>() // hash -> text still to embed (identical passages once)
  chunks.forEach((c, i) => {
    if (!previous.has(hashes[i])) fresh.set(hashes[i], c.text)
  })
  console.log(`  ${chunks.length} passages: ${chunks.length - fresh.size} reused, ${fresh.size} to embed`)

  const keys = [...fresh.keys()]
  const STEP = 256
  for (let i = 0; i < keys.length; i += STEP) {
    const part = keys.slice(i, i + STEP)
    const vectors = await embed(part.map((k) => fresh.get(k)!))
    part.forEach((k, j) => previous.set(k, vectors.subarray(j * DIM, (j + 1) * DIM)))
    console.log(`  embedded ${Math.min(i + STEP, keys.length)}/${keys.length}`)
  }

  const all = new Float32Array(chunks.length * DIM)
  hashes.forEach((h, i) => all.set(previous.get(h)!, i * DIM))
  saveVectors(vectorsFile, all)
  console.log(`  done in ${Math.round((Date.now() - started) / 1000)}s -> ${vectorsFile}`)
  return fresh.size
}

// Only run the whole job when this file is the entry point (`npm run embed`).
if (process.argv[1]?.replaceAll('\\', '/').endsWith('/embed-all.ts')) {
  console.log('Library passages:')
  await buildVectors(CACHE_FILE, VECTORS_FILE)
  console.log('Uploaded passages:')
  await buildVectors(UPLOADS_FILE, UPLOADS_FILE.replace(/\.json$/, '.vec'))
  process.exit(0)
}
