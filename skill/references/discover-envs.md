# 探索并生成环境说明

用户说「根据这几个仓库生成环境说明，账号用 a、b」，就按这份走。产出是 `project.json` 的 `envs`，用户不用手写 JSON。

人的输入只有仓库和账号；探索、判断、落盘、验证都由你完成。探索时优先采信实测（端口在监听、URL 返回 2xx），文档写的与实测不一致时按实测写，并把差异记进 `setup.summary`。

## 目标形状

每个环境一条，字段含义见 environments 参考：

```json
{
  "tier": "dev | test | prod",
  "url": "入口地址",
  "proxy": "http://127.0.0.1:端口 或 null",
  "cookies": { "开关名": "值" },
  "cookieDomain": ".example.cn",
  "setup": { "summary": "一句话", "steps": ["有序操作"], "verify": "一条能证明就绪的命令" }
}
```

`tier` 是安全档位：开发 `dev`、测试 `test`、正式 `prod`。只有 `prod` 会拦运行，写错档位等于拆掉护栏。

## 探索顺序

按顺序查，查到就停；前一层的结论与后一层冲突时，以后一层（尤其实测）为准：

1. **仓库自己的文档**。`AGENTS.md`、`setup.md`、`README.md`、`.cursor/rules/`、已有的 e2e 配置（`playwright.config.ts`、`e2e.config.ts`）。搜这些词：`dev:`、`whistle`、`proxy`、`PORT`、`localhost`、`kdocs.cn`、`login`。
2. **启动脚本**。`package.json` 的 `scripts`、`Makefile`、`docker-compose.yml`。谁起页面、谁起代理、谁起后端，端口各是多少。
3. **代理规则**。whistle 的选中规则（`~/.WhistleAppData/.whistle/rules/properties` 的 `selectedList`，正文在 `rules/files/`），或同等的代理配置。这里能看出域名被路由到哪个环境、哪些请求落到本地。
4. **实测端口**。`netstat -ano | grep :<端口>`、`curl -x <proxy> -sS -o /dev/null -w '%{http_code}' <url>`。文档写的和实际 listening 的端口不一致时，以实测为准，并把不一致写进 `setup.summary`。
5. **登录页与账号**。登录入口地址（`loginUrl`）、账号是手机号还是 SSO、有没有固定验证码。账号名由用户给，密码不进配置文件。

## 判断规则

- **一个入口一个环境**。同一个 URL 但代理不同 → 两个环境（例如直连 vs 经 whistle 到本地构建）。
- **`tier` 按数据风险判**：会写正式用户数据的一律 `prod`；共享的测试集群 `test`；只影响本地构建 `dev`。
- **`proxy` 写实测能用的那个**。代码里出现多个代理端口时，选当前在监听、且规则已选中的那个；另一个写进 `setup.steps` 备注。
- **`setup.verify` 必须是可执行且能失败的**：`curl` 返回码、`netstat` 查端口、`npm run ... && echo ok`。不要写「确认页面正常」这种没有判据的句子。
- **`cookies` 只放开关**（灰度、特性开关）。登录凭据走 `attest login`，不进配置。
- 拿不准的字段留空，并在 `setup.summary` 里写清「待确认」。

## 落盘

把每条环境写成一个 JSON 文件，再用命令写进去（它做全量校验，写坏文件会被拒）：

```bash
attest env-set --project <p> --env local --from local.json
attest env-set --project <p> --env test  --from test.json  --make-default
attest env-set --project <p> --env prod  --from prod.json
```

- 已存在同名环境时加 `--replace`；
- 字段拼错（例如 `cookiesDomain`）会被指出允许的名字，不会静默丢掉；
- 缺 `tier` 或 `url` 会拒绝，磁盘上的文件保持原样。

## 交付判据

- `attest envs --project <p> --json` 列出你写进去的每个环境，`tier`、`url`、`proxy` 与你核对到的事实一致；
- 每个环境的 `setup.verify` 真跑一次并通过；
- 正式环境那条 `tier` 是 `prod`：不带 `--confirm-prod` 跑它会被拒绝；
- 告诉用户「哪几条是实测确认的、哪几条是推断待确认」。
