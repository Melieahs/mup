# mup 设计决策记录

本文件记录已拍板的技术决策（ADR 精简版）。每条决策含：背景、决定、理由、影响。

---

## D1 软件源转换：发布端为主（已被 D13 取代/收窄）

> **状态（v2，2026-12-06）**：本条的「输入是 `.rb` Cask 文件 / Converter Protocol v1」部分已被 **D13** 取代。转换输入改为 Homebrew 官方预计算的 Cask JSON API，协议升级为 **Protocol v2**（见 docs/cask-conversion.md §8）。本条仍然有效的部分：发布端转换、官方源预转换产物、客户端不内置转换器、第三方 Cask 源按需安装转换器（D9）。

**背景**：mup 需要从 Homebrew Cask 等外部源获取软件包信息，并把它们转换成原生 Manifest。转换发生在哪里（发布端还是客户端）直接影响用户体验和依赖复杂度。

**决定**：
1. **官方源由发布端转换**：mup 项目在 CI 中定时拉取 homebrew-cask，转换成原生 Manifest 仓库并发布。普通用户 `mup update` 只下载已转换好的原生索引，**不接触任何 Cask 数据，也不需要任何转换器**。
2. **第三方 Cask 源支持客户端转换，但转换器是外部可选组件**：
   - `mup repo add <name> <url> --kind cask` 声明这是一个 Cask 格式源；
   - mup 核心二进制**不内置** Cask 转换器；
   - 若检测到系统里有符合 **Converter Protocol v1** 的可执行文件（默认查找 `mup-cask-convert`，也允许配置路径），则调用它完成转换，结果缓存到本地；
   - 若没有，提示缺少组件并**自动安装转换器**（等同执行 `mup converter install cask`）；安装失败则中止本次源添加，不留半成品（见 D9）。
3. **不克隆整个 homebrew-cask 仓库**：第三方 Cask 源应指向“少量 cask 文件”或“打包好的 Cask 数据归档”，避免用户为装一个应用下载上 GB 数据。

**Converter Protocol v1**（稳定接口，任何语言都能实现）：
- 调用方式：`mup-cask-convert --input <cask-file-or-dir> --output <dir> --protocol 1`
- 输入：单个 `.rb` Cask 文件，或包含多个 Cask 的目录；
- 输出：`output/` 下的原生 Manifest JSON 文件（每个包一个 `<id>.json`），以及一份 `conversion-report.json`（列出无法转换的字段/特性）；
- 退出码：0 全部成功；10 部分成功（report 里列明原因）；11 协议版本不支持。

**理由**：官方源覆盖 99% 使用场景且零依赖；第三方源属于进阶需求，转换器独立发布可以自由迭代、换语言实现，也让 mup 核心保持“不依赖 Homebrew 生态”的承诺。

**影响**：mup 核心只认原生 Manifest；Cask 支持是“可选前置条件”，在 `doctor` 里展示状态。

---

## D2 首版不支持 PKG 安装包

**决定**：P0/P1 只支持 `.app`（裸）、`.dmg`、`.zip`、`.tar` 分发格式。`.pkg` 在 Manifest 中可以存在，但安装时明确报错“暂不支持，后续版本提供”，绝不静默失败或要求 sudo。

**理由**：多数 pkg 只能装到系统域，必须提权，与“默认用户级、无需管理员”的定位冲突；用户级 pkg 安装兼容性差，坑多。等核心引擎稳定后再作为独立特性设计权限模型。

**影响**：从 Cask 转换时遇到 `pkg` 类型的包，转换器应保留数据但标记 `unsupported`。

---

## D3 Gatekeeper / quarantine：默认保留

**背景**：从网络下载的文件会带 `com.apple.quarantine` 扩展属性。网上很多“包管理器教程”会教你 `xattr -d com.apple.quarantine` 去掉它，这实际上绕过了 macOS 的恶意软件检查。

