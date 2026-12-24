---
name: attest
description: 用 attest 在任意项目里做环境感知的 E2E 端到端验收：按命名环境（local/test/prod/灰度等）注入登录态跑测试、生成用例并输出带截图留证的测试报告。用户提到 Attest、E2E、端到端、跑测试、测试环境、测试报告，或要求根据 PRD、需求文档、测试文件生成并执行验收测试时使用。
---

# attest：环境感知的端到端测试

attest 把环境（地址 + 代理 + 额外 cookie）、登录态（cookie + localStorage/sessionStorage）和多账号按项目绑定，用工作区里的用例和 e2e 测试跑验收，每次运行写报告。环境名由项目自己定义，`local`、`test`、`prod` 只是常见叫法。

**分工**：人只给决策与上下文（测哪些仓库、用哪些账号、有没有特殊开关），配置、用例、测试、跑绿、修报告都由你完成。每步命令的输出都带下一步动作，读它、照做、复跑。

本 skill 自带 CLI。`attest` 不在 PATH 时，把下文命令里的 `attest` 换成 `node <本 skill 目录>/tool/bin/attest.mjs`。

## 快速路径

1. 初始化项目：`attest init --project <name> --code-dir <dir> --url <test-url> --login-url <login-url> --proxy <proxy|none> --yes`；完成判据：`.attest/workspace.json` 含该项目名，`attest workspace --json` 能列出它。init 已在工作区根 `.attest/node_modules/` 链接好 `e2e`、`@e2e-dev/web`、`playwright`、`ai`、`@ai-sdk/openai-compatible`、`attest`，所有项目共用这一份，无需 npm install。
2. 对齐环境与浏览器：先 `attest envs --project <name> --json`。若环境还是占位值，或用户给的是仓库与账号，按 `references/discover-envs.md` 自己探索并生成，用 `attest env-set` 写进去。用户指定「用某个浏览器」时，按 `references/browsers.md` 记录条目并加 `--browser`。之后照 `setup.steps` 起环境、用 `setup.verify` 证明就绪，`stateCaptured` 为 false 的先登录；环境用的浏览器若为 attach，先确认端点可达，需要免扫码时用 `attest login --cdp` 借登录。
3. 写用例与测试：把场景写进 `projects/<name>/cases/<feature>.md`（多用例用 `## <ID>: <标题>`，每条必须有 `### Expected`，否则截图没有判定依据），再按 `references/workflow.md` 阶段 1-3 生成 `tests/<feature>.e2e.ts`。**每条用例必须截图留证**：断言完成后再调用 `await app.screenshot('<label>')`，绝不截 loading/骨架屏等过渡态；临时调试截图一律用 `tmpScreenshotPath` 写入 `screenshots/tmp/`。先加 `--test tests/<feature>.e2e.ts` 跑通，连续两次绿再合入全量。细则见 `references/evidence.md`。
4. 跑测试：`attest run --project <name> --env <env> --json`；完成判据：`data.report`、`data.summary`、`data.log` 存在，`data.passed + data.failed` 等于选中用例数，且 `data.screenshots.files` 非空并覆盖本轮已跑用例（已在 `screenshots/results/` 分类归档）。
5. 处理缺登录态：看到 `LOGIN_REQUIRED` 时执行输出里的 `action.command`（通常是 `attest login --project <name> --env <env>`），在打开的有头浏览器完成登录并按提示保存，然后原样重跑上一条命令。也可以给 `attest run` 加 `--login`，让它先补登录再跑。
6. 看图核对期望：打开 `attest report --project <name> --open`，拿同一轮的 `reports/<run>/review.md` 逐行核对——**这条步骤是打开证据图，比对画面与 `Expected` 是否一致，不是检查图是否存在**。每行填「判定」（`一致` / `用例错` / `产品错`）与「图上看到」（画面里真实出现的按钮、位置、报错），判 `用例错` 就改 `cases/*.md` 的 Expected 后重跑，判 `产品错` 就记缺陷留证据图。完成判据：核对表里**没有一行还是 `待核对`**，且每条图的画面内容与其 Expected 对得上——`PASS` 只表示断言过了，不表示图画对了。同时确认证据图自包含（截图 + 用例 ID + 测试分支 + 期望结果）、截图清晰可读、项目根目录无散落 `.png`。细则见 `references/evidence.md`。

