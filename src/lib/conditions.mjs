import { CONDITION_SCHEMA, validateChange } from './config.mjs'
import { EVENT_TYPES } from './events.mjs'
import { clamp } from './util.mjs'

/**
 * Reading a condition change out of an email.
 *
 * Three layers, tried in order, so an email Karthik writes in ordinary English
 * is followed rather than matched against a fixed list of test cases:
 *   1. a JSON block, if the sender wrote one (machine-precise, always wins);
 *   2. a grammar of English patterns for each condition, with number words,
 *      percentages, trading-day phrasing, "from tomorrow" timing;
 *   3. an LLM interpreter (Gemini via Google ADK) when a key is configured,
 *      which returns the same validated patch shape for anything the grammar
 *      does not cover.
 * Whatever comes out is validated against CONDITION_SCHEMA before it is applied.
 */

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }

export function num(s) {
  if (s === undefined || s === null) return NaN
  const t = String(s).trim().toLowerCase()
  if (WORDS[t] !== undefined) return WORDS[t]
  return Number(t.replace(/,/g, ''))
}

const SECTORS = [
  [/tech|software|semis|semiconductor/i, 'technology'],
  [/health|pharma|biotech|medic/i, 'healthcare'],
  [/energy|oil|gas/i, 'energy'],
  [/financ|bank|insurance/i, 'financials'],
  [/consumer|retail|apparel/i, 'consumer'],
  [/industrial|defen[cs]e|aerospace/i, 'industrials'],
  [/media|entertainment|streaming/i, 'media'],
  [/material|mining|chemical/i, 'materials'],
  [/telecom|wireless/i, 'telecom'],
]

const EVENT_ALIASES = [
  [/merger|acquisition|takeover/i, 'merger'],
  [/fda|drug approval|approval/i, 'fda_approval'],
  [/clinical|trial/i, 'clinical_failure'],
  [/earnings|results/i, 'earnings_surprise'],
  [/guidance raise|raise guidance/i, 'guidance_raise'],
  [/guidance cut|cut guidance/i, 'guidance_cut'],
  [/contract|order win/i, 'contract_award'],
  [/buyback|repurchase/i, 'buyback'],
  [/offering|dilution/i, 'offering'],
  [/regulat|antitrust/i, 'regulatory_action'],
  [/legal|lawsuit|verdict/i, 'legal'],
  [/executive|management change/i, 'executive_change'],
  [/dividend/i, 'dividend'],
  [/macro|fed|rates/i, 'macro'],
]

