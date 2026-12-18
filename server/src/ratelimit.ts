import type { NextFunction, Request, Response } from 'express'
import { loginFromToken } from './sso.js'

// Protects the Claude bill and the server from one person (or one runaway script) sending too
// many questions. Three limits per caller, all in memory (they reset when the server restarts):
//   - a short burst limit        (default 10 questions per minute)
//   - a daily limit              (default 200 questions per 24 hours)
//   - questions being answered at the same time (default 2)
// Each can be changed in .env. Set a value to 0 to switch that limit off.

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v >= 0 ? v : fallback
}

const PER_MINUTE = num('CHAT_LIMIT_PER_MINUTE', 10)
const PER_DAY = num('CHAT_LIMIT_PER_DAY', 200)
const CONCURRENT = num('CHAT_LIMIT_CONCURRENT', 2)

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

type Bucket = { hits: number[]; inFlight: number }
const buckets = new Map<string, Bucket>()

// Who is asking? A signed intranet token is trustworthy, so it gets its own allowance. Anyone
// else is counted by IP address. A proxy header is deliberately not used here: it can be faked,
// and changing it on every request would dodge the limit.
function callerKey(req: Request): string {
  const login = loginFromToken(req.header('x-chat-token'))
  return login ? `user:${login}` : `ip:${req.ip ?? 'unknown'}`
}

function tooMany(res: Response, retryAfterMs: number, message: string) {
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))))
  res.status(429).json({ error: message })
}

export function chatRateLimit(req: Request, res: Response, next: NextFunction) {
  if (!PER_MINUTE && !PER_DAY && !CONCURRENT) return next()

  const key = callerKey(req)
  const now = Date.now()
  const bucket = buckets.get(key) ?? { hits: [], inFlight: 0 }
  buckets.set(key, bucket)
  bucket.hits = bucket.hits.filter((t) => now - t < DAY) // oldest first

  if (CONCURRENT && bucket.inFlight >= CONCURRENT) {
    return tooMany(res, 3000, 'Please wait for the current answer to finish before asking again.')
  }
  if (PER_MINUTE) {
    const recent = bucket.hits.filter((t) => now - t < MINUTE)
    if (recent.length >= PER_MINUTE) {
      return tooMany(res, MINUTE - (now - recent[0]), "You're asking questions very quickly. Please wait a moment and try again.")
    }
  }
  if (PER_DAY && bucket.hits.length >= PER_DAY) {
    return tooMany(res, DAY - (now - bucket.hits[0]), "You've reached today's question limit. Please try again tomorrow, or contact the RHP team.")
  }

  bucket.hits.push(now)
  bucket.inFlight++
  // 'close' fires when the answer ends or the user disconnects, so the slot is always freed.
  res.once('close', () => {
    bucket.inFlight = Math.max(0, bucket.inFlight - 1)
  })
  next()
}

// Forget callers who have been quiet for a day, so the map can't grow forever.
setInterval(() => {
  const cutoff = Date.now() - DAY
  for (const [key, b] of buckets) {
    if (b.inFlight === 0 && (b.hits.length === 0 || b.hits[b.hits.length - 1] < cutoff)) buckets.delete(key)
  }
}, 60 * MINUTE).unref()

export const rateLimitSettings = { PER_MINUTE, PER_DAY, CONCURRENT }