## 命令与完成判据

| 命令 | 用途 | 完成判据 |
| --- | --- | --- |
| `attest init [--project <p>] [--code-dir <dir>] [--url <u>] [--proxy <u>|none] [--login-url <u>] [--tier <dev|test|prod>] [--yes] [--json]` | 建工作区、项目配置、cases/tests/screenshots 与 e2e 脚手架，在工作区根链接共享依赖；`--proxy none` 表示直连 | `workspace.json` 列出项目，`project.json`、`e2e.config.ts`、`tests/_state.ts` 与 `screenshots/{results,tmp}` 存在，`.attest/node_modules/e2e` 可解析 |
| `attest workspace [--json]` | 打印解析到的工作区与项目 | 输出含工作区绝对路径，项目名与 `workspace.json` 一致 |
| `attest list [--json]` | 列出工作区项目 | 每个项目一行，名称与 `workspace.json` 一致 |
| `attest envs --project <p> [--env <name>] [--json]` | 列出项目定义的环境：档位、地址、代理、注入的 cookie、`setup` 说明与登录态是否已抓 | 输出含每项的 `name`、`tier`、`url`、`setup.steps`、`stateCaptured` |
| `attest env-set --project <p> --env <name> --from <file> [--make-default] [--replace] [--json]` | 把一条环境定义写进 `project.json`，写之前做全量校验 | 退出码 0；`attest envs` 能列出该名字，`tier`/`url` 与你给的一致 |
| `attest browser-set --project <p> --name <n> --from <file> [--envs <names|all>] [--replace] [--remove] [--json]` | 记录一个浏览器并绑定到环境；绑定后 `run`/`login` 只认环境名 | 退出码 0；返回的 `use` 字段给出可直接跑的 `attest run` 命令 |
| `attest browser-unbind --project <p> --envs <names|all> [--json]` | 解绑，让这些环境回到自己起浏览器；`browsers` 条目保留 | 退出码 0；`attest envs` 里这些环境的 `browser.mode` 回到 `launch` |
| `attest login --project <p> --env <env> [--account <a>] [--cdp <endpoint>] [--browser <n>] [--json]` | 人工登录并抓状态；环境绑定了 attach 浏览器时自动借它的会话，`--cdp`/`--browser` 可临时改 | 打印状态文件路径，`projects/<p>/state/<env>/<account>.json` 存在 |
| `attest run --project <p> --env <env> [--account <a>[,<b>]] [--confirm-prod] [--cdp <endpoint>] [--browser <name>] [--test <file>] [--headed] [--login] [--open] [--json]` | 注入登录态跑测试、归档截图并写报告；`--login` 缺状态时先登录，`--confirm-prod` 是 `tier: prod` 的必填闸门，`--cdp` 接到已运行的浏览器 | 退出码 0/1；JSON 的 `data` 含 `report`、`summary`、`log`、`passed`、`failed`、`failures`、`screenshots` |
| `attest run ... [--grep <p>] [--tag <t>] [--last-failed] [--changed-since <ref>] [--shard i/n] [--workers <n>] [--retries <n>] [--agent <name>] [--no-cache] [--strict-cache] [--ai-trace] [--debug] [--repeat-each <n>] [--max-failures <n>] [--trace [mode]] [--video [mode]]` | TesterArmy 的选择/执行/缓存/证据能力，原样透传；用法见 `references/workflow.md` 的能力速查 | 与上一条相同；`--ai-trace` 时 `<run>/e2e/ai-trace.json` 存在 |
| `attest report --project <p> [--open] [--json]` | 定位最近一次报告 | 输出 `report`（`index.html`）；`--json` 同时给出 `summary`（`summary.md`），日志存在时给出 `log` |

