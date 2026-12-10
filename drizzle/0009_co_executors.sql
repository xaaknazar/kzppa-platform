-- Коллективное поручение: кроме ответственного исполнителя — соисполнители из состава Комиссии.
-- Письмо уходит всем сразу, доступ к электронному делу — у всех, проект может прислать любой.
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS co_executor_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
