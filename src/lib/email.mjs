import nodemailer from 'nodemailer'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { log } from './util.mjs'

export function emailConfigured() {
  return Boolean(process.env.SMTP_USER && process.env.SMTP_PASS)
}

export function fromAddress() {
  return process.env.PILOT_FROM || process.env.SMTP_USER || 'pilot@localhost'
}

export function makeTransport() {
  const port = Number(process.env.SMTP_PORT || 465)
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  })
}

export async function sendEmail({ to, subject, text, html, replyTo }) {
  if (!emailConfigured()) {
    log('email', `SMTP not configured; would have sent "${subject}" to ${to}`)
    return { sent: false, reason: 'smtp-not-configured' }
  }
  const transport = makeTransport()
  const info = await transport.sendMail({
    from: fromAddress(),
    to,
    subject,
    text,
    html,
    replyTo: replyTo || undefined,
  })
  log('email', `sent "${subject}" to ${to}`, { messageId: info.messageId })
  return { sent: true, messageId: info.messageId }
}

/**
 * Read inbound mail. Only messages from the pilot's allowlist can change
 * conditions; everything else is recorded as "seen, not acted on".
 */
export async function fetchInbound({ sinceDays = 3, allowlist = [], seenUids = [] } = {}) {
  if (!process.env.IMAP_USER || !process.env.IMAP_PASS) {
    return { configured: false, messages: [] }
  }
  const client = new ImapFlow({
    host: process.env.IMAP_HOST || 'imap.gmail.com',
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: { user: process.env.IMAP_USER, pass: process.env.IMAP_PASS },
    logger: false,
    connectionTimeout: 20000,
    socketTimeout: 30000,
  })
  // an 'error' event with no listener kills the process after a long hang
  client.on('error', (e) => log('email', `imap error: ${e.message}`))
  const messages = []
  await client.connect()
  try {
    const lock = await client.getMailboxLock('INBOX')
    try {
      const since = new Date(Date.now() - sinceDays * 864e5)
      // only the allowlisted senders are ever downloaded: the rest of the inbox is not ours to read
      const uids = new Set()
      for (const addr of allowlist) for (const u of (await client.search({ since, from: addr }, { uid: true })) || []) uids.add(u)
      const wanted = [...uids].filter((u) => !seenUids.includes(String(u)))
      if (!wanted.length) return { configured: true, messages }
      for await (const msg of client.fetch(wanted, { envelope: true, source: true, uid: true }, { uid: true })) {
        const uid = String(msg.uid)
        const parsed = await simpleParser(msg.source)
        const from = (parsed.from?.value?.[0]?.address || '').toLowerCase()
        messages.push({
          uid,
          from,
          from_name: parsed.from?.value?.[0]?.name || '',
          subject: parsed.subject || '',
          text: parsed.text || '',
          date: parsed.date ? parsed.date.toISOString() : new Date().toISOString(),
          message_id: parsed.messageId || null,
          allowed: allowlist.map((a) => a.toLowerCase()).includes(from),
        })
      }
    } finally {
      lock.release()
    }
  } finally {
    await client.logout().catch(() => {})
  }
  log('email', `read ${messages.length} new messages`)
  return { configured: true, messages }
}
