# 工作区与项目配置

- 工作区发现
- 目录布局
- workspace.json
- project.json
- 初始化与修改
- 完成判据

## 工作区发现

`attest` 从当前目录向上逐级查找 `.attest/workspace.json`，找到即停。`--workspace <dir>` 直接指定工作区目录。两者都没有时命令返回 `WORKSPACE_NOT_FOUND`（退出码 2），动作是在代码仓库根目录运行 `attest init`。

## 目录布局

```text
.attest/
  workspace.json
  .gitignore
  node_modules/          # 共享运行依赖的链接（工具自带的那份）
  projects/
    <project>/
      project.json
      e2e.config.ts
      package.json
      E2E_GUIDE.md
      cases/
      tests/
        _state.ts
      reports/<run-id>/
        index.html
        summary.md
        meta.json
        e2e/report.json
      screenshots/
        results/         # 正式留证截图（按 cases/、suites/、failures/ 等分类）
        tmp/             # 临时调试截图（已 gitignore）
      state/<env>/<account>.json
      logs/<run-id>.log
```

- `workspace.json` 记录工作区里有哪些项目。
- `.gitignore` 忽略 `node_modules/`、`reports/`、`state/`、`logs/`、`screenshots/tmp/`；登录态与临时调试截图不会被提交，正式 `screenshots/results/` 保留用于留证与归档。
- `project.json` 是环境地址、代理、登录页和目录的唯一来源。
- `cases/` 与 `tests/` 是项目自己的用例和 e2e 测试；`tests/_state.ts` 负责恢复登录态。
- `node_modules/` 只在工作区根有一份：init 链接进去的运行依赖（`e2e`、`@e2e-dev/web`、`playwright`、`ai`、`@ai-sdk/openai-compatible`、`attest`）。项目目录里没有 `node_modules`，测试和配置向上一级就能解析到，已 gitignore。
- `e2e.config.ts` 与 `package.json` 由 `attest init` 生成；依赖来自工作区共享树，项目 `package.json` 不再声明它们。
- `reports/` 每跑一次生成一个目录，路径以 `attest run` 返回的 `report`、`summary` 为准。
- `state/` 存每个环境与账号的登录态，登录与运行命令负责读写。
- `logs/` 每次运行写一份 `<run-id>.log`，含命令、退出码与 e2e 输出。

## workspace.json

```json
{
  "tool": "attest",
  "workspaceVersion": 1,
  "projects": ["<project>"]
}
```

`projects` 是项目名数组；`attest list` 打印它，`attest run --project <p>` 按名字取 `projects/<p>/`。

## project.json

```json
{
  "tool": "attest",
  "project": "<project>",
  "codeDir": "/absolute/path/to/code",
  "envs": {
    "local": {
      "tier": "dev",
      "url": "http://127.0.0.1:3000",
      "proxy": "http://127.0.0.1:8899",
      "setup": {
        "summary": "本地构建 + 测试环境后端",
        "steps": ["在代码目录启动 dev 服务", "确认 whistle 规则已选中"],
        "verify": "curl -x http://127.0.0.1:8899 -sS -o /dev/null -w '%{http_code}\\n' https://example.test/app"
      }
    },
    "test": {
      "tier": "test",
      "url": "https://example.test/app",
      "proxy": "http://127.0.0.1:8899",
      "health": { "url": "https://example.test/health", "expect": "ok", "expectStatus": 200 }
    },
    "prod": { "tier": "prod", "url": "https://example.com/app" }
  },
  "defaultEnv": "test",
  "loginUrl": "https://account.example.com/login",
  "testDir": "tests",
  "caseDir": "cases",
  "accounts": { "alice": { "note": "文档所有者" } },
  "model": {
    "name": "deepseek-v4.1-flash",
    "baseURL": "https://gateway.example.com/v1",
    "apiKeyEnv": "TEAM_GATEWAY_KEY"
  }
}
```

| 字段 | 含义 |
| --- | --- |
| `project` | 项目名，与目录名和 `workspace.json` 的条目一致 |
| `codeDir` | 被测代码目录；`attest init --code-dir` 解析成绝对路径写入 |
| `envs` | 命名环境表，键名随项目起，至少一个；每个条目必须有 `tier` 与 `url`，其余可选字段（`proxy`、`cookies`、`cookieDomain`、`health`、`setup`、`branch`、`browser`）在 environments 参考里有完整说明 |
| `defaultEnv` | 不传 `--env` 时用哪个环境；只有一个环境时可省略 |
| `loginUrl` | 人工登录页，`attest login` 打开它 |
| `testDir` | e2e 测试目录，相对项目目录，默认 `tests` |
| `caseDir` | 用例目录，相对项目目录，默认 `cases` |
| `accounts` | 可选，账号说明；声明后只接受这里的名字 |
| `browsers` | 可选，命名浏览器：`mode`（`launch`/`attach`）、`endpoint`、`setup`；用法见 browsers 参考 |
| `model` | 可选，agent 自然语言步骤的模型：`name`、`baseURL`（OpenAI 兼容地址）、`apiKeyEnv`（存 key 的环境变量名，缺省 `ATTEST_MODEL_API_KEY`） |

`project.json` 的每个字段都会校验；缺字段或 URL 不合法时返回 `INVALID_CONFIG`，消息里带字段路径。

## 初始化与修改

`attest init` 在当前目录创建 `.attest/`，写入 `workspace.json`、`projects/<project>/project.json`，并生成 `cases/`、`tests/`、`reports/`、`state/`、`logs/`、`screenshots/results/`、`screenshots/tmp/`、`e2e.config.ts`、`package.json`、`tests/_state.ts` 和示例用例。常用参数：

```bash
attest init --project <name> --code-dir ../code \
  --url https://example.test/app \
  --login-url https://account.example.com/login \
  --proxy http://127.0.0.1:8899 --tier test --yes --json
```

init 会预置 `local`、`test`、`prod` 三个条目，地址都是 `--url` 给的那个，档位按名字来；`--tier` 改的是 `test` 条目的档位。真实地址按项目改 `project.json`——多环境、灰度、预发都加条目，不用改代码。

`--proxy` 接受端口、`host:port` 或完整 URL；传 `none` 时 `local`/`test` 条目直连（`proxy` 为 `null`）。

`attest init` 会在工作区根 `.attest/node_modules/` 链接 `e2e`、`@e2e-dev/web`、`playwright`、`ai`、`@ai-sdk/openai-compatible` 和 `attest`（共享工具自带的那份依赖），所有项目共用，开箱即用，无需 npm install，也不会随项目数量增加而多占空间。旧工作区里每个项目自带的链接会在下一次 `attest run` 时自动清掉；项目里真实 `npm install` 出来的包不动。改环境地址、代理或登录页时改 `project.json` 里对应的环境条目；下一次 `attest run` 读取它并通过 `ATTEST_BASE_URL`、`ATTEST_PROXY_URL` 传给 e2e，代理为 `null` 时传空值表示直连。没有传 `--url` 时 init 写占位 URL 并打印 warning，先改 `project.json` 里的 `url` 再跑。项目名改动时同步改目录名和 `workspace.json` 的 `projects`。

## 完成判据

- `attest workspace --json` 输出的工作区绝对路径与预期目录一致。
- `attest list --json` 的项目列表与 `workspace.json` 的 `projects` 完全相同。
- `attest run --project <p> --env <env> --json` 能读到 `project.json` 并返回 `data.report`，而不是 `WORKSPACE_NOT_FOUND`、`INVALID_CONFIG` 或 `COMMAND_FAILED`。
