import { useCallback, useEffect, useRef, useState } from 'react'
import './Admin.css'

type Upload = {
  id: string
  title: string
  category: string
  pages: number
  passages: number
  uploadedAt: string
  url: string
}

type Result = { name: string; ok: boolean; message: string }

type HistoryEntry = {
  id: string
  at: string
  user: string
  userName: string
  userTitle: string
  userEmail: string
  ip: string
  question: string
  answer: string
  failed: boolean
  rating?: 'up' | 'down'
  reason?: string
  comment?: string
}

const REASON_LABELS: Record<string, string> = {
  wrong: 'Incorrect',
  'not-answered': "Didn't answer the question",
  outdated: 'Out of date',
  unclear: 'Confusing',
  other: 'Something else',
}

const PAGE_SIZE = 50

const TOKEN_KEY = 'rhp-admin-token'

function readToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

function Admin() {
  const [token, setToken] = useState(readToken)
  const [signedIn, setSignedIn] = useState(false)
  const [uploads, setUploads] = useState<Upload[]>([])
  const [category, setCategory] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [folder, setFolder] = useState(false)
  const [results, setResults] = useState<Result[]>([])
  const [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const [tab, setTab] = useState<'documents' | 'history'>('documents')
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [historyTotal, setHistoryTotal] = useState(0)
  const [historyPage, setHistoryPage] = useState(0)
  const [search, setSearch] = useState('')
  const [ratingFilter, setRatingFilter] = useState<'' | 'up' | 'down'>('')
  const [openId, setOpenId] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const api = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const response = await fetch(path, {
        ...init,
        headers: { ...init.headers, 'x-admin-token': token },
      })
      const body = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`)
      return body
    },
    [token],
  )

  const refresh = useCallback(async () => {
    const body = (await api('/api/admin/uploads')) as { uploads: Upload[] }
    setUploads(body.uploads)
  }, [api])

  const loadHistory = useCallback(async () => {
    const query = new URLSearchParams({
      q: search,
      rating: ratingFilter,
      limit: String(PAGE_SIZE),
      offset: String(historyPage * PAGE_SIZE),
    })
    const body = (await api(`/api/admin/history?${query}`)) as { total: number; entries: HistoryEntry[] }
    setHistory(body.entries)
    setHistoryTotal(body.total)
    setSelected(new Set()) // a new page or search starts with nothing ticked
  }, [api, search, ratingFilter, historyPage])

  useEffect(() => {
    if (!signedIn || tab !== 'history') return
    // Wait a moment after typing so each keystroke doesn't hit the server.
    const timer = setTimeout(() => {
      loadHistory().catch((err) => setError(err instanceof Error ? err.message : 'Could not load history.'))
    }, 250)
    return () => clearTimeout(timer)
  }, [signedIn, tab, loadHistory])

  async function removeChat(entry: HistoryEntry) {
    const who = entry.userName || entry.user || 'anonymous'
    if (!window.confirm(`Delete this chat from ${who}?\n\n"${entry.question.slice(0, 120)}"\n\nThis can't be undone.`)) return
    try {
      await api(`/api/admin/history/${entry.id}`, { method: 'DELETE' })
      setError('')
      // Deleting the last row on a page would leave an empty page behind.
      if (history.length === 1 && historyPage > 0) setHistoryPage(historyPage - 1)
      else await loadHistory()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete it.')
    }
  }

  function toggleSelected(id: string) {
    setSelected((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  const allOnPageSelected = history.length > 0 && history.every((h) => selected.has(h.id))

  async function bulkDelete(body: { ids: string[] } | { all: true; q: string; rating: string }, message: string) {
    if (!window.confirm(`${message}\n\nThis can't be undone.`)) return
    try {
      await api('/api/admin/history/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      setError('')
      // The page may now be past the end; go back to the first one.
      if (historyPage === 0) await loadHistory()
      else setHistoryPage(0)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete them.')
    }
  }

  function deleteSelected() {
    const n = selected.size
    void bulkDelete({ ids: [...selected] }, `Delete ${n} selected chat${n === 1 ? '' : 's'}?`)
  }

  function deleteAllMatching() {
    const filtered = search || ratingFilter
    const what = filtered
      ? `all ${historyTotal} chats matching the current filter`
      : `the ENTIRE history (${historyTotal} chats)`
    void bulkDelete({ all: true, q: search, rating: ratingFilter }, `Delete ${what}?`)
  }

  async function signIn(event: React.FormEvent) {
    event.preventDefault()
    setError('')
    try {
      await refresh()
      setSignedIn(true)
      try {
        sessionStorage.setItem(TOKEN_KEY, token)
      } catch {
        // Remembering the token is a convenience only.
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in.')
    }
  }

  async function upload(event: React.FormEvent) {
    event.preventDefault()
    if (!files.length || busy) return
    setBusy(true)
    setResults([])
    const done: Result[] = []
    for (const file of files) {
      try {
        const query = new URLSearchParams({ filename: file.name, category })
        await api(`/api/admin/uploads?${query}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/pdf' },
          body: file,
        })
        done.push({ name: file.name, ok: true, message: 'Added. The chatbot can read it now.' })
      } catch (err) {
        done.push({ name: file.name, ok: false, message: err instanceof Error ? err.message : 'Failed.' })
      }
      setResults([...done])
    }
    setFiles([])
    if (fileInput.current) fileInput.current.value = ''
    setBusy(false)
    await refresh().catch(() => undefined)
  }

  async function remove(item: Upload) {
    if (!window.confirm(`Remove "${item.title}"? The chatbot will stop using it.`)) return
    try {
      await api(`/api/admin/uploads/${item.id}`, { method: 'DELETE' })
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove it.')
    }
  }

  if (!signedIn) {
    return (
      <main className="admin">
        <form className="admin-card admin-login" onSubmit={signIn}>
          <h1>Chatbot admin</h1>
          <p>Enter the admin token to manage the documents Sandy can read.</p>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Admin token"
            autoComplete="off"
            autoFocus
          />
          {error && <p className="admin-error">{error}</p>}
          <button type="submit" disabled={!token}>Sign in</button>
        </form>
      </main>
    )
  }

  return (
    <main className="admin">
      <header className="admin-header">
        <h1>Chatbot admin</h1>
        <a href="#/">← Back to chat</a>
      </header>

      <nav className="admin-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'documents'} onClick={() => setTab('documents')}>
          Documents
        </button>
        <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>
          History
        </button>
      </nav>

      {tab === 'documents' && (<>
      <form className="admin-card" onSubmit={upload}>
        <h2>Upload PDFs</h2>
        <p>
          Sandy reads the text of each PDF and uses it to answer questions. Scanned (image-only)
          PDFs can&rsquo;t be read yet.
        </p>
        <label>
          PDF files
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            {...(folder ? ({ webkitdirectory: '' } as object) : {})}
            key={folder ? 'folder' : 'files'}
            onChange={(e) =>
              setFiles(Array.from(e.target.files ?? []).filter((f) => /\.pdf$/i.test(f.name)))
            }
          />
        </label>
        <label className="admin-check">
          <input
            type="checkbox"
            checked={folder}
            onChange={(e) => {
              setFolder(e.target.checked)
              setFiles([])
            }}
          />
          Choose a whole folder instead (uploads every PDF inside it)
        </label>
        <label>
          Category (optional)
          <input
            type="text"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="e.g. Policies, Forms, Training"
            maxLength={100}
          />
        </label>
        <button type="submit" disabled={!files.length || busy}>
          {busy
            ? `Reading ${Math.min(results.length + 1, files.length)} of ${files.length}…`
            : `Upload ${files.length || ''} file${files.length === 1 ? '' : 's'}`.trim()}
        </button>
        {results.length > 0 && !busy && (
          <p>
            Done: {results.filter((r) => r.ok).length} added,{' '}
            {results.filter((r) => !r.ok).length} failed.
          </p>
        )}
        {results.length > 0 && (
          <ul className="admin-results">
            {results.map((r, i) => (
              <li key={i} className={r.ok ? 'ok' : 'bad'}>
                <strong>{r.name}</strong> — {r.message}
              </li>
            ))}
          </ul>
        )}
      </form>

      <section className="admin-card">
        <h2>Uploaded documents ({uploads.length})</h2>
        {error && <p className="admin-error">{error}</p>}
        {uploads.length === 0 ? (
          <p>Nothing uploaded yet.</p>
        ) : (
          <table>
            <thead>
              <tr><th>Title</th><th>Category</th><th>Pages</th><th>Passages</th><th>Uploaded</th><th /></tr>
            </thead>
            <tbody>
              {uploads.map((u) => (
                <tr key={u.id}>
                  <td><a href={u.url} target="_blank" rel="noopener noreferrer">{u.title}</a></td>
                  <td>{u.category}</td>
                  <td>{u.pages}</td>
                  <td>{u.passages}</td>
                  <td>{new Date(u.uploadedAt).toLocaleString()}</td>
                  <td><button type="button" className="link-danger" onClick={() => void remove(u)}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      </>)}

      {tab === 'history' && (
        <section className="admin-card">
          <h2>Chat history ({historyTotal})</h2>
          <p>Every question asked in the chat, newest first. Click a row to read the answer.</p>
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setHistoryPage(0)
            }}
            placeholder="Search by name, login, IP, question or answer"
          />
          <label className="admin-inline">
            Rating
            <select
              value={ratingFilter}
              onChange={(e) => {
                setRatingFilter(e.target.value as '' | 'up' | 'down')
                setHistoryPage(0)
              }}
            >
              <option value="">All answers</option>
              <option value="up">👍 Helpful</option>
              <option value="down">👎 Not helpful</option>
            </select>
          </label>
          {error && <p className="admin-error">{error}</p>}
          {history.length > 0 && (
            <div className="admin-bulk">
              <span>{selected.size ? `${selected.size} selected` : 'Tick rows to delete several at once'}</span>
              <button type="button" className="link-danger" disabled={!selected.size} onClick={deleteSelected}>
                Delete selected
              </button>
              <button type="button" className="link-danger" onClick={deleteAllMatching}>
                {search ? `Delete all ${historyTotal} matching` : `Delete all ${historyTotal}`}
              </button>
            </div>
          )}
          {history.length === 0 ? (
            <p>No questions recorded yet.</p>
          ) : (
            <table className="admin-history">
              <thead>
                <tr>
                  <th className="check">
                    <input
                      type="checkbox"
                      aria-label="Select all on this page"
                      checked={allOnPageSelected}
                      onChange={() => setSelected(allOnPageSelected ? new Set() : new Set(history.map((h) => h.id)))}
                    />
                  </th>
                  <th>When</th><th>Who</th><th>Question</th><th>Rating</th><th />
                </tr>
              </thead>
              <tbody>
                {history.flatMap((h) => [
                  <tr key={h.id} className="clickable" onClick={() => setOpenId(openId === h.id ? '' : h.id)}>
                    <td className="check" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label="Select this chat"
                        checked={selected.has(h.id)}
                        onChange={() => toggleSelected(h.id)}
                      />
                    </td>
                    <td>{new Date(h.at).toLocaleString()}</td>
                    <td title={h.userEmail}>
                      {h.userName || h.user || <span className="muted">anonymous</span>}
                      <br />
                      <span className="muted">
                        {[h.userName ? h.user : '', h.userTitle, h.ip].filter(Boolean).join(' · ')}
                      </span>
                    </td>
                    <td>
                      {h.question}{h.failed && <span className="admin-error"> (failed)</span>}
                      {h.rating === 'down' && (h.reason || h.comment) && (
                        <div className="feedback-note">
                          {h.reason && <strong>{REASON_LABELS[h.reason] ?? h.reason}</strong>}
                          {h.comment && <> — “{h.comment}”</>}
                        </div>
                      )}
                    </td>
                    <td title={h.rating === 'up' ? 'Helpful' : h.rating === 'down' ? 'Not helpful' : 'Not rated'}>
                      {h.rating === 'up' ? '👍' : h.rating === 'down' ? '👎' : <span className="muted">—</span>}
                      {h.comment && ' 💬'}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link-danger"
                        onClick={(e) => {
                          e.stopPropagation() // don't also open the row
                          void removeChat(h)
                        }}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>,
                  ...(openId === h.id
                    ? [
                        <tr key={`${h.id}-a`} className="answer">
                          <td colSpan={6}>
                            <strong>Answer:</strong> {h.answer || '(none)'}
                            {h.rating === 'down' && (
                              <p className="feedback-note">
                                <strong>👎 Why:</strong>{' '}
                                {h.reason ? (REASON_LABELS[h.reason] ?? h.reason) : 'no reason given'}
                                {h.comment && <> — “{h.comment}”</>}
                              </p>
                            )}
                          </td>
                        </tr>,
                      ]
                    : []),
                ])}
              </tbody>
            </table>
          )}
          {historyTotal > PAGE_SIZE && (
            <div className="admin-pager">
              <button type="button" disabled={historyPage === 0} onClick={() => setHistoryPage(historyPage - 1)}>
                ← Newer
              </button>
              <span>Page {historyPage + 1} of {Math.ceil(historyTotal / PAGE_SIZE)}</span>
              <button
                type="button"
                disabled={(historyPage + 1) * PAGE_SIZE >= historyTotal}
                onClick={() => setHistoryPage(historyPage + 1)}
              >
                Older →
              </button>
            </div>
          )}
        </section>
      )}
    </main>
  )
}

export default Admin
