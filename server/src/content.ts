import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DIM, embed } from './embed.js'
import { queryTerms, words, type ManualDoc } from './manuals.js'

// Text extracted from the manuals' files (built by `npm run ingest`) plus PDFs uploaded through
// the admin page (see uploads.ts). Search is hybrid: BM25 keyword ranking plus vector (meaning)
// similarity, merged with reciprocal rank fusion.

export const CACHE_FILE = resolve(process.env.CONTENT_CACHE ?? 'cache/manual-content.json')
export const VECTORS_FILE = CACHE_FILE.replace(/\.json$/, '.vec')

const VECTOR_MIN_SIMILARITY = 0.42
const VECTOR_CANDIDATES = 50
const RRF_K = 60

// A hit is only passed on when it is trustworthy, so off-topic or unanswerable questions return
// nothing instead of the least-bad passage. Calibrated on eval/questions.json (npm run eval):
//  - a strong meaning match on its own, or
//  - several of the question's keywords AND a moderate meaning match, or
//  - nearly all of the question's keywords (when the meaning model misses, e.g. a job title).
const STRONG_SIM = 0.6
const MIN_SIM = 0.45
const MIN_COVERAGE = 0.25
const STRONG_COVERAGE = 0.9

export const isRelevant = (h: { sim: number; coverage: number }) =>
  h.sim >= STRONG_SIM ||
  (h.coverage >= MIN_COVERAGE && (h.sim >= MIN_SIM || h.coverage >= STRONG_COVERAGE))

export type Chunk = { doc: number; page: number; text: string }
export type CachedDoc = ManualDoc & { pages: number; uploadId?: string; uploadedAt?: string }
export type ContentCache = { builtAt: string; docs: CachedDoc[]; chunks: Chunk[] }

// sim = cosine similarity of the best-matching passage to the question (0 when below the vector
// threshold); coverage = share of the question's keywords found in the passage. Together they say
// how trustworthy a hit is (see isRelevant).
export type ContentHit = ManualDoc & {
  page: number
  text: string
  score: number
  sim: number
  coverage: number
}

const CHUNK_CHARS = 900
const OVERLAP_CHARS = 150

// Splits one page of text into overlapping passages, preferring to break at whitespace.
export function chunkText(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length < 40) return []
  const out: string[] = []
  for (let start = 0; start < clean.length; ) {
    let end = Math.min(start + CHUNK_CHARS, clean.length)
    if (end < clean.length) {
      const space = clean.lastIndexOf(' ', end)
      if (space > start + CHUNK_CHARS / 2) end = space
    }
    out.push(clean.slice(start, end))
    if (end >= clean.length) break
    start = end - OVERLAP_CHARS
  }
  return out
}

export function saveCache(cache: ContentCache, file = CACHE_FILE) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(cache))
}

// Vectors are stored as raw float32 (one DIM-long row per chunk, in chunk order). A file whose
// size doesn't match its chunk count is ignored, so stale vectors can never be misaligned.
export function saveVectors(file: string, vectors: Float32Array) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength))
}

function loadVectors(file: string, chunkCount: number): Float32Array | null {
  if (!existsSync(file) || chunkCount === 0) return null
  const buf = readFileSync(file)
  if (buf.byteLength !== chunkCount * DIM * 4) return null
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
}

const emptyCache = (): ContentCache => ({ builtAt: '', docs: [], chunks: [] })

type Indexed = { tf: Map<string, number>; len: number }
let base = emptyCache()
let uploads = emptyCache()
let baseVec: Float32Array | null = null
let upVec: Float32Array | null = null
let vectors = new Float32Array(0)
let merged = emptyCache()
let index: Indexed[] = []
let df = new Map<string, number>()
let avgLen = 1

function rebuild() {
  const offset = base.docs.length
  merged = {
    builtAt: base.builtAt,
    docs: [...base.docs, ...uploads.docs],
    chunks: [...base.chunks, ...uploads.chunks.map((c) => ({ ...c, doc: c.doc + offset }))],
  }
  df = new Map()
  let total = 0
  index = merged.chunks.map((c) => {
    const tf = new Map<string, number>()
    const ws = words(c.text)
    for (const w of ws) tf.set(w, (tf.get(w) ?? 0) + 1)
    for (const w of tf.keys()) df.set(w, (df.get(w) ?? 0) + 1)
    total += ws.length
    return { tf, len: ws.length }
  })
  avgLen = total / Math.max(index.length, 1)

  // Rows without vectors stay all-zero, so they never match on meaning (keyword search still works).
  vectors = new Float32Array(merged.chunks.length * DIM)
  if (baseVec) vectors.set(baseVec, 0)
  if (upVec) vectors.set(upVec, base.chunks.length * DIM)
}

