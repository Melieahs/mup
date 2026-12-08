# mup 软件源与 Cask 转换机制设计

> 本文件整合补充设计（2026-12-06）。是对现有基线的补充，不改变产品定位：纯 CLI、只管理 macOS GUI 应用、自有 JSON Manifest、不依赖 Homebrew/MacPorts/Nix 运行。

## 1. 一句话架构

```
上游 Cask 仓库 ──(路径 A：发布端转换)──┐
                                      ├──→ mup Manifest（统一格式）──→ 安装引擎
上游 Cask 仓库 ──(路径 B：客户端转换)──┘
```

安装引擎**只认识 mup Manifest**，不感知上游格式和转换路径。转换器是可选外部组件，主程序不内置。

## 2. 双路径转换

### 2.1 路径 A：官方源发布端转换

- 官方源只发布**已经转换好的** mup Manifest 与索引。
- 普通用户 `mup update` 直接下载，**不需要转换器、Ruby 或 Homebrew**。
- 发布端（CI）定时同步上游 Cask，重新生成对应 Manifest，并保留上游 commit 标识。

### 2.2 路径 B：第三方 Cask 源客户端转换

- 用户添加第三方 Cask 仓库后，由独立转换器在本地解析并生成 Manifest。
- 转换结果缓存在本地，供安装、更新、卸载直接使用。
- 未安装转换器时：`mup repo add` 应提示缺少组件，并**自动安装转换器**（见 §5）；安装失败则中止本次添加，不留半成品源。
- 转换器升级或故障**不得影响** mup 主程序、官方源和已有 Manifest 的正常使用。

### 2.3 统一产物

两条路径产出的 Manifest 必须通过同一份 `schema/manifest.schema.json` 校验，字段完全一致。来源、转换器版本、上游 commit 等以元数据形式记录，不改变安装语义。

## 3. 软件源类型与本地布局

### 3.1 三种来源

| 类型 | 说明 | 是否需要转换器 |
|------|------|----------------|
| 官方 mup 源 | 项目维护，已转换 | 否 |
| 第三方 Cask 源 | 用户添加的 Homebrew tap / 含 Cask 的仓库 | 是（自动安装） |
| 第三方原生 mup 源 | 直接提供 Manifest 的仓库 | 否 |

### 3.2 本地目录

```
~/.mup/
├── config.json
├── repos/
│   └── <owner>/<name>/          # 源本地副本，路径按简写规范化
│       ├── repo.json            # 源元数据（见 3.3）
│       ├── upstream/            # Cask 源：拉取的上游内容
│       ├── manifests/           # 转换/读取后的原生 Manifest
│       ├── converted/           # 转换产物（与 manifests 可相同目录）
│       ├── reports/             # 转换报告（不支持项、警告）
│       └── index.json           # 本源的包索引
├── index/                       # 合并后的全局索引（运行时生成）
├── tools/                       # 转换器等可选工具
├── cache/
├── state/installed.json
├── backups/
└── locks/
```

### 3.3 源元数据 `repo.json`

```json
{
  "name": "deskflow/tap",
  "url": "https://github.com/deskflow/homebrew-tap",
  "kind": "cask",
  "priority": 50,
  "addedAt": "2026-12-06T15:00:00Z",
  "lastSyncedAt": "2026-12-06T15:00:00Z",
  "upstreamCommit": "abc123...",
  "converter": { "name": "mup-cask-convert", "version": "0.1.0", "protocol": 1 },
  "convertedAt": "2026-12-06T15:00:00Z",
  "state": "ok"
}
```

`state` 取值：`ok` / `error`（附 `error` 字段）/ `disabled`。转换失败时保留上次 `ok` 的 manifests，只把源标记为 error。

## 4. 添加软件源

### 4.1 简写解析（Tap 风格）

```bash
mup repo add deskflow/tap
```

规则：

1. 含 `://` 或 `git@` → 视为完整 Git URL，原样使用。
2. 形如 `<owner>/<name>`（恰好两段）：
   - `name` 以 `homebrew-` 开头 → `https://github.com/<owner>/<name>`
   - 否则 → `https://github.com/<owner>/homebrew-<name>`
3. 本地源名统一规范化为 `<owner>/<name>`（去掉 `homebrew-` 前缀）。例如 `deskflow/tap` 与 `deskflow/homebrew-tap` 指向同一源。
4. 非 GitHub 仓库：直接给完整 URL（https 或 ssh）。

