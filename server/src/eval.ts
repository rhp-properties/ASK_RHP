import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadContent, searchContent } from './content.js'
import { UPLOADS_FILE } from './uploads.js'

// Scores the manuals search against eval/questions.json (run: npm run eval).
//  - "answer" questions pass when a hit's topic matches an expected title within the top K;
//    reported as recall@K and MRR (mean reciprocal rank).
//  - "none" questions (off-topic or not in the manuals) pass when the search returns nothing.
// Use it before and after every change to chunking, ranking or thresholds.

const K = 4
type Case = { id: string; type: 'answer' | 'none'; question: string; expect?: string[] }

const norm = (s: string) => s.toLowerCase().replace(/[–—-]/g, '-').replace(/\s+/g, ' ').trim()

const verbose = process.argv.includes('--verbose')
const file = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'eval/questions.json')
const cases = JSON.parse(readFileSync(file, 'utf8')) as Case[]

loadContent(UPLOADS_FILE)

let answerTotal = 0
let answerHit = 0
let rrSum = 0
let noneTotal = 0
let nonePass = 0
const failures: string[] = []

for (const c of cases) {
  const hits = await searchContent(c.question, K)
  if (verbose) {
    const sim = Math.max(0, ...hits.map((h) => h.sim)).toFixed(2)
    const cov = Math.max(0, ...hits.map((h) => h.coverage)).toFixed(2)
    console.log(`${c.type.padEnd(6)} sim ${sim} cov ${cov}  ${c.id}`)
  }
  const titles = hits.map((h) => `${h.manual} > ${h.topic} (p${h.page})`)

  if (c.type === 'none') {
    noneTotal++
    if (hits.length === 0) nonePass++
    else failures.push(`[none] ${c.id}: "${c.question}" returned ${hits.length} hit(s), top: ${titles[0]}`)
    continue
  }

  answerTotal++
  const wanted = (c.expect ?? []).map(norm)
  const rank = hits.findIndex((h) => wanted.some((w) => norm(h.topic).includes(w)))
  if (rank >= 0) {
    answerHit++
    rrSum += 1 / (rank + 1)
  } else {
    failures.push(`[miss] ${c.id}: "${c.question}"\n        expected: ${c.expect?.join(' | ')}\n        got: ${titles.join(' ; ') || '(nothing)'}`)
  }
}

const pct = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(0) + '%' : 'n/a')
console.log(`\nAnswerable questions: recall@${K} ${answerHit}/${answerTotal} (${pct(answerHit, answerTotal)}), MRR ${(rrSum / Math.max(answerTotal, 1)).toFixed(3)}`)
console.log(`Off-topic / unanswerable returning nothing: ${nonePass}/${noneTotal} (${pct(nonePass, noneTotal)})`)
if (failures.length) console.log('\nFailures:\n' + failures.map((f) => '  ' + f).join('\n'))
