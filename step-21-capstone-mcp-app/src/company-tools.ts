import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Approve, approvalFields } from "./approvals";
import { readSettings, Settings, writeSettings } from "./company-settings";
import type { ForTenant } from "./inventory-db";
import type { TenantContext } from "./tenant";
import { databaseError, toolError } from "./tool-result";

// Company tools: which companies I'm in, the company's settings, and
// inviting and removing people. Every one acts on the tenant from the
// verified token (tenant.orgId, tenant.userId); none takes a company or user
// id as input. The manager-only ones check tenant.role, which /mcp read from
// the membership table on THIS request.

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const INVITE_TTL_MS = 48 * 60 * 60 * 1000;

const forbidden = (tool: string, what: string) =>
  toolError(`Forbidden (403): ${tool} is only for managers, and this user is staff. Ask a manager to ${what}.`);

// Better Auth's stored role for each of our two roles.
const STORED_ROLE = { staff: "member", manager: "admin" } as const;
const roleName = (stored: string) => (stored.split(",").map((r) => r.trim()).includes("admin") ? "manager" : "staff");

export interface CompanyToolDeps {
  db: D1Database; // Better Auth's tables: member, organization, user, invitation
  inventory: ForTenant; // the company's rows in Neon
  baseUrl: string; // this Worker's public origin, for invite links
  approve: Approve; // the user's typed approval before removing someone
}

