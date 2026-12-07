export const runtime = 'edge'
// app/api/newsletter/unsubscribe/route.ts
// One-click unsubscribe for CMS newsletter emails.
//   GET  ?e=<email>&t=<token>  -> confirmation page (link in the email footer)
//   POST ?e=<email>&t=<token>  -> RFC 8058 one-click (mail clients' "Unsubscribe" button)
import { NextRequest, NextResponse } from 'next/server'
import { escapeHtml, serviceClient, unsubscribeToken } from '@/lib/newsletter'

async function unsubscribe(req: NextRequest): Promise<{ ok: boolean; email: string }> {
  const sp = new URL(req.url).searchParams
  const email = String(sp.get('e') || '').toLowerCase().trim()
  const token = String(sp.get('t') || '')
  if (!email || !token || token !== (await unsubscribeToken(email))) return { ok: false, email }

  const admin = serviceClient()
  const { error } = await admin.from('audience_leads').update({ opted_in: false }).eq('email', email)
  await admin.from('audience_profiles').update({ is_subscribed: false }).eq('email', email)
  return { ok: !error, email }
}

function page(title: string, msg: string, status = 200) {
  return new NextResponse(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;background:#f4f4f5;margin:0;padding:48px 16px">
<div style="max-width:440px;margin:0 auto;background:#fff;border-radius:12px;padding:28px;text-align:center">
<h1 style="font-size:20px;margin:0 0 10px;color:#111">${title}</h1><p style="color:#555;font-size:15px;line-height:1.5;margin:0">${msg}</p></div></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  )
}

export async function GET(req: NextRequest) {
  const r = await unsubscribe(req)
  return r.ok
    ? page('You’re unsubscribed', `${escapeHtml(r.email)} won’t receive these newsletters any more.`)
    : page('Link not valid', 'This unsubscribe link is invalid or has expired. Reply to any of our emails and we’ll remove you.', 400)
}

export async function POST(req: NextRequest) {
  const r = await unsubscribe(req)
  return NextResponse.json({ ok: r.ok }, { status: r.ok ? 200 : 400 })
}
