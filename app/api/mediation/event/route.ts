export const runtime = 'edge'
// app/api/mediation/event/route.ts  — v2.0
// ══════════════════════════════════════════════════════════════════
// Receives ad events from tv-universal-ads.js and stores them with
// server-side geo enrichment (Cloudflare edge headers) + device signals.
//
// event_type values:
//   impression  — ad code injected and detected as filled
//   viewable    — IAB standard: ≥50% in view for ≥1 continuous second
//   click       — any click within the slot container
//   nofill      — network partner returned no creative
//   unfilled    — all waterfall partners exhausted, slot collapsed
//   close       — user clicked the ✕ close button
// ══════════════════════════════════════════════════════════════════
import { logMediationEvent } from '@/lib/event-log'
import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServiceClient } from '@supabase/supabase-js'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
}

const VALID_EVENTS = new Set([
  'impression', 'viewable', 'click', 'nofill', 'unfilled', 'close', 'fill', 'request',
])

export async function OPTIONS() {
  return new NextResponse(null, { status: 200, headers: CORS })
}

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}))
  const eventType = String(b.event_type || '').trim()
  if (!eventType || !VALID_EVENTS.has(eventType)) {
    return NextResponse.json({ ok: false, error: 'invalid event_type' }, { headers: CORS })
  }

  // ── Geo enrichment from Cloudflare edge headers ──────────────────
  // These headers are injected by Cloudflare on every request at the edge.
  // The client never sends geo — it comes from the network layer.
  const geoCountry =
    req.headers.get('cf-ipcountry') ||          // Cloudflare Pages / Workers
    req.headers.get('x-vercel-ip-country') ||   // Vercel
    req.headers.get('x-country-code') ||
    null

  const geoCity =
    req.headers.get('cf-ipcity') ||
    req.headers.get('x-vercel-ip-city') ||
    null

  const geoRegion =
    req.headers.get('cf-ipcontinent') ||
    req.headers.get('x-vercel-ip-country-region') ||
    null

  // ISP / connection type (Cloudflare Enterprise headers, may be absent)
  const isp = req.headers.get('cf-isp') || null
  const connType = req.headers.get('cf-device-type') || null  // 'mobile'|'desktop'|'tablet'

  // Client IP (never stored verbatim — only for internal debug; anonymised below)
  const rawIp =
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    null
  // Anonymise: keep first 3 octets for IPv4 (e.g. 1.2.3.0), drop last octet
  const ip = rawIp
    ? rawIp.includes(':')
      ? rawIp.split(':').slice(0, 4).join(':') + '::'   // IPv6 — keep /64
      : rawIp.split('.').slice(0, 3).join('.') + '.0'   // IPv4 — /24
    : null

  // ── Device signals (sent by tag, server validates/uses) ──────────
  const deviceType = connType ||          // CF header wins if present
    String(b.device_type || '').trim() || null
  const screenWidth = parseInt(b.screen_width, 10) || null
  const lang = String(b.lang || '').slice(0, 10) || null
  const tz = String(b.tz || '').slice(0, 60) || null

  // ── Normalise site_url ───────────────────────────────────────────
  const siteUrl = String(b.site_url || '')
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '')
    .toLowerCase()
    .slice(0, 200) || null

  // ── Validate ad_unit_id as UUID ──────────────────────────────────
  const adUnitId =
    b.ad_unit_id && /^[0-9a-f-]{36}$/i.test(String(b.ad_unit_id))
      ? String(b.ad_unit_id)
      : null

  const row = {
    fingerprint: String(b.fingerprint || '').slice(0, 100) || null,
    site_url: siteUrl,
    position: String(b.position || '').slice(0, 60) || null,
    partner_slug: String(b.partner_slug || '').slice(0, 60) || null,
    event_type: eventType,
    slot_id: String(b.slot_id || '').slice(0, 60) || null,
    ad_unit_id: adUnitId,
    viewable_ms: parseInt(b.viewable_ms, 10) || null,
    // Geo (server-sourced)
    geo_country: geoCountry,
    geo_city: geoCity,
    geo_region: geoRegion,
    // Device (client-sourced, CF wins if available)
    device_type: deviceType,
    screen_width: screenWidth,
    lang,
    tz,
    isp,
    ip_anon: ip,
  }

  const admin = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY || '')!
  )

  // Don't block the response, but make sure the insert completes (waitUntil on Cloudflare)
  await logMediationEvent(admin, row)

  return NextResponse.json({ ok: true }, { headers: CORS })
}
