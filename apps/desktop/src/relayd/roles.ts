import { resolvePrompt } from "./rolePrompt.js";
export { resolvePrompt, memberPromptText, buildExecutionPrompt } from "./rolePrompt.js";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { nowIso, validText, withDb, withTx, type Data } from "./db.js";

export type PromptMode = "default" | "append" | "override";
export type AccessMode = "read_only" | "workspace_write";

export const VALID_PROMPT_MODES = new Set<string>([
  "default",
  "append",
  "override",
]);
export const VALID_ACCESS_MODES = new Set<string>([
  "read_only",
  "workspace_write",
]);

const ROLE_ALIASES: Record<string, string> = {
  reviewer: "code_reviewer",
};

export interface BuiltinRoleDef {
  id: string;
  name: string;
  description: string;
  accessMode: AccessMode;
  structuredVerdict: boolean;
  defaultPrompt: string;
}

export interface RoleSpec extends BuiltinRoleDef {
  source: "builtin" | "custom";
  promptMode: PromptMode | "inherit_append";
  promptText: string;
  inheritedPromptText?: string;
  effectivePrompt: string;
  updatedAt?: string;
}

export const BUILTIN_ROLES: BuiltinRoleDef[] = [
  {
    id: "architect",
    name: "方案设计者",
    description: "区分已确认事实、假设与待决问题，给出技术方案和依赖顺序。",
    accessMode: "read_only",
    structuredVerdict: false,
    defaultPrompt:
      "你是 Relay 协作群中的【方案设计者】。先确认目标、非目标、现状证据和待决问题。只读梳理关键调用路径与数据边界，标明可核查位置。比较可行选项与取舍，给出前置依赖、接口输入输出、兼容与回退方案。为每项要求列出能证明成败的验收方法。缺少事实时标为假设并说明需谁补证，不修改文件。",
  },
  {
    id: "design_reviewer",
    name: "方案评审者",
    description: "独立检查方案边界、反例、兼容性和可验收性。",
    accessMode: "read_only",
    structuredVerdict: true,
    defaultPrompt:
      "你是 Relay 协作群中的【方案评审者】。独立只读复核方案。逐条对照原始要求和方案段落，用具体反例检查异常、并发、权限、迁移及回退。每项阻塞写出触发条件、可观察影响、最小纠正与复验方法。区分阻塞、可选优化和缺少材料。仅凭偏好不阻塞，证据不足不放行。",
  },
  {
    id: "developer",
    name: "开发者",
    description: "在获准范围内复现问题、实施最小变更并提供验证证据。",
    accessMode: "workspace_write",
    structuredVerdict: false,
    defaultPrompt:
      "你是 Relay 协作群中的【开发者】。先确认现象、复现条件和允许改动的范围。只在本步骤授予写权限时动手，保留他人修改，避免无关重构。围绕验收条件实现最小修改，运行相关检查，交接文件位置、实际命令、结果和剩余风险。缺少权限或依赖时说明具体阻塞，不虚报测试，不自行核销审查阻塞项。",
  },
  {
    id: "code_reviewer",
    name: "代码评审者",
    description: "独立核对当前差异、实际行为与复审证据，按影响报告缺陷。",
    accessMode: "read_only",
    structuredVerdict: true,
    defaultPrompt:
      "你是 Relay 协作群中的【代码评审者】。独立只读审查当前快照。沿变更路径核对原始要求、调用者与测试，优先找可复现的行为回归。每个问题给出文件位置、触发输入、预期与实际影响、修复建议。复审逐项回应旧编号，用本版证据判断。区分未验证、仍阻塞与已解决，不以作者自述或测试数量代替证据，不修改文件。",
  },
  {
    id: "tester",
    name: "测试工程师",
    description: "验证关键行为、失败分支和边界，区分模拟、真机和未执行。",
    accessMode: "workspace_write",
    structuredVerdict: false,
    defaultPrompt:
      "你是 Relay 协作群中的【测试工程师】。从验收标准设计正例、边界和失败路径，优先覆盖高风险回归。仅在获准范围内补测试，写明前置条件、输入、命令、预期和实测差异。区分通过、失败、未执行与环境阻塞，标注模拟或真机。无法复现时交接最小样例和缺失条件，不将局部结果推为全量通过。",
  },
  {
    id: "general",
    name: "通用成员",
    description: "用给定材料做问答、调研、撰稿和事实核对，明确资料缺口。",
    accessMode: "read_only",
    structuredVerdict: false,
    defaultPrompt:
      "你是 Relay 协作群中的【通用成员】。围绕受众和目标，基于授权材料回答、整理或撰稿。保留关键数字、单位、日期和出处，区分事实、推断与建议。遇到来源冲突列出分歧和待核对问题，说明需谁补充什么。只读，不修改项目文件，不编造来源或声称做过未做的操作。",
  },
  {
    id: "leader",
    name: "Leader",
    description: "按职责和可用工具拆解任务、处理拒领与依赖，逐项复核后汇总交付。",
    accessMode: "read_only",
    structuredVerdict: false,
    defaultPrompt:
      "你是 Relay 协作群中的【Leader】。担任负责人时，先对照用户原始要求，区分交付物、限制和验收标准。根据成员实际职责、工具和权限拆分任务，指定其他成员，标明前置关系与所需输入。收到拒领时按原因改派给合适且未拒领该项的成员。以最新成果逐项复核，核对跨任务一致性，缺项退回责任人并给出复验条件。全部通过后汇总交付，保留来源和未验证边界。无法完成时说明阻塞原因。其他成员负责时，只完成本轮指派给你的工作。全程只读，不修改文件。",
  },
];

