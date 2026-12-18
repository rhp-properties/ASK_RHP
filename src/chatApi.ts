export type ApiMessage = { role: 'user' | 'assistant'; content: string }

// The server said "slow down"; its message is meant to be shown to the user as it is.
export class ChatLimitError extends Error {}

type StreamEvent = { text?: string; done?: boolean; error?: string; id?: string }

export type Rating = 'up' | 'down'

export type Reason = 'wrong' | 'not-answered' | 'outdated' | 'unclear' | 'other'

// After a 👎: why the answer was bad, plus an optional note.
export async function sendFeedback(id: string, reason: Reason, comment: string): Promise<void> {
  const response = await fetch('/api/chat/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, reason, comment }),
  })
  if (!response.ok) throw new Error(`Feedback failed (${response.status})`)
}

// Sends the user's thumbs up/down for an answer, using the id the server gave with that answer.
export async function rateChat(id: string, rating: Rating): Promise<void> {
  const response = await fetch('/api/chat/rating', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, rating }),
  })
  if (!response.ok) throw new Error(`Rating failed (${response.status})`)
}

// The intranet opens the chat as /?t=<signed token>. Keep the token for this tab (so a reload
// still works) and take it out of the address bar so it isn't copied around or bookmarked.
const TOKEN_KEY = 'rhp-chat-token'

function readChatToken(): string {
  try {
    const url = new URL(window.location.href)
    const fromUrl = url.searchParams.get('t')
    if (fromUrl) {
      sessionStorage.setItem(TOKEN_KEY, fromUrl)
      url.searchParams.delete('t')
      window.history.replaceState(null, '', url.pathname + url.search + url.hash)
    }
    return sessionStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

const chatToken = readChatToken()

// POSTs the conversation to the AI service and calls onText for each streamed chunk.
export async function streamChat(
  messages: ApiMessage[],
  onText: (chunk: string) => void,
  signal?: AbortSignal,
): Promise<string | undefined> {
  let chatId: string | undefined // the id of this answer, for rating it afterwards
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(chatToken ? { 'x-chat-token': chatToken } : {}) },
    body: JSON.stringify({ messages }),
    signal,
  })
  if (response.status === 429) {
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    throw new ChatLimitError(body.error ?? 'Too many questions right now. Please try again shortly.')
  }
  if (!response.ok || !response.body) throw new Error(`Chat request failed (${response.status})`)

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    const events = buffer.split('\n\n')
    buffer = events.pop() ?? ''
    for (const raw of events) {
      const line = raw.split('\n').find((l) => l.startsWith('data: '))
      if (!line) continue
      const event = JSON.parse(line.slice(6)) as StreamEvent
      if (event.error) throw new Error(event.error)
      if (event.text) onText(event.text)
      if (event.id) chatId = event.id
    }
  }
  return chatId
}
