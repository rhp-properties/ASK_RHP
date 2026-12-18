import { useEffect, useRef, useState } from 'react'
import './App.css'
import {
  ChatLimitError,
  rateChat,
  sendFeedback,
  streamChat,
  type ApiMessage,
  type Rating,
  type Reason,
} from './chatApi'

type Message = {
  id: number
  text: string
  sender: 'assistant' | 'user'
  time: string
  historyId?: string // set once the answer is complete, so it can be rated
  rating?: Rating
  feedback?: 'asking' | 'sent' // the "what went wrong?" step after a 👎
}

const reasons: { value: Reason; label: string }[] = [
  { value: 'wrong', label: 'Incorrect' },
  { value: 'not-answered', label: "Didn't answer my question" },
  { value: 'outdated', label: 'Out of date' },
  { value: 'unclear', label: 'Confusing' },
  { value: 'other', label: 'Something else' },
]

// Shown under an answer the user marked 👎: pick a reason, add a note if they want, send.
function FeedbackForm({ onSend, onSkip }: { onSend: (reason: Reason, comment: string) => void; onSkip: () => void }) {
  const [reason, setReason] = useState<Reason | ''>('')
  const [comment, setComment] = useState('')
  return (
    <form
      className="feedback-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (reason) onSend(reason, comment)
      }}
    >
      <span>Sorry about that. What went wrong?</span>
      <div className="feedback-reasons">
        {reasons.map((r) => (
          <button
            key={r.value}
            type="button"
            className={reason === r.value ? 'is-selected' : ''}
            aria-pressed={reason === r.value}
            onClick={() => setReason(r.value)}
          >
            {r.label}
          </button>
        ))}
      </div>
      <textarea
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        placeholder="Anything else we should know? (optional)"
        maxLength={500}
        rows={2}
      />
      <div className="feedback-actions">
        <button type="submit" disabled={!reason}>Send</button>
        <button type="button" className="feedback-skip" onClick={onSkip}>Skip</button>
      </div>
    </form>
  )
}

const welcomeMessage: Message = {
  id: 0,
  sender: 'assistant',
  text: "Hi there! I'm Sandy, your RHP assistant. How can I help you today?",
  time: 'Just now',
}

const suggestions = ['I have a question', 'I need help with my home', 'Contact the team']

// Turns https:// links in a message into clickable links (React escapes everything else).
function linkify(text: string) {
  return text.split(/(https:\/\/[^\s)]+|\/api\/uploads\/[0-9a-f-]{36})/g).map((part, i) =>
    i % 2 === 1 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a>
    ) : (
      part
    ),
  )
}

function RobotIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      viewBox="0 0 32 32"
    >
      <path d="M16 5V2.75" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
      <circle cx="16" cy="2.5" r="1.5" fill="currentColor" />
      <rect
        x="5"
        y="8"
        width="22"
        height="18"
        rx="7"
        fill="currentColor"
        opacity=".16"
      />
      <rect
        x="5"
        y="8"
        width="22"
        height="18"
        rx="7"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path d="M3 15v5M29 15v5M10 29h12" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
      <circle cx="12" cy="16" r="1.5" fill="currentColor" />
      <circle cx="20" cy="16" r="1.5" fill="currentColor" />
      <path d="M12 21h8" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
    </svg>
  )
}

function RHPLogo() {
  return (
    <svg aria-hidden="true" className="brand-logo" viewBox="0 0 133 80">
      <rect width="133" height="80" fill="#19458b" />
      <circle cx="66.5" cy="40" r="37.5" fill="#fff" />
      <text
        x="66.5"
        y="55"
        fill="#19458b"
        fontFamily="Arial, Helvetica, sans-serif"
        fontSize="43"
        fontWeight="300"
        letterSpacing="-3"
        textAnchor="middle"
      >
        rhp
      </text>
    </svg>
  )
}

