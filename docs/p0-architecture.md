# mup P0 技术方案与接口契约

> 状态：v0.2（2026-12-06），作者 software-architect，依据 docs/p0-requirements.md（t1 基线）+ docs/cli-spec.md + docs/decisions.md + docs/repo-design.md + schema/manifest.schema.json + Captain 对 Q1/Q2/Q3/Q17 的裁决（2026-12-06）。
> 目标：可直接指导 developer 编码，不写业务代码（类型定义片段除外）。
> 退出码与全局 flag 以 cli-spec §1.4/§1.2 为唯一权威；Manifest 字段以 schema/manifest.schema.json 为唯一权威；行为决策以 decisions.md D1–D12 与 Captain 裁决为唯一权威；范围以 p0-requirements §1/§2（含裁决修订）为准。
>
> 注（历史同步，2026-12-07）：本档是 P0 架构基线（v0.2）；后续演进（v0.2–v0.3 的 HTTPS 源、tap 简写、upgrade 等）见 docs/decisions.md D13–D18 与 docs/cli-spec.md v0.3。终端启动器（launcher）曾在 v0.3 引入并于 0.3.1 撤销（D17），本档从未包含该模块；文中的行数估算与文件清单均为 P0 时点的历史规划。

---

## 0. 关键技术决策（先读）

| # | 决策 | 理由 |
|---|------|------|
| A1 | 运行时零第三方依赖（D6、NF2）：参数解析自写、JSON Schema 校验器自写、哈希用 node:crypto、子进程用 node:child_process、HTTP 用内置 fetch、文件操作用 node:fs | 发布产物不得 import 任何 node_modules；schema 校验不能用 ajv，改为内置「迷你校验器」执行 manifest.schema.json 中实际用到的关键词子集（见 §2.2） |
| A2 | Schema 文件是校验的唯一事实来源：esbuild 打包时以 JSON loader 内联 schema/manifest.schema.json；运行时校验器读取这份 schema 数据，而不是硬编码规则 | 上游改 schema 不需要改校验器代码；B03 类用例直接由 schema 数据驱动 |
| A3 | 并发锁采用 O_EXCL 锁文件（需求 §3.7 定死格式），不使用内核 flock(2) | Node 内建模块不暴露 flock/fcntl；自写 addon 违反零依赖。锁文件含 pid+command+startedAt，支持陈旧锁清理（C03） |
| A4 | 子进程统一用 spawnSync，捕获 stdout/stderr/exit code，带 timeoutMs | CLI 是短命同步流程，同步编排最简单、最可测（注入 fake exec 即可单测）。例外：https 下载用异步 fetch 流式读（见 platform/download.ts） |
| A5 | install/remove 的「决策逻辑」放 core/（纯函数、可单测），「磁盘副作用」放 platform/（下载、解包、复制、删除） | D6：平台层接口化，逻辑层纯函数可测；不引入额外抽象层 |
| A6 | 错误统一抛 MupError；命令处理器只返回成功数据；main.ts 统一捕获并渲染（人类可读 / --json 外壳） | 保证退出码与 --json 外壳（Q4）的一致性只有一处实现 |
| A7 | 版本比较不做（P0 无 upgrade），不设 version 比较模块 | 避免过度设计；P1 需要时再加 |
| A8 | **P0 命令集 = 8 个核心命令 + repo add/list/remove（Captain 裁决，Q1）**：repo 命令仅支持本地目录与 file:// 源（Tap 简写、网络克隆、cask 转换一律 P2）；repo add 把源持久化写入 config.json repos[]（config 在 P0 由 mup 写入，仅 repo 命令写）；update 最小桩 = 读取已注册源的本地 index.json 并合并索引 | 裁决原文：repo 命令成本低，且后续任务已按此设计。与 p0-requirements §2 N5 冲突，该条按裁决作废（见 §10） |
| A9 | **P0 支持 https artifact 下载 + SHA-256 校验（Captain 裁决，Q17，t4 验收依赖）**；file:// 仅作离线/测试补充；http 明文拒绝（V5 在入索引阶段即拦截 file/https 之外的 scheme，install 遇到即状态不一致） | 裁决推翻 p0-requirements N16 的「https → 7」口径；下载失败（网络/超时/非 200/长度不符）按 4 处理 |
| A10 | **签名/公证：P0 不强制校验，但 codesign/spctl 可执行并记录结果到安装状态（仅信息展示，不阻断）（Captain 裁决，Q3）**；show 标注「未强制校验（P2）」 | 裁决采纳 Q3 采用解释并加「记录不阻断」要求；quarantine 照常保留（D3） |
| A11 | 模块边界与后续实现任务对齐：**t3 → src/core，t4 → src/platform，t5 → src/cli + src/repo + src/index.ts**。索引合并/读写作为独立模块 src/index.ts（不在 core/ 内） | Captain 指示：模块边界与后续任务 inScope 对齐 |

---

## 1. 总体架构

```
                 ┌──────────────────── cli（仅此层知道 argv/stdout/exit code；t5） ────────────────────┐
 argv ──▶ main.ts ─▶ parser.ts ─▶ commands/<cmd>.ts（薄适配：解析→调 core/repo/index→格式化输出）
                                       │            │
                                       ▼            ▼
                 ┌──────── core（纯逻辑：校验、状态、锁、安装/删除编排；t3） ─────────┐
                 │  config.ts  manifest.ts(+schema/validator)  state.ts  lock.ts
                 │  atomic.ts  paths.ts  errors.ts  types.ts  installer.ts  remover.ts
                 └──────────────┬───────────────────────┬───────────────────────────┘
                                │ 调用                   │ 调用
                                ▼                       ▼
   ┌── index.ts（独立模块，t5：全局索引读写与 D10 合并） ──┐   ┌── repo（源同步与 repo 命令；t5） ──┐
   │  readGlobalIndex / writeGlobalIndex / mergeIndexes  │   │  sync.ts（update）                │
   └────────────────────────────┬────────────────────────┘   │  manage.ts（repo add/list/remove）│
                                │ 调用                        │  source-index.ts（源格式）        │
                                ▼                            └──────────────┬────────────────────┘
                 ┌──── platform（一切 macOS 系统与网络副作用；t4） ──────────┴──┐
                 │  exec.ts  unpack.ts  fsx.ts  proc.ts  download.ts  verify.ts │
                 │  hdiutil / ditto / plutil / pgrep / shasum / fetch / codesign│
                 └──────────────────────────────────────────────────────────────┘
```

依赖方向单向：cli → {core, index, repo} → platform；core 不得 import cli/index/repo；index.ts 与 repo 依赖 core（types/errors/atomic/paths/lock）；platform 不得 import 业务层（platform 只暴露无业务语义的原子操作）。跨层类型统一放 core/types.ts。

## 2. 模块划分与文件清单

### 2.1 src/cli/ — 参数解析、命令分发、输出渲染（t5）

