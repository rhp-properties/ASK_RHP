import { pdfPages } from './pdf.js'
import { CACHE_FILE, VECTORS_FILE, chunkText, saveCache, type Chunk, type ContentCache } from './content.js'
import { buildVectors, loadPreviousVectors } from './embed-all.js'
import { listDocuments, loadManuals } from './manuals.js'

// Downloads every PDF in the Manuals & Forms library and extracts its text.
// Read-only: one SELECT for the file list, then plain HTTPS GETs. Run with: npm run ingest

const CONCURRENCY = 4
const TIMEOUT_MS = 60_000
const MAX_BYTES = 40 * 1024 * 1024

// Keep the vectors from the last run so unchanged passages aren't embedded again.
const previousVectors = loadPreviousVectors(CACHE_FILE, VECTORS_FILE)

const count = await loadManuals()
const all = listDocuments()
const pdfs = all.filter((d) => /\.pdf$/i.test(d.url))
const skipped = new Map<string, number>()
for (const d of all) {
  if (!/\.pdf$/i.test(d.url)) {
    const ext = d.url.split('.').pop()?.toLowerCase() ?? '?'
    skipped.set(ext, (skipped.get(ext) ?? 0) + 1)
  }
}
console.log(`${count} entries, ${all.length} files, ${pdfs.length} PDFs to read.`)
console.log('Not PDF (skipped for now):', Object.fromEntries(skipped))

const docs: ContentCache['docs'] = []
const chunks: Chunk[] = []
const failed: { url: string; reason: string }[] = []
let done = 0

async function readPdf(url: string): Promise<string[]> {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.length > MAX_BYTES) throw new Error('file too large')
  return pdfPages(buf)
}

async function worker(queue: typeof pdfs) {
  for (let doc = queue.shift(); doc; doc = queue.shift()) {
    try {
      const pages = await readPdf(doc.url)
      const before = chunks.length
      const id = docs.length
      pages.forEach((text, p) => {
        for (const piece of chunkText(text)) chunks.push({ doc: id, page: p + 1, text: piece })
      })
      if (chunks.length === before) throw new Error('no text (scanned image?)')
      docs.push({ ...doc, pages: pages.length })
    } catch (err) {
      failed.push({ url: doc.url, reason: err instanceof Error ? err.message : String(err) })
    }
    if (++done % 25 === 0 || done === pdfs.length) console.log(`  ${done}/${pdfs.length}`)
  }
}

const queue = [...pdfs]
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker(queue)))

saveCache({ builtAt: new Date().toISOString(), docs, chunks })
console.log(`\nDone: ${docs.length} PDFs read, ${chunks.length} passages -> ${CACHE_FILE}`)
console.log('Building meaning-search vectors (first run downloads a small model)...')
await buildVectors(CACHE_FILE, VECTORS_FILE, previousVectors)
if (failed.length) {
  console.log(`${failed.length} failed:`)
  for (const f of failed.slice(0, 15)) console.log(`  ${f.reason} | ${f.url}`)
}
process.exit(0)
