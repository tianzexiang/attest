# 用例与 e2e 测试

## 目录与脚手架

- 用例：`.attest/projects/<project>/cases/`，路径来自 `project.json` 的 `caseDir`。
- 测试：`.attest/projects/<project>/tests/`，路径来自 `testDir`。
- `attest init` 生成 `cases/EXAMPLE.md`、`tests/EXAMPLE.e2e.ts`、`tests/_state.ts`、`e2e.config.ts` 和项目 `package.json`，并在工作区根 `.attest/node_modules/` 链接好共享运行依赖，无需 npm install。

## 从 PRD 生成用例与测试

1. 读输入：PRD、需求文档、已有测试文件（Excel/Markdown/飞书文档导出均可）或用户口述；提炼出可验证的场景清单。
2. 写用例文件 `cases/<feature>.md`：每个场景一节 `## <ID>: <标题>`，配 Preconditions、Steps、Expected；ID 项目内唯一且稳定（如 `LOGIN-001`），后续失败对回全靠它。
3. 生成测试 `tests/<feature>.e2e.ts`：测试标题以同 ID 开头；一条场景一个 `test()`；登录态交给 `beforeEach` 里的 `applyAttestState`，测试里只写目标页面的操作与断言。
4. 页面结构不确定时，先写一条冒烟测试（`app.open('/')` 后断言 `body` 可见），加 `--headed` 跑一次，从报告的截图与 `trace.md` 读到真实页面结构后再写其余断言。
5. 只跑新文件验证：`attest run --project <p> --env test --test tests/<feature>.e2e.ts --json`；失败读 `data.report` 的截图与 trace 修选择器，重跑到绿，再跑全量。

## 用例格式

```md
# CASE-001: 打开多维表格

- **Environment**: test
- **Preconditions**: 已登录且账号对目标表格有权限

## Steps

1. 打开 `/`。
2. 打开多维表格。

## Expected

- 表格网格可见。
- 首行表头显示字段名。
```

一个文件放一组用例；单用例用 `# <ID>: <标题>`，多用例时每个用例用 `## <ID>: <标题>`。ID 在项目内唯一，建议 `CASE-<三位序号>`，测试标题原样复用同一个 ID，失败时才能对回用例。

## 测试格式

TesterArmy 的 web 测试从 `@e2e-dev/web` 取 `test` 与钩子，从 `e2e` 取 `expect`；登录态用 `_state.ts` 的 `applyAttestState` 恢复：

```ts
// tests/CASE-001.e2e.ts
import { expect } from 'e2e'
import { beforeEach, test } from '@e2e-dev/web'
import { applyAttestState } from './_state'

beforeEach(async ({ browser }) => {
  await applyAttestState(browser)
})

test('CASE-001 打开多维表格', async ({ app, browser }) => {
  await app.open('/')
  await expect(browser.locator('[data-testid="sheet-grid"]')).toBeVisible()
  await app.screenshot('sheet-visible')
})
```

- `applyAttestState(browser)` 读取本次运行注入的状态文件并注入 cookie 与 storage；每个测试文件都加这个 `beforeEach`。多账号时写 `applyAttestState(browser, 'bob')`，不传就用第一个账号。
- 截图留证：每条用例在核心断言后调用 `await app.screenshot('<label>')`；额外自定义留证图使用 `./_state` 导出的 `resultScreenshotPath('<category>', '<name>')`，临时调试图使用 `tmpScreenshotPath('<name>')`（目录约定见 state 参考）。
- `app.open('/path')` 相对该项目环境条目的 `url` 解析，测试里写路径，环境切换由 `--env` 完成。
- 登录态由 `attest login` 在运行前抓取，测试用 `_state.ts` 注入；测试从目标页面开始，不写登录步骤。
- 稳定的元素用 `browser.locator('role=button[name="..."]')`、`browser.locator('[data-testid="..."]')` 与 `expect` 断言（web 引擎只有 `browser.locator`，`screen.getByRole` 是移动端 api）；locator 表达不了的流程（步骤长、页面结构多变）用 `agent.act('目标')` 规划执行、`agent.assert('结果')` 模型判定，模型在 `project.json` 的 `model` 块配置，未配置时这些步骤报 `MODEL_UNAVAILABLE`。

## e2e 配置

`attest init` 生成的 `e2e.config.ts` 使用 `E2EConfig`（来自 `e2e`）和 `web()`（来自 `@e2e-dev/web`），浏览器由 `createProxyProvider` 或 `createAttachProvider`（来自 `attest/testerarmy`）提供——带 `--cdp` 时接已有浏览器，否则自己起，`app.url` 读 `process.env.ATTEST_BASE_URL!`。`attest run` 设置 `ATTEST_BASE_URL`、`ATTEST_PROXY_URL`、`ATTEST_HEADED`、`ATTEST_STATES`（账号名到状态文件的映射）、`ATTEST_ENV_COOKIES`、`ATTEST_TIER`、`ATTEST_PROJECT_DIR`、`ATTEST_SCREENSHOT_TMP_DIR`、`ATTEST_SCREENSHOT_RESULTS_DIR`，带 `--cdp` 时还有 `ATTEST_CDP_ENDPOINT`。改环境改 `project.json` 里对应条目，下一次运行传给 e2e。

底层 `e2e run` 把结构化结果写到 `<output>/report.json`，`--output <dir>` 选择结果目录；attest 固定用 `reports/<run-id>/e2e`，所以原始文件在项目的 `reports/<run-id>/e2e/report.json`。面向交付的报告是同一运行目录下的 `index.html` 与 `summary.md`。

## 运行与完成判据

```bash
attest run --project <p> --env test --test tests/CASE-001.e2e.ts --json
attest run --project <p> --env test --headed --json
```

- `--test` 只跑匹配的文件或 glob；先用它验证一条用例，再跑全量。
- `--headed` 打开可见浏览器，用于确认 locator 和页面状态。
- 完成判据：`data.failures` 里每个失败项的 `title` 都能在 `cases/` 找到同 ID 的用例；全量运行时用例 ID 集合与测试标题 ID 集合一致。