### 4.2 添加流程

1. 解析简写/URL，克隆或下载仓库到 `repos/<owner>/<name>/upstream/`（浅克隆，只取最近一次提交）。
2. **检测仓库类型**：
   - 根目录存在 `index.json`（或 `manifests/`）且符合 mup 索引/Manifest 规范 → 原生 mup 源；
   - 存在 `Casks/` 目录或 `*.rb` Cask 文件 → Cask 源；
   - 两者都有 → 优先按原生处理，同时提示存在未使用的 Cask 内容；
   - 都不是 → 报错并回滚。
3. 原生源：读取 Manifest，校验后写入本地 `manifests/` 与 `index.json`。
4. Cask 源：检查转换器；缺失则自动安装（§5），然后调用转换器，生成 Manifest。
5. **验证转换结果**（§8 清单）；任何包校验失败 → 该包不进入索引，报告原因，源仍可部分可用。
6. 写 `repo.json`，合并全局索引。

第三方源只影响当前用户本地，**不会自动进入官方源**；进入官方源必须用户显式 `mup contribute`。

## 5. 转换器管理

### 5.1 分发与安装

转换器不随主程序分发，按需安装：

```bash
mup converter list
mup converter install cask
mup converter remove cask
```

- 转换器从**官方源的工具通道**（`tools/index.json`）获取，按 CPU 架构选择对应二进制，校验 SHA-256 与签名后安装到 `~/.mup/tools/<name>/<version>/`。
- 记录在 `~/.mup/tools.json`：名称、版本、协议版本、路径、安装时间、校验值。
- 升级转换器只影响后续转换，不重写已有 Manifest，除非用户显式 `mup update <repo> --reconvert`。
- `mup repo add` 首次遇到 Cask 源且转换器缺失时，输出提示并自动执行安装（等同 `mup converter install cask`）。

### 5.2 Converter Protocol v1

稳定接口，任何语言都可实现：

```
mup-cask-convert --input <cask-file-or-dir> --output <dir> --protocol 1 [--report <path>]
```

- 输入：单个 `.rb` 文件或包含 Cask 的目录；
- 输出：`<output>/<id>.json`（每包一个 Manifest）+ `conversion-report.json`（每个包的 supported/unsupported 项、警告）；
- 退出码：`0` 全部成功；`10` 部分成功；`11` 协议不支持。
- 转换器必须**静态解析** Cask DSL，禁止执行其中任意 Ruby 代码（不得 `eval`、不得调用 `ruby` 运行 Cask 文件）。
- 无法转换的 DSL 特性写入 report，并在 Manifest 的 `unsupported` 中体现。

### 5.3 隔离要求

- 转换器以子进程运行，设置超时（默认 60s/源）与输出上限；崩溃/超时只把这一个源标记为 `error`。
- 主程序读取 Manifest 后不再依赖转换器；转换器被卸载不影响已安装应用。

## 6. 来源识别与冲突

- 全局索引条目带 `source`（源名）与 `priority`；同 id 多源时按 priority 高者生效，priority 相同取官方源，再相同取最近同步者。
- `mup show <pkg>` 显示所有来源及当前生效来源。
- 用户可强制指定来源：`mup install firefox --repo deskflow/tap`（`upgrade`/`show` 同样支持）。
- 已安装记录保存安装时来源，升级默认沿用该来源；来源消失时提示用户选择或回退官方源。
- 同名但不同来源的包在 `list` 的 Source 列中可见。

## 7. mup contribute（个人使用模式）

当前阶段面向个人使用：允许直接把本地转换好的 Manifest 提交到自己维护的官方源仓库，不设人工审核、投票或权限体系。

```bash
mup contribute deskflow
mup contribute deskflow --repo deskflow/tap   # 多源冲突时指定
```

流程：

1. 定位本地 Manifest：优先 `--repo` 指定源；否则若唯一匹配则直接使用；多源冲突时报错要求 `--repo`。
2. 校验：JSON/schema、必填字段、SHA-256 格式、URL scheme、架构、安装位置合法性；含 `unsupported` 项的包默认拒绝，`--allow-unsupported` 可强制。
3. 查询官方仓库：`GET /repos/<owner>/<repo>/contents/manifests/<id>.json`。
4. 不存在 → 创建；存在 → 比较 version 与内容，相同则跳过，不同则更新。
5. 提交时用 Git Data API 一次 commit 同时更新 `manifests/<id>.json` 与 `index.json`，保证索引一致。
6. 输出提交结果（commit URL、变更摘要）。