**决定**：
- mup **不删除** quarantine 属性；
- 安装前做校验：SHA-256（有的话）+ 代码签名 + 公证检查（`spctl`），结果记录到安装状态；
- 应用首次启动照常走 Gatekeeper：已公证应用会正常放行，未公证应用会被拦截——这是系统行为，mup 不替用户做安全决定；
- 提供显式开关 `--no-quarantine`（或配置项），仅限用户明确知道风险时使用，并在输出里警告一次。

**理由**：安全默认。mup 的职责是“正确地装”，不是“替用户绕过系统防护”。

---

## D4 升级备份：默认保留 1 个上一版本

**决定**：升级前把旧应用移动到 `~/.mup/backups/<id>/<version>/`；默认只保留最近 1 个版本（可通过 `config.json` 的 `backup.keep` 调整，0 表示不备份）。`mup autoremove` 清理超出保留策略的备份和中断残留。

**理由**：满足“更新失败尽可能恢复原应用”，同时控制磁盘占用（Chrome 等大应用备份很占空间）。

---

## D5 数据目录：~/.mup

**决定**：所有状态放 `~/.mup/`，可用环境变量 `MUP_ROOT` 覆盖：

```
~/.mup/
├── config.json          # 用户配置（安装位置、备份策略、源优先级）
├── repos/               # 源本地缓存（索引 + 已转换 manifest）
├── cache/               # 下载缓存
├── state/installed.json # 已安装记录
├── backups/             # 升级备份
└── locks/               # 并发锁
```

所有写入采用“临时文件 + rename”原子写。

**理由**：CLI 工具用点目录比 `~/Library/Application Support` 更符合习惯，也方便用户备份/清理/迁移；`MUP_ROOT` 便于测试隔离。

---

## D6 技术栈：Node + TypeScript，近乎零依赖

**决定**：
- 语言：TypeScript（ESM），运行于 Node ≥ 20；
- 打包：esbuild 单文件 + `#!/usr/bin/env node`；
- 依赖策略：运行时不引入第三方库。参数解析自写；plist 用 `plutil`；zip 用 `ditto`；哈希用 `node:crypto`；HTTP 用内置 `fetch`；
- 测试：vitest（devDependency）；平台层接口化，逻辑层纯函数可测；
- CI：GitHub Actions `macos-15-intel` runner（arm64 runner 不可用）。

**理由**：本机 Node 现成；核心复杂度在 macOS 系统命令的编排，不在性能；零依赖让“不依赖外部包管理器”的承诺可验证（`npm i -g mup` 之外无其他安装步骤）。

---

## D7 CLI 风格：APT 语义 + 明确的安全闸门

**决定**：命令与 APT 对齐（`update/upgrade/install/remove/purge/search/show/list/autoremove/clean/hold/unhold/doctor`），并统一约定：
- 所有破坏性操作默认询问确认（`-y` 跳过）；
- 支持 `--dry-run` 预览；
- 支持 `--json` 机器可读输出；
- 配色仅在 TTY 且未设置 `--no-color` 时启用；
- 退出码固定表（见 docs/cli-spec.md）。

**理由**：用户看到的是熟悉的 APT 操作，但每个危险动作都有明确提示，符合第 9 节安全要求。

---

## D8 软件源添加支持 Tap 简写与自动类型检测

> **状态（2026-12-07）**：Tap 简写已实现，GitHub tap 由客户端静态转换（见 D16）。下面的「自动检测仓库类型」对 https 原生源仍然有效；tap 源不再需要用户安装转换器。

**决定**：
- `mup repo add <owner>/<name>` 自动解析为 `https://github.com/<owner>/homebrew-<name>`（若 `name` 已以 `homebrew-` 开头则不再重复添加），也支持完整 Git URL 与非 GitHub 仓库。
- 添加时自动检测仓库类型：根目录有 `index.json`/`manifests/` → 原生 mup 源；有 `Casks/` 或 `*.rb` → Cask 源；都不是 → 报错回滚。
- 本地源名统一规范化为 `<owner>/<name>`。

**理由**：与 Homebrew Tap 的使用习惯一致，降低第三方源的使用成本；类型检测让用户不必了解仓库内部格式。

---

## D9 转换器作为可选工具，按需自动安装

