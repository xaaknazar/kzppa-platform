import "server-only";
import { db, schema } from "@/db/client";
import { sha256Hex } from "@/domain/hash";
import { BOOTSTRAP_ALLOWED as ALLOWED, bootstrapEntries } from "@/domain/bootstrap";
export { bootstrapEntries };
import { audit } from "../audit";

/**
 * Первичный доступ ключевых участников (председателя) без ручного ввода администратором.
 * В политиках организации хранится только SHA-256 от адреса — в репозитории и базе адрес в открытом
 * виде не записан до первого входа. Когда человек сам запрашивает код входа со своего адреса и хеш
 * совпадает, платформа создаёт участника с указанными ролями; код входа приходит ему на почту,
 * то есть адрес подтверждается владением.
 */
/** Создаёт участника по совпадению хеша адреса; возвращает true, если участник создан. */
export async function provisionBootstrapUser(email: string): Promise<boolean> {
  const clean = email.trim().toLowerCase();
  const h = await sha256Hex(clean);
  const orgs = await db.query.organizations.findMany();
  for (const org of orgs) {
    const e = bootstrapEntries(org.policies).find((x) => x.emailSha256 === h);
    if (!e) continue;
    const roles = [...new Set(e.roles.filter((r) => ALLOWED.includes(r)))];
    await db.transaction(async (tx) => {
      const [u] = await tx
        .insert(schema.users)
        .values({ organizationId: org.id, fullName: e.fullName, firstName: e.firstName ?? null, patronymic: e.patronymic ?? null, addressKk: e.firstName ?? null, email: clean, emailVerified: false, status: "active" })
        .onConflictDoNothing()
        .returning();
      if (!u) return;
      if (roles.length) await tx.insert(schema.orgRoles).values(roles.map((role) => ({ organizationId: org.id, userId: u.id, role }))).onConflictDoNothing();
      await audit(tx, { orgId: org.id, actor: { id: null, type: "service", label: "Платформа (первичный доступ)" }, action: "admin.member.bootstrap", objectType: "user", objectId: u.id, after: { fullName: e.fullName, roles } });
    });
    return true;
  }
  return false;
}
