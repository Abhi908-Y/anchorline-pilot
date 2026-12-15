import { readJson, writeJson, appendJsonl, readJsonl, clamp } from './util.mjs'

export const PILOT_PATH = 'config/pilot.json'
export const CONDITIONS_LOG = 'config/conditions-log.jsonl'

/**
 * Every key an email is allowed to change, with the range we will accept.
 * A change outside the range is rejected and reported, never silently clamped.
 */
export const CONDITION_SCHEMA = {
  max_position_pct: { type: 'pct', min: 0.005, max: 0.10, label: 'largest single position as share of portfolio' },
  min_cash_pct: { type: 'pct', min: 0.0, max: 0.9, label: 'cash floor as share of portfolio' },
  max_open_positions: { type: 'int', min: 1, max: 40, label: 'maximum number of open positions' },
  max_hold_trading_days: { type: 'int', min: 1, max: 10, label: 'maximum trading days a position may be held' },
  exit_after_trading_days: { type: 'int', min: 1, max: 10, label: 'the session on which the pilot exits a position' },
  max_new_positions_per_day: { type: 'int', min: 0, max: 20, label: 'maximum new positions opened per session' },
  min_confidence: { type: 'pct', min: 0, max: 0.95, label: 'minimum confidence required to trade' },
  stop_loss_pct: { type: 'pct', min: 0.005, max: 0.5, label: 'stop-loss distance' },
  take_profit_pct: { type: 'pct', min: 0.005, max: 1.0, label: 'take-profit distance' },
  source_weight_floor: { type: 'pct', min: 0, max: 1, label: 'lowest weight a source can be down-weighted to' },
  trading_enabled: { type: 'bool', label: 'whether the pilot may open new positions' },
  excluded_symbols: { type: 'list', label: 'symbols the pilot must not trade' },
  allowed_sectors: { type: 'list', label: 'if set, only these sectors may be traded' },
  allowed_event_types: { type: 'list', label: 'news event types the pilot may trade on' },
}

export async function loadPilot() {
  const cfg = await readJson(PILOT_PATH)
  if (!cfg) throw new Error('config/pilot.json is missing')
  return cfg
}

export function validateChange(key, value) {
  const spec = CONDITION_SCHEMA[key]
  if (!spec) return { ok: false, error: `unknown condition "${key}"` }
  if (spec.type === 'pct' || spec.type === 'int') {
    const n = Number(value)
    if (!Number.isFinite(n)) return { ok: false, error: `${key} needs a number, got "${value}"` }
    if (n < spec.min || n > spec.max) {
      return { ok: false, error: `${key} must be between ${spec.min} and ${spec.max} (asked for ${n})` }
    }
    return { ok: true, value: spec.type === 'int' ? Math.round(n) : n }
  }
  if (spec.type === 'bool') {
    const b = value === true || value === 'true' || value === 'yes' || value === 'on'
    return { ok: true, value: b }
  }
  if (spec.type === 'list') {
    const arr = Array.isArray(value) ? value : String(value).split(/[,;\s]+/).filter(Boolean)
    return { ok: true, value: arr.map((s) => String(s).trim().toUpperCase()).filter(Boolean) }
  }
  return { ok: false, error: `unsupported condition type for ${key}` }
}

/**
 * Apply a validated patch, persist it, and append an audit record that names
 * the email it came from and the sentence that justified it.
 */
export async function applyChanges(patch, meta = {}) {
  const cfg = await loadPilot()
  const applied = []
  const rejected = []
  for (const [key, value] of Object.entries(patch)) {
    const v = validateChange(key, value)
    if (!v.ok) {
      rejected.push({ key, value, error: v.error })
      continue
    }
    const before = cfg[key]
    cfg[key] = v.value
    applied.push({ key, before, after: v.value })
  }
  if (applied.length) {
    cfg.version = (cfg.version || 1) + 1
    cfg.updated_at = new Date().toISOString()
    cfg.updated_by = meta.source || 'system'
    await writeJson(PILOT_PATH, cfg)
    await appendJsonl(CONDITIONS_LOG, {
      at: new Date().toISOString(),
      source: meta.source || 'system',
      from: meta.from || null,
      email_id: meta.email_id || null,
      subject: meta.subject || null,
      quote: meta.quote || null,
      applied,
      rejected,
    })
  }
  return { applied, rejected, config: cfg }
}

export async function conditionsHistory() {
  return readJsonl(CONDITIONS_LOG)
}

export function summariseConditions(cfg) {
  return [
    `Position cap ${(cfg.max_position_pct * 100).toFixed(1)}%`,
    `Cash floor ${(cfg.min_cash_pct * 100).toFixed(0)}%`,
    `Max ${cfg.max_open_positions} open positions`,
    `Hold at most ${cfg.max_hold_trading_days} trading days`,
    `Max ${cfg.max_new_positions_per_day} new positions/day`,
    `Confidence gate ${(cfg.min_confidence * 100).toFixed(0)}%`,
    cfg.trading_enabled ? 'Trading enabled' : 'Trading PAUSED',
  ]
}
