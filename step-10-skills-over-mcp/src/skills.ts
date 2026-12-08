// Step 10: skills are instructions a model loads only when a task needs
// them, served by the same server that owns the tools.
//
// The Markdown lives under skills/<name>/ in this folder, so git versions it
// next to the tools it describes. Vite's ?raw import bakes it into the Worker
// at build time; nothing is read from disk or a bucket at run time.
//
// The MCP SDK does the protocol work (skills/list, skills/get, skill://
// resources and the capability). We supply a SkillSource, built per request,
// so the company playbook comes from the signed-in tenant and never from
// anything the client sends.
import type { ServerContext } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { TenantContext } from "./tenant";
import { getPlaybook, isEmpty, renderPlaybookSkill } from "./playbook";
import reviewSkill from "../skills/monthly-sales-review/SKILL.md?raw";
import reviewWidgets from "../skills/monthly-sales-review/references/widgets.md?raw";

// Every skill sits under this prefix. The last part of the path must match
// the name in the frontmatter, so the address is
// skill://stockroom/<name>/SKILL.md.
export const SKILL_ROOT = "skill://stockroom/";

// Skills every company gets. The text is fixed and holds no company data.
// Keys are paths inside the skill's folder.
const SHARED: Record<string, Record<string, string>> = {
  "monthly-sales-review": {
    "SKILL.md": reviewSkill,
    "references/widgets.md": reviewWidgets,
  },
};

interface Served {
  skill: Skill;
  // URI -> file text, used by resources/read.
  files: Map<string, string>;
}

// skillEntry hashes each file and checks the frontmatter. A host ties its
// approval to those hashes, so one changed byte means the user is asked
// again before the skill loads.
async function build(name: string, files: Record<string, string>): Promise<Served> {
  const skill = await skillEntry(`stockroom/${name}`, files);
  const byUri = new Map(Object.entries(files).map(([path, text]) => [`${SKILL_ROOT}${name}/${path}`, text]));
  return { skill, files: byUri };
}

// The shared files never change while the isolate lives, so building them
// once and reusing the result is safe. No request data is kept here.
let shared: Promise<Served[]> | undefined;
const sharedSkills = () => (shared ??= Promise.all(Object.entries(SHARED).map(([name, files]) => build(name, files))));

// What one caller may see: the shared skills, plus the playbook of the
// caller's own company when it has one. The company comes from the verified
// token, and the playbook's address is the same for every company, so a
// client has no company ID to tamper with. Reading on every call means an
// edit shows up in the next list with a new hash.
async function skillsFor(tenant: TenantContext): Promise<Served[]> {
  const [shared, playbook] = await Promise.all([sharedSkills(), getPlaybook(tenant)]);
  if (isEmpty(playbook)) return shared;
  return [...shared, await build("company-playbook", { "SKILL.md": renderPlaybookSkill(playbook) })];
}

export function skillsExtension(tenant: TenantContext): SkillsExtension {
  const source: SkillSource = {
    // A handful of skills: one page, no cursor.
    async list(_params, _ctx: ServerContext) {
      return { skills: (await skillsFor(tenant)).map((s) => s.skill) };
    },
    async get(uri) {
      return (await skillsFor(tenant)).find((s) => s.skill.uri === uri)?.skill;
    },
    async read(uri) {
      for (const s of await skillsFor(tenant)) {
        const text = s.files.get(uri);
        if (text !== undefined) return { text, mimeType: "text/markdown" };
      }
      return undefined; // the SDK answers "resource not found"
    },
    // No listResources: a skill file is found through skills/list, not by
    // browsing resources. The spec also says a host must not treat a
    // resource as a skill just because its address starts with skill://.
  };
  return new SkillsExtension({
    source,
    baseUri: SKILL_ROOT,
    // The list and the files depend on who asks, because of the playbook.
    // So the answer is private to the caller and is not reused without
    // asking again. These are the SDK defaults, written down here on purpose.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
}
