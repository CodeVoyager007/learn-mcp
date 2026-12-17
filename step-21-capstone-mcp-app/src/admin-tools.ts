import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";
import { OUTSIDE_TEXT_NOTE, toolError } from "./tool-result";

const MEMBERS_MAX = 100;

const memberShape = z.object({
  name: z.string(),
  email: z.string(),
  role: z.string(),
  joinedAt: z.string().describe("When they joined the company, ISO 8601 UTC."),
});

// Tools only managers may use. The role comes from the tenant context,
// which looked it up in D1 on this very request, so a demoted manager loses
// access on their next call.
export function registerAdminTools(server: McpServer, db: D1Database, tenant: TenantContext): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List the company's people",
      description:
        "List the people in the user's own company with their name, email and role (manager or staff). Managers only; staff get a permission error.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        members: z.array(memberShape),
        truncated: z.boolean().describe(`True when the company has more than ${MEMBERS_MAX} members and only the first ${MEMBERS_MAX} are shown.`),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      if (tenant.role !== "manager") {
        return toolError(
          "Forbidden (403): list_company_members is only for managers, and this user is staff. Ask a manager to look up the list of people.",
        );
      }
      // The company is the tenant's, never an argument: this tool takes no input.
      const { results } = await db
        .prepare(
          `SELECT u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
           FROM member m JOIN user u ON u.id = m.userId
           WHERE m.organizationId = ?
           ORDER BY m.createdAt
           LIMIT ?`,
        )
        .bind(tenant.orgId, MEMBERS_MAX + 1)
        .all<{ name: string; email: string; role: string; joinedAt: string | number }>();
      const truncated = results.length > MEMBERS_MAX;
      const members = results.slice(0, MEMBERS_MAX).map((m) => ({
        ...m,
        role: m.role.split(",").map((r) => r.trim()).includes("admin") ? "manager" : "staff",
        // D1 stores Better Auth dates as text or epoch numbers depending on the writer.
        joinedAt: new Date(m.joinedAt).toISOString(),
      }));
      const text = `${members.length} person(s) in this company${truncated ? ` (showing the first ${MEMBERS_MAX})` : ""}. ${OUTSIDE_TEXT_NOTE}`;
      return { content: [{ type: "text", text }], structuredContent: { members, truncated } };
    },
  );
}