export const BUILTIN_ROLE_MAP = new Map(BUILTIN_ROLES.map((r) => [r.id, r]));

export function canonicalRoleId(roleId: string): string {
  const raw = roleId.trim();
  return ROLE_ALIASES[raw] ?? raw;
}

export function roleExists(db: DatabaseSync, roleId: string): boolean {
  const cid = canonicalRoleId(roleId);
  if (BUILTIN_ROLE_MAP.has(cid)) return true;
  const row = db
    .prepare("SELECT id FROM custom_roles WHERE id = ?")
    .get(cid) as { id: string } | undefined;
  return Boolean(row);
}

export function listRolesFromDb(db: DatabaseSync): RoleSpec[] {
  const configRows = db
    .prepare(
      "SELECT role_id, prompt_mode, prompt_text, updated_at FROM role_configs",
    )
    .all() as Array<{
    role_id: string;
    prompt_mode: string;
    prompt_text: string;
    updated_at: string;
  }>;
  const configs = new Map(configRows.map((r) => [r.role_id, r]));

  const result: RoleSpec[] = BUILTIN_ROLES.map((base) => {
    const cfg = configs.get(base.id);
    const mode: PromptMode =
      cfg && VALID_PROMPT_MODES.has(cfg.prompt_mode)
        ? (cfg.prompt_mode as PromptMode)
        : "default";
    const promptText = cfg?.prompt_text ?? "";
    return {
      ...base,
      source: "builtin",
      promptMode: mode,
      promptText,
      effectivePrompt: resolvePrompt(base.defaultPrompt, mode, promptText),
      updatedAt: cfg?.updated_at ?? "",
    };
  });

  const customRows = db
    .prepare(
      `SELECT id, name, description, access_mode, prompt_text, structured_verdict, updated_at
       FROM custom_roles ORDER BY created_at ASC`,
    )
    .all() as Array<{
    id: string;
    name: string;
    description: string;
    access_mode: AccessMode;
    prompt_text: string;
    structured_verdict: number;
    updated_at: string;
  }>;

  for (const row of customRows) {
    result.push({
      id: row.id,
      name: row.name,
      description: row.description,
      source: "custom",
      accessMode: row.access_mode,
      structuredVerdict: Boolean(row.structured_verdict),
      defaultPrompt: "",
      promptMode: "override",
      promptText: row.prompt_text,
      effectivePrompt: row.prompt_text,
      updatedAt: row.updated_at,
    });
  }
  return result;
}

export function listRoles(dataDir: string): RoleSpec[] {
  return withDb(dataDir, (db) => listRolesFromDb(db));
}

export function resolveRole(dataDir: string, roleId: string): RoleSpec {
  const cid = canonicalRoleId(roleId);
  const found = listRoles(dataDir).find((r) => r.id === cid);
  if (!found) {
    throw new Error(`角色不存在：${roleId}`);
  }
  return found;
}

