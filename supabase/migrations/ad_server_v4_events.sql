-- ══════════════════════════════════════════════════════════════════
-- TrendingVerse Ad Server v4 — mediation_events schema upgrade
-- Run in Supabase Dashboard → SQL Editor
-- ══════════════════════════════════════════════════════════════════

-- ── 1. Extend mediation_events with new tracking columns ──────────
ALTER TABLE mediation_events
  ADD COLUMN IF NOT EXISTS slot_id      text,
  ADD COLUMN IF NOT EXISTS ad_unit_id   uuid,
  ADD COLUMN IF NOT EXISTS viewable_ms  int,
  ADD COLUMN IF NOT EXISTS geo_country  text,
  ADD COLUMN IF NOT EXISTS geo_city     text,
  ADD COLUMN IF NOT EXISTS geo_region   text,
  ADD COLUMN IF NOT EXISTS device_type  text,
  ADD COLUMN IF NOT EXISTS screen_width int,
  ADD COLUMN IF NOT EXISTS lang         text,
  ADD COLUMN IF NOT EXISTS tz           text,
  ADD COLUMN IF NOT EXISTS isp          text,
  ADD COLUMN IF NOT EXISTS ip_anon      text;   -- anonymised /24 or /64

-- Index for campaign targeting queries
CREATE INDEX IF NOT EXISTS idx_mev_country  ON mediation_events (geo_country);
CREATE INDEX IF NOT EXISTS idx_mev_device   ON mediation_events (device_type);
CREATE INDEX IF NOT EXISTS idx_mev_unit     ON mediation_events (ad_unit_id);
CREATE INDEX IF NOT EXISTS idx_mev_slot     ON mediation_events (slot_id);
CREATE INDEX IF NOT EXISTS idx_mev_created  ON mediation_events (created_at DESC);


-- ── 2. publishers table (pub_key → site lookup) ───────────────────
-- If you already have a publishers table, skip this block.
CREATE TABLE IF NOT EXISTS publishers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  site_url   text NOT NULL,
  pub_key    text NOT NULL UNIQUE DEFAULT gen_random_uuid()::text,
  is_active  boolean NOT NULL DEFAULT true,
  notes      text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_publishers_key ON publishers (pub_key);

ALTER TABLE publishers ENABLE ROW LEVEL SECURITY;
-- Service role bypasses RLS; anon gets nothing (no permitting policy)


-- ── 3. Update report_mediation_events RPC to surface new dims ─────
-- Adds 'country', 'device', 'city' as reportable dimensions.
CREATE OR REPLACE FUNCTION report_mediation_events(
  p_start  date,
  p_end    date,
  p_site   text    DEFAULT NULL,
  p_dims   text[]  DEFAULT ARRAY['date']
)
RETURNS TABLE(
  grp      jsonb,
  fills    bigint,
  nofills  bigint,
  clicks   bigint,
  viewable bigint,
  requests bigint,
  closes   bigint,
  impressions bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  dim          text;
  grp_parts    text := '';
  safe_dims    text[] := ARRAY[]::text[];
BEGIN
  FOREACH dim IN ARRAY p_dims LOOP
    IF dim = ANY(ARRAY['date','site','partner','position','country','device','city']) THEN
      safe_dims := safe_dims || dim;
    END IF;
  END LOOP;

  IF array_length(safe_dims, 1) IS NULL THEN
    safe_dims := ARRAY['date'];
  END IF;

  FOREACH dim IN ARRAY safe_dims LOOP
    CASE dim
      WHEN 'date'    THEN grp_parts := grp_parts || format(', %L, (created_at AT TIME ZONE ''UTC'')::date::text', dim);
      WHEN 'site'    THEN grp_parts := grp_parts || format(', %L, site_url', dim);
      WHEN 'partner' THEN grp_parts := grp_parts || format(', %L, partner_slug', dim);
      WHEN 'position'THEN grp_parts := grp_parts || format(', %L, position', dim);
      WHEN 'country' THEN grp_parts := grp_parts || format(', %L, geo_country', dim);
      WHEN 'device'  THEN grp_parts := grp_parts || format(', %L, device_type', dim);
      WHEN 'city'    THEN grp_parts := grp_parts || format(', %L, geo_city', dim);
      ELSE NULL;
    END CASE;
  END LOOP;

  grp_parts := ltrim(grp_parts, ', ');

  RETURN QUERY EXECUTE format(
    $q$
    SELECT
      jsonb_build_object(%s) AS grp,
      COUNT(*) FILTER (WHERE event_type IN ('fill','impression'))  AS fills,
      COUNT(*) FILTER (WHERE event_type = 'nofill')               AS nofills,
      COUNT(*) FILTER (WHERE event_type = 'click')                AS clicks,
      COUNT(*) FILTER (WHERE event_type = 'viewable')             AS viewable,
      COUNT(*) FILTER (WHERE event_type = 'request')              AS requests,
      COUNT(*) FILTER (WHERE event_type = 'close')                AS closes,
      COUNT(*) FILTER (WHERE event_type = 'impression')           AS impressions
    FROM mediation_events
    WHERE
      (created_at AT TIME ZONE 'UTC')::date BETWEEN $1 AND $2
      AND (
        $3 IS NULL
        OR site_url = $3
        OR site_url ILIKE '%%' || regexp_replace($3, '^https?://(www\.)?', '') || '%%'
      )
    GROUP BY %s
    ORDER BY MIN(created_at) DESC
    $q$,
    grp_parts,
    (SELECT string_agg(
      CASE u.dim
        WHEN 'date'     THEN '(created_at AT TIME ZONE ''UTC'')::date::text'
        WHEN 'site'     THEN 'site_url'
        WHEN 'partner'  THEN 'partner_slug'
        WHEN 'position' THEN 'position'
        WHEN 'country'  THEN 'geo_country'
        WHEN 'device'   THEN 'device_type'
        WHEN 'city'     THEN 'geo_city'
      END, ', ')
     FROM unnest(safe_dims) AS u(dim))
  ) USING p_start, p_end, p_site;
END;
$$;

GRANT EXECUTE ON FUNCTION report_mediation_events(date, date, text, text[]) TO service_role;


-- ── 4. Audience snapshot view (for direct campaign targeting) ─────
-- Gives you a queryable profile of who's on each site:
-- country breakdown, device split, top cities — usable in campaign setup.
CREATE OR REPLACE VIEW audience_signals AS
SELECT
  site_url,
  geo_country,
  geo_city,
  device_type,
  COUNT(DISTINCT fingerprint)                            AS unique_users,
  COUNT(*) FILTER (WHERE event_type = 'impression')      AS impressions,
  COUNT(*) FILTER (WHERE event_type = 'viewable')        AS viewable,
  COUNT(*) FILTER (WHERE event_type = 'click')           AS clicks,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE event_type = 'click')
           / NULLIF(COUNT(*) FILTER (WHERE event_type = 'impression'), 0),
    2
  )                                                      AS ctr_pct,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE event_type = 'viewable')
           / NULLIF(COUNT(*) FILTER (WHERE event_type = 'impression'), 0),
    2
  )                                                      AS viewability_pct,
  MIN(created_at)                                        AS first_seen,
  MAX(created_at)                                        AS last_seen
FROM mediation_events
WHERE created_at > now() - interval '30 days'
  AND site_url IS NOT NULL
GROUP BY site_url, geo_country, geo_city, device_type;

GRANT SELECT ON audience_signals TO service_role;
