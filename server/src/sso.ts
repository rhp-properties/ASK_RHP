import { createHmac, timingSafeEqual } from 'node:crypto'
import { normalizeLogin } from './users.js'

// Sign-in from the intranet. The intranet page (which already knows who is logged in) builds
// a token with the shared CHAT_SSO_SECRET and opens the chat with ?t=<token>.
//
//   token   = <payload>.<signature>            (both base64url, no padding)
//   payload = "<name_domain>|<expiry, unix seconds>"
//   signature = HMAC-SHA256(payload, CHAT_SSO_SECRET)
//
// Only someone holding the secret can make a token, so the login inside it can be trusted.

const SECRET = process.env.CHAT_SSO_SECRET ?? ''
const MAX_LIFETIME_S = 24 * 60 * 60 // refuse tokens that stay valid longer than a day

export const ssoEnabled = SECRET.length > 0

const b64url = (buf: Buffer) => buf.toString('base64url')

// Returns the login (name_domain) from a valid, unexpired token, otherwise ''.
export function loginFromToken(token: string | undefined): string {
  if (!SECRET || !token) return ''
  const [payload, signature, ...extra] = token.split('.')
  if (!payload || !signature || extra.length) return ''

  const expected = createHmac('sha256', SECRET).update(payload).digest()
  let given: Buffer
  try {
    given = Buffer.from(signature, 'base64url')
  } catch {
    return ''
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return ''

  const [login, expiry] = Buffer.from(payload, 'base64url').toString('utf8').split('|')
  const expires = Number(expiry)
  const now = Date.now() / 1000
  if (!Number.isFinite(expires) || expires <= now || expires - now > MAX_LIFETIME_S) return ''
  return normalizeLogin(login ?? '')
}

// For tests and for documentation: what the intranet side has to produce.
export function makeToken(login: string, lifetimeS = 8 * 3600, secret = SECRET): string {
  const payload = b64url(Buffer.from(`${login}|${Math.floor(Date.now() / 1000) + lifetimeS}`))
  return `${payload}.${b64url(createHmac('sha256', secret).update(payload).digest())}`
}
