import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

/**
 * Tradable universe: the S&P 500 constituents (liquid, US-listed, tradeable in
 * size), generated from the public constituent list by scripts/build-universe.mjs.
 * Narrow on purpose: a headline can only become a trade if it names a company
 * the pilot can actually get filled on.
 */
const here = path.dirname(fileURLToPath(import.meta.url))
let data = []
let SHORT_ALIASES = {}
try {
  SHORT_ALIASES = JSON.parse(readFileSync(path.join(here, 'aliases.json'), 'utf8'))
} catch { SHORT_ALIASES = {} }
try {
  data = JSON.parse(readFileSync(path.join(here, 'universe.data.json'), 'utf8'))
} catch {
  data = [
    { ticker: 'AAPL', name: 'Apple', sector: 'technology' },
    { ticker: 'MSFT', name: 'Microsoft', sector: 'technology' },
    { ticker: 'NVDA', name: 'Nvidia', sector: 'technology' },
  ]
}

export const UNIVERSE = data.map((d) => [d.ticker, d.name, d.sector])

const BY_TICKER = new Map(UNIVERSE.map(([t, name, sector]) => [t, { ticker: t, name, sector }]))

const SUFFIX = /\b(inc|incorporated|corp|corporation|co|company|holdings?|group|plc|ltd|limited|the|class [a-z]|common stock|com|sa|nv|ag|se|trust|reit)\b\.?/gi

// Words that are far too common in headlines to identify one company on their own.
const GENERIC = new Set(['global', 'international', 'digital', 'general', 'american', 'united', 'first', 'advanced', 'applied', 'standard', 'principal', 'public', 'service', 'services', 'capital', 'energy', 'health', 'healthcare', 'financial', 'national', 'western', 'eastern', 'northern', 'southern', 'great', 'world', 'industries', 'technologies', 'technology', 'solutions', 'partners', 'resources', 'brands', 'foods', 'motors', 'airlines', 'bancorp', 'insurance', 'investments', 'realty', 'property', 'properties', 'pharma', 'pharmaceuticals', 'medical', 'surgical', 'laboratories', 'semiconductor', 'electric', 'power', 'natural', 'chemical', 'retail', 'stores', 'market', 'markets', 'systems', 'products', 'supply', 'steel', 'air', 'lines', 'hotels', 'resorts', 'entertainment', 'media', 'networks', 'communications', 'software', 'data', 'cloud', 'bank', 'banks', 'financials', 'income', 'growth', 'value', 'index', 'select', 'sector', 'state', 'sun', 'pioneer', 'union', 'home', 'northern', 'southern', 'eastern', 'western', 'public', 'peoples', 'citizens', 'commerce', 'consolidated', 'integrated', 'alliance', 'associated', 'atlantica', 'principal', 'progress', 'regions', 'synovus', 'zions'])

const NAME_ALIASES = []
for (const [ticker, name, sector] of UNIVERSE) {
  const plain = name.replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim()
  let clean = plain.replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim()
  // stripping a suffix must not leave a bare generic word ("Northern Trust" -> "northern")
  if (clean.length < 4 || GENERIC.has(clean.toLowerCase())) clean = plain
  const add = (alias) => {
    if (alias && alias.length >= 4 && !NAME_ALIASES.some((a) => a.alias === alias.toLowerCase())) {
      NAME_ALIASES.push({ ticker, sector, alias: alias.toLowerCase(), name })
    }
  }
  add(clean)
  add(name.toLowerCase())
  // Deliberately no "first word of a multi-word name" aliases: "Carrier Global"
  // must not match "LPG Carrier Owner". Short names come from aliases.json.
  for (const alias of SHORT_ALIASES[ticker] || []) add(alias)
}
NAME_ALIASES.sort((a, b) => b.alias.length - a.alias.length)

export function sectorOf(ticker) {
  return BY_TICKER.get(ticker)?.sector || 'unknown'
}

export function nameOf(ticker) {
  return BY_TICKER.get(ticker)?.name || ticker
}

export function inUniverse(ticker) {
  return BY_TICKER.has(ticker)
}