**决定**：
- 转换器不随主程序分发，通过 `mup converter install cask` 安装，或由 `mup repo add` 在遇到 Cask 源时自动安装。
- 转换器从官方源的**工具通道**获取（`tools/index.json`），按架构下载，校验 SHA-256 与签名，安装到 `~/.mup/tools/`。
- 转换器以子进程运行，静态解析 Cask DSL，禁止执行任意 Ruby 代码；超时/崩溃只影响当前源，保留下次成功的 Manifest。
- 转换器卸载或升级不影响主程序与已安装应用。

**理由**：主程序保持“不内置转换器”的架构原则，同时让普通用户添加 Cask 源时不必手动找工具；官方源工具通道复用现有的 Manifest/校验机制，不引入新的分发依赖。

---

## D10 来源识别与冲突解析

**决定**：
- 全局索引的每个条目记录 `source` 与 `priority`；同 id 多源时 priority 高者生效，相同则官方源优先，再相同取最近同步者。
- `mup install/upgrade/show` 支持 `--repo <name>` 强制指定来源。
- 安装记录保存安装来源；升级默认沿用该来源，来源消失时提示用户选择。
- `list` 的 Source 列展示来源，`show` 列出所有来源。

**理由**：多源是必然需求；显式来源让“同名不同包”可解释、可控制，避免静默覆盖。

---

## D11 mup contribute：个人使用模式，直提官方源

**决定**：
- `mup contribute <pkg> [--repo <name>]` 把本地已转换/校验通过的 Manifest 直接提交到用户自己维护的官方源仓库，不设人工审核或 PR 流程。
- 提交前校验 schema、必填字段、SHA-256、URL、架构、安装位置；含 unsupported 项默认拒绝（`--allow-unsupported` 强制）。
- 用 GitHub Git Data API 以一次 commit 同时更新 `manifests/<id>.json` 与 `index.json`，保证索引一致。
- **仅在用户主动执行时提交**；install/update/upgrade 绝不自动贡献。
- GitHub 凭据只在 contribute 时需要：优先 Keychain（service `mup.github.token`），否则 `~/.mup/credentials.json`（0600）；也读取 `MUP_GITHUB_TOKEN`。不打印、不落日志。

**理由**：当前是个人使用阶段，复杂审核流程是过度设计；但“不自动贡献”“凭据不进普通安装链路”必须守住，否则会把个人仓库变成意外入口。

---

## D12 转换结果由主程序独立验证，转换成功不等于可信

**决定**：
- 主程序对转换器输出做独立校验：schema、id 与文件名一致、HTTPS URL、SHA-256 格式、架构、安装目录合法性、uninstall/purge 路径危险前缀（`/`、`/System`、`/usr`、`..` 等）。
- 未提供 SHA-256 的包标记为“未校验”，禁止自动升级。
- 转换报告的 unsupported 项进入 `show`；涉及安装语义的（pkg、installer script）在 `install` 时明确阻断。
- 安装/升级时仍执行 SHA-256、签名、公证与 Gatekeeper 流程。

**理由**：转换器是外部组件，可能是第三方实现；把信任建立在“转换成功”上等于把任意代码执行风险引入安装链路。

---

## D13 Cask 数据来源：Homebrew 官方 Cask JSON API（取代 D1 的 Ruby 输入路线）

**背景**：D1 原计划让转换器静态解析 `.rb` Cask 文件。但 Cask DSL 含字符串插值、条件分支与可执行片段，静态解析等价于安全地解释一门语言，成本与误判风险都不成比例；同时 Homebrew 已把全部 Cask 预计算为 JSON 并公开提供。