| 文件 | 职责 | 关键导出 | 约估行数 |
|------|------|---------|---------|
| cli/main.ts | 入口：平台检查（NF1）→ 无参数/未知命令处理 → 解析全局 flag → 分发命令 → 捕获 MupError → 渲染输出 → process.exitCode；SIGINT 处理器注册 | `main(argv: string[]): Promise<number>` | ~100 |
| cli/parser.ts | 自写解析器：命令名（全小写、大小写敏感）、全局 flag（可在命令前/后）、位置参数、`--` 之后一律位置参数；未知 flag/多余参数/缺参数抛 MupError(2) | `parseGlobalFlags(argv)`、`parseCommandArgs(argv, spec)` | ~140 |
| cli/registry.ts | P0 命令表（11 个：version/help/update/install/remove/list/show/search + repo add/list/remove）：name、aliases（--version→version）、usage 文本、帮助文本、每命令接受的 flag 白名单 | `COMMANDS: CommandDef[]`、`lookupCommand(name)` | ~150（文本为主） |
| cli/commands/version.ts | §5.1：只读、不触 root | `run(ctx): CommandData` | ~40 |
| cli/commands/help.ts | §5.2：总览 + 单命令帮助；help bogus → 2 | `run(ctx)` | ~50 |
| cli/commands/update.ts | §5.3：适配 repo/sync + index.ts | `run(ctx)` | ~90 |
| cli/commands/install.ts | §5.4：适配 core/installer + 确认交互 | `run(ctx)` | ~110 |
| cli/commands/remove.ts | §5.8：适配 core/remover + 确认交互 | `run(ctx)` | ~90 |
| cli/commands/list.ts | §5.5：适配 core/state + 孤儿扫描（platform/fsx.topLevelApps） | `run(ctx)` | ~80 |
| cli/commands/show.ts | §5.6：字段顺序渲染 + Sources 聚合 + Signature「未强制校验（P2）」 | `run(ctx)` | ~100 |
| cli/commands/search.ts | §5.7：关键词 AND 子串匹配 | `run(ctx)` | ~60 |
| cli/commands/repo.ts | repo add/list/remove 薄适配（§5.9） | `run(ctx)` | ~100 |
| cli/output.ts | 人类可读输出（APT 风格固定前缀）、`--json` 外壳（Q4：成功 {ok,command,data} / 失败 {ok:false,command,error}）、stdout/stderr 分流 | `emitCommand(cmd, data)`、`emitError` | ~100 |
| cli/confirm.ts | 交互确认：仅 TTY 且非 -y 且非 --json 时提问 `Continue? [Y/n]`；n/EOF → MupError(5,'Aborted.') | `confirm(prompt): boolean` | ~40 |
| cli/colors.ts | 颜色策略（NF11）：stdout TTY 且无 NO_COLOR 且无 --no-color 才启用；P0 错误高亮（A46） | `shouldColor(): boolean` | ~25 |

### 2.2 src/core/ — 校验、状态、锁、编排（t3）

| 文件 | 职责 | 关键导出 | 约估行数 |
|------|------|---------|---------|
| core/types.ts | §3 全部核心类型（跨层共享，唯一类型出口） | 类型定义 | ~170 |
| core/errors.ts | MupError 类 + 退出码常量表 | `class MupError`、`EXIT` 常量 | ~50 |
| core/paths.ts | $MUP_ROOT 解析（env MUP_ROOT / ~/.mup，绝对化；HOME 取 process.env.HOME）；install.dir 的 `~` 展开、必须位于 $HOME 之下（V8）；目标路径安全判定；V9 危险前缀清单（/、/System、/usr、/bin、/sbin、/etc、/Applications、..） | `resolveRoot()`、`rootSub()`、`resolveInstallDir()`、`isUnderHome()`、`isUnsafePath()` | ~90 |
| core/config.ts | config.json 读取+**写入**（A8）：不存在→默认值（install.dir=~/Applications、repos=[]）；非 JSON / schemaVersion≠1 → MupError(1)；未知字段忽略（写回时保留未知字段，前向兼容）；repo add/remove 通过 `saveConfig()` 原子写 | `loadConfig(root)`、`saveConfig(root, cfg)`、`DEFAULT_CONFIG` | ~110 |
| core/schema/validator.ts | 迷你 JSON Schema 校验器（draft 2020-12 子集）：type/const/enum/required/properties/additionalProperties/items/minItems/minLength/minimum/pattern/format(uri、date-time 基础检查)/$ref/$defs/allOf+if+then；遇到 schema 未支持的关键词 fail-closed 报错；错误返回 `${实例路径}: ${消息}` 列表 | `validateAgainstSchema(value, schema): string[]`、`manifestSchema`（内联 JSON） | ~200 |
| core/manifest.ts | Manifest 加载与语义校验 V1–V12：`validateForIndex`（V1–V9，update 用，抛错即跳包）、`validateForInstall`（V1–V12，install 用：V1–V9 失败→1，V10/V11/V12 失败→7）；错误消息固定 `invalid manifest <id>: <rule> <detail>`；V5 允许 file:// 与 https，其余 scheme（含 http 明文）拒绝 | `loadManifestFile()`、`validateForIndex()`、`validateForInstall()` | ~190 |
| core/state.ts | installed.json 读写（原子）：缺失→空记录；非法 JSON → MupError(1, `corrupt state file: <path>`)（B09）；未知字段忽略（含裁决新增的 signature 字段） | `readInstalled()`、`writeInstalled()` | ~90 |
| core/atomic.ts | 原子写工具：同目录 tmp（0644）+ fsync + rename + 目录 fsync（尽力） | `atomicWriteJson()`、`atomicWriteText()` | ~70 |
| core/lock.ts | 写锁：acquire（O_CREAT\|O_EXCL，EEXIST→读 pid→process.kill(pid,0) 探活→存活抛 6 / 死亡 unlink 后重试一次，再失败抛 6）；release（finally + SIGINT 处理器 + process exit 钩子尽力清理）；对 update/install/remove/repo add/repo remove 生效（写 config/副本需互斥） | `class StateLock` | ~110 |
| core/installer.ts | install 编排（§5.4 步骤 1–15 的决策部分）：buildInstallPlan（解析索引、--repo 限定、alreadyInstalled 判定、目标冲突四态）、executeInstall（获取 artifact（file:// 复制 / https 下载）→SHA-256→platform.unpack→目标校验(plutil)→（信息性）platform/verify 签名记录→写记录）；多包退出码聚合（Q14：单包→该包码；全失败→首个错误码；部分成功→10） | `installPackages()`、`buildInstallPlan()`、`executeInstall()` | ~270 |
| core/remover.ts | remove 编排（§5.8，Q2 口径）：记录读取、path 安全校验（绝对、install.dir 下、.app 结尾、≠install.dir）、运行中检测（platform/proc）、删除 .app + 移除记录；**不触碰 uninstall.paths/bundleIds/pkgReceipts 与用户数据**（归 P2 purge）；多包聚合 | `removePackages()`、`buildRemovePlan()` | ~150 |

### 2.3 src/index.ts — 全局索引（独立模块，t5）

| 文件 | 职责 | 关键导出 | 约估行数 |
|------|------|---------|---------|
| index.ts | 合并索引读写（原子）与 D10 合并：同 id 多源 priority 高者生效 → priority 相同取 name==="official" 源 → 再相同取 lastSyncedAt 最新；冲突候选保留在各源 repos/<name>/index.json；冲突时产生警告列表；`readGlobalIndex`：缺失→null（search 据此提示 update；show 据此报 3）、损坏→MupError(1) | `readGlobalIndex()`、`mergeIndexes(candidates)`、`writeGlobalIndex()` | ~140 |

