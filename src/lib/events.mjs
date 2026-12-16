import { findSubject, sectorOf, nameOf } from './universe.mjs'
import { clamp, sha } from './util.mjs'

/**
 * Event taxonomy. Each type carries a base weight (how much the pilot believes
 * this kind of news moves a stock over a 1-3 day horizon) and a default
 * direction. Patterns are deliberately conservative: if nothing matches, the
 * item is not an event and the system does not trade it.
 */
export const EVENT_TYPES = {
  merger: {
    weight: 0.95, bias: 'bullish', label: 'Merger or acquisition',
    patterns: [/\bto acquire\b/, /\bmerger\b/, /\btakeover\b/, /\bbuyout\b/, /\bacquire[sd]?\b.*\bfor \$/, /\bstake in\b/, /\bgo private\b/],
  },
  fda_approval: {
    weight: 0.95, bias: 'bullish', label: 'FDA or regulatory approval',
    patterns: [/\bfda\b[^.]{0,40}\bapprov/, /\bapprov(?:es|ed|al)\b[^.]{0,40}\bfda\b/, /\bbreakthrough therapy\b/, /\bphase 3\b[^.]{0,40}\b(?:meets|met|success)/, /\bpriority review\b/],
  },
  clinical_failure: {
    weight: 0.9, bias: 'bearish', label: 'Clinical or trial setback',
    patterns: [/\bfails? to meet\b/, /\bclinical hold\b/, /\btrial (?:halted|stopped|failed)\b/, /\bdiscontinu(?:es|ed|ation)\b/, /\bmisses primary endpoint\b/],
  },
  earnings_surprise: {
    weight: 0.85, bias: 'both', label: 'Earnings result',
    patterns: [/\b(?:q[1-4]|first|second|third|fourth)[- ]quarter\b[^.]{0,60}\b(?:results|earnings|revenue)\b/, /\bbeat(?:s|ing)? (?:estimates|expectations|consensus)\b/, /\bmiss(?:es|ed|ing)? (?:estimates|expectations|consensus)\b/, /\breports? (?:quarterly|q[1-4]) results\b/],
  },
  guidance_raise: {
    weight: 0.85, bias: 'bullish', label: 'Guidance raised',
    patterns: [/\braises?\b[^.]{0,40}\b(?:guidance|outlook|forecast)\b/, /\bboosts?\b[^.]{0,30}\b(?:guidance|outlook)\b/, /\bupbeat (?:guidance|outlook)\b/],
  },
  guidance_cut: {
    weight: 0.85, bias: 'bearish', label: 'Guidance cut',
    patterns: [/\bcuts?\b[^.]{0,40}\b(?:guidance|outlook|forecast)\b/, /\blowers?\b[^.]{0,40}\b(?:guidance|outlook|forecast)\b/, /\bwarns? on (?:profit|revenue|guidance)\b/],
  },
  contract_award: {
    weight: 0.7, bias: 'bullish', label: 'Contract or order win',
    patterns: [/\bwins?\b[^.]{0,40}\bcontract\b/, /\bawarded\b[^.]{0,40}\bcontract\b/, /\bselected by\b/, /\bsupply agreement\b/, /\border (?:for|worth)\b/, /\bdefinitive agreement\b/],
  },
  buyback: {
    weight: 0.6, bias: 'bullish', label: 'Buyback or capital return',
    patterns: [/\brepurchase program\b/, /\bbuyback\b/, /\bshare repurchase\b/, /\bdeclare[sd]? (?:a )?(?:special )?dividend\b/],
  },
  offering: {
    weight: 0.7, bias: 'bearish', label: 'Share sale or dilution',
    patterns: [/\bpublic offering\b/, /\bshelf offering\b/, /\bregistered direct offering\b/, /\bconvertible (?:senior )?notes\b/, /\bprivate placement\b/, /\bdilut(?:e|es|ive|ion)\b/],
  },
  regulatory_action: {
    weight: 0.75, bias: 'bearish', label: 'Regulatory or antitrust action',
    patterns: [/\bantitrust\b/, /\bftc\b[^.]{0,40}\b(?:sues|probe|investigat)/, /\bdoj\b[^.]{0,40}\b(?:sues|probe|investigat)/, /\bsec (?:charges|investigat|probe)/, /\brecall\b/, /\bconsent order\b/],
  },
  legal: {
    weight: 0.6, bias: 'both', label: 'Legal outcome',
    patterns: [/\bverdict\b/, /\bsettlement\b/, /\bclass action\b/, /\bcourt (?:rules|orders)\b/, /\bpatent (?:ruling|case)\b/],
  },
  executive_change: {
    weight: 0.5, bias: 'both', label: 'Leadership change',
    patterns: [/\b(?:ceo|cfo|coo|chief executive)\b[^.]{0,40}\b(?:resign|steps down|departs|appointed)\b/, /\bappoints? (?:new )?(?:ceo|cfo|coo)\b/],
  },
  dividend: {
    weight: 0.45, bias: 'bullish', label: 'Dividend change',
    patterns: [/\bdividend\b/, /\bpayout\b/],
  },
  macro: {
    weight: 0.4, bias: 'both', label: 'Macro or policy',
    patterns: [/\brate (?:cut|hike|decision)\b/, /\bfomc\b/, /\bfederal reserve\b/, /\bcpi\b/, /\bjobs report\b/, /\btariffs?\b/],
  },
}

