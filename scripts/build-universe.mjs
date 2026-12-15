/**
 * Regenerate src/lib/universe.data.json from the public S&P 500 constituent
 * list. Run occasionally (quarterly index changes); the output is committed so
 * the pilot never depends on this fetch at run time.
 */
import { writeFile } from 'node:fs/promises'
import { fetchText } from '../src/lib/util.mjs'

const URL = 'https://raw.githubusercontent.com/datasets/s-and-p-500-companies/master/data/constituents.csv'
const SECTORS = {
  'Information Technology': 'technology',
  'Health Care': 'healthcare',
  Financials: 'financials',
  'Consumer Discretionary': 'consumer',
  'Consumer Staples': 'consumer',
  Energy: 'energy',
  Industrials: 'industrials',
  'Communication Services': 'media',
  Materials: 'materials',
  Utilities: 'utilities',
  'Real Estate': 'realestate',
}

const csv = await fetchText(URL)
const rows = csv.trim().split('\n').slice(1)
const out = []
for (const line of rows) {
  const cols = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'))
  const [symbol, name, sector] = cols
  if (!symbol || !name) continue
  out.push({ ticker: symbol.trim().replace(/\./g, '-'), name: name.trim(), sector: SECTORS[sector] || 'other' })
}
await writeFile('src/lib/universe.data.json', `${JSON.stringify(out, null, 1)}\n`)
console.log(`wrote ${out.length} symbols`)
