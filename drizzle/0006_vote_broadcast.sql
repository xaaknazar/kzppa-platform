-- Голосование как в практике Комиссии: сначала проверочное письмо председателю, затем «Разослать всем»;
-- срок отсчитывается от массовой рассылки. Отдельный признак «Получает рассылку голосования» у члена.
ALTER TABLE users ADD COLUMN IF NOT EXISTS vote_mail boolean NOT NULL DEFAULT true;
--> statement-breakpoint
ALTER TABLE cycles ADD COLUMN IF NOT EXISTS broadcast_at timestamp with time zone;
--> statement-breakpoint
ALTER TABLE cycles ADD COLUMN IF NOT EXISTS round_of uuid;
--> statement-breakpoint
-- Уже открытые до обновления голосования считаются разосланными всем.
UPDATE cycles SET broadcast_at = opened_at WHERE state <> 'preparation' AND state <> 'preapproved' AND opened_at IS NOT NULL AND broadcast_at IS NULL;
