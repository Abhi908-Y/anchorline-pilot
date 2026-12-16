import { money, pct, round, istStamp } from './util.mjs'

function fmtDate(session) {
  const d = new Date(`${session}T12:00:00Z`)
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/**
 * The evening email Karthik reads before the US open. It always says what was
 * done, why, what happened to earlier trades, and what it cost to run. On a
 * quiet day it says that too, and why nothing met the bar.
 */
/** A weak or wrong reason is said plainly, never presented as a strong one. */
function reasonNotes(t) {
  const out = []
  if (t.reason?.attribution === 'mis-attributed') out.push(`   CORRECTION: ${t.reason.correction}`)
  if (t.reason?.caveat) out.push(`   Caveat: ${t.reason.caveat}`)
  return out
}

export function composeReport(state, { session, dryRun = false } = {}) {
  const p = state.portfolio
  const closedToday = state.trades.filter((t) => t.status === 'closed' && t.exit?.session === session)
  const openedToday = state.trades.filter((t) => t.entry?.session === session)
  const openTrades = state.trades.filter((t) => t.status === 'open')
  const quiet = openedToday.length === 0 && closedToday.length === 0
  const day = fmtDate(session)

  const lines = []
  const tag = dryRun ? '[REHEARSAL] ' : ''
  const subject = quiet
    ? `${tag}Anchorline pilot, ${day}: no trades, portfolio ${money(p.equity)} (${p.return_pct >= 0 ? '+' : ''}${pct(p.return_pct)})`
    : `${tag}Anchorline pilot, ${day}: ${openedToday.length} opened, ${closedToday.length} closed, portfolio ${money(p.equity)} (${p.return_pct >= 0 ? '+' : ''}${pct(p.return_pct)})`

  lines.push(`Anchorline Capital, news-driven pilot`)
  lines.push(`Session: ${day} (US open 9:30 am ET / 8:00 pm IST)`)
  lines.push('')
  lines.push(`Portfolio ${money(p.equity)}, ${p.return_pct >= 0 ? '+' : ''}${pct(p.return_pct)} since ${state.pilot.start} (${money(p.total_pnl)}).`)
  const queued = openedToday.filter((t) => !p.positions.some((x) => x.symbol === t.symbol));
  if (queued.length && p.open_positions === 0) {
    lines.push(`Cash ${money(p.cash)}. ${queued.length} order${queued.length === 1 ? '' : 's'} queued for the 9:30 am ET open: ${queued.map((t) => t.symbol).join(', ')}.`)
  } else {
    lines.push(`Cash ${money(p.cash)} (${pct(p.cash_pct)}), ${p.open_positions} open position${p.open_positions === 1 ? '' : 's'}. Day change ${p.day_pnl >= 0 ? '+' : ''}${money(p.day_pnl)}.`)
  }
  lines.push('')

  if (quiet) {
    lines.push('Nothing was bought or sold today.')
    const best = (state.today?.decisions || []).filter((d) => d.action === 'skip').sort((a, b) => (b.confidence || 0) - (a.confidence || 0))[0]
    if (best) {
      lines.push(`Why: ${state.today.events_scanned} news items were scanned, ${best.reason || 'the best candidate did not clear the bar'}.`)
      lines.push(`The strongest candidate was ${best.symbol} on "${best.headline}" (${(best.confidence * 100).toFixed(0)}% confidence, gate is ${(state.conditions.min_confidence * 100).toFixed(0)}%).`)
    } else {
      lines.push(`Why: ${state.today?.events_scanned || 0} news items were scanned and none was a tradeable event on a name in the universe.`)
    }
    lines.push('A trade without a checkable reason is worse than no trade, so the system passed.')
    lines.push('')
  }

  if (openedToday.length) {
    lines.push(`Bought today (${openedToday.length})`)
    openedToday.forEach((t, i) => {
      lines.push(`${i + 1}. ${t.symbol} (${t.name}): ${t.qty} shares at ${money(t.entry.price)} = ${money(t.qty * t.entry.price)} (${pct((t.qty * t.entry.price) / p.equity)} of equity)`)
      lines.push(`   Why: ${t.reason.text}`)
      lines.push(...reasonNotes(t))
      lines.push(`   Order: ${t.entry.order_id ? `Alpaca paper order ${t.entry.order_id}` : 'recorded'}, queued for the 9:30 am ET open.`)
      lines.push(`   Source: ${t.reason.url}`)
    })
    lines.push('')
  }

  if (closedToday.length) {
    lines.push(`Sold today (${closedToday.length})`)
    closedToday.forEach((t, i) => {
      lines.push(`${i + 1}. ${t.symbol}: ${t.qty} shares ${money(t.entry.price)} -> ${money(t.exit.price)} = ${t.pnl >= 0 ? '+' : ''}${money(t.pnl)} (${t.pnl_pct >= 0 ? '+' : ''}${pct(t.pnl_pct)}) after ${t.hold_days ?? '?'} day(s). Exit: ${t.exit.reason}`)
      lines.push(`   Original reason: "${t.reason.headline}" (${t.reason.source_name})`)
      lines.push(...reasonNotes(t))
    })
    lines.push('')
  }

  if (openTrades.length) {
    lines.push('Still open')
    for (const t of openTrades) {
      const pos = p.positions.find((x) => x.symbol === t.symbol)
      const note = reasonNotes(t)
      if (!pos) {
        lines.push(`- ${t.symbol}: order queued for the open, entry recorded at ${money(t.entry.price)}. The holding clock starts on the session it fills, and the pilot exits on the following session at the latest.`)
      } else {
        lines.push(`- ${t.symbol}: ${pos.pnl_pct >= 0 ? '+' : ''}${pct(pos.pnl_pct)} since entry, session ${pos.held_trading_days ?? '?'} of ${state.conditions.max_hold_trading_days}, exit by ${pos.exit_due_session || 'next session'}.`)
      }
      lines.push(...note.map((l) => l.replace(/^   /, '  ')))
    }
    lines.push('')
  }

  lines.push('What the system learned about its sources')
  const withTrades = state.sources.filter((s) => s.trades > 0)
  if (withTrades.length) {
    for (const s of withTrades) lines.push(`- ${s.name}: weight ${s.weight.toFixed(2)}, ${s.wins}/${s.trades} good calls, avg excess ${s.avg_excess >= 0 ? '+' : ''}${(s.avg_excess * 100).toFixed(2)}pp`)
  } else {
    lines.push('- No closed trades yet, so every source still carries its starting weight. Weights move only on realised outcomes.')
  }
  lines.push('')

  if (state.conditions_log?.length) {
    const last = state.conditions_log.slice(-1)[0]
    lines.push(`Condition change on file: ${last.at.slice(0, 16).replace('T', ' ')} UTC from ${last.from || last.source}: ${last.applied.map((a) => `${a.key} ${JSON.stringify(a.before)} -> ${JSON.stringify(a.after)}`).join('; ')}`)
    if (last.rejected?.length) lines.push(`Rejected as out of range: ${last.rejected.map((r) => `${r.key} (${r.error})`).join('; ')}`)
    lines.push('')
  }

  lines.push(`Running cost: ${money(state.cost.per_day)} today, ${money(state.cost.total)} to date.`)
  lines.push(`Rules in force: position cap ${pct(state.conditions.max_position_pct, 1)}, cash floor ${pct(state.conditions.min_cash_pct, 0)}, hold at most ${state.conditions.max_hold_trading_days} trading days, ${state.conditions.trading_enabled ? 'trading enabled' : 'TRADING PAUSED'}.`)
  lines.push('')
  lines.push(`Completed trades so far: ${state.stats.completed} (win rate ${state.stats.win_rate === null ? 'n/a' : pct(state.stats.win_rate, 0)}).`)
  lines.push('')
  lines.push('Anchorline pilot, automated report')

  return { subject, text: lines.join('\n'), html: toHtml(lines, state, { quiet, openedToday, closedToday }) }
}

function toHtml(lines, state, { quiet }) {
  const rows = lines
    .map((l) => {
      if (!l.trim()) return '<div style="height:10px"></div>'
      if (/^(Bought today|Sold today|Still open|What the system learned|Anchorline Capital)/.test(l)) {
        return `<h3 style="margin:18px 0 6px;font:600 15px/1.4 -apple-system,Segoe UI,sans-serif;color:#0f172a">${esc(l)}</h3>`
      }
      const linked = l.replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" style="color:#1d4ed8">$1</a>')
      return `<p style="margin:4px 0;font:14px/1.55 -apple-system,Segoe UI,sans-serif;color:#1f2937">${linked.replace(/^(\s+)/, (m) => '&nbsp;'.repeat(m.length))}</p>`
    })
    .join('\n')
  return `<!doctype html><html><body style="margin:0;background:#f8fafc">
  <div style="max-width:640px;margin:0 auto;padding:24px">
    <div style="border:1px solid #e2e8f0;border-radius:14px;background:#fff;padding:22px 24px">
      <div style="font:600 12px/1 ui-sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#64748b">Anchorline Capital · pilot report</div>
      <h2 style="margin:6px 0 2px;font:600 20px/1.3 -apple-system,Segoe UI,sans-serif;color:#0f172a">${esc(state.session)}</h2>
      <div style="font:14px/1.5 -apple-system,Segoe UI,sans-serif;color:#475569">${quiet ? 'No trades today, and why.' : 'What the system did and why.'}</div>
      <hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0">
      ${rows}
    </div>
    <div style="text-align:center;font:12px/1.5 ui-sans-serif;color:#94a3b8;margin-top:14px">Automated report from the Anchorline pilot. Paper account, no real money.</div>
  </div></body></html>`
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
