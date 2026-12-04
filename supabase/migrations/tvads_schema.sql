-- ══════════════════════════════════════════════════════════════════
-- TV Ads Plugin — full schema
-- Tables: tv_ad_sites, tv_ad_units, tv_ad_campaigns, tv_ad_stats
-- RPCs:   tv_ad_track, tv_ad_report
--
-- Run once in Supabase SQL editor.
-- ══════════════════════════════════════════════════════════════════

-- ── tv_ad_sites ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tv_ad_sites (
  id               text        PRIMARY KEY DEFAULT ('site_' || gen_random_uuid()::text),
  name             text        NOT NULL,
  domain           text        NOT NULL DEFAULT '',
  site_key         text        UNIQUE NOT NULL DEFAULT encode(gen_random_bytes(12), 'hex'),
  enabled          boolean     NOT NULL DEFAULT true,
  publisher_emails text[]      NOT NULL DEFAULT '{}',
  settings         jsonb       NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tv_ad_sites_key ON tv_ad_sites (site_key);

ALTER TABLE tv_ad_sites ENABLE ROW LEVEL SECURITY;
-- Service role bypasses RLS; anon/authenticated get nothing

-- ── tv_ad_units ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tv_ad_units (
  id         text        PRIMARY KEY,          -- e.g. 'u1a2b3c4'
  site_id    text        NOT NULL REFERENCES tv_ad_sites(id) ON DELETE CASCADE,
  name       text        NOT NULL DEFAULT '',
  enabled    boolean     NOT NULL DEFAULT true,
  archived   boolean     NOT NULL DEFAULT false,
  placement  text        NOT NULL DEFAULT 'after_para',
  para       integer     NOT NULL DEFAULT 1,
  size       text        NOT NULL DEFAULT '300x250',
  device     text        NOT NULL DEFAULT 'all',  -- 'all' | 'm' | 'd'
  net_code   text        NOT NULL DEFAULT '',     -- network ad code / HTML
  net_mode   text        NOT NULL DEFAULT 'auto', -- 'auto' | 'inline' | 'iframe'
  sort       integer     NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tv_ad_units_site ON tv_ad_units (site_id, archived);

ALTER TABLE tv_ad_units ENABLE ROW LEVEL SECURITY;

-- ── tv_ad_campaigns (direct ads per unit) ─────────────────────────
CREATE TABLE IF NOT EXISTS tv_ad_campaigns (
  id         text        PRIMARY KEY,          -- e.g. 'c1a2b3c4'
  unit_id    text        NOT NULL REFERENCES tv_ad_units(id) ON DELETE CASCADE,
  name       text        NOT NULL DEFAULT '',
  enabled    boolean     NOT NULL DEFAULT true,
  archived   boolean     NOT NULL DEFAULT false,
  type       text        NOT NULL DEFAULT 'image', -- 'image' | 'code'
  img        text        NOT NULL DEFAULT '',
  url        text        NOT NULL DEFAULT '',
  pixel      text        NOT NULL DEFAULT '',
  code       text        NOT NULL DEFAULT '',
  mode       text        NOT NULL DEFAULT 'auto',  -- 'auto' | 'inline' | 'iframe'
  start_at   timestamptz,
  end_at     timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tv_ad_campaigns_unit ON tv_ad_campaigns (unit_id, archived);

ALTER TABLE tv_ad_campaigns ENABLE ROW LEVEL SECURITY;

-- ── tv_ad_stats (aggregated daily counters) ───────────────────────
-- One row per (d, site, unit, source, device).
-- s = serves, v = viewable, c = clicks
-- src: campaign id OR 'n' (network)
CREATE TABLE IF NOT EXISTS tv_ad_stats (
  d    date NOT NULL,
  site text NOT NULL REFERENCES tv_ad_sites(id) ON DELETE CASCADE,
  u    text NOT NULL,  -- tv_ad_units.id
  src  text NOT NULL,  -- tv_ad_campaigns.id or 'n'
  dev  text NOT NULL,  -- 'mobile' | 'desktop'
  s    integer NOT NULL DEFAULT 0,
  v    integer NOT NULL DEFAULT 0,
  c    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (d, site, u, src, dev)
);

CREATE INDEX IF NOT EXISTS idx_tv_ad_stats_site_d ON tv_ad_stats (site, d DESC);

ALTER TABLE tv_ad_stats ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON TABLE tv_ad_sites    TO service_role;
GRANT ALL ON TABLE tv_ad_units    TO service_role;
GRANT ALL ON TABLE tv_ad_campaigns TO service_role;
GRANT ALL ON TABLE tv_ad_stats    TO service_role;


-- ══════════════════════════════════════════════════════════════════
-- tv_ad_track RPC
-- Called by the WordPress plugin (via /api/tvads/plugin/track).
-- Upserts batched beacon rows into tv_ad_stats.
--
-- p_rows: array of objects with keys: d, site, u, src, dev, s, v, c
-- ══════════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS tv_ad_track(jsonb);

CREATE OR REPLACE FUNCTION tv_ad_track(p_rows jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r jsonb;
BEGIN
  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    INSERT INTO tv_ad_stats (d, site, u, src, dev, s, v, c)
    VALUES (
      (r->>'d')::date,
      r->>'site',
      r->>'u',
      r->>'src',
      r->>'dev',
      COALESCE((r->>'s')::integer, 0),
      COALESCE((r->>'v')::integer, 0),
      COALESCE((r->>'c')::integer, 0)
    )
    ON CONFLICT (d, site, u, src, dev) DO UPDATE
      SET s = tv_ad_stats.s + EXCLUDED.s,
          v = tv_ad_stats.v + EXCLUDED.v,
          c = tv_ad_stats.c + EXCLUDED.c;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION tv_ad_track(jsonb) TO service_role;


-- ══════════════════════════════════════════════════════════════════
-- tv_ad_report RPC
-- Called by /api/tvads/report (GET ?site=<id>&from=&to=).
-- Returns daily rows for one site.
--
-- p_site text — tv_ad_sites.id
-- p_from date
-- p_to   date
-- Returns: d, u, src, dev, s, v, c
-- ══════════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS tv_ad_report(text, date, date);

CREATE OR REPLACE FUNCTION tv_ad_report(
  p_site text,
  p_from date,
  p_to   date
)
RETURNS TABLE (
  d   date,
  u   text,
  src text,
  dev text,
  s   integer,
  v   integer,
  c   integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT d, u, src, dev, s, v, c
  FROM tv_ad_stats
  WHERE site = p_site
    AND d BETWEEN p_from AND p_to
  ORDER BY d DESC, u, src, dev;
$$;

GRANT EXECUTE ON FUNCTION tv_ad_report(text, date, date) TO service_role;
