-- Исправление написания отчества: профиль (из него берутся письма), архив и состав ещё не закрытых голосований.
-- Отправленные письма, подписанные протоколы и журнал не меняются.
UPDATE users SET full_name = replace(full_name, 'Айтказиевич', 'Айтказыевич'), patronymic = replace(patronymic, 'Айтказиевич', 'Айтказыевич')
WHERE full_name LIKE '%Айтказиевич%' OR patronymic LIKE '%Айтказиевич%';
--> statement-breakpoint
UPDATE archive_votes SET member_name = replace(member_name, 'Айтказиевич', 'Айтказыевич') WHERE member_name LIKE '%Айтказиевич%';
--> statement-breakpoint
UPDATE archive_cases SET executor_name = replace(executor_name, 'Айтказиевич', 'Айтказыевич') WHERE executor_name LIKE '%Айтказиевич%';
--> statement-breakpoint
UPDATE cycles SET eligible_snapshot = replace(eligible_snapshot::text, 'Айтказиевич', 'Айтказыевич')::jsonb
WHERE protocol_version_id IS NULL AND eligible_snapshot::text LIKE '%Айтказиевич%';
