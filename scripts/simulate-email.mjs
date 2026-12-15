/**
 * Feed a condition-change email through the same path the live inbox uses,
 * without touching IMAP. Used to demonstrate and to test the parser against the
 * kind of email Karthik actually writes.
 *
 *   node scripts/simulate-email.mjs --file data/sample-email.json            # dry: show what it would do
 *   node scripts/simulate-email.mjs --file data/sample-email.json --apply    # write the change
 */
import { readFile } from 'node:fs/promises'
import { loadPilot, applyChanges, summariseConditions } from '../src/lib/config.mjs'
import { interpretEmail, describeChanges } from '../src/lib/conditions.mjs'
import { composeReport } from '../src/lib/report.mjs'
import { readJson } from '../src/lib/util.mjs'

const argv = process.argv.slice(2)
const file = (argv.find((a) => a.startsWith('--file=')) || '').split('=')[1] || 'data/sample-email.json'
const apply = argv.includes('--apply')

const msg = JSON.parse(await readFile(file, 'utf8'))
const cfg = await loadPilot()
const allow = (cfg.inbox_allowlist || []).map((a) => a.toLowerCase())
const allowed = allow.includes(String(msg.from || '').toLowerCase())

console.log(`From:    ${msg.from}`)
console.log(`Subject: ${msg.subject}`)
console.log(`Allowlisted sender: ${allowed}`)
console.log('---')
const parsed = await interpretEmail(msg, { apiKey: process.env.GOOGLE_API_KEY })
const ok = parsed.validated?.ok || {}
const rejected = parsed.validated?.rejected || []

if (!allowed) {
  console.log('IGNORED: sender is not on the pilot allowlist. Nothing changes.')
  process.exit(0)
}
if (!Object.keys(ok).length) {
  console.log('No condition change found. The system would reply asking for it in plain words and change nothing.')
  process.exit(0)
}

console.log(`Parsed by: ${parsed.via} (effective ${parsed.effective || 'now'})`)
for (const [k, v] of Object.entries(ok)) console.log(`  ${k} = ${JSON.stringify(v)}`)
for (const e of parsed.evidence || []) console.log(`  from: "${e.quote}"`)
if (rejected.length) console.log(`Rejected: ${rejected.map((r) => `${r.key} (${r.error})`).join('; ')}`)

if (!apply) {
  console.log('\n(dry run: pass --apply to write the change)')
  process.exit(0)
}

const res = await applyChanges(ok, { source: 'email', from: msg.from, email_id: msg.uid || 'simulated', subject: msg.subject, quote: (parsed.evidence || []).map((e) => e.quote).join(' | ') })
console.log(`\nApplied: ${describeChanges(res.applied) || 'nothing'}`)
console.log(`Rules now: ${summariseConditions(res.config).join(' · ')}`)
console.log(`\nConfirmation reply that would be sent to ${msg.from}:`)
console.log(`  Applied from now on.\n${res.applied.map((a) => `  - ${a.key}: ${JSON.stringify(a.before)} -> ${JSON.stringify(a.after)}`).join('\n')}`)
