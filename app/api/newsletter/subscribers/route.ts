export const runtime = 'edge'
// app/api/newsletter/subscribers/route.ts
// Lists newsletter subscribers for Settings → Newsletter.
// Source of truth: Supabase `audience_leads` (filled by the tv-tracker.js "Stay updated" popup).
// Admin sees every site; publishers see only leads from their own sites.
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { allowedHosts, hostOf, loadSubscribers, serviceClient } from '@/lib/newsletter'

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const hosts = await allowedHosts(user.id, user.email)
  const site = hostOf(new URL(req.url).searchParams.get('site'))

  try {
    const subscribers = await loadSubscribers(hosts, site || undefined)
    // Per-site counts (within what this user may see) for the site filter.
    const all = site ? await loadSubscribers(hosts) : subscribers
    const bySite: Record<string, { total: number; active: number }> = {}
    for (const s of all) {
      const k = s.source_host || 'unknown'
      bySite[k] = bySite[k] || { total: 0, active: 0 }
      bySite[k].total++
      if (s.is_active) bySite[k].active++
    }
    return NextResponse.json({
      subscribers,
      sites: Object.entries(bySite).map(([host, c]) => ({ host, ...c })).sort((a, b) => b.total - a.total),
      is_admin: hosts === null,
      email_configured: !!process.env.RESEND_API_KEY,
    })
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Could not load subscribers' }, { status: 500 })
  }
}

// Manually add a subscriber (admin, or a publisher for one of their own sites).
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { email, name, site } = await req.json().catch(() => ({}))
  const clean = String(email || '').toLowerCase().trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return NextResponse.json({ error: 'Valid email required' }, { status: 400 })

  const hosts = await allowedHosts(user.id, user.email)
  const host = hostOf(site)
  if (!host) return NextResponse.json({ error: 'Site required' }, { status: 400 })
  if (hosts !== null && !hosts.includes(host)) return NextResponse.json({ error: 'Not your site' }, { status: 403 })

  const { error } = await serviceClient().from('audience_leads').upsert({
    fingerprint: `manual_${Date.now().toString(36)}`, // column may be NOT NULL; manual adds have no browser fingerprint
    email: clean, name: name || null, source_site: `https://${host}`, opted_in: true,
  }, { onConflict: 'email' })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true }, { status: 201 })
}