function App() {
  const [isOpen, setIsOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [messages, setMessages] = useState<Message[]>([welcomeMessage])
  const [nextId, setNextId] = useState(1)
  const [isSending, setIsSending] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const messageListRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (isOpen) inputRef.current?.focus()
  }, [isOpen])

  useEffect(() => {
    messageListRef.current?.scrollTo({
      top: messageListRef.current.scrollHeight,
      behavior: 'smooth',
    })
  }, [messages])

  async function sendMessage(text: string) {
    const message = text.trim()
    if (!message || isSending) return

    const now = new Intl.DateTimeFormat('en', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date())
    const replyId = nextId + 1

    // The welcome message is UI-only; the API conversation starts at the first user turn.
    const history: ApiMessage[] = [
      ...messages.filter((m) => m.id !== welcomeMessage.id && m.text),
      { id: nextId, text: message, sender: 'user' as const, time: now },
    ].map((m) => ({ role: m.sender, content: m.text }))

    setMessages((current) => [
      ...current,
      { id: nextId, text: message, sender: 'user', time: now },
      { id: replyId, text: '', sender: 'assistant', time: now },
    ])
    setNextId((current) => current + 2)
    setDraft('')
    setIsSending(true)

    const updateReply = (update: (text: string) => string) =>
      setMessages((current) =>
        current.map((m) => (m.id === replyId ? { ...m, text: update(m.text) } : m)),
      )

    try {
      const historyId = await streamChat(history, (chunk) => updateReply((text) => text + chunk))
      if (historyId) {
        setMessages((current) => current.map((m) => (m.id === replyId ? { ...m, historyId } : m)))
      }
    } catch (err) {
      const fallback =
        err instanceof ChatLimitError
          ? err.message
          : "Sorry, I'm having trouble right now. Please try again in a moment."
      updateReply((text) => text || fallback)
    } finally {
      setIsSending(false)
    }
  }

  // Thumbs up/down under an answer. Shows the choice straight away, and puts the old one back
  // if the server couldn't save it.
  async function rate(message: Message, rating: Rating) {
    if (!message.historyId || message.rating === rating) return
    const previous = { rating: message.rating, feedback: message.feedback }
    const change = (patch: Partial<Message>) =>
      setMessages((current) => current.map((m) => (m.id === message.id ? { ...m, ...patch } : m)))
    // A 👎 opens the "what went wrong?" step; a 👍 closes it.
    change({ rating, feedback: rating === 'down' ? 'asking' : undefined })
    try {
      await rateChat(message.historyId, rating)
    } catch {
      change(previous)
    }
  }

  async function submitFeedback(message: Message, reason: Reason, comment: string) {
    if (!message.historyId) return
    setMessages((current) => current.map((m) => (m.id === message.id ? { ...m, feedback: 'sent' } : m)))
    try {
      await sendFeedback(message.historyId, reason, comment)
    } catch {
      // The 👎 itself is already saved; losing the note isn't worth interrupting the user.
    }
  }

  function skipFeedback(message: Message) {
    setMessages((current) => current.map((m) => (m.id === message.id ? { ...m, feedback: undefined } : m)))
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    sendMessage(draft)
  }

  return (
    <main className="page">
      <header className="page-header">
        <a className="brand" href="/" aria-label="ASK RHP">
          <RHPLogo />
          <span className="brand-name">ASK <span>RHP</span></span>
        </a>
        <span className="header-note">Here to help, whenever you need us</span>
      </header>

      <section className="welcome">
        <span className="eyebrow">A little help goes a long way</span>
        <h1>How can we help<br />make your day easier?</h1>
        <p>Questions about your home or community? Our Ask RHP is here to help you find the next step.</p>
        <button className="welcome-cta" type="button" onClick={() => setIsOpen(true)}>
          <RobotIcon />
          Chat with us
          <span aria-hidden="true">→</span>
        </button>
      </section>

      <div className="decor decor-one" aria-hidden="true" />
      <div className="decor decor-two" aria-hidden="true" />
      <footer className="page-footer">RHP Properties <span>·</span> Resident support</footer>

      {isOpen && (
        <section className="chat-panel" aria-label="Chat with Sandy from RHP Properties" aria-modal="false">
          <header className="chat-header">
            <div className="assistant-avatar"><RobotIcon /></div>
            <div className="assistant-details">
              <h2>Sandy</h2>
              <span><i className="online-dot" /> RHP Properties · Ask RHP</span>
            </div>
            <button
              className="icon-button close-button"
              type="button"
              aria-label="Close chat"
              onClick={() => setIsOpen(false)}
            >
              <svg aria-hidden="true" viewBox="0 0 20 20" fill="none">
                <path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </header>

          <div className="chat-context">
            <span className="context-line" />
            <span>Today</span>
            <span className="context-line" />
          </div>

          <div className="message-list" ref={messageListRef} aria-live="polite">
            {messages.map((message) => (
              <article className={`message-row ${message.sender}`} key={message.id}>
                {message.sender === 'assistant' && (
                  <div className="message-avatar"><RobotIcon /></div>
                )}
                <div className="message-content">
                  <p className="message-bubble">{message.text ? linkify(message.text) : '…'}</p>
                  <time>{message.time}</time>
                  {message.historyId && message.text && (
                    <div className="rating" role="group" aria-label="Rate this answer">
                      <span>
                        {message.feedback === 'sent'
                          ? 'Thank you, that helps us improve'
                          : message.rating
                            ? 'Thanks for the feedback'
                            : 'Was this helpful?'}
                      </span>
                      <button
                        type="button"
                        className={message.rating === 'up' ? 'is-selected' : ''}
                        aria-label="Helpful"
                        aria-pressed={message.rating === 'up'}
                        onClick={() => void rate(message, 'up')}
                      >
                        👍
                      </button>
                      <button
                        type="button"
                        className={message.rating === 'down' ? 'is-selected' : ''}
                        aria-label="Not helpful"
                        aria-pressed={message.rating === 'down'}
                        onClick={() => void rate(message, 'down')}
                      >
                        👎
                      </button>
                    </div>
                  )}
                  {message.feedback === 'asking' && (
                    <FeedbackForm
                      onSend={(reason, comment) => void submitFeedback(message, reason, comment)}
                      onSkip={() => skipFeedback(message)}
                    />
                  )}
                </div>
              </article>
            ))}
            {messages.length === 1 && (
              <div className="suggestions" aria-label="Suggested messages">
                {suggestions.map((suggestion) => (
                  <button key={suggestion} type="button" onClick={() => sendMessage(suggestion)}>
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>

          <form className="composer" onSubmit={handleSubmit}>
            <label className="visually-hidden" htmlFor="chat-message">Type your message</label>
            <input
              id="chat-message"
              ref={inputRef}
              type="text"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Type your message..."
              autoComplete="off"
            />
            <button type="submit" aria-label="Send message" disabled={!draft.trim() || isSending}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
                <path d="m21 3-7.2 18-3.4-7.4L3 10.2 21 3Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
                <path d="m10.4 13.6 4.2-4.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </form>
          <div className="chat-footnote">A friendly assistant, ready to lend a hand</div>
        </section>
      )}

      <button
        className={`robot-launcher ${isOpen ? 'is-open' : ''}`}
        type="button"
        aria-label={isOpen ? 'Close chat' : 'Open chat with Sandy from RHP Properties'}
        aria-expanded={isOpen}
        onClick={() => setIsOpen((open) => !open)}
      >
        {isOpen ? (
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="none">
            <path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        ) : (
          <RobotIcon />
        )}
        {!isOpen && <span className="launcher-ping" aria-hidden="true" />}
      </button>
    </main>
  )
}

export default App
