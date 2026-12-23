-- 1. Кворум. Порог «16 при составе 30» — это «более половины состава». После изменения состава (29) число 16
--    к нему не применялось, и итог показывал «кворума нет». Правило записывается формулой: 30 → 16, 29 → 15.
--    Меняется только прежнее значение по умолчанию; правило, заданное иначе, не трогается.
UPDATE organizations SET quorum_rule = '{"kind":"more_than_half_of_composition"}'::jsonb
WHERE quorum_rule->>'kind' = 'min_participants' AND quorum_rule->>'min' = '16' AND quorum_rule->>'composition' = '30';
--> statement-breakpoint
-- Идущие голосования (протокола ещё нет). Закрытые циклы и протоколы не меняются.
UPDATE cycles SET quorum_rule = '{"kind":"more_than_half_of_composition"}'::jsonb
WHERE protocol_hash IS NULL AND state = 'voting'
  AND quorum_rule->>'kind' = 'min_participants' AND quorum_rule->>'min' = '16' AND quorum_rule->>'composition' = '30';
--> statement-breakpoint
-- 2. Уточнение расчёта кворума хранится отдельно от протокола и после оформления не меняется.
ALTER TABLE cycles ADD COLUMN IF NOT EXISTS tally_correction jsonb;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kzppa_guard_tally_correction() RETURNS trigger AS $$
BEGIN
  IF OLD.tally_correction IS NOT NULL AND NEW.tally_correction IS DISTINCT FROM OLD.tally_correction THEN
    RAISE EXCEPTION 'Уточнение итога цикла % уже оформлено и не меняется', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER cycles_tally_correction_guard BEFORE UPDATE ON cycles FOR EACH ROW EXECUTE FUNCTION kzppa_guard_tally_correction();
--> statement-breakpoint
-- 3. Материалы, приложенные к делу вручную: большие файлы хранятся частями.
ALTER TABLE blobs ADD COLUMN IF NOT EXISTS parts integer;
--> statement-breakpoint
ALTER TABLE blobs ADD COLUMN IF NOT EXISTS part_size integer;
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN IF NOT EXISTS source_note text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS material_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  case_id uuid NOT NULL REFERENCES cases(id),
  user_id uuid NOT NULL REFERENCES users(id),
  filename text NOT NULL,
  size bigint NOT NULL,
  parts integer NOT NULL,
  finished_at timestamptz,
  version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE material_uploads ENABLE ROW LEVEL SECURITY;
