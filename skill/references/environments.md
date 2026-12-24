# 环境、代理与登录

- 环境条目与字段
- 档位与生产确认
- 灰度与开关
- 环境说明（setup）
- 代理
- 登录流程（自己登录 / 借用已登录浏览器）
- 多账号
- 运行前的登录检查
- 健康检查
- 完成判据

## 环境是命名条目，不是固定三个

`project.json` 的 `envs` 里每个键就是一个环境，名字随项目起：`local`、`test`、`prod`、`test_perf`、`pre` 都行。每个条目有自己的地址、代理和可选的额外 cookie。

```json
{
  "envs": {
    "local": {
      "tier": "dev",
      "url": "https://365.kdocs.cn",
      "proxy": "http://127.0.0.1:49899"
    },
    "test": {
      "tier": "test",
      "url": "https://365.kdocs.cn",
      "proxy": "http://127.0.0.1:8899"
    },
    "test_perf": {
      "tier": "test",
      "url": "https://365.kdocs.cn",
      "proxy": "http://127.0.0.1:8899",
      "cookies": { "app_engine_env": "test_perf" }
    },
    "prod": { "tier": "prod", "url": "https://www.kdocs.cn" }
  },
  "defaultEnv": "test",
  "loginUrl": "https://account.wps.cn"
}
```

| 字段 | 含义 |
| --- | --- |
| `tier` | 安全档位：`dev`、`test`、`prod`。只有 `prod` 需要确认，见下 |
| `url` | 测试入口；`app.open('/path')` 相对它解析 |
| `proxy` | 该环境的 HTTP 代理；省略或 `null` 是直连 |
| `cookies` | 每次运行强制写入的 cookie，用于灰度、开关 |
| `cookieDomain` | `cookies` 写到哪个域；省略时用 `url` 的主机名 |
| `health` | 可选探活：`{ "url", "expect", "expectStatus" }` |
| `setup` | 可选说明：这个环境是什么、怎么起、怎么验证 |
| `branch` | 该环境跑的是哪个构建分支，如 `kdocs-amd-feat-xxx`；证据卡上会显示，用于说明截图是在哪个构建上拍的 |
| `browser` | 可选：用 `browsers` 里的哪个浏览器跑这个环境；省略就自己起一个 |

`--env` 不传时用 `defaultEnv`；只定义了一个环境时直接用那个。

## 档位与生产确认

`tier: "prod"` 的环境必须带 `--confirm-prod` 才跑得起来，否则报 `PROD_CONFIRMATION_REQUIRED`（退出码 2），不会发起任何请求：

```bash
attest run --project <p> --env prod --confirm-prod
```

档位写进本次运行的 `meta.json`，事后能查这次跑在什么档位、用了哪种浏览器、注入了哪些 cookie。

## 灰度与开关

同一个测试环境要切灰度时，加一个环境条目，把开关写成 cookie：

```json
"test_perf": {
  "tier": "test",
  "url": "https://365.kdocs.cn",
  "proxy": "http://127.0.0.1:8899",
  "cookies": { "app_engine_env": "test_perf" }
}
```

cookie 默认只写到 `url` 的主机名。要让开关覆盖整个站点（例如同时作用于 `www` 和 `365`），加 `"cookieDomain": ".kdocs.cn"`。

注入顺序是先环境 cookie、后登录快照，所以登录本身抓到的同名 cookie 会覆盖开关值。

## 环境说明（setup）

每个团队起环境的方式不同，写进 `setup` 让 agent 知道怎么做，不用改代码：

```json
"local": {
  "tier": "dev",
  "url": "https://365.kdocs.cn",
  "proxy": "http://127.0.0.1:8899",
  "setup": {
    "summary": "本地开发代码 + 测试环境后端",
    "steps": [
      "在代码目录跑 pnpm dev:wo，把页面与插件构建到本地并写入 whistle 规则",
      "确认 whistle 选中规则把 kdocs 域名路由到测试环境、文档页映射到本地构建"
    ],
    "verify": "curl -x http://127.0.0.1:8899 -sS -o /dev/null -w '%{http_code}\\n' https://365.kdocs.cn/latest"
  }
}
```

