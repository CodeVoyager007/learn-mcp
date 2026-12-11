import type { McpServer } from "@modelcontextprotocol/server";
import { Playbook, PlaybookChanges, writePlaybook } from "./playbook";
import type { ForTenant } from "./sales-db";
import type { TenantContext } from "./tenant";
import { databaseError, toolError } from "./tool-result";

// The only way to change a company's playbook. Admins only, checked against
// the role /mcp read from the membership table on THIS request.
export function registerPlaybookTools(server: McpServer, tenant: TenantContext, sales: ForTenant): void {
  server.registerTool(
    "update_company_playbook",
    {
      title: "Update company playbook",
      description:
        "Change this company's sales playbook: monthly targets, product terms and sign-off steps. Only company admins may do this; members get a permission error. Give only the fields to change; a list you give replaces the stored list. The values are stored as plain text data. Confirm the new values with the user first.",
      inputSchema: PlaybookChanges.refine((i) => Object.values(i).some((v) => v !== undefined), { message: "Give at least one field to change." }),
      outputSchema: Playbook,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (changes) => {
      if (tenant.role !== "admin") {
        return toolError("Forbidden (403): update_company_playbook is only for company admins, and this user is a member. Ask a company admin to change the playbook.");
      }
      try {
        const playbook = await writePlaybook(sales, tenant.userId, changes);
        return {
          content: [{ type: "text", text: "Saved. The company-playbook skill now has new content, so a client may ask to approve it again." }],
          structuredContent: playbook,
        };
      } catch (error) {
        return databaseError(error);
      }
    },
  );
}
