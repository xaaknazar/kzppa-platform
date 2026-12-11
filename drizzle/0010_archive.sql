-- Архив голосований, проведённых до платформы (старая система: Apps Script и реестр в Google Таблице).
-- Данные переносятся внутрь платформы целиком: карточка обращения, туры голосования, голос каждого
-- члена Комиссии, хронология событий и файлы (через неизменяемое хранилище blobs).
-- Подробности видит только председатель; член Комиссии — лишь факт своего участия и свой голос.
CREATE TABLE IF NOT EXISTS archive_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  year integer NOT NULL,
  number integer NOT NULL,
  applicant text NOT NULL,
  collegium text,
  rka_number text,
  rka_date date,
  received_at timestamptz,
  summary text,
  executor_name text,
  executor_id uuid REFERENCES users(id),
  decision text,
  conclusion_number text,
  conclusion_date date,
  measures text,
  notes text,
  source text NOT NULL DEFAULT 'Старая система Комиссии (Apps Script, реестр в Google Таблице)',
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  imported_at timestamptz NOT NULL DEFAULT now(),
  imported_by text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS archive_cases_org_year_number ON archive_cases (organization_id, year, number);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS archive_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  archive_case_id uuid NOT NULL REFERENCES archive_cases(id),
  round_no integer NOT NULL,
  round_code text,
  started_at timestamptz,
  ends_at timestamptz,
  closed_at timestamptz,
  tally jsonb NOT NULL DEFAULT '{}'::jsonb,
  decision text,
  notes text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS archive_rounds_case_no ON archive_rounds (archive_case_id, round_no);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS archive_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  round_id uuid NOT NULL REFERENCES archive_rounds(id),
  member_id uuid REFERENCES users(id),
  member_name text NOT NULL,
  choice text NOT NULL,
  cast_at timestamptz,
  comment text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS archive_votes_round_member ON archive_votes (round_id, member_name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS archive_votes_member ON archive_votes (member_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS archive_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  archive_case_id uuid NOT NULL REFERENCES archive_cases(id),
  at timestamptz,
  kind text NOT NULL,
  title text NOT NULL,
  detail text,
  actor_label text,
  seq integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS archive_events_case ON archive_events (archive_case_id, at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS archive_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  archive_case_id uuid NOT NULL REFERENCES archive_cases(id),
  round_id uuid REFERENCES archive_rounds(id),
  kind text NOT NULL,
  title text NOT NULL,
  filename text NOT NULL,
  blob_id uuid NOT NULL REFERENCES blobs(id),
  sha256 text NOT NULL,
  size bigint NOT NULL,
  mime_type text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS archive_files_case_sha ON archive_files (archive_case_id, sha256);
--> statement-breakpoint
-- Как и для остальных таблиц: доступ только с сервера платформы, клиентские ключи Supabase не читают архив.
ALTER TABLE archive_cases ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE archive_rounds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE archive_votes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE archive_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE archive_files ENABLE ROW LEVEL SECURITY;
