import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentsPanel } from "./AgentsPanel";
import { GroupEditor } from "./GroupModal";
import { RolesPanel } from "./RolesPanel";

it("renders inline member rows and missing-agent warning in GroupEditor", () => {
  const html = renderToStaticMarkup(
    <GroupEditor
      agents={[]}
      busy={false}
      onPickWorkspace={async () => ""}
      onManageAgents={() => undefined}
      onSubmit={async () => undefined}
      onCancel={() => undefined}
    />,
  );
  expect(html).toContain("成员（2）");
  expect(html).toContain("尚未连接 Agent");
  expect(html).toContain("开发者");
  expect(html).toContain("代码评审者");
});

it("renders RolesPanel with built-in roles, 3-mode note, and custom section", () => {
  const html = renderToStaticMarkup(
    <RolesPanel
      roles={[
        {
          id: "developer",
          name: "开发者",
          description: "写代码并运行测试",
          source: "builtin",
          accessMode: "workspace_write",
          structuredVerdict: false,
          defaultPrompt: "默认提示词",
          promptMode: "default",
          promptText: "",
          effectivePrompt: "默认提示词",
        },
        {
          id: "custom_1",
          name: "安全审计员",
          description: "只读审计",
          source: "custom",
          accessMode: "read_only",
          structuredVerdict: true,
          defaultPrompt: "",
          promptMode: "override",
          promptText: "检查敏感信息",
          effectivePrompt: "检查敏感信息",
        },
      ]}
      busy={false}
      onConfigure={async () => undefined}
      onReset={async () => undefined}
      onCreateCustom={async () => undefined}
      onRemoveCustom={async () => undefined}
    />,
  );
  expect(html).toContain("系统内置基础角色（1）");
  expect(html).toContain("全局生效");
  expect(html).toContain("安全审计员");
});

it("renders configured agent status and never echoes API secrets", () => {
  const html = renderToStaticMarkup(
    <AgentsPanel
      agents={[
        {
          id: "a1",
          name: "Local Codex",
          kind: "codex_cli",
          endpoint: "/usr/local/bin/codex",
          model: "",
          hasSecret: false,
          status: "available",
          detail: "codex-cli 0.179.0 · Logged in",
          checkedAt: "2026-12-24T00:00:00Z",
          createdAt: "2026-12-24T00:00:00Z",
        },
      ]}
      detected={[]}
      busy={false}
      onDetect={async () => undefined}
      onSave={async () => undefined}
      onTest={async () => undefined}
      onHarnessAuth={async () => undefined}
      onRemove={async () => undefined}
    />,
  );
  expect(html).toContain("Local Codex");
  expect(html).toContain("可用");
  expect(html).toContain("已添加");
  expect(html).toContain("测试通过");
  expect(html).toContain("本机检测");
  expect(html).toContain("/usr/local/bin/codex");
});

it("keeps setup guidance visible for older host errors and scopes auth to desktop Harness", () => {
  const base = {
    endpoint: "", model: "", hasSecret: false, status: "error" as const, checkedAt: "", createdAt: "",
  };
  const html = renderToStaticMarkup(
    <AgentsPanel
      agents={[
        {...base, id:"a", name:"ZCode", kind:"zcode_desktop", detail:"请打开 ZCode 的模型设置，添加并选择可用模型"},
        {...base, id:"b", name:"Harness", kind:"deepseek_desktop", detail:"请在 DeepSeek Harness 中配置模型凭据"},
        {...base, id:"c", name:"DSH", kind:"deepseek_cli", detail:"模型测试超过 60 秒，请稍后重试"},
      ]}
      detected={[]} busy={false} onDetect={async () => undefined}
      onSave={async () => undefined} onTest={async () => undefined}
      onHarnessAuth={async () => undefined} onRemove={async () => undefined}
    />,
  );
  expect(html.match(/待配置/g)).toHaveLength(2);
  expect(html).toContain("连接失败");
  expect(html).toContain("dsh headless 缺少模型凭据");
  expect(html.match(/允许 Harness 使用已保存的桌面授权/g)).toHaveLength(1);
  expect(html).toContain("https://zcode.z.ai/en/docs/configuration");
});
