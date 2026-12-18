import { getPool } from './db.js'

// Turns a login from the intranet proxy into a person, using dbo.ms_users.name_domain.

export type Person = { name: string; title: string; email: string }

// "RHP\jdoe", "jdoe@rhp.local" and "JDoe" all become "jdoe".
export function normalizeLogin(raw: string): string {
  const v = raw.trim().replace(/^.*\\/, '').replace(/@.*$/, '').toLowerCase()
  return /^[a-z0-9._-]{1,100}$/.test(v) ? v : ''
}

const TTL_MS = 10 * 60 * 1000
const cache = new Map<string, { at: number; person: Person | null }>()

type Row = {
  name_domain: string
  name_full: string | null
  title: string | null
  email: string | null
  is_inactive: number | null
  deleted_at: Date | null
}

// Looks up several logins in one query. Logins with no match (or if SQL is down) are simply
// missing from the result, so the caller falls back to showing the raw login.
export async function lookupPeople(logins: string[]): Promise<Map<string, Person>> {
  const found = new Map<string, Person>()
  const now = Date.now()
  const missing: string[] = []
  for (const login of new Set(logins)) {
    const hit = cache.get(login)
    if (hit && now - hit.at < TTL_MS) {
      if (hit.person) found.set(login, hit.person)
    } else {
      missing.push(login)
    }
  }
  if (!missing.length) return found

  try {
    const request = (await getPool()).request()
    missing.forEach((login, i) => request.input(`login${i}`, login))
    const { recordset } = await request.query<Row>(
      `select name_domain, name_full, title, email, is_inactive, deleted_at
         from dbo.ms_users
        where lower(name_domain) in (${missing.map((_, i) => `@login${i}`).join(',')})`,
    )
    // Several rows can share a login: prefer an active, not-deleted one.
    const rank = (r: Row) => (r.deleted_at ? 2 : 0) + (r.is_inactive ? 1 : 0)
    const best = new Map<string, Row>()
    for (const r of recordset) {
      const key = r.name_domain.toLowerCase()
      const current = best.get(key)
      if (!current || rank(r) < rank(current)) best.set(key, r)
    }
    for (const login of missing) {
      const r = best.get(login)
      const person = r
        ? { name: r.name_full?.trim() || login, title: r.title?.trim() ?? '', email: r.email?.trim() ?? '' }
        : null
      cache.set(login, { at: now, person })
      if (person) found.set(login, person)
    }
  } catch (err) {
    console.error('Could not look up users:', err instanceof Error ? err.message : err)
  }
  return found
}
