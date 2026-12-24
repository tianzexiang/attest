# 失败排查

## 先收集三样信息

```bash
attest workspace --json
attest list --json
attest run --project <p> --env <env> --json
```

第一条确认工作区路径，第二条确认项目名，第三条给出 `code`、`report`、`failures`。下面的表按 `code` 或可见症状给动作。

## 症状与动作

| 症状 | 动作 |
| --- | --- |
| `WORKSPACE_NOT_FOUND`，退出码 2 | 在代码仓库根目录运行 `attest init`，或给命令加 `--workspace <dir>` |
| `INVALID_CONFIG`，stderr 指出某个文件或字段 | 按消息里的字段路径补 `project.json`：`tool`、`project`、`envs`（至少一个环境，每个要 `tier` 与 `url`）、`loginUrl`、`testDir`、`caseDir`；JSON 末尾多余逗号也会触发 |
| `LOGIN_REQUIRED`，退出码 3 | 运行 `attest login --project <p> --env <env> --account <a>`，完成登录后重跑；状态过期也返回同一个 code |
| `PROXY_UNAVAILABLE`，退出码 4 | 用 `curl -x <proxy> <url>` 确认代理链路；按 `project.json` 里该环境条目的 `proxy` 启动或修正代理，再重跑 |
| `ENV_MISMATCH` | 对照 `project.json` 该环境条目的 `url` 与 `health`，确认 `--env` 指向正确环境；改 URL 或换 env 后重跑 |
| `PROD_CONFIRMATION_REQUIRED` | 该环境 `tier` 是 `prod`。确认要动正式数据后加 `--confirm-prod` 重跑 |
| `NO_TESTS` | 列出 `projects/<p>/<testDir>` 下的 `.e2e.ts` 文件；补文件或把 `--test` 改成实际文件名/glob。`attest report` 的 `NO_TESTS` 表示还没有运行产物，先跑 `attest run` |
| `MODEL_UNAVAILABLE`，agent 步骤失败 | `project.json` 补 `model` 块（`name`/`baseURL`/`apiKeyEnv`），在终端 export 对应 key 后重跑；不急就先用 locator 写法替代该步骤 |
| 退出码 5，stderr 提到 `node_modules/e2e` | 重跑 `attest run`（会自动补齐工作区根 `.attest/node_modules/` 的链接）；仍失败就用 `attest install-skill` 重装工具依赖，再重跑 |
| 退出码 1，有失败项 | 打开 `data.report`，按 `title` 里的用例 ID 找到失败块，读 `error`、`screenshot`、`trace`；用 `--test` 只重跑该文件，需要看页面时加 `--headed` |
| 退出码 1，`title` 里没有用例 ID | 测试标题补齐用例 ID 前缀再跑；没有 ID 的失败按测试标题和报告里的文件路径定位 |
| 退出码 5，`COMMAND_FAILED` | 读 stderr 的底层输出与 `reports/<run>/e2e/report.json`；修配置或测试后重跑 |
| 登录页反复跳转 | 核对 `loginUrl` 与该环境条目的 `proxy`；用 `attest login` 的有头浏览器完成一次完整登录，等跳回业务页再按 Enter |
| 登录后仍报 `LOGIN_REQUIRED` | 在浏览器里确认已进入登录后的页面再保存；重复登录会覆盖同一 `env/account` 文件，检查该文件的 `cookies` 是否为空 |
| 测试从登出状态开始 | 确认测试文件 import 了 `_state.ts` 并在 `beforeEach` 调用了 `applyAttestState(browser)` |

## 常用检查

```bash
# 代理到环境的链路
curl -x <proxy> -sS -o /dev/null -w '%{http_code}\n' <url>

# 环境健康地址
curl -sS -o /dev/null -w '%{http_code}\n' <health-url>

# 状态文件是否存在
ls .attest/projects/<p>/state/<env>/

# 报告是否写出
attest report --project <p> --json
```

## 修复后的完成判据

- 原命令的退出码变成 0，或失败只剩真实用例问题（退出码 1 且失败项有用例 ID）。
- 同一 `code` 不再出现；`data.report` 每次运行都指向新目录。
- 修配置后重跑一次全量，确认没有引入新的 `ENV_MISMATCH` 或 `NO_TESTS`。