const BULLISH = [
  /\bbeat(?:s|ing)?\b/, /\bexceed/, /\braise[sd]?\b/, /\bwins?\b/, /\bawarded\b/, /\bapprov/,
  /\brecord (?:revenue|profit|quarter)/, /\bsurge/, /\bsurges\b/, /\bjump/, /\bupgrad/,
  /\bbuyback\b/, /\bexpands?\b/, /\bpartnership\b/, /\bstronger\b/, /\bhigher\b/, /\bsoars?\b/,
  /\bto acquire\b/, /\bdefinitive agreement\b/, /\bbetter[- ]than[- ]expected\b/,
]
const BEARISH = [
  /\bmiss(?:es|ed|ing)?\b/, /\bcuts?\b/, /\blower(?:s|ed)?\b/, /\bwarns?\b/, /\bprobe\b/,
  /\binvestigat/, /\blawsuit\b/, /\bfine[ds]?\b/, /\bhalt/, /\bdelay/, /\brecall\b/,
  /\bresign/, /\bplunge/, /\bsink\b/, /\bdeclin/, /\boffering\b/, /\bdilut/, /\bweak(?:er)?\b/,
  /\bworse[- ]than[- ]expected\b/, /\bantitrust\b/, /\bslump/,
]

// Roundups and previews restate old news or guess at new news: not a catalyst.
const NOT_NEWS = /\b(?:weekly|monthly|daily|market|stock market|week in)\s+(?:recap|roundup|round-up|wrap|review)\b|^\s*(?:recap|roundup|round-up)\b|\bwhat to (?:expect|watch)\b|\bstocks? to (?:watch|buy)\b|\btop movers\b/

export function classify(item) {
  // The headline has to carry the event. A pattern that only appears in the
  // summary is how a story about one company gets attached to another.
  const text = String(item.title || '').toLowerCase()
  if (NOT_NEWS.test(text)) return null
  let best = null
  for (const [type, spec] of Object.entries(EVENT_TYPES)) {
    for (const re of spec.patterns) {
      if (re.test(text)) {
        if (!best || spec.weight > best.weight) best = { type, weight: spec.weight, bias: spec.bias, label: spec.label }
        break
      }
    }
  }
  if (!best) return null
  const bull = BULLISH.filter((re) => re.test(text)).length
  const bear = BEARISH.filter((re) => re.test(text)).length
  let direction = best.bias === 'both' ? (bull > bear ? 'bullish' : bear > bull ? 'bearish' : 'neutral') : best.bias
  if (direction === 'bullish' && bear > bull + 1) direction = 'bearish'
  if (direction === 'bearish' && bull > bear + 1) direction = 'bullish'
  return {
    event_type: best.type,
    label: best.label,
    direction,
    type_weight: best.weight,
    signal_strength: clamp(0.5 + 0.1 * Math.abs(bull - bear), 0.5, 1),
  }
}

function freshness(ts) {
  const hours = (Date.now() - new Date(ts).getTime()) / 3600e3
  if (hours <= 2) return 1
  if (hours <= 6) return 0.9
  if (hours <= 12) return 0.75
  if (hours <= 24) return 0.6
  return 0.4
}