const RULES = [
  {
    key: 'max_position_pct',
    patterns: [
      /(?:no|not|never)\s+(?:single\s+)?(?:stock|position|name|holding)[^.]{0,60}?(?:more than|above|over|exceed|larger than)\s+([\d.]+)\s*%/i,
      /(?:position|stock|holding|name)\s+(?:cap|limit|ceiling)[^.]{0,30}?([\d.]+)\s*%/i,
      /cap\s+(?:any\s+)?(?:single\s+)?(?:position|stock|holding)[^.]{0,30}?(?:at|to)\s+([\d.]+)\s*%/i,
      /([\d.]+)\s*%\s+(?:max|maximum|cap)\s+(?:per|on any)\s+(?:stock|position|name)/i,
      /max(?:imum)?\s+(?:position|stock)\s+(?:size|weight)[^.]{0,20}?([\d.]+)\s*%/i,
    ],
    to: (m) => num(m[1]) / 100,
  },
  {
    key: 'min_cash_pct',
    patterns: [
      /(?:keep|hold|leave|maintain)\s+(?:at\s+least\s+)?([\d.]+)\s*%\s*(?:of\s+(?:the\s+)?(?:portfolio|book)\s*)?(?:in\s+)?cash/i,
      /cash\s+(?:floor|buffer|reserve|cushion)[^.]{0,30}?([\d.]+)\s*%/i,
      /([\d.]+)\s*%\s+(?:minimum\s+)?cash/i,
      /never\s+(?:be\s+)?(?:fully|100\s*%\s*)?invested[^.]{0,40}?([\d.]+)\s*%\s*cash/i,
    ],
    to: (m) => num(m[1]) / 100,
  },
  {
    key: 'max_hold_trading_days',
    patterns: [
      /(?:sell|close|exit|square off|get out)[^.]{0,40}?within\s+([\d.]+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:trading\s+)?days/i,
      /(?:hold|holding period|held)[^.]{0,30}?(?:no more than|at most|max(?:imum)?(?: of)?|within)\s+([\d.]+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:trading\s+)?days/i,
      /([\d.]+|one|two|three|four|five)\s+(?:trading\s+)?days?\s+(?:maximum|max)\s+(?:hold|holding)/i,
    ],
    to: (m) => num(m[1]),
  },
  {
    key: 'max_open_positions',
    patterns: [
      /(?:at most|no more than|maximum(?: of)?|max)\s+([\d.]+)\s+(?:open\s+)?(?:positions|names|stocks|holdings)/i,
      /([\d.]+)\s+(?:open\s+)?positions\s+(?:at\s+(?:any\s+)?(?:one\s+)?time|open\s+at\s+once|maximum)/i,
    ],
    to: (m) => num(m[1]),
  },
  {
    key: 'max_new_positions_per_day',
    patterns: [
      /(?:at most|no more than|maximum(?: of)?|max)\s+([\d.]+)\s+(?:new\s+)?(?:positions|trades|buys)\s+(?:per|a|each|every)\s+(?:day|session)/i,
      /([\d.]+)\s+(?:new\s+)?(?:positions|trades|buys)\s+(?:per|a|each|every)\s+(?:day|session)\s+(?:maximum|max)/i,
    ],
    to: (m) => num(m[1]),
  },
  {
    key: 'min_confidence',
    patterns: [
      /confidence[^.]{0,40}?(?:at\s+least|minimum(?:\s+of)?|above|over|threshold|to|of|at)\s*(?:at\s+|of\s+|to\s+)?([\d.]+)\s*%/i,
      /(?:only|must)\s+(?:trade|act|buy)[^.]{0,40}?confidence[^.]{0,30}?([\d.]+)\s*%/i,
      /minimum\s+confidence[^.]{0,20}?([\d.]+)\s*%/i,
    ],
    to: (m) => num(m[1]) / 100,
  },
  {
    key: 'stop_loss_pct',
    patterns: [/stop[-\s]?loss[^.]{0,30}?([\d.]+)\s*%/i, /cut\s+(?:a\s+)?loss(?:es)?\s+at\s+([\d.]+)\s*%/i],
    to: (m) => num(m[1]) / 100,
  },
  {
    key: 'take_profit_pct',
    patterns: [/take[-\s]?profit[^.]{0,30}?([\d.]+)\s*%/i, /book\s+profit(?:s)?\s+at\s+([\d.]+)\s*%/i],
    to: (m) => num(m[1]) / 100,
  },
]