约束：

- **仅在用户主动执行时提交**；`install/update/upgrade` 绝不自动贡献。
- GitHub 身份只在此命令需要时使用，普通安装/更新不要求 GitHub token。
- Token 存放：优先 macOS Keychain（service `mup.github.token`），否则 `~/.mup/credentials.json`（0600）；也读取 `MUP_GITHUB_TOKEN` 环境变量。不打印、不写入仓库文件或日志。
- 官方仓库地址配置在 `config.json` 的 `contribute.repo`，可覆盖。

## 8. 安全与验证清单

转换结果由**主程序独立验证**，不信任转换器自述：

1. JSON 可解析，符合 `manifest.schema.json`。
2. `id` 与文件名一致；`version` 非空。
3. 每个 artifact：`url` 必须是 `https`（拒绝 `file://` 与未知 scheme）；`sha256` 为 64 位小写 hex；缺省时标记“未校验”，并禁止自动升级。
4. 架构/系统范围与下载物一致（安装时再以实际 Bundle 核对）。
5. `install.dir` 只允许用户级 `~/Applications`（默认）或用户显式配置的系统级路径；`scope: user` 必须对应 home 下路径。
6. `uninstall.paths` / `purge.paths`：禁止 `/`、`/System`、`/usr`、`/bin` 等系统前缀，禁止 `..` 逃逸，禁止删除应用本体以外未声明的路径；purge 默认先列出再确认。
7. 转换成功 ≠ 可信：安装时仍执行 SHA-256、代码签名、公证与 Gatekeeper 流程。
8. 转换报告中的 unsupported 项在 `show` 中展示；涉及安装语义的（如 pkg、installer script）在 `install` 时明确阻断。

## 9. 边界（明确不做）

- 不内置 Cask 转换器；不要求官方源用户安装转换器。
- 不执行 Cask 中的任意 Ruby 代码。
- 不引入人工审核、社区投票、贡献者权限系统。
- 不因 contribute 扩展出 GUI、CLI 工具管理或通用依赖管理。
- 不自动把第三方源合并进官方源。

## 10. 历史版本归档（archive/）

官方源仓库在 `source/`（只保留当前版本）之外提供只增不减的 `archive/` 通道，供客户端安装已下架的历史版本：

```
mup-packages/
+-- source/                              # build-source.mjs 产物：当前发布集
+-- archive/
    +-- index.json                       # { schemaVersion:1, generatedAt, packages:[{ id, versions }] }
    +-- manifests/<id>/<version>.json    # 每个版本首次归档的 Manifest 原文
```

- 维护脚本：`node scripts/archive-manifests.mjs --source <source-dir> --archive <archive-dir> [--now <iso>]`（零依赖，只读 source，不改变 build-source 行为）。
- 规则：`<id>@<version>` 首次出现时复制原文，之后永不覆盖（保留首次归档内容）；source 中删掉的包与其历史版本继续保留；index 从 archive 目录重建，versions 降序（与 `src/core/version.ts` 的 compareVersions 一致）。
- 幂等：无变化时不改写任何文件（`generatedAt` 保持旧值），单行输出 `archived=N unchanged=M skipped=S indexEntries=K`；坏 JSON / 非法 id、version 跳过并计数，不中止。

客户端取法：

- archive base = 源 URL 末尾的 `/source` 换成 `/archive`（如 `.../main/source` → `.../main/archive`）。
- 先取 `archive/index.json` 查 `<id>` 的可用版本列表；再取 `archive/manifests/<id>/<version>.json` 得到该版本 Manifest，校验与安装流程和当前版本完全相同。
- 版本字段与 schema 不变；安装历史版本时仍执行 §8 的完整校验。

CI 顺序（同一个 job）：

1. A：`archive-manifests.mjs --source source --archive archive`（先把上一次发布集归档）。
2. B：`build-source.mjs`（重新生成 `source/`，旧版本被覆盖或删除）。
3. C：再次运行 A 的命令（把新版本纳入归档并重建 index）。