### 2.4 src/repo/ — 源同步与 repo 命令（t5）

| 文件 | 职责 | 关键导出 | 约估行数 |
|------|------|---------|---------|
| repo/source-index.ts | 源 index.json 读取：解析 JSON；packages[].manifest 相对路径解析后必须在源根内（防路径逃逸，需求 §3.3）；非法→MupError(源级) | `readSourceIndex(sourceRoot)` | ~70 |
| repo/sync.ts | 单源同步（update 最小桩，A8）：仅处理 config.json 中已注册且 kind=native、enabled=true 的本地/file:// 源，按 priority 降序；path 缺失/不可读/无 index.json→源 error，保留上次 manifests（repo-design §3.3）；kind≠native→disabled 跳过（N2：cask 转换归 P2）；逐包 V1–V9 校验→通过者复制到 repos/<name>/manifests/<id>.json（逐字节复制，A09 幂等）；失败包逐条 stderr 并计入 skipped；写 repos/<name>/repo.json（RepoMeta，原子写） | `syncRepo(cfg, root)` | ~150 |
| repo/manage.ts | repo add/list/remove（A8，仅本地与 file:// 源）：add = 校验源目录（存在、含 index.json、可解析、每条目过 source-index 逃逸检查）→ 写入 config.json repos[]（去重 name，冲突报错）→ 可选立即同步该源；list = 读 config + 各源 repo.json 状态；remove = 删 config 条目 + 删 repos/<name>/ 本地副本（已安装记录不动，show 时该源消失按「来源已移除」处理）；全部持写锁 | `repoAdd()`、`repoList()`、`repoRemove()` | ~170 |

### 2.5 src/platform/ — macOS 系统命令与网络封装（t4）

| 文件 | 职责 | 关键导出 | 约估行数 |
|------|------|---------|---------|
| platform/exec.ts | 子进程统一封装：spawnSync + timeoutMs + stdout/stderr 捕获 + 超时返回结构化失败；-vv 时把完整命令行写 stderr（cli-spec §1.2） | `runCmd(name, args, opts)` | ~60 |
| platform/fsx.ts | 文件操作封装：sha256File（node:crypto 流式）、copyApp（fs.cpSync recursive）、rmRf、ensureDir、isWritable（access W_OK）、topLevelApps（install.dir 顶层 *.app 扫描，不递归）、dirIsNonEmpty、copyFileToCache | `sha256File()`、`copyApp()`、`topLevelApps()` … | ~120 |
| platform/download.ts | https artifact 下载（A9）：内置 fetch 流式写入 cache 临时文件→SHA-256 校验→rename 到 `cache/<id>-<version>.<ext>`；http 明文→MupError(7)；非 2xx/超时/中断→MupError(4)；file:// 走本地复制（fsx）；进度：TTY 单行 `\r` 刷新（下载中显示字节/百分比/速度，结束一行摘要），非 TTY/--json/-q 静默 | `fetchArtifact(url, destTmp): Promise<void>` | ~110 |
| platform/unpack.ts | 解包：zip→`ditto -x -k <archive> <tmpdir>`；dmg→`hdiutil attach -nobrowse -readonly -mountpoint <mnt>`→顶层唯一 *.app→ditto 复制→`hdiutil detach`（复制失败也要 detach，detach 失败重试 `-force` 一次）；挂载/解包失败→MupError(4) | `unpackDmg()`、`unpackZip()`、`findAppIn(dir)` | ~130 |
| platform/proc.ts | 平台与进程：darwin 检测（MUP_FORCE_PLATFORM 仅影响此检查，NF1/B17）；appIsRunning（`pgrep -f <path>/Contents/MacOS/`）；readInfoPlist（`plutil -extract CFBundleShortVersionString raw -o - <plist>`） | `detectPlatform()`、`appIsRunning()`、`readBundleVersion()` | ~80 |
| platform/verify.ts | 签名/公证**信息性校验**（A10）：`codesign -dv <app>` 与 `spctl -a -vv <app>`，成功/失败均不阻断，结果对象交给 installer 写入 installed.json；命令缺失或异常→ `skipped` | `checkSignature(appPath): SignatureInfo` | ~60 |
| platform/register.ts | 安装后用 `lsregister -f` 注册 Launch Services，并读取 Info.plist 的 LSUIElement/LSBackgroundOnly 判断应用是否为菜单栏/后台应用（不显示 Dock/启动台图标），never throws | `registerApplication(appPath): RegistrationResult` | ~30 |

### 2.6 顶层文件

| 文件 | 内容 |
|------|------|
| package.json | `"type":"module"`；scripts：`build`（esbuild → dist/mup.js + shebang banner）、`typecheck`、`test`（vitest）、`test:acceptance`、`build:sea`（Node SEA 单文件二进制，`scripts/build-sea.mjs` → `dist/mup-<version>-darwin-x64`；后补，2026-12-07）；dependencies 为空，devDependencies 仅 typescript/esbuild/vitest/@types/node（后补 esbuild/postject 等构建依赖） |
| tsconfig.json | ESM（`"module":"NodeNext"`、`"moduleResolution":"NodeNext"`）、strict、target ES2022 |
| esbuild.config.mjs | bundle、platform=node、format=esm、outfile=dist/mup.js、banner `#!/usr/bin/env node`、json loader 内联 schema；不 external 任何东西（NF2/NF3） |
| vitest.config.ts | include src/**（单测）与 tests/（集成）；单测直接 import TS 源 |
| tests/… | 见 §7 |

预估总量 ≈ 2900 行（不含测试与帮助文本）。

## 3. 核心 TypeScript 类型（可直接落地，字段与 schema/manifest.schema.json 一致）

```ts
// ============ src/core/types.ts ============

/** 架构。schema: os.arch / artifact.arch 枚举 */
export type Arch = 'x86_64' | 'arm64' | 'universal';
export type Scope = 'user' | 'system';
export type ArtifactType = 'app' | 'pkg';
export type ArtifactFormat = 'app' | 'dmg' | 'zip' | 'tar' | 'pkg';
export type UpdateStrategy = 'managed' | 'self' | 'disabled' | 'manual';

/** artifact 子对象（schema $defs/artifact，additionalProperties:false） */
export interface Artifact {
  type: ArtifactType;
  format: ArtifactFormat;
  /** P0 消费 file://（离线/测试补充）与 https（A9）；http 明文在 V5 被拒 */
  url: string;
  /** 64 位小写 hex（schema pattern 保证格式）；缺省 = 未校验 */
  sha256?: string;
  size?: number;
  arch?: Arch[];
  bundleId?: string;
  /** 如 "Firefox.app"；type=app 时 schema 必填 */
  bundleName?: string;
  install: {
    scope: Scope;
    /** 如 ~/Applications 或 /Applications */
    dir: string;
    /** 缺省用 bundleName */
    target?: string;
  };
}

