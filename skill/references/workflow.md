# 测试工作流：从需求到可信的自动化

- 为什么是 TesterArmy
- 阶段 0：环境就绪
- 阶段 1：需求 → 用例清单
- 阶段 2：写测试
- 阶段 3：单条跑绿
- 阶段 4：全量回归与交付
- 阶段 5：维护
- 能力速查

这份规范回答一件事：**拿到一个项目和一份需求，怎么一步步把测试做出来、做稳、做快**。所有命令都在工作区父目录下执行，`<p>` 是项目名。

人只给「测什么、用哪个账号、这版应该是什么样」；读环境、写用例、写测试、跑绿、修报告都由你完成。卡住时先看命令输出里的 `action`，那里写着下一步该跑什么。

## 为什么是 TesterArmy

普通 Playwright 只能断言精确选择器；TesterArmy 多了三样东西，用好了差距很大：

1. **`agent.act` 自然语言驱动**：选择器难写、步骤长的流程（登录、建表、走审批）交给模型执行，测试代码只写目标。
2. **动作回放缓存**：`agent.act` 执行出的动作步骤第一次由模型规划，之后默认从缓存回放——不烧 token、快、结果稳定。`agent.assert` / `waitFor` / `extract` 是判定层，每次都要看当前页面现判，不走缓存。页面改版导致回放失效时，用 `--strict-cache` 暴露漂移、`--no-cache` 重新学习。
3. **证据链**：每次运行有截图、trace.md（每一步的页面状态）、`--ai-trace`（模型原始调用），失败能定位到具体步骤。

所以策略是：**能定位的用 locator（便宜稳定），定位不了的用 agent.act（灵活，有缓存兜底）**。

## 阶段 0：环境就绪

1. `attest workspace --json`——确认 `.attest/workspace.json` 与项目名。
2. 确认链路：`curl -x <env 条目的 proxy> -sS -o /dev/null -w '%{http_code}\n' <env 条目的 url>` 返回 2xx/3xx；条目里写了 `setup.verify` 就直接跑它。
3. 登录态：`attest login --project <p> --env <env>`（扫码），或浏览器已登录时 `attest login ... --cdp <endpoint>` 直接借用；也确认 `state/<env>/<account>.json` 存在且未过期。
4. 冒烟一条：`attest run --project <p> --env <env> --test tests/EXAMPLE.e2e.ts --json`。

完成判据：冒烟绿，`data.report` 存在，且 `data.screenshots.files` 含该冒烟用例归档到 `screenshots/results/` 的截图。冒烟不绿就先修环境/登录，别开始写用例。

## 阶段 1：需求 → 用例清单

输入可以是 PRD、需求文档、已有测试文件或口述。产出 `cases/<feature>.md`：

- 一条用例只验证一个行为；标题写用户可见结果。
- ID 规范 `<模块>-<三位>`（如 `ENTRY-001`），项目内唯一且不再改。
- 每条包含：Preconditions、Steps、Expected、数据要求（账号/文档/前置数据）。
- 先写 P0（主链路），再补边界与异常；不追求一次写全。

完成判据：每条用例都能回答"看到什么算通过"，且不需要读代码才能判断。

## 阶段 2：写测试

### 2.1 文件与结构

```ts
import { expect } from 'e2e'
import { beforeEach, test } from '@e2e-dev/web'
import { applyAttestState } from './_state'

beforeEach(async ({ browser }) => {
  await applyAttestState(browser)
})

test('ENTRY-001 空白表展示 AI 入口', async ({ app, browser }) => {
  await app.open('/latest')
  await expect(browser.locator('role=button[name="新建"]')).toBeVisible()
  await app.screenshot('entry-visible')
})
```

- 一个文件对应一个功能域；测试标题以用例 ID 开头（报告靠它回链用例）。
- 每个测试文件都加 `beforeEach(applyAttestState)`；登录态由 attest 注入，测试里不写登录步骤。
- 每条用例的关键断言后加 `await app.screenshot('<label>')`，保证无论通过或失败都有留证。

### 2.2 定位器优先级

1. `browser.locator('role=button[name="保存"]')`——按 ARIA 角色与可访问名，最稳。
2. `browser.locator('[data-testid="entry"]')`——有测试属性时。
3. 可见文本 `browser.locator('text=提交')`。
4. 从稳定父节点向下找，或 `frameLocator` 进 iframe 再找。

避免：`nth-child` 下标、坐标点击、依赖 DOM 层级。定位器拿不准时加 `--headed` 看真实页面，或先跑一条只做 `app.open` 的冒烟测试，从报告截图确认页面状态。

### 2.3 等待与断言

- 等待交给 `expect(locator)` 的条件重试（`toBeVisible` 等自带轮询）；等外部状态时用 `agent.waitFor`，或断言一个随状态变化、用户可见的节点。
- 断言用户能看到的：文案、数量、跳转后的 URL、状态变化。
- 不断言实现细节（class、内部 store、埋点变量值），除非用例本身就是埋点（见 2.5）。

### 2.4 数据与隔离

- 每条用例自建数据，名字带唯一后缀（时间戳/随机串），例如新建表格叫 `E2E-${Date.now()}`。
- 不依赖执行顺序，不共用可变状态；删除/回收放在用例末尾或留给定时清理。
- 同一账号并行会互相干扰时，用 `--workers 1` 或拆账号。

### 2.5 什么时候用 agent

