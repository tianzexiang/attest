# 构建、打包与安装

- 构建
- 产物
- 安装 skill（推荐）
- 全新机器
- 只装 CLI
- 使用
- 校验

## 构建

```bash
npm run build:dist
```

脚本按顺序做：

1. 清空并重建 `dist/`。
2. 用 esbuild 打包三个入口（Node、ESM、依赖外部化）：`src/bin/attest.ts` → `dist/bin/attest.mjs`，`src/index.ts` → `dist/lib/index.mjs`，`src/testerarmy.ts` → `dist/lib/testerarmy.mjs`。
3. 复制项目模板（`templates/project`，仓库里也接受 `src/templates/project`）→ `dist/templates/project`，`skill/` → `dist/skill`，`scripts/install-skill.mjs` → `dist/scripts/`。
4. 写 `dist/package.json` 与 `dist/README.md`。
5. 运行 `node scripts/check-skill.mjs`；有错误时构建失败并打印 `SKILL.md` 或参考文件的行号。
6. 以 `dist/` 为包根执行 `npm pack --pack-destination dist`，留下 `attest-<version>.tgz`。

## 产物

```text
dist/
  bin/attest.mjs
  lib/index.mjs
  lib/testerarmy.mjs
  templates/
    project/
      cases/EXAMPLE.md
      tests/EXAMPLE.e2e.ts
      tests/_state.ts
      e2e.config.ts
      package.json
  skill/
    SKILL.md
    references/
  scripts/install-skill.mjs
  package.json
  README.md
  attest-<version>.tgz
```

`dist/package.json`：`name` 为 `attest`，`version` 取自仓库根 `package.json`，`type` 为 `module`，`bin.attest` 指向 `bin/attest.mjs`，`exports` 暴露 `.` 与 `./testerarmy`，`dependencies` 从根复制 `e2e`、`@e2e-dev/web`、`playwright`、`commander`、`zod`。运行要求 Node.js 22 及以上。

## 安装 skill（推荐）

已经装好 attest 命令时：

```bash
attest install-skill              # 装到 ~/.agents/skills/attest
attest install-skill --project    # 装到 <当前目录>/.agents/skills/attest
```

只有 dist 产物时（还没装 CLI）：

```bash
node dist/scripts/install-skill.mjs              # 装到 ~/.agents/skills/attest
node dist/scripts/install-skill.mjs --project    # 装到 <当前目录>/.agents/skills/attest
node dist/scripts/install-skill.mjs --target <dir> --registry <url>  # 显式指定
```

安装器把 skill 文档、自带 CLI（`tool/`）和 `bin/` 启动器装进目标目录，并一次性装好工具依赖与 Playwright Chromium；`--skip-deps`、`--skip-browser` 可跳过这两步。装完后 agent 里 `/attest` 直接可用；`attest` 不在 PATH 时用 `node <skill 目录>/tool/bin/attest.mjs` 代替。

## 全新机器

1. 装 Node.js 22 或更新版本（安装器会检查并拒绝旧版本）。
2. 拿到 `attest-<version>.tgz`，全局安装：`npm i -g attest-<version>.tgz`。
3. 执行 `attest install-skill`，skill 装进 `~/.agents/skills/attest`，之后在 agent 里用 `/attest`。
4. Chromium 没有时安装器自动下载；公司网络下载失败会给出镜像提示，配 `PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright/` 后重跑 `attest install-skill`。

## 只装 CLI

```bash
npm install --save-dev attest          # 项目内
npm install -g dist/attest-<version>.tgz  # 全局，得到 attest 命令
```

`attest` 依赖 `@e2e-dev/web` 与 `e2e`，它们不在公司私有源上。本机 npm 指向私有源时，`npm i` 会报 `404 '@e2e-dev/web@0.15.4' is not in this registry`：加 `--registry=https://registry.npmjs.org` 重装即可。`attest install-skill` 默认就用公共源，不受影响。

## 使用

```bash
npx attest init --project <name> --code-dir ../code \
  --url https://example.test/app \
  --login-url https://example.com/login \
  --proxy http://127.0.0.1:8899 --yes

npx attest run --project <name> --env test --json
npx attest report --project <name> --open
```

`attest init` 在工作区根 `.attest/node_modules/` 链接好共享运行依赖（`e2e`、`@e2e-dev/web`、`playwright`、`ai`、`@ai-sdk/openai-compatible`、`attest`），所有项目共用，无需 npm install；`attest run` 按 Node 解析规则从项目向上找到 `e2e`，再用它调 runner。

库入口：

```ts
import { loadProject, resolveWorkspace } from 'attest'
import { createProxyProvider } from 'attest/testerarmy'
```

`attest` 的命令始终以 `attest` 开头；底层 runner 是 TesterArmy 的 `e2e`。直接调用 `e2e run` 时，结构化结果在 `<output>/report.json`，`--output <dir>` 指定结果目录；attest 的交付汇总在本次运行目录的 `index.html` 与 `summary.md`。

## 校验

```bash
# 技能文档闸
node scripts/check-skill.mjs

# 构建后再跑一次冒烟
node dist/bin/attest.mjs --help

# 查看 tarball 内容
tar -tzf dist/attest-<version>.tgz
```

tarball 顶层是 `package/`，包含 `package.json`、`bin/attest.mjs`、`lib/`、`templates/`、`skill/` 与 `README.md`；`skill/SKILL.md` 随包分发，安装后可直接给 agent 使用。