// A company is named, not described. "waste management company Feniks" is a phrase about an industry,
// not Waste Management Inc., so a name only counts when it is written as a proper noun and is not
// followed by a descriptor that introduces someone else ("Waste Management Company Feniks").
const DESCRIPTORS = new Set(['company', 'companies', 'firm', 'firms', 'business', 'businesses', 'industry', 'sector', 'operator', 'operators', 'provider', 'providers'])

/** Index of the first real mention of this company in the text, or -1. `lower` must be the same length as `text`. */
function findMention(text, lower, { alias, name }) {
  for (let idx = lower.indexOf(alias); idx !== -1; idx = lower.indexOf(alias, idx + 1)) {
    const before = idx === 0 ? ' ' : lower[idx - 1]
    const after = lower[idx + alias.length] || ' '
    if (/[a-z0-9]/.test(before) || /[a-z0-9]/.test(after)) continue
    const written = text.slice(idx, idx + alias.length)
    // a proper noun starts with a capital or digit, or is a brand form such as eBay
    if (!/[A-Z0-9]/.test(written[0]) && !/^[a-z]+[A-Z]/.test(written)) continue
    const next = /^\s+([A-Za-z]+)\s+(\S)/.exec(text.slice(idx + alias.length))
    if (next && DESCRIPTORS.has(next[1].toLowerCase()) && /[A-Z0-9]/.test(next[2]) && !name.toLowerCase().includes(next[1].toLowerCase())) continue
    return idx
  }
  return -1
}

const maskExchange = (text) => text.toLowerCase().replace(/\b(nasdaq|nyse|amex|nyse american|otc)\s*:/g, (m) => ' '.repeat(m.length))

const TICKER_RE = /\b(?:NASDAQ|NYSE|NYSE American|AMEX)\s*:\s*([A-Z]{1,5})\b|\$([A-Z]{1,5})\b|\(([A-Z]{1,5})\)/g

/**
 * Find the tickers a headline is about. Explicit exchange or `$` markers win;
 * otherwise we match the company name, which is how newswires write.
 */
export function findSymbols(text = '', limit = 3) {
  const hits = new Map()
  for (const m of text.matchAll(TICKER_RE)) {
    const t = (m[1] || m[2] || m[3] || '').replace('-', '.')
    if (t && BY_TICKER.has(t)) hits.set(t, (hits.get(t) || 0) + 3)
  }
  // "(NASDAQ: STI)" is an exchange marker, not the company Nasdaq Inc.
  const lower = maskExchange(text)
  for (const a of NAME_ALIASES) {
    if (findMention(text, lower, a) !== -1) hits.set(a.ticker, (hits.get(a.ticker) || 0) + 2)
  }
  return [...hits.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([t]) => t)
}

const SUBJECT_TICKER_RE = /\((?:NASDAQ|NYSE|AMEX|NYSE AMERICAN)\s*:?\s*([A-Z.\-]{1,6})\)|\b(?:NASDAQ|NYSE|AMEX)\s*:\s*([A-Z.\-]{1,6})\b|\$([A-Z]{1,5})\b/g

/**
 * The subject of a headline: the first company it names. Newswire convention
 * puts the subject first ("Rocket Lab (NASDAQ: RKLB) wins ..."), so trading the
 * first name avoids attaching a story to a company that is only mentioned in
 * passing. Returns null when the headline names no company at all.
 */
export function findSubject(text = '') {
  const candidates = []
  for (const m of text.matchAll(SUBJECT_TICKER_RE)) {
    const raw = (m[1] || m[2] || m[3] || '').replace(/-/g, '.').toUpperCase()
    if (!raw) continue
    candidates.push({ ticker: raw, index: m.index, explicit: true, inUniverse: BY_TICKER.has(raw) })
  }
  const lower = maskExchange(text)
  for (const a of NAME_ALIASES) {
    const idx = findMention(text, lower, a)
    if (idx !== -1) candidates.push({ ticker: a.ticker, index: idx, explicit: false, inUniverse: true })
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => a.index - b.index || (b.explicit ? 1 : 0) - (a.explicit ? 1 : 0))
  return candidates[0]
}