/** Manifest（schema/manifest.schema.json 顶层，additionalProperties:false） */
export interface Manifest {
  schemaVersion: 1;
  id: string;              // ^[a-z0-9][a-z0-9._-]*$
  name: string;
  version: string;         // 非空，允许非 semver
  description?: string;
  homepage?: string;
  license?: string;
  vendor?: string;
  upstream?: {
    source: string;        // homebrew-cask | macports | native | other
    ref?: string;
    url?: string;
    syncedAt?: string;
    commit?: string;
  };
  os?: {
    min?: string;          // 如 "11.0"
    max?: string;
    arch?: Arch[];
  };
  artifacts: Artifact[];   // minItems 1
  update?: {
    strategy?: UpdateStrategy;
    detect?: string;
  };
  uninstall?: {
    bundleIds?: string[];
    paths?: string[];      // P0 不消费（Q2），仅 V9 校验
    pkgReceipts?: string[];
  };
  purge?: {
    paths?: string[];
    trash?: boolean;       // default true
  };
  unsupported?: { feature: string; reason: string }[];
  notes?: string;
  provenance?: {
    converter?: { name?: string; version?: string; protocol?: number };
    convertedAt?: string;
    sourceRepo?: string;
  };
}

/** state/installed.json 中单个包的记录（需求 §3.5 + A10 signature） */
export interface InstalledRecord {
  version: string;
  source: string;
  /** ISO 8601 UTC */
  installedAt: string;
  /** 绝对路径、位于 install.dir 下、以 .app 结尾；非法 = 记录损坏 */
  path: string;
  bundleId?: string;
  /** 未提供校验值时省略 */
  sha256?: string;
  artifactIndex: number;
  /** A10：签名/公证信息性结果（不阻断）；缺省 = 未执行。读取方忽略未知字段，向后兼容 */
  signature?: SignatureInfo;
}

/** platform/verify.ts 的产出（信息展示用，不参与任何阻断判定） */
export interface SignatureInfo {
  codesign: 'pass' | 'fail' | 'skipped';
  spctl: 'pass' | 'fail' | 'skipped';
  /** codesign -dv 的 TeamIdentifier（可得时），仅展示 */
  teamId?: string;
  checkedAt: string;
}

/** state/installed.json 根结构；文件缺失等价 { schemaVersion:1, packages:{} } */
export interface InstalledState {
  schemaVersion: 1;
  packages: Record<string, InstalledRecord>;
}

/** 源元数据 repos/<name>/repo.json（repo-design §3.3 字段子集，需求 §5.3.4） */
export interface RepoMeta {
  schemaVersion: 1;
  name: string;
  path: string;
  kind: 'native' | 'cask';
  priority: number;
  addedAt?: string;
  lastSyncedAt?: string;
  state: 'ok' | 'error' | 'disabled';
  error?: string;
}

/** 原生源 index.json 单条目（需求 §3.3） */
export interface RepoIndexEntry {
  id: string;
  name: string;
  version: string;
  /** 相对源根的 Manifest 路径（如 "manifests/hello-zip.json"） */
  manifest: string;
}

/** 原生源 index.json 根结构 */
export interface RepoIndex {
  schemaVersion: 1;
  packages: RepoIndexEntry[];
}

/** 合并索引 index/index.json 单条目（需求 §3.4） */
export interface GlobalIndexEntry {
  id: string;
  name: string;
  version: string;
  source: string;
  priority: number;
  /** 相对 $MUP_ROOT，如 "repos/fixture-local/manifests/hello-zip.json" */
  manifestPath: string;
}

/** 合并索引根结构 */
export interface GlobalIndex {
  schemaVersion: 1;
  generatedAt: string;
  packages: Record<string, GlobalIndexEntry>;
}

/** config.json（P0 由 repo 命令写入，其余场景只读，A8） */
export interface RepoConfig {
  name: string;
  kind: 'native' | 'cask';
  /** 绝对路径或 file:// URL；P0 仅接受本地目录与 file://（A8） */
  path: string;
  /** 缺省 100 */
  priority?: number;
  /** 缺省 true */
  enabled?: boolean;
}

export interface Config {
  schemaVersion: 1;
  install: { dir: string };   // 缺省 "~/Applications"
  repos: RepoConfig[];
}

/** install 单包执行前生成的完整计划（core/installer.ts buildInstallPlan 产物） */
export interface InstallPlan {
  id: string;
  version: string;
  source: string;
  /** 生效来源 repo 名；--repo 指定时即该值 */
  repoName: string;
  manifest: Manifest;
  artifact: Artifact;
  /** artifacts 数组中的下标（P0 取第一个可安装 artifact） */
  artifactIndex: number;
  /** file:// 解析后的绝对路径；https 时 null（走下载） */
  artifactFile: string | null;
  artifactScheme: 'file' | 'https';
  /** 解析后的 install.dir（$HOME 下绝对路径） */
  targetDir: string;
  /** targetDir + (target 或 bundleName)，以 .app 结尾 */
  targetPath: string;
  targetExists: 'absent' | 'unmanaged' | 'managed-same' | 'managed-diff';
  /** 已有同 id 同版本记录 → 跳过下载，直接成功（cli-spec §2.3） */
  alreadyInstalled: boolean;
}

/** 命令运行成功后交由 output 层渲染的数据；错误一律抛 MupError */
export interface CommandData {
  /** --json 时 data 字段的内容（人类输出同时由此渲染） */
  json: unknown;
  /** 人类可读行（APT 风格）；空数组表示无输出 */
  lines: string[];
  /** 人类输出写 stderr 的行（警告类，如 update 的 invalid manifest） */
  stderrLines?: string[];
}

/** main.ts 最终产物：渲染后的 JSON 外壳 + 退出码 */
export interface CommandResult {
  exitCode: number;
  /** --json 时的唯一 JSON 对象（NF12：仅一个对象） */
  json: {
    ok: boolean;
    command: string;
    data?: unknown;
    error?: { code: number; message: string; hint?: string };
  } | null;
}

// ============ src/core/errors.ts ============

