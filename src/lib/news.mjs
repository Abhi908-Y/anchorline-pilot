import { XMLParser } from 'fast-xml-parser'
import { readJson, fetchText, sha, log } from './util.mjs'

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' })

export async function loadSources() {
  const cfg = await readJson('config/sources.json')
  return cfg.sources.filter((s) => s.enabled !== false)
}

const stripTags = (s = '') => String(s).replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim()

function asArray(v) {
  if (v === undefined || v === null) return []
  return Array.isArray(v) ? v : [v]
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (typeof node === 'object') return String(node['#text'] ?? node.__cdata ?? '')
  return ''
}

/** Pull a uniform item list out of RSS 2.0, Atom, or RDF. */
export function parseFeed(xml) {
  const doc = parser.parse(xml)
  const items = []
  const push = (raw) => {
    if (!raw) return
    let title = stripTags(textOf(raw.title))
    const publisher = stripTags(textOf(raw.source) || textOf(raw['dc:creator']) || '')
    if (publisher && title.endsWith(` - ${publisher}`)) title = title.slice(0, -(publisher.length + 3)).trim()
    else if (/ - [A-Za-z0-9 .&']{2,40}$/.test(title)) title = title.replace(/ - [A-Za-z0-9 .&']{2,40}$/, '').trim()
    const link = textOf(raw.link) || raw.link?.['@_href'] || textOf(raw.guid) || raw['@_about'] || ''
    const summary = stripTags(textOf(raw.description) || textOf(raw.summary) || textOf(raw['content:encoded']))
    const published = textOf(raw.pubDate) || textOf(raw.published) || textOf(raw.updated) || textOf(raw['dc:date'])
    if (title) items.push({ title, url: link, summary, published, publisher })
  }
  const rss = doc.rss?.channel || doc['rdf:RDF']
  if (rss) {
    asArray(rss.item).forEach(push)
    asArray(doc['rdf:RDF']?.item).forEach(push)
  }
  asArray(doc.feed?.entry).forEach((e) => {
    const link = asArray(e.link).map((l) => l['@_href']).filter(Boolean)[0] || textOf(e.id)
    push({ ...e, link, summary: e.summary || e.content })
  })
  return items
}

export async function fetchSource(source, { sinceHours = 30, timeoutMs = 9000 } = {}) {
  const started = Date.now()
  let items = []
  try {
    const xml = await fetchText(source.url, { timeoutMs, retries: 1, headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' } })
    items = parseFeed(xml)
  } catch (e) {
    log('news', `${source.id} failed: ${e.message}`)
    return { source: source.id, items: [], error: e.message, ms: Date.now() - started }
  }
  const cutoff = Date.now() - sinceHours * 3600e3
  const fresh = items
    .map((it) => {
      const ts = it.published ? Date.parse(it.published) : NaN
      return { ...it, published_at: Number.isFinite(ts) ? new Date(ts).toISOString() : new Date().toISOString(), ts: Number.isFinite(ts) ? ts : Date.now() }
    })
    .filter((it) => it.ts >= cutoff)
  log('news', `${source.id}: ${items.length} items, ${fresh.length} in window`)
  return { source: source.id, items: fresh, ms: Date.now() - started }
}

export async function fetchAllNews(sources, opts) {
  const settled = await Promise.allSettled(sources.map((s) => fetchSource(s, opts)))
  const results = settled.map((r, i) => (r.status === 'fulfilled' ? r.value : { source: sources[i].id, items: [], error: String(r.reason?.message || r.reason) }))
  const byUrl = new Map()
  for (const r of results) {
    for (const it of r.items) {
      const key = it.url || sha(it.title)
      const existing = byUrl.get(key)
      if (!existing) byUrl.set(key, { ...it, id: sha(key), sources: [r.source] })
      else existing.sources.push(r.source)
    }
  }
  return { results, items: [...byUrl.values()] }
}
