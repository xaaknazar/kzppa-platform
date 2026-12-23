-- Исполнитель дела не обновлялся, если его меняли в уже порученном деле. Источник — действующее поручение.
UPDATE cases c SET executor_id = a.executor_id
FROM (SELECT DISTINCT ON (case_id) case_id, executor_id FROM assignments WHERE kind = 'initial' AND state <> 'cancelled' ORDER BY case_id, created_at DESC) a
WHERE a.case_id = c.id AND c.state <> 'cancelled' AND c.executor_id IS DISTINCT FROM a.executor_id;
--> statement-breakpoint
-- Манифест карточки QR неизменяем (его хеш зашит в QR). Уточнение хранится рядом, прежнее значение сохраняется.
ALTER TABLE qr_cards ADD COLUMN IF NOT EXISTS corrections jsonb;
--> statement-breakpoint
UPDATE qr_cards q SET corrections = jsonb_build_object('executorFullName', u.full_name, 'was', q.manifest->>'executorFullName', 'at', now(), 'basis', 'Исполнитель по действующему поручению')
FROM cases c JOIN users u ON u.id = c.executor_id
WHERE c.id = q.case_id AND c.current_cycle_id = q.cycle_id AND q.corrections IS NULL AND q.manifest->>'executorFullName' IS DISTINCT FROM u.full_name;