/** 退出码常量（cli-spec §1.4 原文照抄） */
export const EXIT = {
  OK: 0,
  RUNTIME: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  VERIFY: 4,
  CANCELLED: 5,
  LOCKED: 6,
  UNSUPPORTED: 7,
  PARTIAL: 10,
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/**
 * 全部命令错误的载体。message = 问题；reason = 原因；hint = 建议动作
 * （NF10：三段式，不得只输出 errno 原文）。
 * main.ts 渲染规则：
 *   人类输出：mup: <message>\n  原因: <reason>\n  建议: <hint>（缺省段省略）
 *   --json：  { ok:false, command, error:{ code, message, hint } }
 */
export class MupError extends Error {
  readonly code: ExitCode;
  readonly reason?: string;
  readonly hint?: string;
  constructor(code: ExitCode, message: string, opts?: { reason?: string; hint?: string }) {
    super(message);
    this.name = 'MupError';
    this.code = code;
    this.reason = opts?.reason;
    this.hint = opts?.hint;
  }
}
```

类型一致性自查（对照 schema）：Artifact 的 required=[type,format,url,install] 与可选 sha256/size/arch/bundleId/bundleName 与 schema 完全一致；Manifest 顶层 required=[schemaVersion,id,name,version,artifacts] 且其余字段全部可选、无多余字段；`type:'app' ⇒ bundleName 必填` 由 schema allOf/if/then 在校验器中生效（TS 层不编码该条件依赖，运行时以校验为准）。InstalledRecord.signature 与 SignatureInfo 为需求文档之外的新增字段，读取方按「未知字段忽略」策略兼容（需求 §3.5 已声明该策略）。

## 4. 命令 → 模块函数调用映射（覆盖 P0 全部 11 个命令）

约定：`main(argv)` → ① detectPlatform()（非 darwin → MupError(1,'mup: macOS only')，B17）→ ② parseGlobalFlags → ③ lookupCommand（无参数→用法摘要 exit 2；未知→`mup: 未知命令 "x"` exit 2）→ ④ parseCommandArgs（未知 flag/缺参/多余参数 → exit 2）→ ⑤ cmd.run(ctx) → ⑥ emitCommand（人类 / --json）→ ⑦ 退出码 = MupError.code 或 0（PARTIAL=10 亦由 MupError 承载）。

| 命令 | 调用链（核心函数，按序） | 写锁 | 可能退出码 |
|------|------------------------|------|-----------|
| `version` | cli/version.run → core/paths.resolveRoot()（仅解析显示，不 mkdir，A02） | 否 | 0, 2 |
| `help` / `-h` / `--help` | cli/help.run → registry 文本渲染；`help bogus` → MupError(2)；一次多个命令 → 2 | 否 | 0, 2 |
| `update [repo...]` | StateLock.acquire('update') → core/config.loadConfig（无 repos → `No repositories configured.` exit 0；不可解析 → 1）→ 对每个启用的源按 priority 降序：repo/sync.syncRepo（内部：repo/source-index.readSourceIndex → 逐包 core/manifest.loadManifestFile + validateForIndex(V1–V9) → platform/fsx 复制通过者 → core/atomic 写 repo.json）→ index.mergeIndexes（D10 冲突警告）+ writeGlobalIndex → StateLock.release（finally） | 是 | 0, 1, 3, 6, 10 |
| `install <pkg>...` | StateLock.acquire('install') → core/state.readInstalled → 对每个 id：core/installer.buildInstallPlan（index.readGlobalIndex 查条目；--repo 校验源存在与否；同 id 同版本记录→alreadyInstalled）→ validateForInstall(V1–V12)：V10(pkg)/V11(arch)/V12(os) → MupError(7)，V1–V9 → 1 → 目标冲突判定：unmanaged → MupError(1,`target exists and is not managed by mup`)；managed-diff → MupError(1,提示先 remove)；确认（非 -y/--json/TTY）cli/confirm → core/installer.executeInstall：artifact 获取（file://→platform/fsx 复制到 cache；https→platform/download.fetchArtifact + 下载体 SHA-256 校验）→ Manifest sha256 与实际不符→删缓存+MupError(4)；无 sha256→warning 行 → platform/unpack.unpackZip/unpackDmg → fsx.copyApp → platform/proc.readBundleVersion 校验（≠manifest.version 仅 warning）→ platform/verify.checkSignature（信息性，失败不阻断，A10）→ core/state.writeInstalled（原子，含 signature）→ 清理缓存/临时目录（finally，不留半成品）→ StateLock.release | 是 | 0, 1, 3, 4, 5, 6, 7, 10 |
| `list` | core/state.readInstalled（损坏→1）→ 逐记录 platform/fsx stat path → installed/missing → platform/fsx.topLevelApps(install.dir) 差集 → orphaned（只列不写）→ 排序渲染；空 → `No packages installed.` | 否 | 0, 1, 2 |
| `show <pkg>` | index.readGlobalIndex（损坏→1；空且无记录 → `package index is empty; run "mup update" first` exit 3）→ 条目查找（--repo 限定，源不存在→3）→ 未命中再查 core/state.readInstalled（源已移除的已装包）→ 都无 → MupError(3,`package "x" not found` + 建议 mup search) → core/manifest.loadManifestFile + validateForInstall(V1–V9)（update 已校验过，此处失败=状态不一致→1）→ Sources 聚合（读 repos/<name>/index.json）→ 固定字段顺序渲染；Signature 行按记录/Manifest 状态显示，恒标注「未强制校验（P2）」（A10） | 否 | 0, 1, 2, 3 |
| `search [kw...]` | index.readGlobalIndex（缺失→`Package index is empty. Run "mup update" first.` stdout，exit 0；损坏→1）→ 关键词 AND、id/name/description 大小写不敏感子串 → 无命中→`No packages found matching "x".` exit 0 | 否 | 0, 1, 2 |
| `remove <pkg>...` | StateLock.acquire('remove') → core/state.readInstalled → 未安装→逐包 MupError(3,`package "x" is not installed`) → core/remover.buildRemovePlan：path 安全校验（越界/非法→MupError(1,`refusing to remove unsafe path`)，B12/B13）→ platform/proc.appIsRunning（命中→MupError(1,`<id> is running (pid N); quit it and retry`)，Q7 不代退）→ 确认 → fsx.rmRf(path)（权限→5，其他→1，记录保留）→ core/state.writeInstalled（原子移除记录）→ StateLock.release | 是 | 0, 1, 3, 5, 6, 10 |
| `repo add <name> <path>` | StateLock.acquire('repo') → core/config.loadConfig → repo/manage.repoAdd：源目录校验（存在、index.json 可解析、条目过逃逸检查；无效→MupError(1)）→ name 去重（已存在→MupError(1,`repo "<n>" already exists`)）→ core/config.saveConfig（原子写，保留未知字段）→ 提示执行 update | 是 | 0, 1, 2, 6 |
| `repo list` | core/config.loadConfig → repo/manage.repoList：name/kind/priority/enabled + 各源 repo.json 的 state/lastSyncedAt（未同步显示 never） | 否 | 0, 1 |
| `repo remove <name>` | StateLock.acquire('repo') → repo/manage.repoRemove：未注册→MupError(3,`repo "<n>" not found`) → 删 config 条目（saveConfig 原子写）+ platform/fsx.rmRf(repos/<name>/) → 已安装记录不动（remove/upgrade 时该源消失按「来源已移除」展示） | 是 | 0, 1, 3, 6 |

未实现命令/flag 的统一行为（N3/N4/N6–N11、N15；N5 按裁决 A8 作废）：registry 查不到命令与 flag 白名单查不到 flag 都在 parser/registry 层拦截，exit 2，不做任何 core 调用。

## 5. 数据目录布局、原子写、并发锁

### 5.1 $MUP_ROOT 布局（= 需求 §3.1 + A8/A10 修订，逐目录声明创建者）

```
$MUP_ROOT/                        # env MUP_ROOT 或 ~/.mup（D5），resolveRoot() 绝对化
├── config.json                   # 用户配置：repo add/remove 写入（原子写，保留未知字段）；install.dir 其余场景只读
│                                 # 缺失=默认值（NF4：version/help/list/show/search 零创建零报错）
├── repos/<name>/                 # update 创建；syncRepo
│   ├── repo.json                 # RepoMeta，原子写
│   ├── index.json                # 该源索引副本（原子写）
│   └── manifests/<id>.json       # 已过 V1–V9 的 Manifest 逐字节副本
├── index/index.json              # update 创建；GlobalIndex，原子写
├── cache/                        # install 创建；<id>-<version>.<ext>（https 下载与 file:// 复制的暂存），命令结束清理
├── state/installed.json          # install/remove 创建；InstalledState，原子写
└── locks/state.lock              # update/install/remove/repo 写命令持锁期间存在；命令结束删除
```

创建规则（A02/A25/A26/NF4）：version/help/list/show/search/repo list **零创建**；update/install/remove/repo add/repo remove 才 ensureDir 各自需要的子目录。backups/、tools/ P0 不存在（N12/N4）。

### 5.2 原子写方案（core/atomic.ts）

```
atomicWriteJson(absPath, value):
  1. tmp = absPath 所在目录 / `<basename>.tmp-${process.pid}-${randomUUID().slice(0,8)}`
  2. fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o644 })
  3. fd = fs.openSync(tmp,'r+'); fs.fsyncSync(fd); fs.closeSync(fd)     // 数据落盘
  4. fs.renameSync(tmp, absPath)                                        // POSIX 原子替换
  5. try { dirFd = fs.openSync(dirname,'r'); fs.fsyncSync(dirFd); fs.closeSync(dirFd) } catch {}
  6. 失败路径（步骤 2–5 任何一步抛错）：unlinkSync(tmp)（若存在）后 rethrow
