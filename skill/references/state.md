# 登录态与运行产物

## 状态文件位置

```text
.attest/projects/<project>/state/<env>/<account>.json
```

默认账号是 `default`。登录与运行都按 `project + env + account` 定位同一个文件。

## 状态文件字段

| 字段 | 含义 |
| --- | --- |
| `version` | 状态格式版本，当前为 `1` |
| `project` / `env` / `account` | 这份状态属于哪个项目、环境、账号 |
| `baseUrl` | 登录时使用的环境入口 |
| `proxy` | 登录时使用的代理，`null` 为直连 |
| `fingerprint` | `baseUrl`、`proxy` 与标记值算出的指纹，用于核对状态对应的环境 |
| `capturedAt` | 抓取时间，ISO 字符串 |
| `cookies` | cookie 数组：`name`、`value`、`domain`、`path`、`expires`、`httpOnly`、`secure`、`sameSite` |
| `origins` | 每个 origin 的 `origin`、`localStorage` 与可选 `sessionStorage` |

状态文件里有可直接使用的登录凭据，按密钥保管：attest 写入时把权限设为 600，`attest init` 在工作区生成的 `.gitignore` 会忽略 `projects/*/state/`。

## 过期判定

`attest run` 在启动测试前逐个账号判断：

- 文件不存在 → `LOGIN_REQUIRED`。
- 状态里的 `project`、`env`、`account` 与本次运行不一致 → `LOGIN_REQUIRED`。
- `fingerprint` 与当前环境条目的 `url`、`proxy` 算出的值不一致 → `LOGIN_REQUIRED`。
- 状态里没有 cookie，或存在带 `expires` 的 cookie 且它们全部已到期 → `LOGIN_REQUIRED`。

四种情况都执行同一条修复：`attest login --project <p> --env <env> --account <a>`，登录后重跑原命令；也可以给 `attest run` 加 `--login` 让它先补登录。多账号时缺哪个报哪个，`action.command` 里带着对应的 `--account`。

## 运行产物

一次运行生成一个目录：

```text
.attest/projects/<project>/
  logs/<run-id>.log
  reports/<run-id>/
    index.html
    summary.md
    meta.json
    e2e/report.json
  screenshots/
    results/
      cases/<caseId>/
      suites/<suite>/<test>/
      failures/<caseId-or-test>/
    tmp/
```

- `logs/<run-id>.log`：本轮命令、退出码、e2e 的 stdout 与 stderr。
- `index.html`：可打开的 HTML 报告，含通过/失败状态、失败详情、证据卡（每张留证截图配用例 ID、优先级、测试环境、测试分支、测试内容与期望结果，并标注 `PASS` 或 `UNVERIFIED`）与留证截图清单。
- `summary.md`：Markdown 汇总，列通过数、失败数、`## Evidence` 证据卡摘要，以及每个失败的标题、错误、截图、`Evidence Screenshot` 和 trace 路径。
- `screenshots/results/`：正式留证目录，`attest run` 自动把本次通过用例的 `app.screenshot(...)` 与失败截图分别归类到 `cases/<caseId>/`、`suites/<suite>/<test>/` 与 `failures/`；手工或脚本生成的对比图/卡片图也通过 `resultScreenshotPath(category, name)` 放入自定义子目录。
- `screenshots/tmp/`：临时调试截图目录（已 gitignore），脚本调试用 `tmpScreenshotPath(name)` 写入此目录，避免散落在项目根目录。
- `meta.json`：本轮项目、环境名、档位、账号列表、URL、代理、注入的环境 cookie、浏览器来源（`launch` 或 `attach:<endpoint>`）、命令、退出码与起止时间。
- `e2e/report.json`：底层 TesterArmy 的原始结果，排查步骤时读它。

具体路径以 `attest run` 返回的 `data.report`、`data.summary` 与 `data.log` 为准；`attest report --project <p> --json` 按同一运行目录给出 `report`、`summary`，日志存在时同时给出 `log`。

`attest run --json` 的 `data` 字段：

| 字段 | 含义 |
| --- | --- |
| `ok` | 本轮是否全部通过 |
| `code` | `TESTS_COMPLETED` 或 `TESTS_FAILED` |
| `project` / `env` | 本轮项目和环境 |
| `report` / `summary` | `index.html` 与 `summary.md` 的路径 |
| `log` | 本轮 `logs/<run-id>.log` 的路径 |
| `passed` / `failed` | 通过、失败数量 |
| `failures[]` | 每个失败含 `title`、`error`、`screenshot`、`evidenceScreenshot`、`trace`，底层提供时含 `caseId` |
| `screenshots` | 含 `tmpDir`、`resultsDir` 与归档列表 `files[]`（每项含 `kind`、`category`、`title`、`path`、`sourcePath`） |

## 退出码

| 退出码 | 含义 | 下一步 |
| ---: | --- | --- |
| 0 | 全部通过 | 读 `summary` 收尾 |
| 1 | 有用例失败 | 读 `report` 的失败块，按用例 ID 修用例或实现 |
| 2 | 命令、配置或工作区错误 | 读 stderr 消息，修参数或 `project.json` |
| 3 | 缺登录态或登录过期 | 执行 `attest login`，再重跑 |
| 4 | 代理不可用 | 按 `project.json` 的代理地址启动或修复代理 |
| 5 | 底层命令或内部错误 | 读 stderr 与报告，修复后重跑 |

## 完成判据

- 运行结束后 `data.report` 与 `data.summary` 指向的文件都存在且非空。
- `data.passed + data.failed` 等于本轮选中的用例数。
- `data.screenshots.files` 非空且覆盖本轮已执行用例，全部落入 `screenshots/results/`；项目根目录无散落 `.png`，失败项都能在 `report` 或 `summary` 里找到对应用例 ID、错误和证据路径。
