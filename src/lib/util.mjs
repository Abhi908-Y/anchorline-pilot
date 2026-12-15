import { promises as fs, readFileSync } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const ROOT = process.cwd()

export const nowIso = () => new Date().toISOString()
export const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16)
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
export const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d

export async function readJson(p, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(path.resolve(ROOT, p), 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw e
  }
}

export async function writeJson(p, obj) {
  const abs = path.resolve(ROOT, p)
  await fs.mkdir(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(obj, null, 2))
  await fs.rename(tmp, abs)
}

export async function appendJsonl(p, obj) {
  const abs = path.resolve(ROOT, p)
  await fs.mkdir(path.dirname(abs), { recursive: true })
  await fs.appendFile(abs, `${JSON.stringify(obj)}\n`)
}

export async function readJsonl(p) {
  try {
    const raw = await fs.readFile(path.resolve(ROOT, p), 'utf8')
    return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}

export async function fetchText(url, { headers = {}, timeoutMs = 20000, retries = 2, method = 'GET', body } = {}) {
  let lastErr
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        method,
        body,
        headers: {
          'user-agent': 'AnchorlinePilot/1.0 (research pilot; contact squad_1@pg27.mesaschool.co)',
          accept: '*/*',
          ...headers,
        },
        signal: ac.signal,
        redirect: 'follow',
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new Error(`HTTP ${res.status} ${res.statusText} for ${url} :: ${text.slice(0, 200)}`)
      }
      return await res.text()
    } catch (e) {
      lastErr = e
      if (attempt < retries) await sleep(600 * (attempt + 1))
    } finally {
      clearTimeout(t)
    }
  }
  throw lastErr
}

export async function fetchJson(url, opts) {
  const txt = await fetchText(url, opts)
  return JSON.parse(txt)
}

export function log(scope, msg, extra) {
  const tail = extra === undefined ? '' : ` ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`
  console.log(`[${nowIso()}] ${scope} :: ${msg}${tail}`)
}

/** YYYY-MM-DD in US/Eastern (the session calendar that governs the pilot). */
export function etDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
}

export function istStamp(d = new Date()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
  }).format(d)
}

export function pct(v, d = 2) {
  return `${(v * 100).toFixed(d)}%`
}

export function money(v) {
  return `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * Minimal .env loader, so a local run reads the same file the README documents.
 * On GitHub Actions the values come from repository secrets and this is a no-op.
 */
export function loadDotEnv(file = '.env') {
  try {
    const raw = readFileSync(path.resolve(ROOT, file), 'utf8')
    for (const line of raw.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/)
      if (!m) continue
      const key = m[1]
      let val = m[2].trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1)
      if (process.env[key] === undefined) process.env[key] = val
    }
  } catch { /* no .env: fine, env vars come from the environment */ }
}
