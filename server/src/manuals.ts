import { select } from './db.js'

// Stage 1: search over manual/chapter/topic/file names and descriptions (from SQL).
// Stage 2 (later) will add the text inside the files as extra searchable entries.

const FILES_BASE = 'https://files.rhp-properties.com/corporate/mf'

export type ManualHit = {
  manual: string
  chapter: string
  topic: string
  file: string | null
  description: string | null
  url: string | null
  score: number
}

type Entry = Omit<ManualHit, 'score'> & { haystack: string; titleWords: Set<string> }

type Row = {
  manual_id: number
  manual: string
  manual_desc: string | null
  chapter_id: number
  chapter: string
  chapter_desc: string | null
  topic_id: number
  topic: string
  topic_file: string | null
  file_title: string | null
  file_name: string | null
  file_desc: string | null
}

// One row per topic (or per support file of a topic). Inactive manuals are skipped.
const QUERY = `
SELECT m.id AS manual_id, m.display_name AS manual, m.description AS manual_desc,
       c.id AS chapter_id, c.display_name AS chapter, c.description AS chapter_desc,
       t.id AS topic_id, t.display_name AS topic, t.file_name AS topic_file,
       f.display_name AS file_title, f.file_name AS file_name, f.description AS file_desc
FROM dms_manuals m
JOIN dms_chapters c ON c.manual_id = m.id
JOIN dms_topics t ON t.chapter_id = c.id
LEFT JOIN dms_files f ON f.topic_id = t.id
WHERE ISNULL(m.is_inactive, 0) = 0`

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'and', 'or', 'in', 'on', 'is', 'how', 'do', 'i', 'what', 'my', 'we', 'can', 'tell', 'me', 'about', 'give', 'show', 'please', 'does', 'should', 'with', 'are', 'it'])

// Crude stemmer so "rejected", "rejects" and "reject" (or "invoice"/"invoices") match each other.
// It is applied to both the documents and the query, so it only needs to be consistent.
function stem(w: string): string {
  if (w.length <= 3 || /^\d+$/.test(w)) return w
  let s = w
  if (s.endsWith('ies') && s.length > 4) s = s.slice(0, -3) + 'y'
  else if (s.endsWith('ing') && s.length > 5) s = s.slice(0, -3)
  else if (s.endsWith('ed') && s.length > 4) s = s.slice(0, -2)
  else if (s.endsWith('es') && s.length > 4) s = s.slice(0, -2)
  else if (s.endsWith('s') && !s.endsWith('ss') && s.length > 3) s = s.slice(0, -1)
  return s.endsWith('e') && s.length > 4 ? s.slice(0, -1) : s
}

export const words = (s: string) =>
  (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w)).map(stem)

// Common abbreviations staff use; the expansion is added alongside the original word.
const ABBREVIATIONS: Record<string, string> = {
  po: 'purchase order',
  pos: 'purchase orders',
  ap: 'accounts payable',
  ar: 'accounts receivable',
  cc: 'credit card',
  hr: 'human resources',
  nsf: 'insufficient funds',
}

// Query terms: stemmed words plus any abbreviation expansions.
export function queryTerms(query: string): string[] {
  const raw = query.toLowerCase().match(/[a-z0-9]+/g) ?? []
  const extra = raw.flatMap((w) => (ABBREVIATIONS[w] ? words(ABBREVIATIONS[w]) : []))
  return [...new Set([...words(query), ...extra])]
}

let entries: Entry[] = []
let loadedAt: Date | null = null

export async function loadManuals(): Promise<number> {
  const rows = await select<Row>(QUERY)
  entries = rows.map((r) => {
    const isSupport = Boolean(r.file_name)
    const file = isSupport ? r.file_name : r.topic_file
    const url = file
      ? `${FILES_BASE}/${r.manual_id}/${r.chapter_id}/${r.topic_id}/${isSupport ? 'support_files/' : ''}${file}`
      : null
    const title = [r.topic, r.file_title].filter(Boolean).join(' ')
    const description = r.file_desc ?? r.chapter_desc ?? r.manual_desc
    return {
      manual: r.manual,
      chapter: r.chapter,
      topic: isSupport && r.file_title ? `${r.topic} – ${r.file_title}` : r.topic,
      file: file ?? null,
      description: description ?? null,
      url,
      haystack: words([r.manual, r.chapter, title, description ?? ''].join(' ')).join(' '),
      titleWords: new Set(words(`${title} ${r.chapter}`)),
    }
  })
  loadedAt = new Date()
  return entries.length
}

export const manualsStatus = () => ({ entries: entries.length, loadedAt })

export type ManualDoc = { url: string; manual: string; chapter: string; topic: string }

// Every distinct downloadable file (one per URL), for the content ingest.
export function listDocuments(): ManualDoc[] {
  const byUrl = new Map<string, ManualDoc>()
  for (const e of entries) {
    if (e.url && !byUrl.has(e.url)) {
      byUrl.set(e.url, { url: e.url, manual: e.manual, chapter: e.chapter, topic: e.topic })
    }
  }
  return [...byUrl.values()]
}

export function searchManuals(query: string, limit = 5): ManualHit[] {
  const terms = queryTerms(query)
  if (!terms.length) return []

  return entries
    .map((e) => {
      let score = 0
      let matched = 0
      for (const t of terms) {
        if (e.titleWords.has(t)) {
          score += 3
          matched++
        } else if (e.haystack.includes(t)) {
          score += 1
          matched++
        }
      }
      // Multi-word questions must match at least two words (one stray word isn't enough).
      return { e, score: matched >= Math.min(2, terms.length) ? score : 0 }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ e, score }) => ({
      manual: e.manual,
      chapter: e.chapter,
      topic: e.topic,
      file: e.file,
      description: e.description,
      url: e.url,
      score,
    }))
}