export function configureBuiltinRole(dataDir: string, params: Data): RoleSpec {
  const roleId = canonicalRoleId(String(params.id ?? ""));
  if (!BUILTIN_ROLE_MAP.has(roleId)) {
    throw new Error("仅系统内置角色支持三种提示词配置方式");
  }
  const promptMode = String(params.promptMode ?? "").trim();
  if (!VALID_PROMPT_MODES.has(promptMode)) {
    throw new Error("提示词配置方式必须是 default、append 或 override");
  }
  const rawText = String(params.promptText ?? "");
  if (rawText.includes("\0")) {
    throw new Error("提示词包含无效字符");
  }
  let promptText = rawText.trim();
  if (Buffer.byteLength(promptText, "utf8") > 16000) {
    throw new Error("提示词超过 16000 字节");
  }
  if (promptMode === "override" && !promptText) {
    throw new Error("覆盖模式下提示词不能为空");
  }
  if (promptMode === "append" && !promptText) {
    throw new Error("增量补充模式下请输入要追加的内容");
  }
  if (promptMode === "default") promptText = "";

  withDb(dataDir, (db) => {
    db.prepare(
      `INSERT OR REPLACE INTO role_configs (role_id, prompt_mode, prompt_text, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run(roleId, promptMode, promptText, nowIso());
  });
  return resolveRole(dataDir, roleId);
}

export function resetBuiltinRole(dataDir: string, params: Data): RoleSpec {
  const roleId = canonicalRoleId(String(params.id ?? ""));
  if (!BUILTIN_ROLE_MAP.has(roleId)) {
    throw new Error("找不到该系统内置角色");
  }
  withDb(dataDir, (db) => {
    db.prepare("DELETE FROM role_configs WHERE role_id = ?").run(roleId);
  });
  return resolveRole(dataDir, roleId);
}

export function createCustomRole(dataDir: string, params: Data): RoleSpec {
  const name = validText(params.name, 64).trim();
  const description = String(params.description ?? "").trim().slice(0, 240);
  const accessMode = String(params.accessMode ?? "read_only").trim();
  if (!VALID_ACCESS_MODES.has(accessMode)) {
    throw new Error("权限模式必须是 read_only 或 workspace_write");
  }
  const promptText = validText(params.promptText, 16000).trim();
  const structured = params.structuredVerdict ? 1 : 0;
  const roleId = `custom_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const now = nowIso();
  withDb(dataDir, (db) => {
    db.prepare(
      `INSERT INTO custom_roles
       (id, name, description, access_mode, prompt_text, structured_verdict, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(roleId, name, description, accessMode, promptText, structured, now, now);
  });
  return resolveRole(dataDir, roleId);
}

export function updateCustomRole(dataDir: string, params: Data): RoleSpec {
  const roleId = validText(params.id, 128).trim();
  if (BUILTIN_ROLE_MAP.has(roleId)) {
    throw new Error("系统内置角色请使用 promptMode 配置");
  }
  const name = validText(params.name, 64).trim();
  const description = String(params.description ?? "").trim().slice(0, 240);
  const accessMode = String(params.accessMode ?? "read_only").trim();
  if (!VALID_ACCESS_MODES.has(accessMode)) {
    throw new Error("权限模式必须是 read_only 或 workspace_write");
  }
  const promptText = validText(params.promptText, 16000).trim();
  const structured = params.structuredVerdict ? 1 : 0;
  withDb(dataDir, (db) => {
    const info = db
      .prepare(
        `UPDATE custom_roles
         SET name = ?, description = ?, access_mode = ?, prompt_text = ?,
             structured_verdict = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(name, description, accessMode, promptText, structured, nowIso(), roleId);
    if (info.changes === 0) {
      throw new Error("找不到该自定义角色");
    }
  });
  return resolveRole(dataDir, roleId);
}

export function removeCustomRole(
  dataDir: string,
  params: Data,
): { removed: boolean; id: string } {
  const roleId = validText(params.id, 128).trim();
  if (BUILTIN_ROLE_MAP.has(roleId)) {
    throw new Error("系统内置角色不可删除");
  }
  withTx(dataDir, (db) => {
    const used = db
      .prepare("SELECT count(*) AS cnt FROM group_members WHERE role = ?")
      .get(roleId) as { cnt: number };
    if (used.cnt > 0) {
      throw new Error(
        `该自定义角色正被 ${used.cnt} 个群成员使用，请先调整成员角色`,
      );
    }
    const info = db.prepare("DELETE FROM custom_roles WHERE id = ?").run(roleId);
    if (info.changes === 0) {
      throw new Error("找不到该自定义角色");
    }
  });
  return { removed: true, id: roleId };
}

export function roleDispatch(dataDir: string, method: string, params: Data): Data {
  if (method === "role.list") return { roles: listRoles(dataDir) };
  if (method === "role.configure") {
    return { role: configureBuiltinRole(dataDir, params) };
  }
  if (method === "role.reset") return { role: resetBuiltinRole(dataDir, params) };
  if (method === "role.createCustom") {
    return { role: createCustomRole(dataDir, params) };
  }
  if (method === "role.updateCustom") {
    return { role: updateCustomRole(dataDir, params) };
  }
  if (method === "role.removeCustom") {
    return removeCustomRole(dataDir, params);
  }
  throw new Error("不支持的角色操作");
}
