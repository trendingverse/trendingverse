-- ══════════════════════════════════════════════════════════════════
-- report_mediation_events
-- Aggregates mediation_events rows for the /admin/reports page.
-- Called by app/api/mediation/report/route.ts (mediation source).
--
-- Parameters:
--   p_start  date  — start date (UTC)
--   p_end    date  — end date inclusive (UTC)
--   p_site   text  — optional site_url filter (null = all sites)
--   p_dims   text[] — grouping dimensions: any subset of
--                     ['date','site','partner','position']
--
-- Returns one row per group with:
--   grp      jsonb   — dimension values keyed by dimension name
--   fills    bigint  — count of 'fill' events
--   nofills  bigint  — count of 'nofill' events
--   clicks   bigint  — count of 'click' events
--   viewable bigint  — count of 'viewable' events
--   requests bigint  — count of 'request' events
-- ══════════════════════════════════════════════════════════════════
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
  requests bigint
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
  -- Whitelist valid dimensions to prevent SQL injection
  FOREACH dim IN ARRAY p_dims LOOP
    IF dim = ANY(ARRAY['date','site','partner','position']) THEN
      safe_dims := safe_dims || dim;
    END IF;
  END LOOP;

  -- Require at least one dimension
  IF array_length(safe_dims, 1) IS NULL THEN
    safe_dims := ARRAY['date'];
  END IF;

  -- Build the jsonb_build_object(...) expression for GROUP BY
  FOREACH dim IN ARRAY safe_dims LOOP
    CASE dim
      WHEN 'date'    THEN grp_parts := grp_parts || format(', %L, (created_at AT TIME ZONE ''UTC'')::date::text', dim);
      WHEN 'site'    THEN grp_parts := grp_parts || format(', %L, site_url', dim);
      WHEN 'partner' THEN grp_parts := grp_parts || format(', %L, partner_slug', dim);
      WHEN 'position' THEN grp_parts := grp_parts || format(', %L, position', dim);
      ELSE NULL;
    END CASE;
  END LOOP;

  -- Remove leading comma
  grp_parts := ltrim(grp_parts, ', ');

  RETURN QUERY EXECUTE format(
    $q$
    SELECT
      jsonb_build_object(%s) AS grp,
      COUNT(*) FILTER (WHERE event_type = 'fill')     AS fills,
      COUNT(*) FILTER (WHERE event_type = 'nofill')   AS nofills,
      COUNT(*) FILTER (WHERE event_type = 'click')    AS clicks,
      COUNT(*) FILTER (WHERE event_type = 'viewable') AS viewable,
      COUNT(*) FILTER (WHERE event_type = 'request')  AS requests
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
    -- GROUP BY clause: same expressions without the labels
    (SELECT string_agg(
      CASE u.dim
        WHEN 'date'     THEN '(created_at AT TIME ZONE ''UTC'')::date::text'
        WHEN 'site'     THEN 'site_url'
        WHEN 'partner'  THEN 'partner_slug'
        WHEN 'position' THEN 'position'
      END, ', ')
     FROM unnest(safe_dims) AS u(dim))
  ) USING p_start, p_end, p_site;
END;
$$;

GRANT EXECUTE ON FUNCTION report_mediation_events(date, date, text, text[]) TO service_role;


-- ══════════════════════════════════════════════════════════════════
-- plugin_events table
-- Tracks impressions / viewable / click events from the WordPress
-- TV Ads plugin (a row per event beacon, low volume).
-- Created here so report_plugin_events has a table to query.
-- ══════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS plugin_events (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  site_url    text        NOT NULL,
  ad_unit     text,                   -- ad unit name or id
  event_type  text        NOT NULL,   -- 'impression' | 'viewable' | 'click'
  device      text,                   -- 'mobile' | 'desktop' | 'tablet'
  city        text,
  country     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_plugin_events_site_created
  ON plugin_events (site_url, CAST(created_at AT TIME ZONE 'UTC' AS date));
CREATE INDEX IF NOT EXISTS idx_plugin_events_created_at
  ON plugin_events (created_at DESC);

ALTER TABLE plugin_events ENABLE ROW LEVEL SECURITY;
-- Service role bypasses RLS; anon/authenticated get nothing
-- (no policy needed — absence of a permitting policy denies all)


-- ══════════════════════════════════════════════════════════════════
-- report_plugin_events
-- Aggregates plugin_events for the /admin/reports page.
-- Called by app/api/mediation/report/route.ts (plugin source).
--
-- Parameters:
--   p_start  date
--   p_end    date
--   p_site   text  — optional site_url filter
--   p_dims   text[] — subset of ['date','site','city','device','ad_unit']
--
-- Returns one row per group:
--   grp         jsonb  — dimension values
--   impressions bigint
--   viewable    bigint
--   clicks      bigint
-- ══════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION report_plugin_events(
  p_start  date,
  p_end    date,
  p_site   text    DEFAULT NULL,
  p_dims   text[]  DEFAULT ARRAY['date']
)
RETURNS TABLE(
  grp         jsonb,
  impressions bigint,
  viewable    bigint,
  clicks      bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  dim       text;
  safe_dims text[] := ARRAY[]::text[];
  grp_parts text := '';
BEGIN
  -- Whitelist valid dimensions
  FOREACH dim IN ARRAY p_dims LOOP
    IF dim = ANY(ARRAY['date','site','city','device','ad_unit']) THEN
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
      WHEN 'city'    THEN grp_parts := grp_parts || format(', %L, city', dim);
      WHEN 'device'  THEN grp_parts := grp_parts || format(', %L, device', dim);
      WHEN 'ad_unit' THEN grp_parts := grp_parts || format(', %L, ad_unit', dim);
      ELSE NULL;
    END CASE;
  END LOOP;

  grp_parts := ltrim(grp_parts, ', ');

  RETURN QUERY EXECUTE format(
    $q$
    SELECT
      jsonb_build_object(%s) AS grp,
      COUNT(*) FILTER (WHERE event_type = 'impression') AS impressions,
      COUNT(*) FILTER (WHERE event_type = 'viewable')   AS viewable,
      COUNT(*) FILTER (WHERE event_type = 'click')      AS clicks
    FROM plugin_events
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
        WHEN 'date'    THEN '(created_at AT TIME ZONE ''UTC'')::date::text'
        WHEN 'site'    THEN 'site_url'
        WHEN 'city'    THEN 'city'
        WHEN 'device'  THEN 'device'
        WHEN 'ad_unit' THEN 'ad_unit'
      END, ', ')
     FROM unnest(safe_dims) AS u(dim))
  ) USING p_start, p_end, p_site;
END;
$$;

GRANT EXECUTE ON FUNCTION report_plugin_events(date, date, text, text[]) TO service_role;
