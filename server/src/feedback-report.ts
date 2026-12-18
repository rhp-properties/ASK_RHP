import { loadContent, searchContent } from './content.js'
import { readHistory } from './history.js'
import { UPLOADS_FILE } from './uploads.js'

// Review of the answers users marked 👎 (run: npm run feedback).
// For each one it shows what the user said went wrong and what the manuals search finds for
// that question today, which tells you where the problem is:
//   - search finds nothing        -> the document is probably missing: upload it
//   - search finds the wrong page -> a ranking/chunking problem: add the question to eval/questions.json
//   - search finds the right page -> the answer itself was weak: tune the system prompt in index.ts
// Options: --since 2026-12-01   only chats from that date on
//          --limit 50           how many to show (default 30, newest first)

const arg = (name: string) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const since = arg('--since')
const limit = Number(arg('--limit')) || 30

const LABELS: Record<string, string> = {
  wrong: 'Incorrect',
  'not-answered': "Didn't answer the question",
  outdated: 'Out of date',
  unclear: 'Confusing',
  other: 'Something else',
}

loadContent(UPLOADS_FILE)

const { entries } = readHistory({ rating: 'down', limit: Number.MAX_SAFE_INTEGER, offset: 0 })
const chats = entries.filter((e) => !since || e.at >= since)
const reasonCounts = new Map<string, number>()
for (const e of chats) reasonCounts.set(e.reason ?? 'none', (reasonCounts.get(e.reason ?? 'none') ?? 0) + 1)

console.log(`# 👎 feedback review: ${chats.length} chat(s)${since ? ` since ${since}` : ''}\n`)
if (!chats.length) process.exit(0)
console.log(
  'Reasons: ' +
    [...reasonCounts].map(([r, n]) => `${LABELS[r] ?? 'No reason given'} ×${n}`).join(', ') +
    '\n',
)

for (const e of chats.slice(0, limit)) {
  const hits = await searchContent(e.question, 4)
  console.log(`## ${e.at.slice(0, 16).replace('T', ' ')} — "${e.question}"`)
  console.log(`Reason: ${e.reason ? (LABELS[e.reason] ?? e.reason) : 'none given'}${e.comment ? ` — "${e.comment}"` : ''}`)
  console.log(`Sandy said: ${e.answer.replace(/\s+/g, ' ').slice(0, 300)}${e.answer.length > 300 ? '…' : ''}`)
  if (hits.length) {
    console.log('Search finds today:')
    for (const h of hits) console.log(`  - ${h.manual} > ${h.topic} (p${h.page}) sim ${h.sim.toFixed(2)} cov ${h.coverage.toFixed(2)}`)
  } else {
    console.log('Search finds today: nothing (likely a missing document)')
  }
  console.log()
}
if (chats.length > limit) console.log(`…and ${chats.length - limit} more (use --limit).`)
console.log(
  'Note: only the last question of each chat is stored, so a short follow-up ("what about fire?") ' +
    'is searched without its earlier context.',
)
