# 用指定的浏览器跑测试

用户说「用这个浏览器执行这些用例，指南是 X」，就按这份走。产出是 `project.json` 的 `browsers` 条目，之后用 `--browser <名字>` 或环境里写死名字来用。

## 两种浏览器来源

| 模式 | 什么时候用 | 谁负责生命周期 |
| --- | --- | --- |
| `launch` | 默认。attest 按环境代理起一个新的 Chromium | attest 起、attest 关 |
| `attach` | 浏览器已经在跑（agent-browser、人工打开的调试实例） | 谁起的谁关；attest 只连、跑完只断开 |

`attach` 复用进程和代理，但**不继承登录态**：测试仍在新的浏览器上下文里跑，登录由 attest 的登录态快照注入。要免扫码，先按下一节借用登录。

## 记录一个浏览器

写一个 JSON 文件：

```json
{
  "mode": "attach",
  "endpoint": "http://127.0.0.1:9500",
  "setup": {
    "summary": "部署后环境的常驻浏览器，经 whistle 8899",
    "steps": ["node <agent-browser 目录>/scripts/browser-manager.mjs ensure abd"],
    "verify": "curl -sS http://127.0.0.1:9500/json/version"
  }
}
```

然后：

```bash
# 一次配好：记录浏览器并绑定到环境，之后不用再传 --browser
attest browser-set --project <p> --name abd --from abd.json --envs test
attest browser-set --project <p> --name abd --from abd.json --envs all   # 所有环境

attest browser-set --project <p> --name abd --from abd.json --replace   # 覆盖已有条目
attest browser-set --project <p> --name abd --remove                    # 删除（同时解绑）

# 换浏览器：直接绑新的；退回自己起：解绑
attest browser-set --project <p> --name abp --from abp.json --envs test
attest browser-unbind --project <p> --envs test
```

`--envs` 接受一个名字、逗号分隔多个、或 `all`。绑定后该环境的 `browser` 字段指向它，`attest run --env <env>` 就直接用这个浏览器，不必每次带 `--browser`。

命令会校验：`mode` 只能是 `launch`/`attach`；`attach` 必须有 `endpoint`；字段拼错会被指出允许的名字；`--envs` 里的环境名必须存在。返回的 `use` 字段就是该跑的 `attest run` 命令。

## 怎么用

三种选法，优先级从高到低：

```bash
attest run --project <p> --env test --cdp http://127.0.0.1:9500   # 一次性指定端点
attest run --project <p> --env test --browser abd                  # 按名字
```

没传上面两个时，用该环境条目里的 `"browser": "abd"`；环境也没写就自己起一个。

`attest envs` 会把每个环境用的浏览器、模式、端点与 `setup` 一起列出来。

## 借用已登录浏览器的会话

`attach` 只共用浏览器进程。要让登录也跟过来，读一次它的 cookie 与存储：

```bash
attest login --project <p> --env test --cdp http://127.0.0.1:9500
```

写成属于该环境与账号的快照，之后照常跑。浏览器保持运行，attest 只断开连接。

## 接入 agent-browser

agent-browser 的每个别名就是一个常驻浏览器，自带 CDP 端口与固定 profile：

| 别名 | 场景 | 代理 | CDP |
| --- | --- | --- | --- |
| `abl` | 本地开发 | 49899 | 9501 |
| `abd` | 部署后 | 8899 | 9500 |
| `abp` | 正式 | 无 | 9502 |
| `abz` | 个人浏览 | 无 | 9503 |

接入三步：

1. `attest browser-set --project <p> --name abd --from abd.json --envs <env>`：记录并绑定，`endpoint` 填它 `status` 里显示的端口；
2. `attest login --project <p> --env <env>`：环境已绑定 attach 浏览器时，登录自动从它借会话，不用再传 `--cdp`；
3. `attest run --project <p> --env <env>`。

绑定由 `browser-set --envs` 一次完成；之后 `login` 与 `run` 都只认环境名。

## 完成判据

- `attest envs --project <p> --json` 里每个环境的 `browser.mode`、`browser.endpoint` 与预期一致；
- 带 `--browser` 跑一次，退出码 0 或 1，且 `meta.json` 的 `browser` 是 `attach:<endpoint>`；
- 跑完之后那个浏览器还活着（`curl -sS <endpoint>/json/version` 仍返回 JSON）；
- 端点填错时得到明确的连接错误，而不是悄悄换成自己起的浏览器。