`summary` 一句话说清是什么，`steps` 是有序操作，`verify` 是一条跑通就证明环境就绪的命令。`attest run` 不会自动执行它们，用途是让 agent（或人）照着做，避免每个项目重新摸索。

## 代理

- 登录和跑测试都走该环境的 `proxy`，环境之间的流量互不串。
- 代理写完整 URL，例如 `http://127.0.0.1:8899`；省略或 `null` 表示直连。
- 换端口或换机器时改 `project.json`，下一次 `run` 生效。

检查代理是否可用：

```bash
curl -x <proxy> -sS -o /dev/null -w '%{http_code}\n' <url>
```

返回 2xx 或 3xx 表示链路通；连接失败或超时会变成 `PROXY_UNAVAILABLE`（退出码 4）。

## 登录流程

两种来源，产出的登录态格式一样。

### 自己登录（默认）

1. 运行 `attest login --project <p> --env <env> [--account <a>]`。
2. attest 按该环境的代理启动有头 Chromium，打开 `loginUrl`。
3. 在浏览器里完成登录，看到登录后的页面。
4. 在终端按 Enter 确认；没有交互终端时最多等 5 分钟，检测到登录 cookie 后自动继续。
5. attest 抓取 cookie 和 `baseUrl`、`loginUrl` 两个 origin 的 localStorage/sessionStorage，写入 `projects/<p>/state/<env>/<account>.json`。

### 借用已经登录的浏览器

浏览器已经登录过（例如 agent-browser 的常驻实例），直接读它的会话，不用再扫码：

```bash
attest login --project <p> --env <env> --cdp http://127.0.0.1:9500
```

- 连上去读它默认上下文的 cookie 与存储，写成同一份状态文件；
- 读完只断开连接，不关闭那个浏览器；
- 浏览器里没有 cookie 时报 `LOGIN_REQUIRED`，提示先在那里登录。

## 多账号

`--account` 可以重复，也可以逗号分隔：

```bash
attest run --project <p> --env test --account alice --account bob
attest run --project <p> --env test --account alice,bob
```

- 每个账号一份状态文件，`attest run` 逐个校验，缺哪个就把哪个的登录命令报出来；
- 测试里用 `applyAttestState(browser, 'bob')` 切换账号，不传就是第一个；
- 切换前会清掉上一个账号的 cookie，避免串号；
- `project.json` 里写了 `accounts` 时，只接受其中声明的名字。

## 运行前的登录检查

`attest run` 对每个账号检查：

- 文件不存在 → `LOGIN_REQUIRED`（退出码 3）。
- 状态属于别的项目、环境或账号 → `LOGIN_REQUIRED`。
- `fingerprint` 与当前环境的 `url`、`proxy` 不一致 → `LOGIN_REQUIRED`。
- 状态里没有 cookie，或带 `expires` 的 cookie 全部已到期 → `LOGIN_REQUIRED`。
- 全部通过 → 运行把每个账号的状态路径通过 `ATTEST_STATES` 传给测试。

换环境地址或代理后重新执行 `attest login`；`attest run --login` 会在检测到不一致时先补登录。

## 健康检查

条目里配了 `health` 时，`attest run` 在测试前请求它：

- 请求失败或代理不可达 → `PROXY_UNAVAILABLE`（退出码 4）。
- 状态码与 `expectStatus` 不符，或正文不匹配 `expect` → `ENV_MISMATCH`。
- `expect` 形如 `/pattern/flags` 时按正则，否则按子串；`expectStatus` 默认 200。

没配 `health` 的环境跳过探活，直接注入状态开跑。

## 完成判据

- `attest login` 退出码 0，且 `projects/<p>/state/<env>/<account>.json` 存在、`capturedAt` 是本次时间。
- `attest run --project <p> --env <env> --json` 不再返回 `LOGIN_REQUIRED`，JSON 的 `data.report` 存在。
- 跑 `tier: "prod"` 的环境必须能证明不带 `--confirm-prod` 会被拒绝。
