import type { OrgRole } from "./types";

/** Первичный доступ: в политиках организации — только SHA-256 адреса (см. services/bootstrap). */
export interface BootstrapUser {
  emailSha256: string;
  fullName: string;
  firstName?: string;
  patronymic?: string;
  roles: OrgRole[];
}

export const BOOTSTRAP_ALLOWED: readonly OrgRole[] = ["chair", "secretary", "member", "auditor", "tech_admin"];

export function bootstrapEntries(policies: unknown): BootstrapUser[] {
  const list = (policies as { bootstrapUsers?: unknown } | null)?.bootstrapUsers;
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is BootstrapUser => !!x && typeof x === "object" && /^[0-9a-f]{64}$/.test((x as BootstrapUser).emailSha256) && typeof (x as BootstrapUser).fullName === "string" && Array.isArray((x as BootstrapUser).roles));
}