```

性质：NF5/C03——进程任意时刻被 SIGKILL，目标文件要么是旧内容要么是新内容；残留 .tmp-* 不影响正确性。所有状态文件（installed.json、index/index.json、repo.json、repos/<name>/index.json、config.json）统一走该函数，无例外。config.json 写回时保留用户文件中的未知字段（前向兼容，需求 §3.2）。

### 5.3 并发锁方案（core/lock.ts，O_EXCL 锁文件而非内核 flock）

```
acquire(root, command):                    # 仅写命令调用（update/install/remove/repo 写操作）；只读命令永不加锁（C02）
  1. fd = fs.openSync("$MUP_ROOT/locks/state.lock", "wx", 0o644)   # O_CREAT|O_EXCL
     成功 → 写入 {"pid":N,"command":"<cmd>","startedAt":"<iso>"}，fsync，close，持锁返回
  2. EEXIST → 读文件 → 解析 pid：
     - isPidAlive(pid)（process.kill(pid,0)；ESRCH=死，EPERM=活）
       → MupError(6, `another mup instance is running (pid ${pid})`)   # 不重试
     - pid 已死（陈旧锁）→ unlinkSync 后回到步骤 1 重试【恰好一次】
       再失败 → MupError(6)
     - 锁文件内容不可解析 → 视为陈旧锁，同上
release():
  finally 块 unlinkSync(锁文件)（ENOENT 忽略）
SIGINT 处理器（main.ts 注册，仅持锁期间有效）：
  release() → 向 main 抛 MupError(5, 'Aborted.') → exit 5（需求 §3.7）
