import type { McpServer } from "@modelcontextprotocol/server";
import { type Skill, type SkillSource, skillEntry, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import salesReview from "../skills/monthly-sales-review/SKILL.md";
import { readPlaybook, renderPlaybook } from "./playbook";
import type { ForTenant } from "./sales-db";
import type { TenantContext } from "./tenant";

// Skills over MCP. The SDK extension answers skills/list, skills/get and
// resources/read for skill:// URIs, and computes nothing about who may see
// what: that is this file.
//
// - A new source is built for every request, around that request's tenant.
//   Nothing about one company is kept for the next request.
// - The URIs are the same for every company. No company id is ever part of
//   a URI or a parameter, so there is nothing to swap for another company's.
// - Everything is cacheScope "private" with ttlMs 0, so no shared cache can
//   hand one company's answer to another.

interface ServedSkill {
  entry: Skill;
  text: string;
}

async function served(name: string, text: string): Promise<ServedSkill> {
  return { entry: await skillEntry(name, { "SKILL.md": text }), text };
}

const shared = () => served("monthly-sales-review", salesReview);

export function skillSourceFor(tenant: TenantContext, sales: ForTenant): SkillSource {
  const playbook = async () => served("company-playbook", renderPlaybook(await readPlaybook(sales)));

  // Reads the company's database only when the playbook itself is asked for.
  const find = async (uri: string): Promise<ServedSkill | undefined> => {
    if (uri === "skill://monthly-sales-review/SKILL.md") return shared();
    if (uri === "skill://company-playbook/SKILL.md") return playbook();
    return undefined;
  };

  const listAll = async (): Promise<ServedSkill[]> => {
    const skills = [await shared()];
    try {
      skills.push(await playbook());
    } catch (error) {
      // The shared skill still lists when the company's database is down.
      console.error("playbook unavailable", { orgId: tenant.orgId, requestId: tenant.requestId, code: (error as { code?: string }).code });
    }
    return skills;
  };

  return {
    list: async () => ({ skills: (await listAll()).map((s) => s.entry) }),
    get: async (uri) => (await find(uri))?.entry,
    read: async (uri) => {
      const skill = await find(uri);
      return skill && { text: skill.text, mimeType: "text/markdown" };
    },
  };
}

export function registerSkills(server: McpServer, tenant: TenantContext, sales: ForTenant): void {
  new SkillsExtension({ source: skillSourceFor(tenant, sales), cacheHint: { ttlMs: 0, cacheScope: "private" } }).attach(server);
}
