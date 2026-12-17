import { describe, expect, it } from "vitest";
import { ASSIGNMENT, CASE, ASSIGNMENT_STATE_LABEL } from "@/domain/states";

describe("отмена и замена поручения", () => {
  it("поручение можно отменить до отправки и после, но не во время отправки и не после завершения", () => {
    for (const s of ["text_on_approval", "draft_ready", "access_error", "sent", "in_work", "draft_submitted", "on_rework"] as const) expect(ASSIGNMENT[s]).toContain("cancelled");
    for (const s of ["approved_to_send", "sending", "done", "cancelled"] as const) expect(ASSIGNMENT[s]).not.toContain("cancelled");
    expect(ASSIGNMENT_STATE_LABEL.cancelled).toBe("Отменено");
  });
  it("дело после отмены поручения возвращается к выбору исполнителя", () => {
    expect(CASE.assigned).toContain("registered");
  });
});
