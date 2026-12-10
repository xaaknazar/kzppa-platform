-- По указанию 10.12.2026: адреса всех действующих участников считаются подтверждёнными
-- (адреса сверены по листу «Состав Комиссии»; без отметки платформа не отправляет поручения).
UPDATE users SET email_verified = true WHERE email_verified = false AND status = 'active';
--> statement-breakpoint
-- Ушакова Елена Владимировна выведена из действующего состава: неактивна, без права голоса,
-- без рассылки и без распределения. Учётная запись и история дел сохраняются (не удаляется).
UPDATE users SET status = 'inactive', voting_right = false, vote_mail = false, in_rotation = false
WHERE full_name ILIKE 'Ушакова Елена%';