**决定**：
1. **不解析 Ruby DSL**。转换输入统一为 Homebrew 官方 Cask JSON：全量 `https://formulae.brew.sh/api/cask.json`、单包 `https://formulae.brew.sh/api/cask/<token>.json`。转换器只做 JSON -> JSON 变换，不执行任何上游内容。
2. **官方源用全量端点**：一次 GET 覆盖全部 cask（2026-12-06 实测 19,760,479 字节 / 7,883 条 / ETag 可用），按 ETag + Last-Modified 做条件请求；不采用「逐包请求 7,883 次」的方式。单包端点只用于样本回归与调试。
3. **抓取节奏**：官方源每小时同步一次（cron `0 * * * *`），ETag 未变化则 no-op，不产生提交；HEAD 格式探测结果缓存 7 天（`--out/.format-cache.json`）。
4. **转换器协议升级为 Protocol v2**：`mup-cask-convert --all --out <dir> --arch <arch> --macos <major> [--now <iso>]`；输入不再是文件，而是抓取到的 JSON。Protocol v1（`.rb` 输入、退出码 11）**不再实现**。
5. **pkg 语义不变**（D2）：含 pkg 且无 app 的 cask 不进索引；app + pkg 并存时装 app、pkg 记 `unsupported`。

**理由**：JSON 是机器可读契约，版本与形态稳定；避免 Ruby 解析带来的安全面与维护成本；全量端点一次请求即可，带宽与 Actions 时间都可接受。

**影响**：D1 的「客户端可选转换 + Converter Protocol v1」被收窄为本条的 Protocol v2（发布端使用）；`mup repo add` 的 Cask 源客户端转换推迟到 P2。完整规格见 `docs/cask-conversion.md`（字段映射、artifact 映射、变体选择、排除矩阵）。

---

## D14 mup-cask-convert 是独立零依赖可执行，与主程序同仓库但不随主程序发布

**决定**：
1. 转换器位于主仓库 `bin/mup-cask-convert.mjs`，是零依赖 Node 可执行（只用 `fs/path/url/crypto/https`），与主程序共享 Manifest schema 校验器与 V1-V12 业务校验，但**不打包进 mup npm 包**。
2. 它面向发布端（GitHub Actions）与贡献者，普通用户不需要安装；因此不实现 `mup converter install cask` 的下载/签名分发（该能力留给 P2 的第三方 Cask 源，见 D9）。
3. CLI 契约固定（`--all/--cask/--input/--out/--arch/--macos/--now/--strict/--dry-run/--head-concurrency/--report`），退出码 0/1/2/3/4/10（见规格 §8.2）。
4. 输出具有确定性：给定 `--now` 时逐字节可复现；时间戳字段是唯一允许的差异。

**理由**：把转换器与主程序解耦，既满足 D6 的零运行时依赖，又避免为一个发布端工具扩大主程序的分发面与攻击面；同仓库便于共享校验逻辑与同步演进。

**影响**：官方源构建必须 clone 主仓库（见 D15）；转换器版本与 commit 记录进 `upstream.json`，用于「转换器变化必须全量重转」的判定。

---

## D15 官方源：独立 GitHub 仓库 + Actions 周期同步 + 只提交变化

**决定**：
1. **源仓库**：`https://github.com/Melieahs/mup-packages`（公开），对外契约目录为 `source/`（`index.json`、`upstream.json`、`conversion-report.json`、`manifests/<id>.json`）。
2. **客户端地址**：`mup repo add https://raw.githubusercontent.com/Melieahs/mup-packages/main/source`；客户端只读静态文件，不调用 GitHub API。
3. **构建在源仓库的 Actions 里**：clone 主仓库 `https://github.com/Melieahs/mup` 取转换器，抓取上游 JSON、转换、校验（schema + V1-V12 + 索引自洽）、按「只提交变化」判定后提交 `source/`，并更新 `upstream.json`（fetchedAt、etag、converter 版本与 commit、target、caskCount/okCount/skippedCount/failedCount、byReason）。
4. **只提交变化**：新增/删除包、manifest 内容（去掉时间戳后）变化、转换器版本或 commit 变化、target（arch/macos）变化才提交；无变化不提交空 commit。上游抓取失败或 caskCount 骤降超过 5% 时中止且不提交，保留上次可用副本。
5. **发布纪律**：`source/` 只由 Actions 写入；每次提交必须自洽（索引内每个 manifest 存在且通过校验、无孤儿文件）；仓库不包含任何凭据。

**理由**：源数据与程序分仓，避免每次同步污染主仓库历史与体积；Actions 周期同步 + 只提交变化让客户端「拉到的就是最新的、且历史可审」；`upstream.json` 提供完整追溯，满足 D12 的「转换成功不等于可信」。