/**
 * Turn raw items into scored, tradeable events. A confidence below the pilot's
 * gate is kept in the decision log but never traded: "a trade without a good
 * reason is worse than no trade".
 */
/** In a deal headline, is this company the buyer or the one being bought? */
export function mergerRole(title, ticker) {
  const lower = title.toLowerCase()
  const verb = lower.search(/\b(to acquire|acquires?|acquired|agrees to acquire|merger with|buyout of|takeover of)\b/)
  if (verb === -1) return null
  // original case: a company only counts when it is written as a name (see findMention)
  const after = title.slice(verb)
  const before = title.slice(0, verb)
  const inBefore = findSubject(before)?.ticker === ticker
  const inAfter = findSubject(after)?.ticker === ticker
  if (inBefore && !inAfter) return 'acquirer'
  if (inAfter && !inBefore) {
    // Buying a company's jets, or one of its business units, is not a takeover of
    // the company: the seller is not "the target" and the premium story is absent.
    const head = lower.slice(verb, verb + 90)
    if (PART_OF_COMPANY.test(head) || ASSET.test(head)) return null
    return 'target'
  }
  return null
}

const PART_OF_COMPANY = /\b(?:businesses|business|units?|divisions?|segments?|assets|arms?|operations|subsidiary|product lines?|portfolio|brands?)\b/
const ASSET = /\b(?:jets?|aircraft|airplanes?|planes?|vessels?|ships?|tankers?|railcars?|locomotives?|helicopters?|satellites?)\b/

export function buildEvents(items, { sources, weights = {}, cfg, quotes = {}, maxEvents = 40 }) {
  const sourceById = new Map(sources.map((s) => [s.id, s]))
  const events = []
  for (const item of items) {
    const cls = classify(item)
    if (!cls) continue
    if (cfg.allowed_event_types?.length && !cfg.allowed_event_types.includes(cls.event_type)) continue
    // Only the headline may name the company, and it must be the headline's
    // subject: the written reason is that headline, so the company being traded
    // has to be the company the story is about.
    const subject = findSubject(String(item.title || '').slice(0, 300))
    if (!subject || !subject.inUniverse) continue
    const symbols = [subject.ticker]
    const primarySourceId = item.sources?.[0]
    const source = sourceById.get(primarySourceId)
    if (!source) continue
    const learned = weights[primarySourceId]?.weight ?? 1
    const corroboration = Math.min(1.1, 1 + 0.05 * (item.sources.length - 1))
    const confidence = clamp(
      (0.34 + 0.40 * cls.type_weight + 0.18 * (source.trust_prior ?? 0.6)) * freshness(item.published_at) * learned * corroboration
        + 0.06 * (cls.signal_strength - 0.5),
      0, 0.97,
    )
    for (const symbol of symbols) {
      if (cfg.excluded_symbols?.includes(symbol)) continue
      const role = mergerRole(item.title || '', symbol)
      // On a deal the pilot only takes the side being bought: the target usually
      // rises on the premium, while the buyer's stock often falls.
      if (cls.event_type === 'merger' && role !== 'target') continue
      const sector = sectorOf(symbol)
      if (cfg.allowed_sectors?.length && !cfg.allowed_sectors.includes(sector)) continue
      const quote = quotes[symbol]
      events.push({
        id: sha(`${item.url}|${symbol}`),
        symbol,
        name: nameOf(symbol),
        sector,
        event_type: cls.event_type,
        event_label: cls.label,
        direction: cls.direction,
        confidence: Number(confidence.toFixed(3)),
        headline: item.title,
        summary: item.summary?.slice(0, 400) || '',
        url: item.url,
        source: primarySourceId,
        source_name: source.name,
        source_category: source.category,
        source_trust: source.trust_prior,
        source_weight: learned,
        merger_role: role,
        corroborating_sources: (item.sources || []).slice(1),
        published_at: item.published_at,
        price: quote?.price ?? null,
      })
    }
  }
  // one event per symbol: the strongest one wins, so a symbol is never bought twice
  const best = new Map()
  for (const e of events) {
    const prev = best.get(e.symbol)
    if (!prev || e.confidence > prev.confidence) best.set(e.symbol, e)
  }
  return [...best.values()].sort((a, b) => b.confidence - a.confidence).slice(0, maxEvents)
}
