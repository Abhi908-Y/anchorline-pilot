/**
 * Build self-contained dashboard copies with the current state inlined, for
 * opening straight from a laptop with no server and no network.
 *
 *   node scripts/make-standalone.mjs                 # dashboard.html (Karthik view)
 *   node scripts/make-standalone.mjs --view=family   # dashboard-family.html
 */
import { readFile, writeFile } from 'node:fs/promises'

const arg = (name, def = null) => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.split('=').slice(1).join('=') : def
}
const view = arg('view', 'karthik')
const out = view === 'karthik' ? 'dashboard.html' : `dashboard-${view}.html`

const html = await readFile('dashboard/index.html', 'utf8')
const state = JSON.parse(await readFile('dashboard/data/state.json', 'utf8'))
const inlined = html.replace(
  '<script>\nconst fmtUSD',
  `<script>\nwindow.ANCHORLINE_STATE = ${JSON.stringify(state)};\nwindow.ANCHORLINE_INITIAL_VIEW = ${JSON.stringify(view)};\n</script>\n<script>\nconst fmtUSD`,
)
if (inlined === html) throw new Error('could not find the script tag to inline the state into')
const banner = `<div style="background:#123a2f;color:#eaf3ef;font:12.5px/1.5 -apple-system,Segoe UI,sans-serif;padding:8px 14px;text-align:center">
  Standalone snapshot, state written ${new Date(state.generated_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}. This copy does not update itself; the hosted dashboard does.
</div>`
await writeFile(out, inlined.replace('<body>', `<body>${banner}`))
console.log(`${out} written (${view} view, ${state.portfolio.positions.length} positions)`)
