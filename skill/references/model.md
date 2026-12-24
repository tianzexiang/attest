# 模型配置与 agent 自然语言步骤

- 配置模型
- 写 agent 测试
- 可调参数（可选）
- 回放缓存：act 步骤不重复烧钱
- 没配模型时
- 常见错误与修法
- 升级旧项目
- 完成判据

TesterArmy 的 `agent` fixture 用模型规划和执行浏览器操作：`agent.act('目标')` 让模型自己找按钮、填表单、走流程，`agent.assert('断言')` 用模型判断页面状态。locator 写不出的流程（页面结构多变、步骤长）用它最省。

## 配置模型

模型是 OpenAI 兼容接口，两处配置：

1. `project.json` 加 `model` 块（key 不写进文件）：

```json
{
  "model": {
    "name": "deepseek-v4.1-flash",
    "baseURL": "https://gateway.example.com/v1",
    "apiKeyEnv": "TEAM_GATEWAY_KEY"
  }
}
```

- `name`：模型名，原样发给接口。
- `baseURL`：OpenAI 兼容接口地址（到 `/v1` 为止）。
- `apiKeyEnv`：存放 API key 的环境变量名，缺省 `ATTEST_MODEL_API_KEY`。

2. 终端里 export key（只需一次，按 shell 会话算）：

```bash
export TEAM_GATEWAY_KEY=sk-xxx      # Windows PowerShell: $env:TEAM_GATEWAY_KEY="sk-xxx"
```

`attest run` 把这三样通过 `ATTEST_MODEL`、`ATTEST_MODEL_BASE_URL`、`ATTEST_MODEL_API_KEY` 传给 e2e；生成的 `e2e.config.ts` 据此构造 `agents.default.model`。改模型改 `project.json`，下一次 run 生效。

## 写 agent 测试

`agent` fixture 有四个方法，前两个最常用：

```ts
test('LOGIN-010 agent 完成登录', async ({ app, agent }) => {
  await app.open('/login')
  await agent.act('填写账号和密码，然后提交登录')     // 规划并执行一段流程
  await agent.assert('页面显示已登录的工作台')        // 用模型判断页面状态
  const title = await agent.extract('返回当前文档的标题', {
    schema: z.object({ title: z.string() }),          // 结构化提取
  })
  await agent.waitFor('列表里出现至少一行数据')        // 轮询自然语言条件
})
```

- 指令写目标和结果，不写"点哪个坐标"：`提交表单`、`打开新建菜单`，让模型自己定位。
- 断言同样写结果：`显示成功提示`、`表格为空`。
- 稳定可定位的简单断言（按钮可见、文本相等）仍用 locator + `expect`，更快更便宜；agent 用在 locator 表达不了的流程上。
- agent 步骤消耗模型调用，一个 `act` 默认最多 25 步 / 25 次模型调用；`project.json` 没有的参数走 TesterArmy 默认。

## 可调参数（可选）

在生成的 `e2e.config.ts` 的 `agents.default` 里加（不放在 project.json）：

- `context`：业务词表，告诉模型界面叫什么、功能在哪，最长 16384 字节。团队术语多时最值得配。
- `system`：act 的执行守则（先验证再结束之类），judgment 不看它。
- `judge`：单独给 `assert`/`waitFor`/`extract` 配判分模型，与执行模型分开。
- `maxSteps` / `maxModelCalls` / `judgmentTimeout`：预算与超时。

## 回放缓存：act 步骤不重复烧钱

TesterArmy 对 `agent.act` 的动作步骤默认开回放缓存（`<项目>/.e2e/cache/`，已 gitignore）：

- 第一次跑：模型规划并执行，动作步骤写入缓存。
- 之后跑：默认直接回放，不产生这部分模型调用。
- `agent.assert` / `waitFor` / `extract` 是判定层，每次都要看当前页面现判，**不走缓存**。
- 页面改版导致旧回放失效时：`--strict-cache` 明确报 `REPLAY_STALE`（不会静默换成模型重跑）；`--no-cache` 忽略缓存重新用模型学习，并写回新缓存。
- 调试模型每一步：`--ai-trace`，产物在本次运行的 `<output>/ai-trace.json`。
- 压测稳定性：`--repeat-each 5 --no-cache --test <file>` 连跑多次真实模型。

## 没配模型时

`project.json` 没有 `model` 块（或 `ATTEST_MODEL` 为空）时，agent 步骤报 `MODEL_UNAVAILABLE`，locator 测试不受影响。修法：补上 `model` 块并 export key，重跑。

key 泄露面：key 只存在于环境变量，报告与日志会脱敏模型输入；测试里也不要把 key 打进页面或断言。

## 常见错误与修法

| 报错（怎么认出来） | 原因 | 修法 |
| --- | --- | --- |
| `MODEL_UNAVAILABLE` | `project.json` 没有 `model` 块，或 `ATTEST_MODEL` 为空 | 补 `model` 块，重跑 |
| `the "ai" package is not installed` | 工具依赖不完整 | 重装 skill（`attest install-skill`），新版本已把 `ai` 列为正式依赖 |
| `model provider failed: Invalid JSON response` | 网关不传 `stream` 时默认回 SSE；SDK 非流式请求省略该字段 | 确认项目 `e2e.config.ts` 是含 `fetchModel` 的新模板（自动补 `stream:false`）；旧项目按下方升级 |
| `模型参数有误` / `ModelParamsError` | 网关拒绝 `tool_choice:"required"`（agent.act 依赖它） | 同上：新模板的 `fetchModel` 会把 `required` 降级为 `auto`；旧项目升级 |
| `401` / `403` / `Unauthorized` | key 无效、过期，或 `apiKeyEnv` 指向的环境变量名写错 | 确认 export 的变量名与 `apiKeyEnv` 一致，换新 key |
| `model not found` / 模型不存在 | `model.name` 与网关实际模型名不符 | 用 `curl <baseURL>/models` 或网关文档核对 |
| 连接超时 / `fetch failed` | `baseURL` 错、网络或代理拦截 | `curl <baseURL>/chat/completions` 验证；模型请求由 Node 直连，不走浏览器代理 |
| `agent.act` 在 `auto` 降级后不调工具 | 网关不支持强制工具调用 | 换支持 `tool_choice:"required"` 的网关；或该步骤改用 locator |

## 升级旧项目

`attest init` 不会覆盖已存在的 `e2e.config.ts`。旧项目要获得模型兼容层：把 `project.json` 的 `model` 块配好，用新模板替换项目的 `e2e.config.ts`（保留自己的 `projectId`），并在项目 `package.json` 的 devDependencies 补 `ai` 与 `@ai-sdk/openai-compatible`。链接依赖由 `attest run` 自动修复。

## 完成判据

- `attest run --project <p> --env <env> --json` 里 agent 用例通过，`data.report` 的 trace 里有模型步骤记录。
- 故意把 `baseURL` 改错应得到模型连接错误而不是 locator 错误，证明配置生效。