**影响**：客户端需要 https 源支持（`docs/cask-conversion.md` §7 与 §10 的最小改动清单 C1–C9）；官方源首发只发布 x86_64 产物，arm64 通过 workflow matrix 生成到独立目录，P0 不实现单源多架构自动选择。

---

## D16 第三方 GitHub Cask tap：客户端静态解析 `.rb`（2026-12-07）

**背景**：用户要求 `mup repo add deskflow/tap` 直接可用（m01345）。D13 为避免解释整门 Ruby DSL，把官方源的输入改成预计算 JSON；但第三方 tap 往往只有几十个 cask，且用户不应被迫安装 Homebrew、git 或单独的转换器才能添加一个 tap。

**决定**：
1. `repo add <owner>/<tap>` 解析为 GitHub 仓库 `<owner>/homebrew-<tap>`（已有 `homebrew-` 前缀则不重复）；`repo add https://github.com/<owner>/<repo>` 也识别为 tap 源。显式 `--path` 或第二个位置参数仍按本地路径处理（相对路径 → 退出码 2）。
2. 客户端从 `https://codeload.github.com/<owner>/<repo>/tar.gz/refs/heads/<main|master>` 下载 tarball（不调用 GitHub API、不依赖 git/brew），解开后定位 `Casks/`，对 `**/*.rb` 做**静态**解析（`src/converter/ruby.ts`：只识别字面量 DSL、字符串插值 `#{version}`/`#{arch}` 与 `on_arm`/`on_intel` 块，不执行 Ruby、不做任意表达式求值），再复用 JSON 转换器 `mapCask` 生成 Manifest。
3. 转换结果写入 `$MUP_ROOT/repos/<name>/` 的 native 布局（`index.json` + `manifests/<id>.json` + `repo.json`），此后 `install/show/update` 与普通 native 源走完全相同的路径；源的 `kind` 记为 `tap`。
4. 失败（网络、解包、找不到 `Casks/`）保留上次成功副本，`repo.json` 标记 `state=error`；单个 cask 解析失败只记入报告/警告（`skipped`），不影响其他包。
5. 无法静态确定的 DSL（`preflight`/`postflight`/`conflicts_with`/未识别的 artifact 等）记入 `unsupported`，`sha256 :no_check` 记为「无校验值」并在安装时警告；不静默忽略。
6. tap 转换是 `repo add`/`update` 时的客户端缓存行为，不改变 D13「官方源在发布端转换」的路线，也不需要 D9 的转换器分发。

**理由**：静态解析的范围由常用 DSL 子集限定，安全面与维护成本远小于解析全量官方 Cask；客户端本地转换让长尾 tap 零依赖可用。

**影响**：新增 `src/repo/tap.ts`、`src/converter/ruby.ts`，`RepoConfig/RepoMeta.kind` 增加 `tap`；已知限制：只支持 GitHub tap（不支持任意 git 主机）、每次 `update` 重新下载 tarball（无增量）、`hdiutil` 挂载带 SLA 的 dmg 时自动回答 `Y`。


---

## D17 撤销终端启动器（launcher shim）（2026-12-07）

**背景**：v0.3（P1 阶段一，t24/t25/t28/t29）实现了终端启动器：install 后在 `~/.local/bin`（config.json `bin.dir` 可覆盖）生成与包 id 同名的 shim（`exec /usr/bin/open <已装 .app> "$@"`），终端输入包 id 即可启动应用。0.3.0 发布后用户实测发现：部分应用安装或首次运行后自带的 CLI 替身（应用自装的工具链等）也放在 `~/.local/bin`，与 mup 的同名 shim 冲突。

