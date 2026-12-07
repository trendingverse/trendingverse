export const runtime = 'edge'
// app/api/newsletter/send/route.ts
// Sends a newsletter from Settings → Newsletter via Resend.
//   { subject, preview_text?, html, site?, test?: true }
// test=true sends ONE copy to the logged-in user only.
// Every email carries a personal unsubscribe link + List-Unsubscribe headers.
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { allowedHosts, escapeHtml, FROM_EMAIL, hostOf, loadSubscribers, unsubscribeUrl } from '@/lib/newsletter'

const MAX_PER_SEND = 5000

function wrap(html: string, preview: string, siteLabel: string, unsub: string) {
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preview)}</span>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 0"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden">
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.6;color:#111">${html}</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #eee;font-size:12px;color:#777;line-height:1.5">
You're receiving this because you subscribed on ${escapeHtml(siteLabel)}.<br>
<a href="${unsub}" style="color:#777">Unsubscribe</a> — one click, no login needed.
</td></tr></table></td></tr></table></body></html>`
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const RESEND_API_KEY = process.env.RESEND_API_KEY
  if (!RESEND_API_KEY) {
    return NextResponse.json({
      error: 'Email sending is not set up: add RESEND_API_KEY (and a verified FROM_EMAIL domain in Resend) to the Cloudflare Pages environment variables.',
    }, { status: 503 })
  }

  const { subject, preview_text, html, site, test } = await req.json().catch(() => ({}))
  if (!subject || !html) return NextResponse.json({ error: 'Subject and body are required' }, { status: 400 })

  const hosts = await allowedHosts(user.id, user.email)
  const siteHost = hostOf(site)
  if (siteHost && hosts !== null && !hosts.includes(siteHost)) {
    return NextResponse.json({ error: 'Not your site' }, { status: 403 })
  }

  let recipients: { email: string; site: string }[]
  if (test) {
    recipients = [{ email: user.email!, site: siteHost || 'TrendingVerse' }]
  } else {
    const subs = (await loadSubscribers(hosts, siteHost || undefined)).filter(s => s.is_active)
    recipients = subs.slice(0, MAX_PER_SEND).map(s => ({ email: s.email, site: s.source_host || 'TrendingVerse' }))
  }
  if (recipients.length === 0) return NextResponse.json({ error: 'No active subscribers to send to' }, { status: 400 })

  let sent = 0
  let failed = 0
  const errors: string[] = []
  for (let i = 0; i < recipients.length; i += 100) {
    const chunk = recipients.slice(i, i + 100)
    const payload = await Promise.all(chunk.map(async r => {
      const unsub = await unsubscribeUrl(r.email)
      return {
        from: `TrendingVerse <${FROM_EMAIL}>`,
        to: [r.email],
        subject: test ? `[TEST] ${subject}` : subject,
        html: wrap(String(html), String(preview_text || ''), r.site, unsub),
        headers: {
          'List-Unsubscribe': `<${unsub}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }
    }))
    const res = await fetch('https://api.resend.com/emails/batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res.ok) {
      sent += chunk.length
    } else {
      failed += chunk.length
      const t = await res.text().catch(() => '')
      if (errors.length < 3) errors.push(`${res.status}: ${t.slice(0, 200)}`)
    }
  }

  return NextResponse.json({
    ok: failed === 0,
    test: !!test,
    sent,
    failed,
    capped: !test && recipients.length === MAX_PER_SEND,
    errors,
  }, { status: failed && !sent ? 502 : 200 })
}