用 `agent.act`：多步流程、选择器难写、页面结构经常变。指令写目标和结果：

```ts
test('ENTRY-020 agent 走完粘贴建表', async ({ app, agent }) => {
  await app.open('/latest')
  await agent.act('新建空白表格，在第一个单元格粘贴一段文字，确认数据出现在表格里')
  await agent.assert('表格第一行显示了刚才粘贴的文字')
})
```

不用 agent：单点可见性/文本断言——locator 更快更便宜。

- 配置模型见主文参考列表的模型指南；`context` 里写业务词表（界面叫什么、入口在哪），模型找元素会更准。
- 埋点类断言（`ai_show`/`ai_funcclick` 的参数）用 locator + 网络/全局变量断言，别让模型去"感觉"埋点。
- **缓存**：`agent.act` 的动作步骤默认写入 `.e2e/cache/` 并回放；`agent.assert`/`waitFor`/`extract` 每次现判、不缓存。页面大改后旧回放会失败：
  - 想确认真实页面行为：`--no-cache`（重新用模型，随后写回缓存）。
  - 想在 CI 抓住漂移：`--strict-cache`（回放不上就报 `REPLAY_STALE`，不会静默换模型）。

### 2.6 稳定性

- 只给真 flaky 加重试（`--retries 2`），重试前先读 trace 找根因。
- 怀疑偶发：`--repeat-each 5 --no-cache --test <file>` 连跑 5 次。

### 2.7 截图留证规范（必填）

- **每条正式用例必须截图留证**：在断言通过的关键状态下调用 `await app.screenshot('<step-label>')`。`attest run` 会自动把通过截图与失败截图分类复制到 `screenshots/results/`，并逐张校验清晰度：尺寸 < 1200×700、或页面空白/半渲染（边缘密度不足）的图会被标成 `UNVERIFIED`。门槛与修法见 evidence 参考。
- **截图必须清晰可读**：截整个视口，别只截小元素再放大；先断言再截图，避免截到 loading 骨架屏。报告里图片按容器全宽显示并附原图链接。
- **临时调试截图只进 `screenshots/tmp/`**：排查元素或页面状态的临时截图，必须通过 `./_state` 导出的 `tmpScreenshotPath('<name>')` 或环境变量 `ATTEST_SCREENSHOT_TMP_DIR` 写入 `screenshots/tmp/`（已默认 gitignore），避免把 `.png` 直接落盘在项目根目录。

## 阶段 3：单条跑绿

1. `attest run --project <p> --env <env> --test tests/<file>.e2e.ts --json`。
2. 失败读 `data.failures[0]`：`error` 说明断言差异，`screenshot` / `evidenceScreenshot` 看画面，`trace.md` 看每步页面状态。
3. 按类型修：
   - 找不到元素 → 改定位器（`--headed` 对照真实 DOM）。
   - 断言过宽/过窄 → 收紧或放宽为可观察结果。
   - 退出码 3/4 → 登录态/代理问题，按症状表处理。
   - 用例本身写错 → 先改用例再改测试。
4. 重跑到绿；模型步骤行为不清楚时加 `--ai-trace`，看 `<output>/ai-trace.json` 里模型每一步的决定。

完成判据：同一个文件**连续两次**跑绿，且 `data.screenshots.files` 覆盖本文件全部用例、项目根目录无新增散落 `.png`。

## 阶段 4：全量回归与交付

```bash
attest run --project <p> --env <env> --json
attest report --project <p> --open
```

- 只重跑上次失败：`--last-failed`。
- 分片跑大套件：`--shard 1/2`、`--workers 4`。
- 只跑受影响用例：在 `e2e.config.ts` 配 `filters` 后 `--changed-since origin/main`。
- 交付判据：通过数 + 失败数 = 选中数；每条选中用例在 `screenshots/results/` 都有对应留证截图（失败用例另有 `trace`）；项目根目录无散落 `.png`；退出码 0。

## 阶段 5：维护

- PRD 变了：先改用例的 Expected，再改测试断言，ID 不变。
- 测试挂了先判三选一：产品 bug / 用例过期 / 测试不稳。判完再动代码。
- 不静默跳过：`test.skip` 等于删测试，要么修要么删并说明。

## 能力速查

| 要做什么 | 用哪个 |
| --- | --- |
| 精确、便宜的断言 | `browser.locator('role=...')` / `[data-testid=...]` / `expect` |
| 多步流程、难定位 | `agent.act` / `agent.assert` / `agent.waitFor` / `agent.extract` |
| agent 步骤省钱提速 | 默认回放缓存；`--no-cache` 重学，`--strict-cache` 抓漂移 |
| 看模型每一步 | `--ai-trace` → `<output>/ai-trace.json` |
| 失败定位 | `data.failures[]` 的 `screenshot` / `evidenceScreenshot` / `trace` / `error` |
| 截图留证 | `app.screenshot('<label>')` / `resultScreenshotPath` → `screenshots/results/`；临时调试 → `tmpScreenshotPath` → `screenshots/tmp/` |
| 只跑部分 | `--test` / `--grep` / `--tag` / `--last-failed` / `--changed-since` / `--shard` |
| 稳定性 | `--retries` / `--repeat-each` / `--max-failures` |
| 并行 | `--workers` |
| 多套模型/预算 | 配置 `agents`，`--agent <name>` 切换 |
| 延迟与超时 | `--action-timeout` / `--assertion-timeout` |
