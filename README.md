# Attest

Attest 是一个**只给 agent 用**的端到端测试工具。它把环境地址、代理和登录态分开管理，用 TesterArmy 跑浏览器测试，每次运行留下报告和日志。

## 分工

**人只做决策和提供上下文；具体落实由 agent 完成。**

| 人给 | agent 做 |
|---|---|
| 要测哪几个仓库、用哪些账号、有没有特殊开关 | 探索环境、写环境说明、生成用例与测试、跑测试、读报告、修到绿 |
| 「这个页面这版该长什么样」这类业务判断 | 把它翻译成可断言的用例与定位器 |

所以整条链路都是命令式的：`attest envs` 读出环境，`attest env-set` 写回环境，`attest run` 跑，`attest report` 看。每一步的输出都带下一步动作，agent 照着做即可，不需要人去改配置文件。

在 agent 里直接说：

```
/attest 帮我根据 db-atomic、dbsheet_agent、wpsweb/client/app 生成环境说明，账号用 A、B
/attest 按这个 PRD 生成用例并测到绿
/attest 把测试环境那批用例全跑一遍，失败的发我报告
```

## 安装

```bash
npm run build:dist
```

装 skill（二选一）：

```bash
node scripts/install-skill.mjs            # 装到 ~/.agents/skills/attest
node scripts/install-skill.mjs --project  # 装到 <当前目录>/.agents/skills/attest
# 或者装好 CLI 后用子命令
npm i -g dist/attest-0.1.0.tgz && attest install-skill
```

安装器把 skill 文档、自带 CLI 和启动器装进目标目录，并一次性装好工具依赖与 Playwright Chromium。装完 `/attest` 直接可用；`attest` 不在 PATH 时，把命令里的 `attest` 换成 `node <skill 目录>/tool/bin/attest.mjs`。

全新机器：装 Node.js 22+ → `npm i -g attest-<version>.tgz` → `attest install-skill`。Chromium 下载失败时按提示配 `PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright/` 重跑。

## 快速使用

```bash
# 1. 在工作区父目录初始化项目（init 在工作区根 .attest/node_modules
#    链接好 e2e、@e2e-dev/web、playwright、attest，所有项目共用一份，
#    无需 npm install）
attest init --project kdocs --code-dir ../wpsweb \
  --url https://www.kdocs.cn/l/xxx \
  --login-url https://account.wps.cn \
  --proxy 8899 --yes

# 2. 抓一次登录态（有头浏览器里完成登录）；浏览器已登录时可加 --cdp 直接借用
attest login --project kdocs --env test

# 3. 跑测试，输出 JSON
attest run --project kdocs --env test --json

# 4. 看最近一次报告
attest report --project kdocs --open
```

`attest run` 缺少登录态时返回 `LOGIN_REQUIRED`（退出码 3）。执行输出里的 `action.command`，登录后原样重跑。也可以直接加 `--login`，让它先补登录。

## 从 PRD 生成用例并测试

agent 按 skill 的流程做：读 PRD/需求文档/测试文件 → 写 `projects/<name>/cases/<feature>.md`（每条场景 `## <ID>: <标题>`）→ 生成 `tests/<feature>.e2e.ts`（测试标题以同 ID 开头）→ `attest run --test tests/<feature>.e2e.ts --json` 单文件验证 → 失败读报告的截图与 trace 修选择器 → 绿了再跑全量。

## 工作区

默认从当前目录向上找 `.attest/workspace.json`，也可以用 `--workspace` 指定。

```text
.attest/
  workspace.json
  .gitignore
  node_modules/           # 共享运行依赖的链接，项目向上解析
  projects/<project>/
    project.json          # 环境 URL、代理、登录页
    cases/                # 用例
    tests/                # e2e 测试
    reports/<run-id>/     # 报告
    logs/<run-id>.log     # 运行日志
    state/<env>/<account>.json  # 登录态，已 gitignore
```

依赖只装一份：init 把 `e2e`、`@e2e-dev/web`、`playwright`、`ai`、`@ai-sdk/openai-compatible`、`attest` 链接到工作区根的 `node_modules/`，项目靠 Node 的向上查找共用。新建多少个项目都不会重复占空间。

`project.json` 是环境配置的唯一来源：`envs` 里的每个命名条目各有 `tier`、`url`、`proxy`、可选 `cookies` 与 `setup` 说明，登录态和账号也按环境隔离。`tier: "prod"` 的环境必须带 `--confirm-prod` 才会跑。

## 开发

```bash
npm install
npm test              # 单元与集成测试，会构建 dist
npm run test:all      # 再加真实 TesterArmy 测试与 skill 校验
npm run typecheck
npm run build:dist    # 产物在 dist/，含 tarball
npm run install:skill # 把 dist 装进 ~/.agents/skills/attest
```

开发者先读 `AGENTS.md`：那里写了本仓的设计理念、拒绝的设计、分层与改动纪律。发送给 agent 的 skill 在 `skill/SKILL.md`，构建后同时出现在 `dist/skill/`。

## 产物

```text
dist/
  bin/attest.mjs
  lib/index.mjs
  lib/testerarmy.mjs
  templates/project/
  skill/
  scripts/install-skill.mjs
  attest-0.1.0.tgz
```

安装 tarball 后可以直接用 `attest` 命令，也可以把 `dist/skill/` 放进 agent 的 skills 目录。