全局选项 `--workspace <dir>` 指定工作区；不传时从当前目录向上找最近的 `.attest/`。

## 症状与动作

| 症状（怎么认出来） | 动作（照这个做） |
| --- | --- |
| 退出码 3，`code=LOGIN_REQUIRED` | 执行输出里的 `action.command`，在有头浏览器完成登录并保存；原样重跑上一条命令（状态过期或不匹配也走这条） |
| `code=PROD_CONFIRMATION_REQUIRED` | 该环境 `tier` 是 `prod`。确认确实要动正式数据后加 `--confirm-prod` 重跑 |
| 退出码 4，`code=PROXY_UNAVAILABLE` | 按该环境条目里的 `proxy` 启动代理；`curl -x <proxy> <url>` 返回 2xx/3xx 后重跑 |
| `code=ENV_MISMATCH` | 打开 `project.json` 核对该环境的 `url` 与 `health`；改对 URL 或换 `--env` 后重跑 |
| `code=INVALID_CONFIG` 提到 unknown environment | 打印 `project.json` 的 `envs` 键名，用其中存在的名字；或补一个条目 |
| `code=NO_TESTS` | `attest run` 返回的：确认 `testDir` 下有 `.e2e.ts` 且 `--test` 匹配；`attest report` 返回的：先跑一次 `attest run` |
| 退出码 1，`code=TESTS_FAILED` | 读 `data.report` 的失败块；按 `title` 里的用例 ID 回到 `cases/`，按截图或 trace 修用例或实现，再用 `--test` 只重跑该文件 |
| 退出码 2 | 读 stderr 的参数或配置消息；用 `attest workspace --json` 核对项目名与路径后改命令或 `project.json` |
| 退出码 5，`code=COMMAND_FAILED` | 看 stderr：缺 e2e 依赖就重跑 `attest run`（会重新链接工作区共享依赖），仍失败则 `attest install-skill` 重装工具依赖；runner 失败就加 `--headed` 复现，修配置或测试后重跑 |
| `code=MODEL_UNAVAILABLE`，agent 步骤失败 | `project.json` 补 `model` 块，并在终端 export 它的 `apiKeyEnv` 指向的 key，重跑；不急就先用 locator 写法替代 |
| `data.screenshots.files` 为空或截图散落在项目根目录 | 测试里补 `await app.screenshot('<label>')`；临时调试图用 `tmpScreenshotPath` 写入 `screenshots/tmp/` 并清理散落文件后重跑 |
| 证据图标 `UNVERIFIED` | 截图是空白或半成品（单色帧/加载态），说明截图时机太早：把 `app.screenshot()` 移到断言之后、页面渲染完成再截，重跑该用例 |
| 证据图缺「期望结果」 | 对应 `cases/*.md` 没写 `### Expected`，补上后重跑（无需改测试） |
| 证据图缺「测试分支」 | 该环境条目没有 `branch` 字段，用 `attest env-set` 补写后重跑 |

## 参考

- 工作区布局、`workspace.json` 与 `project.json` 字段：`references/workspace.md`
- 环境条目、档位与生产确认、灰度 cookie、`setup` 说明、登录与借用浏览器、多账号：`references/environments.md`
- 从仓库和代理自己探索环境、生成环境说明：`references/discover-envs.md`
- 用指定浏览器跑测试、接入 agent-browser、借用登录：`references/browsers.md`
- 登录态文件、运行产物与退出码：`references/state.md`
- 用例格式、从 PRD 生成用例与 e2e 测试写法：`references/cases-and-tests.md`
- 截图留证：清晰度门槛、证据图字段、校验不通过时怎么修：`references/evidence.md`
- 测试工作流：用例粒度、定位器策略、数据隔离、跑绿循环、能力速查：`references/workflow.md`
- 模型配置与 `agent.act` 自然语言步骤：`references/model.md`
- 失败排查与常用检查命令：`references/troubleshooting.md`
- 构建、打包与安装：`references/dist.md`
