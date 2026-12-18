import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  chunkText,
  getUploadVectors,
  getUploads,
  saveCache,
  saveVectors,
  setUploads,
  type ContentCache,
} from './content.js'
import { DIM, embed } from './embed.js'
import { pdfPages } from './pdf.js'

// PDFs uploaded through the admin page: the original file is kept on disk and its text is
// added to the same search index as the manuals.

const DIR = resolve(process.env.UPLOAD_DIR ?? 'cache/uploads')
export const UPLOADS_FILE = resolve(DIR, 'index.json')
const VECTORS_FILE = resolve(DIR, 'index.vec')
export const UPLOAD_MANUAL = 'Uploaded documents'
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024

const pdfPath = (id: string) => resolve(DIR, `${id}.pdf`)
const isId = (s: string) => /^[0-9a-f-]{36}$/.test(s)

export type UploadInfo = {
  id: string
  title: string
  category: string
  pages: number
  passages: number
  uploadedAt: string
  url: string
}

export class UploadError extends Error {}

export function listUploads(): UploadInfo[] {
  const { docs, chunks } = getUploads()
  return docs
    .map((d, i) => ({
      id: d.uploadId ?? '',
      title: d.topic,
      category: d.chapter,
      pages: d.pages,
      passages: chunks.filter((c) => c.doc === i).length,
      uploadedAt: d.uploadedAt ?? '',
      url: d.url,
    }))
    .reverse()
}

export async function addUpload(data: Uint8Array, title: string, category: string) {
  if (data.length === 0 || String.fromCharCode(...data.slice(0, 5)) !== '%PDF-') {
    throw new UploadError('That file is not a PDF.')
  }
  let pages: string[]
  try {
    // pdf.js rejects Node Buffers, so hand it a plain Uint8Array copy.
    pages = await pdfPages(new Uint8Array(data))
  } catch (err) {
    console.error('PDF read failed:', err instanceof Error ? err.message : err)
    throw new UploadError('The PDF could not be read (it may be damaged or password protected).')
  }

  const current = getUploads()
  const docIndex = current.docs.length
  const chunks = pages.flatMap((text, p) =>
    chunkText(text).map((piece) => ({ doc: docIndex, page: p + 1, text: piece })),
  )
  if (!chunks.length) {
    throw new UploadError('No text found: this looks like a scanned image. OCR is not available yet.')
  }

  const id = randomUUID()
  mkdirSync(DIR, { recursive: true })
  writeFileSync(pdfPath(id), data)
  const next: ContentCache = {
    builtAt: new Date().toISOString(),
    docs: [
      ...current.docs,
      {
        url: `/api/uploads/${id}`,
        manual: UPLOAD_MANUAL,
        chapter: category || 'General',
        topic: title,
        pages: pages.length,
        uploadId: id,
        uploadedAt: new Date().toISOString(),
      },
    ],
    chunks: [...current.chunks, ...chunks],
  }
  // Meaning-based search vectors for the new passages. If embedding fails the upload still works
  // (keyword search only); zero rows simply never match on meaning.
  let fresh = new Float32Array(chunks.length * DIM)
  try {
    fresh = await embed(chunks.map((c) => c.text))
  } catch (err) {
    console.error('Could not embed upload:', err instanceof Error ? err.message : err)
  }
  const previous = getUploadVectors() ?? new Float32Array(current.chunks.length * DIM)
  const vectors = new Float32Array(previous.length + fresh.length)
  vectors.set(previous, 0)
  vectors.set(fresh, previous.length)

  saveCache(next, UPLOADS_FILE)
  saveVectors(VECTORS_FILE, vectors)
  setUploads(next, vectors)
  return listUploads()[0]
}

export function removeUpload(id: string): boolean {
  const current = getUploads()
  const at = current.docs.findIndex((d) => d.uploadId === id)
  if (!isId(id) || at < 0) return false

  // Drop the document and re-number the remaining passages' doc indexes.
  const next: ContentCache = {
    builtAt: new Date().toISOString(),
    docs: current.docs.filter((_, i) => i !== at),
    chunks: current.chunks
      .filter((c) => c.doc !== at)
      .map((c) => (c.doc > at ? { ...c, doc: c.doc - 1 } : c)),
  }
  // Drop this document's vector rows too, keeping them aligned with the remaining passages.
  const old = getUploadVectors()
  let vectors: Float32Array | null = null
  if (old) {
    const keep = current.chunks.flatMap((c, i) => (c.doc === at ? [] : [i]))
    vectors = new Float32Array(keep.length * DIM)
    keep.forEach((from, to) => vectors!.set(old.subarray(from * DIM, (from + 1) * DIM), to * DIM))
  }
  saveCache(next, UPLOADS_FILE)
  if (vectors) saveVectors(VECTORS_FILE, vectors)
  setUploads(next, vectors)
  if (existsSync(pdfPath(id))) unlinkSync(pdfPath(id))
  return true
}

export function readUploadFile(id: string): Buffer | null {
  return isId(id) && existsSync(pdfPath(id)) ? readFileSync(pdfPath(id)) : null
}
