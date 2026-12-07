'use client'
import { useState, useEffect } from 'react'
import toast from 'react-hot-toast'
import { APIKeysPanel } from '@/components/admin/APIKeysPanel'

interface Subscriber { id:string; email:string; name?:string|null; is_active:boolean; subscribed_at:string|null; source_host?:string; source_site?:string; source_page?:string|null }
interface Campaign { id:string; subject:string; status:string; sent_at?:string; sent_count:number; created_at:string }

export function SettingsPanel({ settings: initial, subscribers, campaigns }: {
  settings: Record<string,string>
  subscribers: Subscriber[]
  campaigns: Campaign[]
}) {
  const [settings, setSettings] = useState(initial)
  const [tab, setTab] = useState<'general'|'newsletter'|'integrations'|'apikeys'>('general')
  const [saving, setSaving] = useState(false)
  const [subs, setSubs] = useState<Subscriber[]>(subscribers)
  const [subject, setSubject] = useState('')
  const [preview, setPreview] = useState('')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  // Newsletter: real data from /api/newsletter/subscribers (Supabase audience_leads)
  const [nlSites, setNlSites] = useState<{ host: string; total: number; active: number }[]>([])
  const [nlSite, setNlSite] = useState('')
  const [nlLoading, setNlLoading] = useState(false)
  const [nlError, setNlError] = useState('')
  const [emailReady, setEmailReady] = useState<boolean | null>(null)
  const [lastSend, setLastSend] = useState('')
  const [search, setSearch] = useState('')

  async function loadSubscribers(site = nlSite) {
    setNlLoading(true); setNlError('')
    try {
      const res = await fetch('/api/newsletter/subscribers' + (site ? `?site=${encodeURIComponent(site)}` : ''))
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Could not load subscribers')
      setSubs(data.subscribers || [])
      if (!site) setNlSites(data.sites || [])
      setEmailReady(!!data.email_configured)
    } catch (e: any) {
      setNlError(e?.message || 'Could not load subscribers')
    }
    setNlLoading(false)
  }

  useEffect(() => { if (tab === 'newsletter') loadSubscribers() }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps

  function downloadCSV() {
    const rows = [['email', 'name', 'site', 'status', 'subscribed_at', 'page'], ...subs.map(s => [
      s.email, s.name || '', s.source_host || '', s.is_active ? 'active' : 'unsubscribed', s.subscribed_at || '', s.source_page || '',
    ])]
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    a.download = `subscribers${nlSite ? '-' + nlSite : ''}.csv`
    a.click()
  }

  // Load saved settings on mount
  useEffect(() => {
    fetch('/api/settings')
      .then(r => r.json())
      .then(data => {
        if (data && typeof data === 'object' && !data.error) {
          setSettings(prev => ({ ...prev, ...data }))
        }
      })
      .catch(() => {})
  }, [])

  function update(key: string, val: string) {
    setSettings(s => ({ ...s, [key]: val }))
  }

  async function saveSettings() {
    setSaving(true)
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings)
    })
    if (res.ok) toast.success('Settings saved')
    else toast.error('Save failed')
    setSaving(false)
  }

  async function sendNewsletter(test: boolean) {
    if (!subject || !body) { toast.error('Subject and body required'); return }
    const n = subs.filter(s => s.is_active).length
    if (!test && !window.confirm(`Send "${subject}" to ${n} subscriber${n === 1 ? '' : 's'}${nlSite ? ' of ' + nlSite : ''}? This cannot be undone.`)) return
    setSending(true)
    try {
      const res = await fetch('/api/newsletter/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject, preview_text: preview, html: body, site: nlSite || undefined, test }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok && !data.sent) {
        toast.error(data.error || (data.errors && data.errors[0]) || 'Send failed')
        setLastSend(`Failed: ${data.error || (data.errors && data.errors[0]) || res.status}`)
      } else {
        const msg = test ? 'Test email sent to you' : `Sent to ${data.sent}${data.failed ? `, ${data.failed} failed` : ''}`
        toast.success(msg)
        setLastSend(`${msg} · ${new Date().toLocaleString()}`)
        if (!test) { setSubject(''); setPreview(''); setBody('') }
      }
    } catch {
      toast.error('Send failed')
    }
    setSending(false)
  }

  const activeCount = subs.filter(s => s.is_active).length

  const generalFields = [
    { key: 'site_name', label: 'Site Name' },
    { key: 'tagline', label: 'Tagline' },
    { key: 'site_url', label: 'Site URL' },
    { key: 'footer_text', label: 'Footer Text' },
    { key: 'articles_per_page', label: 'Articles Per Page', type: 'number' },
  ]

  const integrationFields = [
    { key: 'adsense_client', label: 'AdSense Publisher ID', placeholder: 'ca-pub-XXXXXXXXXXXXXXXX' },
    { key: 'google_analytics_id', label: 'Google Analytics ID', placeholder: 'G-XXXXXXXXXX' },
    { key: 'og_default_image', label: 'Default OG Image URL', placeholder: 'https://…' },
    { key: 'twitter_handle', label: 'Twitter Handle', placeholder: '@trendingverse' },
    { key: 'wp_url', label: 'WordPress Site URL', placeholder: 'https://yoursite.com' },
    { key: 'wp_username', label: 'WordPress Username', placeholder: 'admin' },
    { key: 'wp_password', label: 'WordPress Application Password', placeholder: 'xxxx xxxx xxxx xxxx', type: 'password' },
  ]

  return (
    <div className="space-y-5">
      {/* Tabs */}
      <div className="flex gap-1 p-1 bg-ink-100 rounded-xl w-fit">
        {([
          ['general', 'General'],
          ['newsletter', 'Newsletter'],
          ['integrations', 'Integrations'],
          ['apikeys', '🔑 API Keys'],
        ] as const).map(([t, l]) => (
          <button key={t} onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors ${tab === t ? 'bg-white shadow text-ink-900' : 'text-ink-500 hover:text-ink-700'}`}>
            {l}
          </button>
        ))}
      </div>

      {/* GENERAL */}
      {tab === 'general' && (
        <div className="grid lg:grid-cols-2 gap-5">
          <div className="card p-5 space-y-4">
            <h3 className="font-semibold text-ink-900">Site Settings</h3>
            {generalFields.map(f => (
              <div key={f.key}>
                <label className="label">{f.label}</label>
                <input
                  value={settings[f.key] || ''}
                  onChange={e => update(f.key, e.target.value)}
                  type={f.type || 'text'}
                  className="input"
                />
              </div>
            ))}
            <button onClick={saveSettings} disabled={saving} className="btn-primary w-full justify-center">
              {saving ? 'Saving…' : 'Save Settings'}
            </button>
          </div>
          <div className="card p-5">
            <h3 className="font-semibold text-ink-900 mb-4">Site Preview</h3>
            <div className="bg-ink-950 rounded-xl p-5 text-center">
              <p className="font-display text-2xl font-bold text-white">{settings.site_name || 'TrendingVerse'}</p>
              <p className="text-sm text-ink-400 mt-1">{settings.tagline || 'Breaking News & Trending Stories'}</p>
              <p className="text-xs text-ink-600 mt-3">{settings.site_url || 'https://yoursite.com'}</p>
            </div>
          </div>
        </div>
      )}

      {/* NEWSLETTER — subscribers come from the "Stay updated" popup (audience_leads) */}
      {tab === 'newsletter' && (
        <div className="grid lg:grid-cols-2 gap-5">
          <div className="space-y-4">
            <div className="card p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-ink-900">Compose Newsletter</h3>
                <span className="badge bg-emerald-50 text-emerald-700">{activeCount} active subscribers</span>
              </div>
              {emailReady === false && (
                <p className="text-xs bg-amber-50 text-amber-800 rounded-lg p-3">
                  Sending is not set up yet: add <b>RESEND_API_KEY</b> (and verify the sender domain for <b>FROM_EMAIL</b> in Resend) in the Cloudflare Pages environment variables. You can still view and export subscribers.
                </p>
              )}
              <div>
                <label className="label">Send to</label>
                <select value={nlSite} onChange={e => { setNlSite(e.target.value); loadSubscribers(e.target.value) }} className="input">
                  <option value="">All my sites</option>
                  {nlSites.map(s => <option key={s.host} value={s.host}>{s.host} ({s.active} active)</option>)}
                </select>
              </div>
              <div>
                <label className="label">Subject *</label>
                <input value={subject} onChange={e => setSubject(e.target.value)} className="input" placeholder="Weekly digest: Top stories this week" />
              </div>
              <div>
                <label className="label">Preview Text</label>
                <input value={preview} onChange={e => setPreview(e.target.value)} className="input" placeholder="Short preview shown in inbox…" />
              </div>
              <div>
                <label className="label">HTML Body *</label>
                <textarea value={body} onChange={e => setBody(e.target.value)} rows={8} className="input resize-none font-mono text-xs" placeholder="<p>Hello readers,</p>…" />
                <p className="text-xs text-ink-400 mt-1">An unsubscribe link is added to every email automatically.</p>
              </div>
              <div className="flex gap-2">
                <button onClick={() => sendNewsletter(true)} disabled={sending || emailReady === false} className="btn-secondary flex-1 justify-center">
                  Send test to me
                </button>
                <button onClick={() => sendNewsletter(false)} disabled={sending || emailReady === false || activeCount === 0} className="btn-primary flex-1 justify-center">
                  {sending ? 'Sending…' : `Send to ${activeCount}`}
                </button>
              </div>
              {lastSend && <p className="text-xs text-ink-500">Last send: {lastSend}</p>}
            </div>
          </div>
          <div className="space-y-4">
            <div className="card overflow-hidden">
              <div className="px-5 py-3 border-b border-ink-100 flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-ink-600 uppercase tracking-wide">Subscribers ({subs.length})</p>
                <div className="flex items-center gap-2">
                  <button onClick={() => loadSubscribers()} className="text-xs text-ink-500 hover:text-ink-900">↻ Refresh</button>
                  <button onClick={downloadCSV} disabled={!subs.length} className="text-xs text-ink-500 hover:text-ink-900 disabled:opacity-40">⬇ CSV</button>
                </div>
              </div>
              <div className="px-5 py-2 border-b border-ink-50">
                <input value={search} onChange={e => setSearch(e.target.value)} className="input text-xs" placeholder="Search email…" />
              </div>
              <div className="divide-y divide-ink-50 max-h-96 overflow-y-auto">
                {nlLoading && <p className="p-6 text-center text-sm text-ink-400">Loading…</p>}
                {!nlLoading && nlError && <p className="p-6 text-center text-sm text-red-600">{nlError}</p>}
                {!nlLoading && !nlError && subs.filter(s => !search || s.email.includes(search.toLowerCase())).slice(0, 200).map(s => (
                  <div key={s.id + s.email} className="px-5 py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm text-ink-800 truncate">{s.email}</p>
                      <p className="text-xs text-ink-400 truncate">
                        {s.source_host || 'unknown site'}{s.subscribed_at ? ' · ' + new Date(s.subscribed_at).toLocaleDateString() : ''}
                      </p>
                    </div>
                    <span className={`badge ${s.is_active ? 'badge-published' : 'badge-archived'}`}>
                      {s.is_active ? 'Active' : 'Unsubscribed'}
                    </span>
                  </div>
                ))}
                {!nlLoading && !nlError && subs.length === 0 && <p className="p-6 text-center text-sm text-ink-300">No subscribers yet.</p>}
              </div>
            </div>
            <div className="card p-4 text-xs text-ink-500 leading-relaxed">
              Subscribers are collected by the “Stay updated” pop-up on publisher sites. Sites that use their own newsletter
              (e.g. trendingverse.online uses Jetpack) hide this pop-up — their subscribers are managed in WordPress → Jetpack → Newsletter.
            </div>
          </div>
        </div>
      )}

      {/* INTEGRATIONS */}
      {tab === 'integrations' && (
        <div className="grid lg:grid-cols-2 gap-5">
          <div className="card p-5 space-y-4">
            <h3 className="font-semibold text-ink-900">Integrations & APIs</h3>
            {integrationFields.map(f => (
              <div key={f.key}>
                <label className="label">{f.label}</label>
                <input
                  value={settings[f.key] || ''}
                  onChange={e => update(f.key, e.target.value)}
                  type={f.type || 'text'}
                  className="input font-mono text-xs"
                  placeholder={f.placeholder}
                />
              </div>
            ))}
            <button onClick={saveSettings} disabled={saving} className="btn-primary w-full justify-center">
              {saving ? 'Saving…' : 'Save Integrations'}
            </button>
          </div>
          <div className="card p-5 space-y-4">
            <h3 className="font-semibold text-ink-900">Quick Checklist</h3>
            {[
              { label: 'Supabase connected', check: true, note: 'Database & auth' },
              { label: 'Gemini AI key', check: false, note: 'Set GEMINI_API_KEY in Vercel env' },
              { label: 'AdSense configured', check: !!settings.adsense_client, note: 'Add publisher ID above' },
              { label: 'Google Analytics', check: !!settings.google_analytics_id, note: 'Add GA4 ID above' },
              { label: 'WordPress connected', check: !!settings.wp_url, note: settings.wp_url || 'Add WordPress URL above' },
              { label: 'OG image set', check: !!settings.og_default_image, note: 'Default social share image' },
            ].map(item => (
              <div key={item.label} className="flex items-center gap-3 p-3 bg-surface-2 rounded-lg">
                <span className={`text-lg ${item.check ? 'text-emerald-500' : 'text-ink-300'}`}>{item.check ? '✓' : '○'}</span>
                <div>
                  <p className="text-sm font-medium text-ink-800">{item.label}</p>
                  <p className="text-xs text-ink-400">{item.note}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* API KEYS */}
      {tab === 'apikeys' && (
        <div className="max-w-2xl">
          <APIKeysPanel />
        </div>
      )}
    </div>
  )
}