**决定**：整体撤销终端启动器（t31）：
1. 删除 `src/platform/launcher.ts` 与 launcher 相关测试（3 个测试文件）。
2. `Config` 移除 `bin`/`binDirOf`（坏 `bin.dir` 不再报 corrupt config）；`InstalledRecord` 移除 `launcher` 字段。
3. install/remove/upgrade 不再创建、清理 shim，不再输出 PATH/shim 提示（`note: run "<id>" from ...`、`note: removed the old launcher at ...` 全部消失）。
4. Launch Services 注册（register.ts）保留，与应用是否由 mup 安装无关。
5. 测试基线 32 文件 276 项 → 29 文件 249 项（`npm run build && npx vitest run` exit 0；端到端 repo add→install→list→show→update→upgrade→remove 实测无 shim、无 ~/.local 创建、installed.json 无 launcher）。

**理由**：mup 无法预知哪些应用会自带 CLI 替身，也无法协调用户 PATH 中已存在的同名命令；shim 收益不稳定，且可能遮蔽或破坏应用自身功能。启动已装应用的职责交还给用户（`open <app>`）与应用自身（自带的 CLI）。

**影响**：README、cli-spec（§2.3 注记与已撤销小节、§2.4 remove 注记）与 p0-release-notes（§10）中 launcher 相关描述全部删除或标注「已撤销」；upgrade/hold/unhold/clean/autoremove 与 `list --upgradable` 不受影响；旧安装记录里残留的 `launcher` 字段被忽略（向后兼容）。

---

## D18 二进制分发用 Node SEA（2026-12-07）

**背景**：用户希望能拿到一个不需要 Node 的单文件 mup 可执行文件分发（npm 方式要求先装 Node ≥ 20）。候选：Node SEA（Single Executable Application）、Bun、Deno compile、pkg。

**决定**：采用 Node SEA（t33）:
1. `scripts/build-sea.mjs`：esbuild 把编译后的 ESM 入口 bundle 成 CJS → `node --experimental-sea-config` 生成 SEA blob → postject 注入 Node 二进制副本（macOS 必须显式 Mach-O segment `NODE_SEA` + sentinel fuse，否则启动即段错误）→ `codesign --sign -` ad-hoc 签名（Node 自身签名被修改后 macOS 会杀掉未重签的二进制）。
2. `package.json` 新增 `build:sea`；CI 工作流 `.github/workflows/build-binary.yml`（macos-15-intel、Node 24，手动或 `v*` tag 触发）上传 artifact `mup-darwin-x64`，不自动创建 Release（维护者校验后手动发布）。
3. 产物 `dist/mup-<version>-darwin-x64`，约 80 MB（内嵌 Node 运行时）；二进制与 npm 方式功能完全一致，二者并存。

**理由**：SEA 是 Node 官方方案，与现有「TypeScript + Node + esbuild」零依赖工具链同构，不引入 Bun/Deno 新运行时与新的运行时差异；pkg 不再积极维护，Deno/Bun 需要额外适配层且改变运行时行为假设。已知代价：体积约 80 MB、仅构建目标平台（当前 darwin-x64，arm64 需 Apple Silicon runner）、ad-hoc 签名未公证（无 Apple Developer ID，首次运行需右键打开或 `xattr -d com.apple.quarantine`）。

**影响**：README 新增「二进制安装（可选）」小节；release-notes §10.7；src/index.ts 需保持无 top-level await（SEA 入口限制）；测试 `tests/sea/build.test.ts` 静态校验产物与签名。


---

## D19 明文 HTTP artifact 需显式 opt-in（2026-12-07）

**背景**：用户要建个人源，artifact 放在家庭内网自建 nginx CDN（`http://192.168.1.2:8090/artifacts/`）。P0 的 A9/V5 规定 artifact 只接受 https:// 与 file://，`install` 遇到 http 直接退出码 7；内网自建服务上 TLS 成本与维护负担都不值得，但默认放开又会削弱「默认安全」的承诺。

**决定**：
1. `config.json` 新增可选字段 `security.allowInsecureHttp`（boolean，默认 false，`validateConfig` 校验类型）。
2. 为 true 时：`install`/`upgrade` 的 manifest 校验传入 `allowInsecureArtifacts`（V5 不再拦 http），下载器允许 http 起始 URL 与 https→http 重定向；`show` 同样按开关展示。为 false 时行为与 P0 完全一致（退出码 7）。
3. 无论开关如何：manifest 仍须来自 https 源或本地目录源（源解析规则未变）；下载后必须通过 Manifest 的 `sha256`（不匹配退出码 4）；arch/os 校验、签名记录、quarantine 保留都不变。
4. 走明文 http 安装时 stderr 打印 `warning: <id> downloads over plain HTTP (allowed by config security.allowInsecureHttp); integrity is still checked against the manifest sha256`。

