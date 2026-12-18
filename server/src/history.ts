import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'

// Chat history for the admin page: one JSON object per line, appended after each answer.
// Kept under cache/ (git-ignored) next to the uploads.

const FILE = resolve(process.env.HISTORY_FILE ?? 'cache/history.jsonl')
const MAX_FIELD = 4000

export type HistoryEntry = {
  id: string
  at: string
  user: string // identity from the intranet proxy, or '' when the request is anonymous
  ip: string
  question: string
  answer: string
  failed: boolean
  rating?: Rating // the user's thumbs up/down on the answer, if they gave one
  reason?: Reason // why a 👎 answer was bad (picked from a short list)
  comment?: string // optional free text with the 👎
}

export type Rating = 'up' | 'down'
export const REASONS = ['wrong', 'not-answered', 'outdated', 'unclear', 'other'] as const
export type Reason = (typeof REASONS)[number]
const MAX_COMMENT = 500

const clip = (s: string) => s.slice(0, MAX_FIELD)

// `id` lets the caller hand the id to the browser first, so the user can rate this answer later.
export function recordHistory(entry: Omit<HistoryEntry, 'id' | 'at' | 'rating'> & { id?: string }) {
  try {
    mkdirSync(dirname(FILE), { recursive: true })
    const full: HistoryEntry = {
      at: new Date().toISOString(),
      ...entry,
      id: entry.id ?? randomUUID(),
      question: clip(entry.question),
      answer: clip(entry.answer),
    }
    appendFileSync(FILE, JSON.stringify(full) + '\n')
  } catch (err) {
    // Logging must never break the chat.
    console.error('Could not write history:', err instanceof Error ? err.message : err)
  }
}

function readAll(): HistoryEntry[] {
  if (!existsSync(FILE)) return []
  const all: HistoryEntry[] = []
  for (const line of readFileSync(FILE, 'utf8').split('\n')) {
    if (!line) continue
    try {
      all.push(JSON.parse(line) as HistoryEntry)
    } catch {
      // Skip a corrupt line rather than failing the whole page.
    }
  }
  return all
}

// Removes one entry. The file is rewritten to a temp file and swapped in, so a crash part-way
// can't leave a half-written history. Node runs this synchronously, so it can't interleave
// with recordHistory's append.
export function deleteHistoryMany(ids: Set<string>): number {
  if (!ids.size || !existsSync(FILE)) return 0
  let removed = 0
  const kept = readFileSync(FILE, 'utf8')
    .split('\n')
    .filter((line) => {
      if (!line) return false
      try {
        if (ids.has((JSON.parse(line) as HistoryEntry).id)) {
          removed++
          return false
        }
      } catch {
        // Keep a line we can't parse rather than silently destroying it.
      }
      return true
    })
  if (removed) {
    const tmp = `${FILE}.tmp`
    writeFileSync(tmp, kept.map((l) => l + '\n').join(''))
    renameSync(tmp, FILE)
  }
  return removed
}

export const deleteHistory = (id: string) => deleteHistoryMany(new Set([id])) > 0

// Rewrites one entry in place. `change` returns the new entry, or null to refuse the change.
function updateEntry(id: string, change: (e: HistoryEntry) => HistoryEntry | null): boolean {
  if (!existsSync(FILE)) return false
  let updated = false
  const lines = readFileSync(FILE, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        const entry = JSON.parse(line) as HistoryEntry
        if (entry.id !== id) return line
        const next = change(entry)
        if (!next) return line
        updated = true
        return JSON.stringify(next)
      } catch {
        return line
      }
    })
  if (updated) {
    const tmp = `${FILE}.tmp`
    writeFileSync(tmp, lines.map((l) => l + '\n').join(''))
    renameSync(tmp, FILE)
  }
  return updated
}

// Saves a thumbs up/down on one entry (a second click replaces the first). Switching to 👍
// drops any "what went wrong" feedback from an earlier 👎.
export function rateHistory(id: string, rating: Rating): boolean {
  return updateEntry(id, (e) => {
    const next = { ...e, rating }
    if (rating === 'up') {
      delete next.reason
      delete next.comment
    }
    return next
  })
}

// Adds the "what went wrong" answer to a 👎 entry. Refused unless the entry is rated 👎.
export function feedbackHistory(id: string, reason: Reason, comment: string): boolean {
  return updateEntry(id, (e) =>
    e.rating === 'down' ? { ...e, reason, comment: comment.trim().slice(0, MAX_COMMENT) || undefined } : null,
  )
}

export const historyLogins = () => [...new Set(readAll().map((e) => e.user).filter(Boolean))]

// `extraText` adds searchable text per entry (for example the person's name from ms_users).
export function readHistory(opts: {
  search?: string
  limit: number
  offset: number
  rating?: Rating
  extraText?: (e: HistoryEntry) => string
}) {
  const all = readAll().filter((e) => !opts.rating || e.rating === opts.rating)
  const needle = opts.search?.toLowerCase()
  const matches = needle
    ? all.filter((e) =>
        `${e.user} ${opts.extraText?.(e) ?? ''} ${e.ip} ${e.question} ${e.answer}`.toLowerCase().includes(needle),
      )
    : all
  matches.reverse() // newest first
  return { total: matches.length, entries: matches.slice(opts.offset, opts.offset + opts.limit) }
}