function sentences(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function extractJson(text) {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fence ? fence[1] : (text.match(/\{[\s\S]*\}/) || [])[0]
  if (!candidate) return null
  try {
    const obj = JSON.parse(candidate)
    const patch = {}
    for (const [k, v] of Object.entries(obj)) if (CONDITION_SCHEMA[k]) patch[k] = v
    return Object.keys(patch).length ? patch : null
  } catch {
    return null
  }
}

export function parseInstruction(text) {
  const patch = {}
  const evidence = []
  const unparsed = []
  const body = String(text || '')

  const json = extractJson(body)
  if (json) {
    for (const [k, v] of Object.entries(json)) {
      patch[k] = v
      evidence.push({ key: k, value: v, quote: 'JSON block in the email' })
    }
    return { patch, evidence, unparsed, via: 'json' }
  }

  const lines = sentences(body)
  const used = new Set()

  for (const rule of RULES) {
    for (const line of lines) {
      let hit = null
      for (const re of rule.patterns) {
        const m = line.match(re)
        if (!m) continue
        const value = rule.to(m)
        if (Number.isFinite(value)) { hit = value; break }
      }
      if (hit === null) continue
      patch[rule.key] = hit
      evidence.push({ key: rule.key, value: hit, quote: line })
      used.add(`${rule.key}|${line}`)
      break
    }
  }

  for (const line of lines) {
    const exclude = line.match(/\b(?:do not|don't|never|stop|no)\s+(?:trade|trading|buy|buying|touch)\s+([A-Z][A-Za-z.]{0,5}(?:(?:\s*,\s*|\s+and\s+|\s+)[A-Z][A-Za-z.]{0,5})*)/)
    if (exclude) {
      const syms = exclude[1]
        .split(/\s*,\s*|\s+and\s+|\s+/)
        .map((s) => s.replace(/\.$/, ''))
        .filter((s) => /^[A-Z][A-Z.]{0,5}$/.test(s) && s.length >= 2)
      if (syms.length) {
        patch.excluded_symbols = [...new Set([...(patch.excluded_symbols || []), ...syms.map((s) => s.toUpperCase())])]
        evidence.push({ key: 'excluded_symbols', value: patch.excluded_symbols, quote: line })
        used.add(`excluded_symbols|${line}`)
        continue
      }
    }
    if (/\b(stop|pause|halt|suspend|freeze)\b[^.]{0,30}\b(trading|buying|new positions|opening)/i.test(line)) {
      patch.trading_enabled = false
      evidence.push({ key: 'trading_enabled', value: false, quote: line })
      used.add(`trading_enabled|${line}`)
      continue
    }
    if (/\b(resume|restart|re-?start|unpause|go live again)\b[^.]{0,30}\b(trading|buying|positions)/i.test(line)) {
      patch.trading_enabled = true
      evidence.push({ key: 'trading_enabled', value: true, quote: line })
      used.add(`trading_enabled|${line}`)
      continue
    }
    const only = line.match(/\bonly\s+trade\s+(?:in\s+|on\s+)?([a-z ,/&-]{3,60})/i)
    if (only) {
      const target = only[1]
      const sector = SECTORS.find(([re]) => re.test(target))?.[1]
      const eventType = EVENT_ALIASES.find(([re]) => re.test(target))?.[1]
      if (sector) {
        patch.allowed_sectors = [sector]
        evidence.push({ key: 'allowed_sectors', value: [sector], quote: line })
        used.add(`allowed_sectors|${line}`)
        continue
      }
      if (eventType) {
        patch.allowed_event_types = [eventType]
        evidence.push({ key: 'allowed_event_types', value: [eventType], quote: line })
        used.add(`allowed_event_types|${line}`)
        continue
      }
    }
    const touched = evidence.some((e) => e.quote === line)
    if (!touched && /\b(condition|rule|pilot|portfolio|trade|position|hold|cash|confidence|stop|pause|resume|limit|cap)\b/i.test(line)) {
      unparsed.push(line)
    }
  }

  const effective = /\b(from|starting|effective)\s+(tomorrow|the next session|next session|next trading day)\b/i.test(body)
    ? 'next_session'
    : 'now'
  return { patch, evidence, unparsed, via: 'grammar', effective }
}

/** Optional general-case interpreter: Gemini, called only when a key exists. */
export async function llmInterpret(text, { apiKey, model = 'gemini-2.5-flash' } = {}) {
  const key = apiKey || process.env.GOOGLE_API_KEY
  if (!key) return null
  const schemaKeys = Object.entries(CONDITION_SCHEMA).map(([k, v]) => `${k} (${v.label}${v.min !== undefined ? `, range ${v.min}..${v.max}` : ''})`)
  const prompt = `You convert an email from a fund's investment head into a JSON patch of pilot conditions.
Allowed keys: ${schemaKeys.join('; ')}.
Percentages must be decimals (7% -> 0.07). Only include keys the email actually changes. Reply with JSON only, no prose.
Email:
${text}`
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }),
    })
    if (!res.ok) return null
    const data = await res.json()
    const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}'
    const obj = JSON.parse(raw)
    const patch = {}
    for (const [k, v] of Object.entries(obj)) if (CONDITION_SCHEMA[k]) patch[k] = v
    const tokensIn = data.usageMetadata?.promptTokenCount || 0
    const tokensOut = data.usageMetadata?.candidatesTokenCount || 0
    return { patch, via: 'llm', tokens: { input: tokensIn, output: tokensOut }, evidence: Object.entries(patch).map(([key, value]) => ({ key, value, quote: 'interpreted by the language model from the email text' })) }
  } catch {
    return null
  }
}

export async function interpretEmail(email, opts = {}) {
  const grammar = parseInstruction(`${email.subject || ''}\n${email.text || ''}`)
  const meaningful = Object.keys(grammar.patch).length > 0
  if (!meaningful && opts.apiKey !== null) {
    const llm = await llmInterpret(`${email.subject || ''}\n${email.text || ''}`, opts)
    if (llm && Object.keys(llm.patch).length) {
      return { ...llm, unparsed: grammar.unparsed, validated: validateAll(llm.patch) }
    }
  }
  return { ...grammar, validated: validateAll(grammar.patch) }
}

export function validateAll(patch) {
  const ok = {}
  const rejected = []
  for (const [k, v] of Object.entries(patch)) {
    const r = validateChange(k, v)
    if (r.ok) ok[k] = r.value
    else rejected.push({ key: k, value: v, error: r.error })
  }
  return { ok, rejected }
}

export function describeChanges(applied) {
  return applied
    .map((c) => `${c.key}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}`)
    .join('; ')
}