**理由**：manifest 由 GitHub HTTPS 提供，artifact 内容由 sha256 绑定，http 传输被篡改会被校验拒绝；风险主要是内容保密与元数据泄露，对内网 CDN 可接受。opt-in 使默认行为保持 P0 的安全语义。

**影响**：`src/types.ts`（Config.security）、`src/core/config.ts`（校验 + `allowInsecureHttp()`）、`src/platform/download.ts`（`allowHttp`）、`src/platform/install.ts`（`allowInsecureHttp`）、`src/cli/commands/{install,upgrade,show}.ts`；测试 +3（257 项）；README 新增「个人源」小节；个人源示例仓库 [Melieahs/mup-personal](https://github.com/Melieahs/mup-personal)。

**修订（0.4.1，2026-12-07，用户反馈）**：用户日常就是交互式装机，认为「每次手动改 `config.json` 太麻烦」。主路径改为安装确认，`security.allowInsecureHttp` 降级为完全非交互场景的持久放行：
1. `install`/`upgrade` 的 manifest 校验一律传 `allowInsecureArtifacts: true`（V5 只保留 URL 结构检查）；`show` 同样不再因 http 拒绝。
2. 确认提示追加明文下载地址清单（`Note: these artifacts are downloaded over plain HTTP (sha256 is still verified):` 后跟 `id url` 行）。回答 `y`、或 `-y`/`--json`（视为确认）即放行本次安装；回答 `n` 或 stdin 关闭则以退出码 5 取消，不发起任何下载。
3. `download.ts` 仍以 `allowHttp` 作为最终开关；`platform/install.ts` 的 `assertSupported` 语义不变；`security.allowInsecureHttp` 仍可持久放行。
4. warning 文案区分来源：`confirmed at install time` / `confirmed at upgrade time` / `allowed by config security.allowInsecureHttp`。
5. 新增 `tests/cli/insecure-http.test.ts` 6 项：-y 安装、交互 y、n、EOF、dry-run 提示、show。
---

## D20 manifest 生成器 mup-gen 与 manual/ 提交通道（2026-12-08）

**背景**：官方源（D13）每日由 CI 从 Cask JSON API 重建 `source/`，手工放进仓库的 manifest 会被覆盖；同时用户需要为一个不在 Cask 里的应用生成 manifest（GitHub release 或本地 .app 两种来源）。两者都需要一条「生成 → 校验 → 人工提交 → CI 合并」的正式通道。

**决定**（t49–t52、t65/t66/t69、t51）：
1. `mup-gen` 是独立 bin（`bin/mup-gen.mjs`，npm pack 后为全局命令），不并入主 CLI：生成器只在发布端使用，主 CLI 保持 P0 语义（与 D9 converter 独立 CLI 同理由）。
2. 两种输入：`mup-gen github <owner/repo | URL | 资产直链> [--tag --asset --format --arch]` 与 `mup-gen app <Foo.app> --url <https-url> [--archive]`。sha256 优先 release digest，缺失时下载计算；下载解包读 Info.plist（bundleId/版本/minOS）与 lipo 架构；产物经 `checkManifest` V1–V11 自校验后才可写盘。
3. `--submit <repo-root>` 写入 mup-packages 工作树的 `manual/manifests/<id>.json`，**只写文件并打印 git/PR 命令，不自动 commit、不直推 main**；`--dry-run` 零写入。幂等比较按 `docs/manifest-generator.md` §10.3.1 规范（剥离 `provenance.convertedAt`/`upstream.syncedAt` 后深比较）；t50 实现的逐字节比较与该规范存在差异（F-G5），由 t69 修复。
4. token 三级来源：`MUP_GITHUB_TOKEN` 环境变量 → `~/.mup/credentials.json` 的 `github.token` → 无则退出码 5 并明确提示；不打印、不落日志。GitHub REST（Git Data API）版本为库函数 `src/generator/submit.ts`（blob/tree/commit/refs/PR 单 commit 原子上传，alreadyPresent 字节级幂等，冲突拒绝，PR 422 复用既有 PR），CLI 接线留待后续任务。
5. CI 合并由 mup 仓库参考实现 `scripts/merge-manual.mjs` 定义：逐个过 `checkManifest`（install 期语义，V1–V11 阻断 exit 2，V12 仅 warning），manual 同 id 覆盖自动转换产物并在 `conversion-report.json` 标 `source: manual`，manual 独有 id 直接进官方源；workflow 接线由维护者手工推送。

**理由**：manual/ 覆盖语义让「上游暂时转换失败/需要修正」的包走人工通道而不必改 CI 产物；独立 bin 避免主 CLI 吸入 GitHub API 与下载/解包逻辑；只写文件不自动 commit 保证 PR 审查可拦截恶意 manifest。

**影响**：`bin/mup-gen.mjs`、`src/generator/*`、`scripts/merge-manual.mjs`；文档 `docs/manifest-generator.md`（规格）与 `docs/submit-channel.md`（通道与合并规则）；README 新增「用 mup-gen 生成 manifest」小节；`mup contribute`（cli-spec §2.16）仍为规划，凭据顺序与 mup-gen 不同（含 Keychain）。

---

## D21 GUI 生成器 mup-gen.app（2026-12-08）

**背景**：t49/t50 交付 CLI 生成器 `mup-gen` 后，captain 确认还需要一个人工校对友好的 GUI 形态（规格 t55 `docs/gui-generator.md`，实现 t56，修复 t67，复审 t68，静态验收 t58）。GUI 生成器面向「想看清楚每个字段再提交」的用户，与 CLI 共用同一套字段映射与 manual/ 提交通道。

**决定**：
1. GUI 是独立的 SwiftUI `.app`（`gui/` SPM 工程，executable `mup-gen`、核心库 `MupGenCore`），**不依赖 Node、不调用 mup/mup-gen CLI、零第三方依赖**（与 D6 一致）；`scripts/build-gui.sh` 构建到 `dist/mup-gen.app`（默认 x86_64、release、ad-hoc 签名）。
2. 字段映射 M1-M30 在 Swift 侧重写，但以「相同输入逐字节相同的 manifest（忽略 `provenance.convertedAt`/`upstream.syncedAt`）」为一致性约束；GUI 内只执行 L1-L13 本地校验子集，**完整 V1-V12 由 mup 客户端在 `repo add`/安装期复验**——GUI 产物不豁免客户端校验。
3. 资产评分口径与 CLI `mup-gen` **有意不同**（GUI 需展示不合格候选与交互重排；CLI 是确定性全序），差异已记录在 `gui-generator.md` §8.3（R3-2）；两端口径以「同一 release 选中资产一致」的跨实现夹具对齐。
4. 提交一律走 GitHub REST 直接开 PR 到 mup-packages `manual/`（等价剥离时间戳 → E36 无需提交；不等价默认停止 → E31，显式勾选覆盖后走 `manual/<id>-<yyyyMMddHHmm>` 分支 + PUT 带 `sha`）；无绕过 PR 直推 main 的路径（与 D20.3 同理）。
5. 签名：v0.1/v0.6 为 ad-hoc（未公证，首次打开需右键「打开」）；Developer ID + notarization 列为 P1，分发产物不进主仓库（§12.7）。

**理由**：SwiftUI 原生满足「GUI 应用包管理器」的项目定位；无 Node 边界让 GUI 独立于主程序构建链；L/V 校验分层避免把 V 规则实现两份（漂移风险）——客户端复验是唯一强制校验点。

**影响**：`gui/`、`scripts/build-gui.sh`、`dist/mup-gen.app`；文档 `docs/gui-generator.md`（v0.2 实现对齐稿）、`docs/gui-generator-test-report.md`、README「GUI 生成器」小节；与 CLI 生成器（D20）共享 manual/ 合并规则（`docs/submit-channel.md`）。