process.on('exit') 钩子尽力同步清理（SIGKILL 场景靠陈旧锁清理兜底，C03）
```

说明：
- 术语澄清：任务书中的"flock"按需求 §3.7 的权威口径实现为 O_EXCL 锁文件（A3）。pid 复用风险按 Q19 接受简单判定，不做 startedAt 交叉校验。
- repo add/remove 持同一把锁（写 config.json 与 repos/ 副本，需与 update/install/remove 互斥）。
- 测试钩子：C01 由 tests/helper/hold-lock.mjs 实现（后台进程 acquire 后 sleep N 秒），生产代码不引入阻塞等待类测试钩子。

## 6. 错误处理与退出码映射表（对照 cli-spec §1.4 + 裁决修订）

| 退出码 | 含义 | 触发条件 → 抛出点（模块.函数） |
|-------|------|------------------------------|
| 0 | 成功（含无事可做） | 正常完成；install 已装同版本；search 无匹配；list 空；update 无源配置；update --force 无额外行为；repo list 正常 |
| 1 | 通用运行时错误 | 非 macOS 平台（cli/main 平台检查，B17）；config 不可解析/schemaVersion≠1（core/config）；状态文件损坏 `corrupt state file`（core/state，B09）；索引损坏 `corrupt index`（index.ts）；install：目标已存在且非 mup 管理（core/installer，B10）、同 id 重装拒绝（B15）、manifest V1–V9 失败、artifact scheme 非 file/https（状态不一致）；remove：运行中检测命中（core/remover，B14）、记录 path 越界/非法 `refusing to remove unsafe path`（B12/B13）、删除失败（非权限）；update：全部源失败 `no usable repository`；repo add：源目录无效/不可读/index 不可解析/重名；MUP_ROOT 不可创建（B18 的 1 分支） |
| 2 | 用法错误 | 无参数执行 mup；未知命令（含 N3/N4/N6–N11 的 converter/contribute/upgrade/purge/autoremove/hold/doctor，cli/registry）；未知 flag（如 --no-quarantine、--upgradable、--reconvert，cli/parser，附 P1 提示）；缺少必需参数（install/remove 至少 1 个包名、show 需要 1 个包名、repo add 缺 name/path）；互斥/多余参数（version foo、help a b）；--force 传入 install（Q6） |
| 3 | 未找到包 / 未安装 / 源不存在 | show/install 包不存在（附建议 mup search）；--repo 源不存在或该源无此包；remove 未安装；update <repo> / repo remove 源不在 config；show 索引为空且无安装记录 |
| 4 | 下载 / 校验失败 | SHA-256 不匹配（core/installer / platform/download，先删缓存）；artifact 文件缺失/不可读；https 下载失败（网络错误、超时、非 2xx、响应中断）；dmg 挂载失败（platform/unpack）；zip 解包失败；plutil 校验目标非空失败视为解包失败 |
| 5 | 用户取消 / 权限不足 | 确认提示回答 n / EOF（cli/confirm，`Aborted.`，A47）；SIGINT；目标目录不可写（install，B11）；remove 删除权限不足；update/repo 写命令时 MUP_ROOT 不可写（B18 的 5 分支） |
| 6 | 锁冲突 | StateLock.acquire 遇存活锁（C01，含 repo 写命令）；陈旧锁清理重试后再失败 |
| 7 | 不支持的操作 | pkg artifact（D2/N1）；arch 不匹配（V11，Q13）；os.min 过高（V12）；scope=system（V8/Q18）；install 中 `@version` 后缀（Q6）；install 中 `--force`（Q6）；**http 明文 artifact**（A9，非 https/file 的 scheme 在 V5 拦截，install 阶段兜底 7） |
| 10 | 部分成功 | 多包 install/remove 部分失败（失败项逐行 stderr，Q14）；update 部分源失败或部分包校验失败但索引可用（B02–B04）；多包**全失败**取首个失败项的错误码（Q14） |

统一渲染（main.ts）：每条错误三段式 `问题 / 原因 / 建议`（NF10）；--json 下 `{ok:false,command,error:{code,message,hint}}`（Q4）；--json 退出码不变（§4.3）。

## 7. 测试策略

### 7.1 单元测试（vitest，tests/unit/*.test.ts，直接 import TS 源）

| 覆盖点 | 文件 | 关键断言 |
|--------|------|---------|
| parser | cli/parser.test.ts | 全局 flag 命令前/后等价（A51）；`--` 后一律位置参数；未知 flag→2；缺参→2；互斥 flag→2；重复 -v 计数 |
| 迷你校验器 | core/schema/validator.test.ts | 用 manifest.schema.json 本身做 oracle：合法 Manifest 通过；每类关键词违约各 1 例（additionalProperties、const、pattern、minItems、allOf/then、$ref）给出准确实例路径；未知关键词 fail-closed |
| Manifest V1–V12 | core/manifest.test.ts | 每个 V 规则正/反例；V6 路径逃逸（../ 与绝对 file:// 指向源外）；V9 七个危险前缀 + ..；V5 scheme 白名单（file/https 通过，http/ftp 拒绝）；V10/V11/V12 → 7 与 V1–V9 → 1 的分流 |
| atomic | core/atomic.test.ts | 写后内容与 tmp 清理；两次写同一文件最终二选一；目录 fsync 失败不致命 |
| lock | core/lock.test.ts | 正常获取/释放；存活 pid→6（用 process.pid 模拟）；死 pid→自动清理重试成功（spawn 短命进程持锁）；锁文件损坏→按陈旧处理 |
| config | core/config.test.ts | 缺失=默认值；坏 JSON→1；schemaVersion≠1→1；未知字段忽略；saveConfig 原子写且保留未知字段；priority/enabled 默认值 |
| index 合并 | index.test.ts（t5） | D10 三级 tie-break（priority→official→lastSyncedAt）；冲突警告生成；候选保留在源索引 |
| state | core/state.test.ts | 缺失=空；`{`→`corrupt state file: <path>`；未知字段（含 signature）忽略 |
| paths | core/paths.test.ts | install.dir ~/ 展开、必须 $HOME 下（V8）；isUnsafePath 全前缀表 |
| repo 管理 | repo/manage.test.ts（t5） | add：合法源写入 config、重名拒绝、无效目录拒绝、逃逸条目拒绝；remove：未注册→3、删条目+副本、不动 installed；list：never/ok/error 状态 |
| installer/remover 编排 | core/installer.test.ts、core/remover.test.ts（t3） | 依赖注入 fake platform（download/unpack/sha256/exec 全 fake）：alreadyInstalled 短路；https 分支调用 download 且 http→7；目标四态判定；Q14 退出码聚合（全失败/部分成功）；B12/B13/B14 决策逻辑；失败路径清理（不留半成品）；signature 结果写入记录且不改变退出码 |

### 7.2 集成 / 验收测试（除 https 本地回环服务外完全离线）

- **验收脚本**：tests/acceptance/run.sh 逐条实现需求 §7.1 的断言原语（E/O/R/X/XN/J/C），跑满 A01–A52、B01–B18、C01–C03（按 §10 修订口径执行）+ 新增 repo 命令用例 + https 下载用例，统一打印 PASS/FAIL。vitest 包装 tests/acceptance.test.ts：spawn `bash run.sh`，失败时保留 $TB 并打印路径。
- **CLI 调用助手**：tests/harness/cli.ts —— 为每个用例生成隔离环境（mktemp HOME+MUP_ROOT+NO_COLOR+MUP_FIXTURES），`node dist/mup.js` 方式执行（NF3 断言同时覆盖：不依赖全局安装）。
- **https fixture**：tests/harness/https-server.ts —— node:https + 自签证书在 127.0.0.1 随机端口起本地服务，提供 fixture zip/dmg 下载；仅测试进程设置 NODE_TLS_REJECT_UNAUTHORIZED=0（生产代码绝不读取该变量）。用例：https 下载安装成功（含 SHA-256 校验）、SHA 不匹配→4、服务不可达→4、http URL→7。**口径说明**：需求 §1「完全离线」按裁决 A9 修订为「除本地回环 https 服务外无任何外网访问」。
- **fixture 生成**：tests/fixtures/make-fixtures.sh（提交的只有 manifest JSON 与脚本，payload 二进制现场生成，符合 §7.3"不得提交二进制大文件"）：
  - native-basic：8 个 Manifest（hello-zip/hello-dmg/no-sha256/pkg-demo/broken-schema/bad-sha256/unsafe-paths + https-zip（url 指向本地 https 服务））+ index.json；payloads：HelloZip.zip（`ditto -c -k` 内含 .app，Info.plist 带 CFBundleIdentifier/CFBundleShortVersionString/CFBundleExecutable 且 Contents/MacOS 有可执行文件）、HelloDmg.dmg（`hdiutil create`）、HelloZipBad.zip（sha 不匹配）；生成后用 `shasum -a 256` 把真实哈希写回 manifest。原 https-demo（须报 7）取消——A9 已支持 https。
  - native-broken：index.json 非法 JSON（B01）。
  - 幂等断言素材：A09 用 `cmp` 校验二次 update 后 manifests 逐字节不变。
- **并发用例**：tests/helper/hold-lock.mjs（后台持锁 N 秒，供 C01；kill -9 制造陈旧锁供 C03）；C02 断言只读命令不受锁影响且 <1s。
- **repo 命令用例**（新增，对应 §4 repo 行）：add 合法本地源→config.json 出现条目且随后 update 可见；add 重名→1；add 无效目录→1；list 显示状态；remove 后 config 无条目、repos/ 副本消失、已安装记录保留。
- **NF 断言**：NF2/NF3 由 tests/unit/dist.test.ts 扫描 dist/mup.js（无非 node: 前缀 import；空目录运行）；NF9 计时断言并入 C02 与 install 计时；NF7 用 `find $HOME -newer <stamp>` 抽查代表性用例。

### 7.3 覆盖对照

单测覆盖决策逻辑（fake platform 隔离网络与系统命令），验收脚本覆盖外部行为；二者共同满足 P0 完成定义；不新增范围外用例。

## 8. 实现顺序、任务依赖与任务边界对齐

| 阶段 | 内容 | 依赖 | 归属任务 | 出口验收 |
|------|------|------|---------|---------|
| M0 脚手架 | package.json / tsconfig / esbuild.config / vitest.config；core/types.ts、errors.ts、paths.ts、atomic.ts | 无 | t3 | build 产出可执行 dist/mup.js（NF3）；atomic 单测绿 |
| M1 CLI 基础 | cli/parser、registry、output、colors、confirm；commands/version、help | M0 | t5 | A01–A07、A43–A46、A51、B05–B08、B17 全绿 |
| M2 校验内核 | core/schema/validator + core/manifest（V1–V12） | M0 | t3 | 校验器与 V 规则单测绿（独立于 CLI，可与 M1 并行） |
| M3 update 桩 | core/config（读+写）、repo/source-index、repo/sync、index.ts（合并+原子写）、commands/update | M2 | t5 | A08–A10、A37、A38、A42、A50、B01–B04、B18 |
| M4 状态与只读命令 | core/state、commands/list、search、show（Sources 聚合 + Signature 行） | M3（state 单元可依赖 M0 提前） | t5（state 单测在 t3） | A12–A13、A18–A28、A33–A36、A39–A41、A48–A49、B09 |
| M5 锁 | core/lock + main 的 SIGINT 接线 | M0 | t3 | 锁单测 + C02 |
| M6 install/remove | platform/exec、fsx、download、unpack、proc、verify；core/installer、remover；commands/install、remove | M2+M3+M4+M5 | t4（platform）+ t3（core 编排）+ t5（命令适配） | A11、A14–A17、A22–A24、A29–A32、A47、A52、B10–B16、C01、C03 + https 下载用例 |
| M7 repo 命令 | repo/manage.ts、commands/repo.ts、config 写路径 | M3+M5 | t5 | repo add/list/remove 集成用例全绿 |
| M8 验收收口 | tests/fixtures/make-fixtures.sh、tests/harness/https-server.ts、tests/acceptance/run.sh、NF 断言 | 全部 | qa-engineer（developer 修缺陷） | §7 全量 A/B/C + repo + https 用例绿；NF2/NF3/NF9 抽查绿 |

任务边界与 Captain 指示一致：**t3 = src/core 全部文件；t4 = src/platform 全部文件（含 download.ts/verify.ts）；t5 = src/cli + src/repo + src/index.ts**。跨任务接口即 §3 类型 + §4 函数签名，t3/t4 先行时以本文件为契约，不等待 t5。

并行关系：M1（t5）与 M2（t3）在 M0 后并行；M5（t3）独立；t4 的 platform 层可按 §2.5 契约提前开发（不依赖 core 实现，单测用 fake exec）。关键路径：M0→M2→M3→M6。

## 9. 技术风险与缓解

| # | 风险 | 缓解 |
|---|------|------|
| R1 | hdiutil detach 卡住/失败导致残留挂载点（A15 断言无残留） | exec 带 timeoutMs；detach 失败重试 `-force` 一次；仍失败→MupError(4) 并在输出说明 |
| R2 | 迷你 schema 校验器与 draft 2020-12 语义偏差 | 校验器仅支持 schema 中实际出现的关键词集合；单测以 schema 为 oracle 逐关键词验证；未知关键词 fail-closed 报错而非静默通过 |
| R3 | pgrep -f 误报（路径子串命中无关进程） | P0 接受（Q7 仅提示不代退）；模式限定 `<absPath>/Contents/MacOS/` 全串降低误报 |
| R4 | SIGINT/SIGKILL 打断原子写或持锁段 | 原子写本身容忍（tmp+rename）；锁靠陈旧锁清理兜底（C03）；SIGINT 处理器同步 release 后 exit 5 |
| R5 | esbuild 打包 JSON schema 与 vitest 直读 TS 的行为差异 | 两处都走同一 schema 文件；CI 中先 build 再跑全部测试（保证 dist 是被测对象） |
| R6 | `~/` 展开与 $HOME 环境注入（测试隔离 HOME）导致的边界 | paths.ts 统一用 process.env.HOME 而非 os.homedir()（保证测试隔离生效），单测覆盖 HOME 指向临时目录的场景 |
| R7 | https 本地测试服务的证书/TLS 复杂度 | 自签证书 + 测试进程内 NODE_TLS_REJECT_UNAUTHORIZED=0（仅测试）；生产代码不读取该变量并加单测断言（grep dist 无该串） |
| R8 | https 下载的网络边界（超时、重定向、大文件内存占用） | fetch 流式写盘（不整包入内存）；连接与空闲超时默认 600s（10 分钟，可用 timeoutMs 覆盖；大文件不受总时长限制）；重定向手动逐跳校验（≤5，https 不得降级 http）；下载失败统一 4，不做自动重试（P0 最小面） |
| R9 | repo add 写 config.json 与用户手改 config 的并发/冲突 | 持锁 + 原子写 + 保留未知字段；加载失败（坏 JSON）在 repo 写命令直接 1，不静默重建 |
| R10 | 裁决与 p0-requirements.md 正文尚不一致（N5/N16、§1 S 表、§3.2、§5.4、§7 用例）导致的实现口径分裂 | 以本文件 §10 的裁决记录为编码期唯一口径；提请 requirements-analyst 修订需求文档（见 §10），QA 用例按修订后口径执行 |

## 10. Captain 裁决记录（2026-12-06）与需求文档修订点

四项阻塞项已裁决，本方案按以下口径实现：

1. **Q1（repo 命令）**：P0 保留 repo add/list/remove，仅支持本地目录与 file:// 源；Tap 简写、网络克隆、cask 转换一律 P2；repo add 写入 config.json repos[]；update 最小桩读取已注册源的本地 index.json 并合并索引。→ 需求文档修订点：§2 N5 作废；§1 S 表新增 repo 命令条目；§3.2 config.json 从「只读」改为「repo 命令写入」；§5.3 update 第 2 步「读 config.json」补「已注册源」。
2. **Q2（remove 范围）**：采纳原采用解释——remove 只删 installed.json 记录的 .app 本体与记录；uninstall.paths/bundleIds 不动（归 P2 purge）。
3. **Q3（签名/公证）**：采纳「SHA-256 + arch/os + 保留 quarantine，不强制校验」，加码：codesign/spctl 可执行并记录结果到安装状态（仅信息展示，不阻断），show 标注「未强制校验（P2）」。→ InstalledRecord 新增可选 signature 字段（§3），platform 新增 verify.ts。
4. **Q17（https 下载）**：不采纳「仅 file://」——P0 必须支持 https artifact 下载 + SHA-256 校验（t4 验收依赖）；file:// 仅作离线/测试补充；http 明文拒绝。→ 需求文档修订点：§2 N16 作废；§5.4 install 流程第 9 步改为「file:// 复制 / https 下载」；§7.3 fixture 的 https-demo 改为 https-zip 正向用例；A30/A32 等用例的期望值相应调整；「完全离线」口径加本地回环 https 例外。

Q4–Q16、Q18–Q20 按 p0-requirements §9 采用解释执行，无需再确认。**提请 Captain**：上述修订点属 t1 产物（p0-requirements.md），不在本任务 inScope，建议转交 requirements-analyst 出需求文档 v0.2，避免开发与验收口径分裂。

## 11. 变更记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-12-06 | 首版：七项关键决策、四模块文件清单、核心类型、8 命令调用映射、数据布局/原子写/锁、退出码映射、测试策略、M0–M7 实现顺序、技术风险 |
| 0.2.x | 2026-12-07 | 文首历史同步注记（本档为 P0 基线，后续演进见 D13–D18 / cli-spec v0.3）；§2.6 补记 `build:sea` 与 devDependencies 演进（t33 二进制分发）；launcher 曾于 v0.3 引入、0.3.1 撤销（D17），本档无此模块 |
| 0.2 | 2026-12-06 | 并入 Captain 裁决：A8（repo 命令入 P0，config 可写）、A9（https 下载 + http 拒绝，platform/download.ts）、A10（签名信息性校验，platform/verify.ts + InstalledRecord.signature）；A11 模块边界对齐 t3/t4/t5（index.ts 独立）；退出码表、测试策略（https 本地服务）、实现顺序（M0–M8）与风险表相应更新；§10 记录裁决与需求文档修订点 |
