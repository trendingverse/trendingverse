// lib/event-log.ts
// Reliable ad-event logging on Cloudflare Pages (edge runtime).
//
// Why: the ad routes used `admin.from('mediation_events').insert(row).then(() => {}, () => {})`
// and returned immediately. On Cloudflare, un-awaited work is cut off once the response
// is sent, so most events never reached Supabase and /admin/reports showed nothing.
// Errors were also swallowed, so a missing column (ad server v4 migration not applied)
// silently dropped every row.
import { getRequestContext } from '@cloudflare/next-on-pages'

/** Keep a promise running after the response is returned (waitUntil); await it if not on Cloudflare. */
export async function runAfterResponse(p: Promise<unknown>): Promise<void> {
  try {
    const ctx = getRequestContext()?.ctx
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(p.catch(() => {}))
      return
    }
  } catch {
    // not running on Cloudflare (local dev / next build) — fall through
  }
  await p.catch(() => {})
}

const BASE_COLS = ['fingerprint', 'site_url', 'position', 'partner_slug', 'event_type'] as const

/**
 * Insert one mediation_events row. If the insert fails because newer (v4) columns
 * don't exist in the database yet, retry with the base columns so the event is kept.
 */
export async function insertMediationEvent(admin: any, row: Record<string, any>): Promise<{ ok: boolean; error?: string }> {
  const { error } = await admin.from('mediation_events').insert(row)
  if (!error) return { ok: true }
  const base: Record<string, any> = {}
  for (const k of BASE_COLS) if (k in row) base[k] = row[k]
  const retry = await admin.from('mediation_events').insert(base)
  if (!retry.error) return { ok: true, error: `full row failed (${error.message}); saved base columns` }
  console.error('mediation_events insert failed:', error.message, '| base retry:', retry.error.message)
  return { ok: false, error: retry.error.message }
}

/** Fire-and-keep: log an event without delaying the ad response, but make sure it completes. */
export function logMediationEvent(admin: any, row: Record<string, any>): Promise<void> {
  return runAfterResponse(insertMediationEvent(admin, row))
}
