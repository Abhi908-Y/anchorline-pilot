#!/usr/bin/env node
/**
 * One-shot GitHub setup once the fine-grained token exists.
 *
 *   GITHUB_TOKEN_FILE=/home/sandbox/.vault/<...>/password \
 *   GITHUB_REPO=owner/anchorline-pilot node scripts/github-setup.mjs
 *
 * Does four things, each idempotent: verify the token and repo, push this
 * checkout to main, turn on Pages, and set the Actions secrets it can (Alpaca
 * keys from the vault, SMTP values from the environment). It never prints a
 * secret.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const token = readFileSync(process.env.GITHUB_TOKEN_FILE, 'utf8').trim()
const repo = process.env.GITHUB_REPO
if (!repo || !repo.includes('/')) throw new Error('set GITHUB_REPO=owner/name')
const api = async (path, init = {}) => {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'anchorline-pilot', ...(init.headers || {}) },
  })
  const text = await res.text()
  let body = null
  try { body = text ? JSON.parse(text) : null } catch { body = { raw: text } }
  return { status: res.status, body }
}

const me = await api('/user')
if (me.status !== 200) throw new Error(`token rejected (${me.status}): ${JSON.stringify(me.body).slice(0, 200)}`)
console.log(`token ok for ${me.body.login}`)

const info = await api(`/repos/${repo}`)
if (info.status !== 200) throw new Error(`repo ${repo} not reachable with this token (${info.status})`)
const branch = info.body.default_branch || 'main'
console.log(`repo ${repo} (default branch ${branch}, private=${info.body.private})`)

// 1. push
const remote = `https://x-access-token@github.com/${repo}.git`
try {
  execFileSync('git', ['remote', 'remove', 'origin'], { stdio: 'ignore' })
} catch {}
execFileSync('git', ['remote', 'add', 'origin', remote], { stdio: 'inherit' })
execFileSync('git', ['add', '-A'], { stdio: 'inherit' })
try {
  execFileSync('git', ['-c', 'user.email=pilot@anchorline.local', '-c', 'user.name=Anchorline pilot', 'commit', '-m', 'state: pre-open'], { stdio: 'inherit' })
} catch { /* nothing to commit */ }
execFileSync('git', ['push', '-u', 'origin', `HEAD:${branch}`], { stdio: 'inherit' })
console.log(`pushed to ${branch}`)

// 2. Pages
const pages = await api(`/repos/${repo}/pages`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ source: { branch, path: '/' } }),
})
if (pages.status === 201 || pages.status === 204) console.log('Pages enabled on the repo root')
else if (pages.status === 409) console.log('Pages already enabled')
else console.log(`Pages: ${pages.status} ${JSON.stringify(pages.body).slice(0, 200)}`)
const owner = repo.split('/')[0]
console.log(`dashboard will be at https://${owner.toLowerCase()}.github.io/${repo.split('/')[1]}/`)

// 3. secrets
let sodium = null
try {
  sodium = (await import('libsodium-wrappers')).default
  await sodium.ready
} catch {
  console.log('libsodium-wrappers not installed: skipping secret upload (npm i libsodium-wrappers)')
}
const secrets = {}
if (process.env.ALPACA_API_KEY_ID) secrets.ALPACA_API_KEY_ID = process.env.ALPACA_API_KEY_ID
if (process.env.ALPACA_API_SECRET_KEY) secrets.ALPACA_API_SECRET_KEY = process.env.ALPACA_API_SECRET_KEY
if (process.env.SMTP_USER) secrets.SMTP_USER = process.env.SMTP_USER
if (process.env.SMTP_PASS) secrets.SMTP_PASS = process.env.SMTP_PASS
if (sodium) {
  const key = await api(`/repos/${repo}/actions/secrets/public-key`)
  if (key.status !== 200) {
    console.log(`cannot read the secrets public key (${key.status}); needs Actions: Read and write`)
  } else {
    for (const [name, value] of Object.entries(secrets)) {
      const bin = sodium.from_string(value)
      const sealed = sodium.crypto_box_seal(bin, sodium.from_base64(key.body.key, sodium.base64_variants.ORIGINAL))
      const res = await api(`/repos/${repo}/actions/secrets/${name}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ encrypted_value: sodium.to_base64(sealed, sodium.base64_variants.ORIGINAL), key_id: key.body.key_id }),
      })
      console.log(`secret ${name}: ${res.status === 201 || res.status === 204 ? 'set' : `failed ${res.status}`}`)
    }
  }
}
