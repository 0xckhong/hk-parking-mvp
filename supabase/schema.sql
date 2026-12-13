-- ============================================================================
-- 香港即時搵位及預測導航 PWA (hk-parking-mvp) - Phase 2 Supabase 資料庫架構
-- 使用方法：登入 Supabase Dashboard -> SQL Editor -> New Query -> 貼上並執行 (Run)
-- ============================================================================

-- 1. 建立歷史空位快照資料表 vacancy_snapshots
CREATE TABLE IF NOT EXISTS public.vacancy_snapshots (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  park_id text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  -- 以香港時區 HKT (Asia/Hong_Kong, UTC+8) 計算：0 = 星期日, 1 = 星期一, ..., 6 = 星期六
  day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  -- 以香港時區每半小時為一個時段 (0 - 47)：0 = 00:00, 1 = 00:30, ..., 28 = 14:00, ..., 47 = 23:30
  hour_slot smallint NOT NULL CHECK (hour_slot BETWEEN 0 AND 47),
  -- 實際剩餘私家車位數（僅儲存 vacancy_type = 'A' 且 vacancy >= 0 之有效實數，避免 -1 污染平均值）
  vacancy integer NOT NULL CHECK (vacancy >= 0)
);

-- 2. 建立高效複合索引（加速多車場指定星期與時段查詢，以及 60 日過期清理）
CREATE INDEX IF NOT EXISTS idx_vacancy_snapshots_lookup
  ON public.vacancy_snapshots (park_id, day_of_week, hour_slot, captured_at DESC);

CREATE INDEX IF NOT EXISTS idx_vacancy_snapshots_captured_at
  ON public.vacancy_snapshots (captured_at);

-- 3. 嚴格權限隔離與 Row Level Security (RLS)
-- 前端只使用 SUPABASE_ANON_KEY，強制限制為 SELECT only；
-- 後端 GitHub Actions 使用 SUPABASE_SERVICE_ROLE_KEY 繞過 RLS 進行 Batch Insert 及清理。
ALTER TABLE public.vacancy_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.vacancy_snapshots FROM anon, authenticated;
GRANT SELECT ON public.vacancy_snapshots TO anon, authenticated;

DROP POLICY IF EXISTS "Allow public read-only access to vacancy_snapshots" ON public.vacancy_snapshots;
CREATE POLICY "Allow public read-only access to vacancy_snapshots"
  ON public.vacancy_snapshots
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- 4. 建立時段預測查詢 RPC Function
-- 輸入：多個 park_id 陣列、目標星期幾 (0-6)、目標半小時時段 (0-47)
-- 聚合目標時段前後 ±1 個半小時窗口（共 1.5 小時同日同時段窗口），返回過去 60 日嘅平均剩餘車位及滿座機率
CREATE OR REPLACE FUNCTION public.get_parking_predictions(
  p_park_ids text[],
  p_day_of_week integer,
  p_hour_slot integer
)
RETURNS TABLE (
  park_id text,
  sample_count integer,
  avg_vacancy integer,
  full_prob_pct integer
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT
    vs.park_id,
    COUNT(*)::integer AS sample_count,
    ROUND(AVG(vs.vacancy))::integer AS avg_vacancy,
    ROUND(
      100.0 * COUNT(*) FILTER (WHERE vs.vacancy = 0) / NULLIF(COUNT(*), 0)
    )::integer AS full_prob_pct
  FROM public.vacancy_snapshots AS vs
  WHERE vs.park_id = ANY(p_park_ids)
    AND vs.day_of_week = p_day_of_week
    AND vs.hour_slot IN (
      p_hour_slot::smallint,
      ((p_hour_slot + 1) % 48)::smallint,
      ((p_hour_slot + 47) % 48)::smallint
    )
    AND vs.captured_at >= (now() - interval '60 days')
  GROUP BY vs.park_id;
$$;

GRANT EXECUTE ON FUNCTION public.get_parking_predictions(text[], integer, integer)
  TO anon, authenticated, service_role;

-- 5. 自動清理超過 60 日舊紀錄（確保長期穩定低於 Supabase 500MB 免費上限）
-- 估算容量：約 500 個實數車場 × 每日 48 次 × 60 日 ≈ 144 萬行（連索引僅約 135MB，遠低於 500MB 上限）
CREATE OR REPLACE FUNCTION public.cleanup_old_vacancy_snapshots(
  p_retention_days integer DEFAULT 60
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.vacancy_snapshots
  WHERE captured_at < (now() - make_interval(days => GREATEST(7, p_retention_days)));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- 僅允許後端 service_role 呼叫清理函數，禁止前端 anon 觸發刪除
REVOKE ALL ON FUNCTION public.cleanup_old_vacancy_snapshots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_vacancy_snapshots(integer) TO service_role;

-- 若你的 Supabase 專案已啟用 pg_cron 擴充套件，以下區塊會自動註冊每日凌晨 03:15 HKT (19:15 UTC) 清理排程；
-- 即使未啟用 pg_cron，GitHub Actions 抓取腳本亦會每日自動執行一次 60 日舊數據清理（雙重保障）。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule(
      'cleanup-old-hk-parking-snapshots',
      '15 19 * * *',
      $cron$SELECT public.cleanup_old_vacancy_snapshots(60);$cron$
    );
  END IF;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron 未啟用，將由 GitHub Actions 排程負責每日自動清理超過 60 日之舊紀錄。';
END;
$$;
