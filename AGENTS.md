# AGENTS.md

本仓是 **Attest**：一个只给 agent 用的端到端测试工具。动手前先读这一节，它决定其余所有判断。

## 设计理念（先读这一条）

**人只做决策和提供上下文，具体落实由 agent 完成。**

- 人的输入：业务目标、要测哪几个仓库、用哪些账号、有没有特殊开关。
- agent 的输出：环境说明、用例、测试代码、跑测试、读报告、修到绿。
- 因此**每一个面向使用者的入口都必须能被 agent 独立走完**：能一条命令拿到信息、能一条命令写入结果、失败信息里带着下一步动作。

判断一份改动是否合格，只问三句：

1. agent 只看命令输出，能不能知道下一步做什么？
2. 出错时，输出里有没有「怎么修」而不是只有「错了」？
3. 这条路径需要的知识，是不是已经写进 skill 文档，而不是只活在某个人的脑子里？

三条里有一句是否，就先补入口或文档，再写代码。

## 拒绝的设计

| 错法（写成这样了） | 症状（怎么认出来） | 修正（照这个写） |
|---|---|---|
| 让人先手写配置文件再跑 | 文档里出现「先编辑 project.json 的这几个字段」 | 给 `attest env-set` 这类命令；人只给仓库与账号，agent 探索后落盘 |
| 报错只说「失败了」 | 输出里 `code` 有值，但没有 `action` 或下一步命令 | `fail(code, message, action)`；`action.command` 写可直接复制的命令 |
| 把配置语义写进代码分支 | 出现 `if (project === 'kdocs')` 这类团队名判断 | 通用机制进 `src/`，团队事实进项目的 `envs` / `setup` |
| 关键知识只在聊天里说过 | 新 agent 读 skill 文档仍不知道怎么起环境 | 写进 `skill/references/`，主文用指针指向 |
| 命令要人肉拼参数才可用 | 需要手工转义 JSON、拼长串 flag | 支持 `--from <file>` / `-` 读 stdin，或给子命令 |

## 分层：谁读哪一层

```
skill/SKILL.md            agent 的主路径：一个任务从开始到交付的步骤 + 判据
skill/references/*.md     按需查：字段、手册、探索流程、故障表
src/                      实现；不含团队事实
src/templates/project/    attest init 生成的脚手架，也是 agent 改测试的起点
scripts/                  构建、文档闸、安装器
```

写文档的规矩见 `writing-agent-docs`：正面写行为、步骤带可检测判据、一义一处、不写会漂的值。

## 改动纪律

1. **TDD**：先写一个会失败的测试，再写最小实现。测试放在公共接口上（`src/commands/*` 的 `runXxx`、`src/env/resolve.ts`、`src/runner/provider.ts`），不测私有实现。修 bug 先写复现测试。
2. **新能力的入口顺序**：命令 → 测试 → skill 文档 → `check:skill` 通过。缺一步都算没做完。
3. **加一个字段或命令时**，同时更新：`src/types.ts`、`src/config.ts` 的 schema、`tests/config.test.ts`、`skill/references/workspace.md` 的字段表、以及用到它的 references。
4. **不引入团队专有值**：仓库名、端口、账号只出现在项目的 `project.json` 与 `setup`，不进 `src/` 与 `skill/`（反例见上表）。

## 常用命令

```bash
npm test                # 单测（含 dist 冒烟与 skill 闸）
npm run test:integration # 真 TesterArmy（起 Chromium，跑一次约 40s）
npm run typecheck
npm run build:dist      # 产 dist/ 与 tarball
npm run check:skill     # 文档闸：正文 ≤100 行、引用不嵌套、无裸禁令
npm run install:skill   # 装进 ~/.agents/skills/attest
```

改完 skill 文档必须跑 `npm run check:skill`；改完代码必须跑 `npm run typecheck` 与 `npm test`。

## 现有能力地图（改之前先找对应文件）

| 要改什么 | 从哪读起 |
|---|---|
| 环境解析、档位、多账号、prod 闸门 | `src/env/resolve.ts` |
| 环境的读写（`attest envs` / `env-set`） | `src/commands/envs.ts`、`src/commands/env-set.ts` |
| 跑测试、报告与证据 | `src/commands/run.ts` → `src/runner/run.ts` |
| 生成的 `e2e.config.ts` 与 `tests/_state.ts` | `src/runner/config.ts`、`src/templates/project/` |
| 浏览器来源（自起 / attach） | `src/runner/provider.ts` |
| 浏览器配置（`attest browser-set`、按名字选） | `src/commands/browser-set.ts`、`src/env/resolve.ts` 的 `resolveBrowser` |
| 登录态抓取与借用 | `src/browser/login.ts`、`src/state/capture.ts` |
| 工作区与依赖链接 | `src/workspace.ts`、`src/runtime/project-runtime.ts` |
| 给 agent 的行为规则 | `skill/SKILL.md` 与 `skill/references/` |

## 不做的

- 不做 MCP（宿主只要能跑命令即可）。
- 不接管长生命周期浏览器：attach 只读不关，谁起谁关。
- 不在配置里存密码：登录凭据走 `attest login` 的快照，开关才进 `cookies`。
