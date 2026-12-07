// lib/newsletter.ts
// Shared helpers for the CMS newsletter (subscribers = Supabase `audience_leads`,
// filled by the "Stay updated" popup in public/tv-tracker.js).
import { createClient as createServiceClient } from '@supabase/supabase-js'

export const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'khan.khan.yusuf@gmail.com'
export const FROM_EMAIL = process.env.FROM_EMAIL || 'noreply@trendingverse.online'
// Live CMS host (same one tv-tracker.js posts leads to). Override with NEWSLETTER_BASE_URL if it moves.
export const CMS_URL = (process.env.NEWSLETTER_BASE_URL || 'https://trendingverse-pages.pages.dev').replace(/\/$/, '')

export function serviceClient() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY || '')!
  )
}

/** "https://www.Example.com/path" -> "example.com" */
export function hostOf(url: string | null | undefined): string {
  if (!url) return ''
  try {
    const u = new URL(url.includes('://') ? url : `https://${url}`)
    return u.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return String(url).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]
  }
}

/**
 * Which sites may this user see subscribers for?
 * Admin -> null (all sites). Anyone else -> the hosts of their own rows in `sites`.
 */
export async function allowedHosts(userId: string, userEmail: string | undefined): Promise<string[] | null> {
  if (userEmail && userEmail === ADMIN_EMAIL) return null
  const admin = serviceClient()
  const { data } = await admin.from('sites').select('site_url').eq('user_id', userId)
  return Array.from(new Set((data || []).map((s: any) => hostOf(s.site_url)).filter(Boolean)))
}

export interface Subscriber {
  id: string
  email: string
  name: string | null
  source_site: string
  source_host: string
  source_page: string | null
  is_active: boolean
  subscribed_at: string | null
}

/** All leads the user may see (optionally one site), newest first. */
export async function loadSubscribers(hosts: string[] | null, siteHost?: string): Promise<Subscriber[]> {
  const admin = serviceClient()
  const rows: any[] = []
  for (let page = 0; page < 50; page++) {
    const { data, error } = await admin
      .from('audience_leads')
      .select('*')
      .range(page * 1000, page * 1000 + 999)
    if (error) throw new Error(error.message)
    if (!data || data.length === 0) break
    rows.push(...data)
    if (data.length < 1000) break
  }

  const list: Subscriber[] = rows.map((r: any) => ({
    id: String(r.id ?? r.email),
    email: String(r.email || '').toLowerCase(),
    name: r.name || null,
    source_site: r.source_site || '',
    source_host: hostOf(r.source_site),
    source_page: r.source_page || null,
    is_active: r.opted_in !== false,
    subscribed_at: r.created_at || r.subscribed_at || null,
  })).filter(s => s.email.includes('@'))

  const scoped = list.filter(s =>
    (hosts === null || hosts.includes(s.source_host)) &&
    (!siteHost || s.source_host === siteHost)
  )
  scoped.sort((a, b) => String(b.subscribed_at || '').localeCompare(String(a.subscribed_at || '')))
  return scoped
}

// ── Unsubscribe tokens (HMAC-SHA256 of the email; works on the edge runtime) ──
function secret(): string {
  return process.env.NEWSLETTER_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY || 'tv-newsletter'
}

export async function unsubscribeToken(email: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret()),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(email.toLowerCase().trim()))
  return Array.from(new Uint8Array(sig)).slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('')
}

export async function unsubscribeUrl(email: string): Promise<string> {
  const t = await unsubscribeToken(email)
  return `${CMS_URL}/api/newsletter/unsubscribe?e=${encodeURIComponent(email)}&t=${t}`
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}
