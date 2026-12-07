export const runtime = 'edge'
// app/api/mediation/diag/route.ts — admin-only health check for ad-event logging.
// GET → latest event time + row counts (last 24h / 7d) for mediation_events and tv_ad_stats,
// and a live test: inserts one 'diag' event the same way the ad server does, then deletes it.
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { insertMediationEvent } from '@/lib/event-log'

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'khan.khan.yusuf@gmail.com'

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user || user.email !== ADMIN_EMAIL) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const admin = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY || '')!
  )
  const day = new Date(Date.now() - 864e5).toISOString()
  const week = new Date(Date.now() - 7 * 864e5).toISOString()
  const weekDate = week.slice(0, 10)

  const count = async (table: string, col: string, since: string) => {
    const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true }).gte(col, since)
    return error ? `error: ${error.message}` : count
  }
  const latest = async (table: string, col: string) => {
    const { data, error } = await admin.from(table).select(col).order(col, { ascending: false }).limit(1)
    return error ? `error: ${error.message}` : (data?.[0] as any)?.[col] ?? null
  }

  const marker = `diag_${Date.now()}`
  const test = await insertMediationEvent(admin, {
    fingerprint: marker, site_url: 'diag.local', position: 'diag', partner_slug: null, event_type: 'diag', slot_id: 'diag',
  })
  await admin.from('mediation_events').delete().eq('fingerprint', marker)

  return NextResponse.json({
    mediation_events: {
      latest: await latest('mediation_events', 'created_at'),
      last_24h: await count('mediation_events', 'created_at', day),
      last_7d: await count('mediation_events', 'created_at', week),
      test_insert: test,
    },
    tv_ad_stats: {
      latest_day: await latest('tv_ad_stats', 'd'),
      rows_last_7d: await count('tv_ad_stats', 'd', weekDate),
    },
    plugin_events_legacy: { latest: await latest('plugin_events', 'created_at') },
    partner_revenue: { latest_day: await latest('partner_revenue', 'revenue_date') },
  })
}