const readCache = (file: string): ContentCache =>
  existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ContentCache) : emptyCache()

export function loadContent(uploadsFile: string): number {
  base = readCache(CACHE_FILE)
  uploads = readCache(uploadsFile)
  baseVec = loadVectors(VECTORS_FILE, base.chunks.length)
  upVec = loadVectors(uploadsFile.replace(/\.json$/, '.vec'), uploads.chunks.length)
  rebuild()
  return merged.chunks.length
}

export const getUploads = () => uploads
export const getUploadVectors = () => upVec

// Replaces the uploaded-documents set (the caller persists it) and refreshes the search index.
export function setUploads(next: ContentCache, nextVectors: Float32Array | null) {
  uploads = next
  upVec = nextVectors
  rebuild()
}

export const contentStatus = () => ({
  docs: merged.docs.length,
  chunks: merged.chunks.length,
  uploads: uploads.docs.length,
  vectors: (baseVec ? base.chunks.length : 0) + (upVec ? uploads.chunks.length : 0),
  builtAt: base.builtAt || null,
})

// Cosine similarity of the query against every chunk (vectors are normalised, so a dot product).
async function vectorRanking(query: string): Promise<{ order: number[]; sims: Map<number, number> }> {
  const none = { order: [], sims: new Map<number, number>() }
  if (!vectors.length) return none
  let q: Float32Array
  try {
    q = await embed([query])
  } catch (err) {
    console.error('Embedding failed, using keyword search only:', err instanceof Error ? err.message : err)
    return none
  }
  const sims: { i: number; sim: number }[] = []
  for (let i = 0; i < merged.chunks.length; i++) {
    let dot = 0
    const off = i * DIM
    for (let d = 0; d < DIM; d++) dot += q[d] * vectors[off + d]
    if (dot >= VECTOR_MIN_SIMILARITY) sims.push({ i, sim: dot })
  }
  const top = sims.sort((a, b) => b.sim - a.sim).slice(0, VECTOR_CANDIDATES)
  return { order: top.map((x) => x.i), sims: new Map(top.map((x) => [x.i, x.sim])) }
}

export async function searchContent(query: string, limit = 5): Promise<ContentHit[]> {
  const terms = queryTerms(query)
  if (!index.length) return []

  const n = index.length
  const k1 = 1.4
  const b = 0.75
  const keyword: { i: number; score: number }[] = []
  const coverage = new Map<number, number>()
  if (terms.length) {
    index.forEach((d, i) => {
      let score = 0
      let matched = 0
      for (const t of terms) {
        const f = d.tf.get(t)
        if (!f) continue
        matched++
        const idf = Math.log(1 + (n - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5))
        score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / avgLen))
      }
      // A multi-word question must match at least two of its words, so one stray word
      // (e.g. "weather") can't pull in an unrelated passage.
      if (score > 0 && matched >= Math.min(2, terms.length)) {
        keyword.push({ i, score })
        coverage.set(i, matched / terms.length)
      }
    })
    keyword.sort((a, b) => b.score - a.score)
  }

  // Reciprocal rank fusion of the keyword ranking and the meaning (vector) ranking.
  const fused = new Map<number, number>()
  keyword.slice(0, 100).forEach(({ i }, rank) => fused.set(i, 1 / (RRF_K + rank)))
  const vector = await vectorRanking(query)
  vector.order.forEach((i, rank) => fused.set(i, (fused.get(i) ?? 0) + 1 / (RRF_K + rank)))

  // At most 2 passages per document, and identical passages (e.g. the same PDF in the library
  // and as an upload) are shown once.
  const perDoc = new Map<number, number>()
  const seenText = new Set<string>()
  const hits: ContentHit[] = []
  for (const [i, score] of [...fused].sort((a, b) => b[1] - a[1])) {
    const chunk = merged.chunks[i]
    const sim = vector.sims.get(i) ?? 0
    const cov = coverage.get(i) ?? 0
    if (!isRelevant({ sim, coverage: cov })) continue
    const fingerprint = chunk.text.slice(0, 200)
    if (seenText.has(fingerprint)) continue
    const used = perDoc.get(chunk.doc) ?? 0
    if (used >= 2) continue
    seenText.add(fingerprint)
    perDoc.set(chunk.doc, used + 1)
    const { url, manual, chapter, topic } = merged.docs[chunk.doc]
    hits.push({
      url,
      manual,
      chapter,
      topic,
      page: chunk.page,
      text: chunk.text,
      score,
      sim,
      coverage: cov,
    })
    if (hits.length >= limit) break
  }
  return hits
}