export function registerCompanyTools(server: McpServer, tenant: TenantContext, deps: CompanyToolDeps): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies this user belongs to, with their role in each, and which one this connection is working in. A connection always works in ONE company, chosen when the user connected. To work in another company, the user must disconnect and reconnect this app, and choose that company when asked. No tool can switch companies.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        companies: z.array(z.object({ name: z.string(), role: z.string(), current: z.boolean() })),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      // Only the caller's own memberships, by the user id from the token.
      const { results } = await deps.db
        .prepare(
          `SELECT o.id AS id, o.name AS name, m.role AS role
           FROM member m JOIN organization o ON o.id = m.organizationId
           WHERE m.userId = ? ORDER BY o.name`,
        )
        .bind(tenant.userId)
        .all<{ id: string; name: string; role: string }>();
      const companies = results.map((c) => ({ name: c.name, role: roleName(c.role), current: c.id === tenant.orgId }));
      const current = companies.find((c) => c.current)?.name ?? "this company";
      const text =
        companies.length > 1
          ? `You're working in ${current}. You belong to ${companies.length} companies; to work in another, disconnect and reconnect this app and choose it.`
          : `You're working in ${current}, your only company.`;
      return { content: [{ type: "text", text }], structuredContent: { companies } };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Get this company's settings: its currency (ISO code, e.g. PKR) and its low-stock buffer (extra units added to every product's reorder point before it counts as low).",
      inputSchema: z.strictObject({}),
      outputSchema: Settings,
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const settings = await readSettings(deps.inventory);
        return { content: [{ type: "text", text: describe(settings) }], structuredContent: settings };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change one or more of this company's settings. Managers only; staff get a permission error. Give only the fields to change. Confirm the new values with the user first.",
      inputSchema: z
        .strictObject({
          currency: z.string().regex(/^[A-Z]{3}$/).optional().describe("ISO 4217 currency code in capitals, e.g. PKR or USD."),
          low_stock_buffer: z.number().int().min(0).max(1000).optional().describe("Extra units added to every reorder point before a product counts as low, 0 to 1000."),
        })
        .refine((i) => Object.values(i).some((v) => v !== undefined), { message: "Give at least one setting to change." }),
      outputSchema: Settings,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (changes) => {
      if (tenant.role !== "manager") return forbidden("update_company_settings", "change the settings");
      try {
        const settings = await writeSettings(deps.inventory, tenant, changes);
        return { content: [{ type: "text", text: `Saved. ${describe(settings)}` }], structuredContent: settings };
      } catch (error) {
        return databaseError(error);
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a person",
      description:
        "Invite someone by email to this company, as staff (default: stock counts, receiving, purchase-order drafts) or a manager (also approves purchase orders, adds products and suppliers, manages people and the plan). Managers only. Returns a private link to send them: it works once, only for that email, and expires in 48 hours. After accepting, they connect this app and choose this company.",
      inputSchema: z.strictObject({
        email: z.email().max(254).describe("The email address the person will sign in with."),
        role: z.enum(["staff", "manager"]).default("staff").describe("staff or manager."),
      }),
      outputSchema: z.object({ email: z.string(), role: z.string(), accept_url: z.string(), expires_at: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, role }) => {
      if (tenant.role !== "manager") return forbidden("invite_member", "invite people");
      const address = email.toLowerCase();
      const existing = await deps.db
        .prepare("SELECT 1 FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ? AND lower(u.email) = ?")
        .bind(tenant.orgId, address)
        .first();
      if (existing) return toolError(`${address} is already in this company.`);

      // Better Auth's invitation row, written directly because its API needs
      // a browser session. The accept page (/accept-invite) then uses Better
      // Auth's own checks: signed in, same email, pending, not expired.
      const id = crypto.randomUUID();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
      await deps.db
        .prepare(
          `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId)
           VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
        )
        .bind(id, tenant.orgId, address, STORED_ROLE[role], expiresAt.toISOString(), now.toISOString(), tenant.userId)
        .run();
      const acceptUrl = `${deps.baseUrl}/accept-invite?id=${id}`;
      return {
        content: [
          {
            type: "text",
            text: `Invitation for ${address} as ${role}. Send them this link (it works once, only for that email, for 48 hours): ${acceptUrl}`,
          },
        ],
        structuredContent: { email: address, role, accept_url: acceptUrl, expires_at: expiresAt.toISOString() },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a person",
      description:
        "Remove a person from this company by email. Managers only. They lose access on their very next call. You can't remove yourself or the company's last manager. The server asks the user to type the person's email before anything happens, because it can't be undone except by inviting them again.",
      inputSchema: z.strictObject({
        email: z.email().max(254).describe("The email of the member to remove."),
        ...approvalFields,
      }),
      outputSchema: z.object({ removed: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) => {
      const { email } = input;
      if (tenant.role !== "manager") return forbidden("remove_member", "remove people");
      const address = email.toLowerCase();
      // Only looked up inside the caller's company, so another company's
      // member reads exactly like someone who doesn't exist.
      const target = await deps.db
        .prepare("SELECT m.userId AS userId, m.role AS role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ? AND lower(u.email) = ?")
        .bind(tenant.orgId, address)
        .first<{ userId: string; role: string }>();
      if (!target) return toolError(`${address} is not in this company.`);
      if (target.userId === tenant.userId) return toolError("You can't remove yourself. Ask another manager to do it.");
      if (target.role.split(",").includes("admin")) {
        const admins = await deps.db
          .prepare("SELECT count(*) AS n FROM member WHERE organizationId = ? AND (',' || role || ',') LIKE '%,admin,%'")
          .bind(tenant.orgId)
          .first<{ n: number }>();
        if ((admins?.n ?? 0) <= 1) return toolError("That is the company's last manager. Make someone else a manager first.");
      }
      const approval = await deps.approve(ctx, {
        tool: "remove_member",
        args: input,
        word: address,
        summary: `This removes ${address} from the company. They lose access on their next call, and only a new invitation brings them back.`,
      });
      if (!approval.approved) return approval.result;
      await deps.db.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(tenant.orgId, target.userId).run();
      return { content: [{ type: "text", text: `Removed ${address}. They lose access on their next call.` }], structuredContent: { removed: address } };
    },
  );
}

function describe(s: Settings): string {
  return `Currency ${s.currency}; low-stock buffer ${s.low_stock_buffer} unit(s) on top of each reorder point.`;
}
