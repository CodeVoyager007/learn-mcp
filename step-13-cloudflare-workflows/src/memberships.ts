// Reads company memberships straight from Better Auth's `member` table in D1.
// Used by the OAuth hooks and by the tenant check on every /mcp request, so a
// removal or a role change takes effect on the user's very next call.

export interface Membership {
  organizationId: string;
  role: string;
}

export async function listMemberships(db: D1Database, userId: string): Promise<Membership[]> {
  const { results } = await db
    .prepare("SELECT organizationId, role FROM member WHERE userId = ?")
    .bind(userId)
    .all<Membership>();
  return results;
}

export async function findMembership(db: D1Database, userId: string, organizationId: string): Promise<Membership | null> {
  return db
    .prepare("SELECT organizationId, role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, organizationId)
    .first<Membership>();
}
