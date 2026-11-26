-- Доступ председателя Комиссии. Адрес в открытом виде в репозитории не хранится — только SHA-256
-- от адреса в нижнем регистре. При первом запросе кода входа с этого адреса платформа создаёт
-- участника с указанными ролями (src/server/services/bootstrap.ts). Если участник с этим адресом уже
-- заведён в составе, ему сразу выдаются роли председателя и члена комиссии, а ФИО уточняется.
UPDATE organizations
SET policies = coalesce(policies, '{}'::jsonb) || jsonb_build_object('bootstrapUsers', '[{"emailSha256": "e73358eec0eacb8ff79c21bf1c1d7cafb2a9aa6a27d5ecc759f045fbc4989af4", "fullName": "Тулегенов Артур Куанышевич", "firstName": "Артур", "patronymic": "Куанышевич", "roles": ["chair", "member"]}]'::jsonb);
--> statement-breakpoint
UPDATE users SET full_name = 'Тулегенов Артур Куанышевич', first_name = 'Артур', patronymic = 'Куанышевич', status = 'active'
WHERE encode(sha256(lower(email)::bytea), 'hex') = 'e73358eec0eacb8ff79c21bf1c1d7cafb2a9aa6a27d5ecc759f045fbc4989af4';
--> statement-breakpoint
INSERT INTO org_roles (organization_id, user_id, role)
SELECT u.organization_id, u.id, r.role FROM users u CROSS JOIN (VALUES ('chair'), ('member')) AS r(role)
WHERE encode(sha256(lower(u.email)::bytea), 'hex') = 'e73358eec0eacb8ff79c21bf1c1d7cafb2a9aa6a27d5ecc759f045fbc4989af4'
ON CONFLICT (user_id, role) DO NOTHING;
--> statement-breakpoint
-- Реквизиты писем как в практике Комиссии: исх. № КЗППА-2026/009, адресат — председатель РКА по имени,
-- нумерация дел продолжает дела №1–9, которые велись до платформы. Меняется только то, что не задано вручную.
UPDATE organizations SET outgoing_prefix = 'КЗППА', outgoing_year_in_number = true WHERE outgoing_prefix IS NULL;
--> statement-breakpoint
UPDATE organizations SET rka_addressee = 'Председателю Республиканской коллегии адвокатов М. Ж. Мырзагараеву' WHERE rka_addressee = 'Председателю Республиканской коллегии адвокатов';
--> statement-breakpoint
UPDATE organizations SET policies = policies || '{"rkaAddresseeKk": "Республикалық адвокаттар алқасының Төрағасы М. Ж. Мырзагараевқа"}'::jsonb WHERE NOT (policies ? 'rkaAddresseeKk');
--> statement-breakpoint
UPDATE organizations SET policies = policies || '{"legacyLastCaseNumber": {"2026": 9}}'::jsonb WHERE NOT (policies ? 'legacyLastCaseNumber');
