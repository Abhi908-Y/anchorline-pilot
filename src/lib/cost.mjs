import { readJson, round } from './util.mjs'

/**
 * Running cost of the pilot, measured rather than guessed: token counts and
 * call counts are accumulated in state.usage each cycle and priced with
 * config/pricing.json. Everything here is a real number the committee can
 * check against the bill, which is what Karthik asked for.
 */
export async function loadPricing() {
  return readJson('config/pricing.json')
}

export function priceUsage(usage, pricing) {
  const llmIn = (usage.llm_input_tokens || 0) / 1e6 * (pricing.llm?.input_per_mtok || 0)
  const llmOut = (usage.llm_output_tokens || 0) / 1e6 * (pricing.llm?.output_per_mtok || 0)
  const days = usage.sessions || 1
  const data = (pricing.data?.per_day || 0) * days
  const compute = (pricing.compute?.per_day || 0) * days
  const hosting = (pricing.hosting?.per_day || 0) * days
  const email = (pricing.email?.per_day || 0) * days
  const total = llmIn + llmOut + data + compute + hosting + email
  return {
    per_day: round(total / days, 4),
    total: round(total, 4),
    breakdown: [
      { item: 'LLM tokens (news triage, email parsing)', usd: round(llmIn + llmOut, 4), note: `${usage.llm_input_tokens || 0} in / ${usage.llm_output_tokens || 0} out` },
      { item: 'Market data', usd: round(data, 4), note: 'Alpaca paper data feed, IEX' },
      { item: 'News and filings', usd: 0, note: 'SEC EDGAR, newswire RSS, Fed RSS: free' },
      { item: 'Compute', usd: round(compute, 4), note: `${usage.cycles || 0} cycles` },
      { item: 'Dashboard hosting', usd: round(hosting, 4), note: 'static' },
      { item: 'Email', usd: round(email, 4), note: `${usage.emails_sent || 0} sent` },
    ],
  }
}

export function blankUsage() {
  return { cycles: 0, llm_input_tokens: 0, llm_output_tokens: 0, emails_sent: 0, orders: 0, news_items: 0, sessions: 0 }
}
