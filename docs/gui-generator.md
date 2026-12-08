# mup-gen.app：SwiftUI 原生 Manifest 生成器规格

> 版本：v0.2（2026-12-08）  
> 状态：实现对齐稿。实现已完成（t56）并通过 repair-round-2（t67）与复审（t68）：`swift test` 68/68 全绿，`bash scripts/build-gui.sh` 产出 `dist/mup-gen.app`（x86_64，ad-hoc 签名）；真机静态验收见 [`gui-generator-test-report.md`](gui-generator-test-report.md)。GUI 交互真机手测（§15.2）待用户授权后执行。  
> 适用：`mup` 项目（macOS 原生 GUI 应用包管理器）

## 0. 文档约定

### 0.1 权威顺序

发生冲突时按以下顺序取权威，冲突本身必须记录到 §17 待确认，不得在实现中静默选择：

| 顺序 | 文档 | 作用范围 |
| --- | --- | --- |
| 1 | `docs/decisions.md`（D1-D15） | 项目级决策，最高权威 |
| 2 | `schema/manifest.schema.json` | manifest 结构唯一事实来源 |
| 3 | `docs/manifest-generator.md`（v0.1） | manifest 字段映射（M1-M30）、id/版本规范化、`--submit` 通道、CLI 生成器语义 |
| 4 | 本文档 | GUI 交互、状态机、打包与测试 |
| 5 | `docs/p0-requirements.md` §3.6 | V1-V12 的原始定义（与 `src/core/manifest.ts` 实现一致） |

### 0.2 标记

| 标记 | 含义 |
| --- | --- |
| 【必须】 | 验收时必须满足；缺失即视为不合格 |
| 【应当】 | 强烈建议；不满足需在 §17 说明理由 |
| 【可以】 | 可选增强，不阻塞 v0.1 |
| 【禁止】 | 明确不做；实现出现即视为越界 |

### 0.3 术语

| 术语 | 定义 |
| --- | --- |
| GenCore | 纯 Swift、无 UI、可 `swift test` 的模块（`MupGenCore`） |
| 草稿（Draft） | 一次生成会话在内存中的 `ManifestDraft`，尚未写盘 |
| 资产（Asset） | 一次 release 下的附件的本地视图（名称、大小、digest、下载 URL） |
| 来源（Origin） | 本次草稿的输入来源：`github`、`localApp`、`assetURL` |
| 本地校验（L 规则） | GUI 内可独立判断的校验，编号 L1-L13（§9.2） |
| 客户端校验（V 规则） | `mup` 客户端在 `repo add`/安装时执行的 V1-V12（§9.3） |
| 提交 | 把 `manual/manifests/<id>.json` 通过 GitHub PR 送入 mup-packages 的过程 |

## 1. 背景与目标

### 1.1 背景

`docs/manifest-generator.md` 定义了命令行生成器 `mup-gen`，覆盖「GitHub release → manifest」与「本地 .app → manifest」两类输入。它要求 Node 运行时（与主程序同构）与命令行习惯，对以下用户不可达：

1. 只想拖一个 `.app` 进窗口、点一次「保存」的普通用户；
2. 机器上没有 Node 或不愿装 Node 的用户；
3. 需要边填边看 JSON、被校验即时拦下的贡献者。

`mup-gen.app` 用 SwiftUI 提供同一能力的图形界面，纯 Swift 实现，不依赖 Node 运行时。

### 1.2 目标

| 编号 | 目标 | 衡量方式 |
| --- | --- | --- |
| G1 | 零 Node 依赖 | 机器上 `which node` 为空时，应用全部功能可用 |
| G2 | 三种输入一条路径 | 拖入 `.app`、选择 `.app`、粘贴 GitHub URL 均能产出草稿 |
| G3 | 一次会话完成 | 从输入到保存 manifest 不需要切换应用或终端 |
| G4 | 预览即真相 | JSON 预览文本与磁盘文件逐字节一致（同一序列化器） |
| G5 | 校验前置 | 能在本地判定的错误，保存前必须拦下并高亮字段 |
| G6 | 可提交不可合并 | 能把文件送到 mup-packages 的 `manual/`；合并由人评审 |
| G7 | 可访问 | VoiceOver 可完成全流程；键盘可完成全流程 |
| G8 | 可复现打包 | `scripts/build-gui.sh` 一条命令产出 `mup-gen.app`（含 universal） |

### 1.3 设计原则

1. 逻辑与界面分离：所有解析、校验、序列化在 `MupGenCore`，界面只做状态展示与转发。
2. 单窗口：不做多文档窗口；一个窗口一个会话，切输入即清空旧草稿（需确认）。
3. 显式失败：宁可禁用按钮并给出原因，也不保存半成品。
4. 与 CLI 生成器同构：manifest 字段映射以 `docs/manifest-generator.md` M1-M30 为准，不另立规则。
5. 不越界：不安装、不转换 Cask、不处理 pkg、不签名。

## 2. 范围与非目标

### 2.1 范围（v0.1 必须交付）

| 编号 | 范围 | 章节 |
| --- | --- | --- |
| S1 | 单窗口，三段式布局：输入区 / 资产与字段区 / JSON 预览区 | §4、§6 |
| S2 | 拖入 `.app`（含多选拒绝、非 `.app` 拒绝） | §4.2 |
| S3 | 文件选择器选择 `.app` | §4.2 |
| S4 | 粘贴 GitHub 仓库、release 页面、release 资产直链四种形态 | §4.3、§8.1 |
| S5 | GitHub 资产列表展示、自动选择、手动切换 | §4.4、§8.3 |
| S6 | sha256：`asset.digest` 优先，本地 app 由 `--archive` 等价逻辑计算 | §8.4 |
| S7 | 下载 dmg/iso/zip/tar 并解包，读 `Info.plist` 得 bundleId/版本/minOS/bundleName | §8.5 |
| S8 | `lipo -archs` 判定架构，展示并写入 `artifact.arch` | §8.6 |
| S9 | 字段可编辑：id、name、version、url、sha256、bundleId、bundleName、os.min、arch | §4.6 |
| S10 | 实时 JSON 预览（等宽字体、可折叠、复制） | §9.5 |
| S11 | 本地校验 L1-L13，失败禁用保存并高亮字段 | §9.2、§9.4 |
| S12 | 保存到目录（默认 `~/Documents/mup-manifests`）、复制 JSON、导出 | §10 |
| S13 | 提交到 mup-packages `manual/`（GitHub token，dry-run 预览） | §11 |
| S14 | `scripts/build-gui.sh` 打包 `.app`，支持 x86_64 与 universal | §12 |

### 2.2 非目标（v0.1 明确不做）

| 编号 | 非目标 | 理由 |
| --- | --- | --- |
| N1 | 安装/卸载应用 | 属于 `mup` 客户端职责 |
| N2 | pkg 资产 | 客户端不支持（D2、V10），生成器也不产出 |
| N3 | 解析 Homebrew Cask / Ruby DSL | 已有 `mup-cask-convert`；GUI 不重复 |
| N4 | 代码签名、公证、notarization | 列为 P1；v0.1 只做 ad-hoc 签名（§12.6） |
| N5 | App Store / TestFlight | 无稳定 URL 与 sha256 |
| N6 | 一个 manifest 多个 artifact | 客户端只消费单个匹配 artifact |
| N7 | 自动探测上游更新（`update.detect`） | 与 CLI 生成器一致（N5） |
| N8 | 默认离线「跳过检查」 | 仅在网络失败时提供显式降级，且需二次确认（§13.4） |
| N9 | 多语言界面 | v0.1 仅简体中文；字符串集中管理以便 P1 英文化 |
| N10 | 插件、脚本、自动化 | 纯 GUI |
| N11 | 批量生成（一次多个 .app） | 一次会话一个草稿 |
| N12 | 自动 push、自动合并、自动关闭 PR | 与 CLI 生成器 N11 一致 |
| N13 | Sparkle 检测 | 与 CLI 生成器 `--no-inspect` 之外的推断一致（§7.2 仍按 SUFeedURL 判 self） |
| N14 | 明文保存 token | token 只进 Keychain（可选）或内存 |
| N15 | 命令行入口 | GUI 应用不提供 CLI；测试通过 `swift test` |

## 3. 架构与实现边界

### 3.1 模块划分

```
gui/
├── Package.swift                  # 工程名 mup-gen-app；executable product `mup-gen`（target MupGenApp）+ library `MupGenCore`
├── Sources/
│   ├── MupGenApp/                 # SwiftUI 可执行目标：@main App、主窗口、各 Pane、SubmitSheet
│   └── MupGenCore/                # 纯逻辑，可测，无 SwiftUI（swift test 只跑 MupGenCore）
│       ├── Models.swift           # ManifestDraft / ReleaseAsset / AssetCandidate / Arch 等数据模型
│       ├── GitHubURL.swift        # 仓库 / release / tag / 资产直链 URL 识别（逐段 encode）
│       ├── GitHubInputParser.swift# 输入形态解析（§4.1 对应）
│       ├── GitHubAPI.swift        # 只读 REST（URLSession + Codable）
│       ├── AssetDownloader.swift  # 资产下载（重定向 ≤5、超限、取消；F1 已修）
│       ├── AssetResolver.swift    # 资产筛选与评分（§8.3；F2 平台排除已修）
│       ├── ArchiveInspector.swift # dmg/iso/zip/tar 解包（hdiutil/ditto/tar）
│       ├── PlistReader.swift      # Info.plist 解析（PropertyListSerialization）
│       ├── ArchDetector.swift     # lipo -archs 架构判定
│       ├── ManifestBuilder.swift  # M1-M30 映射组装
│       ├── ManifestValidator.swift# L1-L13 本地校验（V1-V12 由客户端复验）
│       ├── Sha256.swift           # 流式 sha256
│       ├── IDNormalizer.swift     # id 规范化
│       ├── GitHubSubmitter.swift  # 提交通道（E36/E31/覆盖/PR；F4 已修）
│       ├── ProcessRunner.swift    # 系统命令白名单执行（超时 + stderr 尾部截断）
│       ├── Errors.swift           # E1-E36 错误码
│       └── VERSION                # 版本唯一来源（build-gui.sh 强制读取）
└── Tests/MupGenCoreTests/
```

【必须】`MupGenCore` 不得 `import SwiftUI`/`AppKit`；`swift test` 只依赖 `MupGenCore`。

### 3.2 不依赖 Node 的边界

| 能力 | 实现位置 | 是否用 Node | 说明 |
| --- | --- | --- | --- |
| GitHub API 请求 | `GitHubAPI`（URLSession） | 否 | 只读 REST，JSON 用 `Codable` |
| 资产筛选与评分 | `AssetResolver`（Core） | 否 | 规则见 §8.3（与 CLI `manifest-generator.md` §4.3 的口径差异见该节注记） |
| dmg/iso/zip/tar 解包 | `ArchiveInspector` + 系统命令 | 否 | `hdiutil`/`ditto`/`tar`，非 Node |
| Info.plist 读取 | `PlistReader`（PropertyListSerialization） | 否 | 也可用 `plutil -convert json` 兜底 |
| 架构判定 | `ArchDetector`（`lipo -archs`） | 否 | 30s 超时 |
| manifest 组装/序列化 | `ManifestBuilder`（JSONEncoder） | 否 | 键顺序与 2 空格缩进同 CLI |
| 本地校验 | `ManifestValidator` | 否 | L1-L13；V1-V12 由客户端复验 |
| 提交 | `GitHubSubmitter`（URLSession + GitHub REST） | 否 | 见 §11（F4 等价/覆盖通道已实现） |

【禁止】应用内调用 `node`、`npm`、`npx`、`mup`、`mup-gen` 或任何 shell 脚本；【禁止】以 `Process` 启动 Node。

### 3.3 系统命令白名单

| 命令 | 用途 | 超时 | 缺失时 |
| --- | --- | --- | --- |
| `hdiutil attach` / `detach` | 挂载 dmg | 120s | 报 E7（无法解包） |
| `ditto -x -k` | 解压 zip | 120s | 报 E7 |
| `tar -xzf` | 解压 tar | 120s | 报 E7 |
| `lipo -archs` | 架构判定 | 30s | 报 E8（无法判定架构） |
| `plutil -convert json` | Info.plist 兜底解析 | 10s | 使用 PropertyListSerialization |

【必须】所有 `Process` 调用必须：设置超时、捕获 stdout/stderr、失败时把 stderr 尾部 200 字符放入错误详情、子进程退出后清理临时目录。

### 3.4 数据流

```
输入（拖入 / 选择 / 粘贴 URL）
        │
        ▼
  URLRecognizer / LocalAppScanner
        │  Origin + 原始素材
        ▼
  GitHubClient → AssetCandidate[]        （github 模式）
  或 InfoPlistReader + LipoProbe         （localApp 模式）
        │
        ▼
  [可选] ArchiveExtractor → InfoPlistReader  （下载后补全 bundle 信息）
        │
        ▼
  ManifestBuilder（M1-M30 映射）→ ManifestDraft
        │
        ▼
  LocalValidator（L1-L13）→ 无错？可保存 : 高亮字段 + 禁用保存
        │
        ▼
  ManifestSerializer → JSON 预览（与落盘同一函数）
        │
        ├── 保存到目录
        ├── 复制到剪贴板
        └── 提交（dry-run → PR）
```

### 3.5 与 CLI 生成器的关系

| 维度 | CLI `mup-gen` | GUI `mup-gen.app` |
| --- | --- | --- |
| 字段映射 | M1-M30 | 相同（唯一事实来源） |
| id/版本规范化 | §6.1、§6.3 | 相同规则（Swift 重写 + 跨实现夹具） |
| 输入 | 参数 | 拖拽/选择/粘贴 |
| 输出 | stdout 或 `--out` 目录 | 保存目录 + 预览 + 剪贴板 |
| 校验 | `checkManifest`（V1-V12 全套） | L1-L13 子集；V1-V12 由客户端复验 |
| 提交 | `--submit <repo-root>` 写本地 clone | GitHub API 直接开 PR（可选 dry-run） |
| 运行时 | Node | 无 |

【必须】两实现必须在相同输入下产出逐字节相同的 manifest（忽略 `syncedAt`/`convertedAt` 时间戳）；跨实现一致性夹具见 §15.3。

## 4. 窗口与交互

### 4.1 单窗口布局

窗口默认 1120×760 pt，最小 900×620 pt；单窗口（`WindowGroup`，禁止多窗口），标题随状态变化：

| 区域 | 宽度 | 内容 | 可折叠 |
| --- | --- | --- | --- |
| 左栏「来源」 | 300 pt 固定 | 输入区（四种入口：GitHub / 本地 .app / 下载链接）+ 来源摘要 | 否 |
| 中栏「资产与字段」 | 自适应 ≥ 380 pt | 资产列表 + 字段编辑器 | 资产列表可折叠 |
| 右栏「预览」 | 自适应 ≥ 360 pt | 校验横幅 + JSON 预览 | 可折叠（⌥⌘P） |
| 底部状态条 | 高 28 pt | 状态文本、进度、错误入口、主操作按钮 | 否 |

【必须】窗口缩放时中栏优先收缩；三栏均不可完全隐藏左栏（输入永远是起点）。

### 4.2 四种输入

| 编号 | 入口 | 接受 | 成功 | 失败提示 |
| --- | --- | --- | --- | --- |
| I1 | 拖放 `.app` 到左侧投放区（全窗口也接受拖放） | 单个 `.app` bundle | 立即本地解析（S3） | 多个 → E2；非 `.app` → E1；符号链接 → 解析真实路径后按真实类型判断 |
| I2 | 「选择 .app…」按钮（⌘O） | `NSOpenPanel`，`canChooseDirectories = true`、`allowedContentTypes = [.applicationBundle]` | 同 I1 | 取消不报错，保持原状态 |
| I3 | 粘贴 GitHub URL / `owner/repo` 简写到输入框，按「解析」或回车 | 见 §4.3 | 进入 S2 拉取资产 | 无法识别 → E3；网络 → E11 |
| I4 | 左栏「下载链接」输入框粘贴 https 直链，按「下载并读取应用信息」或回车（§4.10） | `.dmg` / `.zip` / `.tar.gz` / `.iso` 的 https 直链 | 下载、算 SHA-256、解包解析（S3） | 非 https → E21；pkg → E22；格式无法识别 → E23；下载/网络 → E11 |

【必须】四种入口互斥：接受新输入时，若当前草稿未保存且用户已修改字段，弹确认「放弃当前草稿？」（E21 确认框）；未修改则直接切换。

【应当】拖放时显示高亮投放区；拖入 `.dmg`、`.zip` 时提示「请先解压或直接选择其中的 .app」（E4）。

### 4.3 输入识别（`URLRecognizer`）

| 形态 | 示例 | 识别结果 |
| --- | --- | --- |
| `owner/repo` 简写 | `alacritty/alacritty` | repo 模式，host 默认 github.com |
| 仓库 URL | `https://github.com/owner/repo` | repo 模式 |
| Release 页面 | `https://github.com/owner/repo/releases/tag/v1.2.3` | repo + tag=`v1.2.3` |
| Release 页面（latest） | `https://github.com/owner/repo/releases/latest` | repo + latest |
| 资产直链 | `https://github.com/owner/repo/releases/download/v1.2.3/Foo.dmg` | repo + tag + 预选资产文件名 `Foo.dmg` |
| 非 GitHub URL | `https://example.com/Foo.dmg` | 不是 GitHub 输入；切到「下载链接」模式（§4.10）粘贴即可 |
| 含查询串/锚点 | `...?download=1#x` | 截断 query 与 fragment 后按上表识别 |
| 带 `.git` 后缀 | `https://github.com/owner/repo.git` | 去后缀后识别 |

【必须】识别失败时错误消息包含「已尝试的形态」清单，不只说「无效 URL」。

### 4.4 资产列表

| 列 | 内容 | 说明 |
| --- | --- | --- |
| 选中 | 单选圆点 | 默认按 §8.3 评分第一名选中 |
| 文件名 | `asset.name` | 等宽字体 |
| 格式 | dmg / iso / zip / tar / pkg / 其他 | 由扩展名推断；pkg 行置灰并标注「不支持」 |
| 架构 | 由文件名推断或检查后回填 | 检查前显示「待检查」 |
| 大小 | 人类可读 + 原始字节 | 来自 `asset.size` |
| SHA-256 | digest 前 12 位或「计算中」 | 无 digest 时选中后下载计算 |

【必须】默认只显示 eligible 资产；「显示全部」开关可看到 pkg 与其他被排除项，且每行给出排除原因（格式不支持 / 架构不匹配 / 非发布附件）。

【必须】列表为空时显示空状态（§13.2），并给出「该 release 没有可用的 dmg/zip/tar/iso 附件」+「打开 release 页面」按钮。

### 4.5 下载与检查

触发：选中资产后【必须】不自动下载超过 100 MB 的资产；显示「检查资产并读取应用信息」按钮，用户点击后进入 S3。

| 阶段 | 显示 | 可取消 | 失败处理 |
| --- | --- | --- | --- |
| 下载 | 进度条（已下载/总字节，未知总量显示不确定进度） | 是 | E11/E12/E13，保留下载临时文件以便重试 |
| 校验 sha256 | 「校验中」 | 是 | E15，展示期望值与实际值 |
| 解包 | 「解包中」 | 是 | E7，附 stderr 尾部 |
| 读 Info.plist | 瞬时 | 否 | E5（找不到 .app 或 Info.plist 损坏） |
| lipo | 瞬时 | 否 | E8，降级为「按文件名推断的架构」并标记「未验证」 |

【必须】检查是可选步骤：不检查也能生成草稿，但 bundleId/bundleName/minOS/arch 显示为「未验证」，且保存前弹提示「有 N 个字段未经检查，仍要保存吗？」。

### 4.6 字段编辑器

| 字段 | 可编辑 | 默认来源 | 校验 | 重置 |
| --- | --- | --- | --- | --- |
| id | 是 | §6.1 规范化 | L3 | 有 |
| name | 是 | Info.plist `CFBundleName` 或 repo 名 | L4 | 有 |
| version | 是 | `CFBundleShortVersionString` 或 tag（去前导 v） | L5 | 有 |
| description | 是（多行） | `repo.description` 优先；缺失取 release body 首段去 Markdown，截断 200 码点（M5、`manifest-generator.md` §7.1.1） | 无 | 有 |
| homepage | 是 | repo html_url | L8 | 有 |
| license | 是 | SPDX id | 无 | 有 |
| bundleId | 是 | Info.plist `CFBundleIdentifier` | L6 | 有 |
| bundleName | 是 | `.app` 名，必须以 `.app` 结尾 | L7 | 有 |
| os.min | 是 | `LSMinimumSystemVersion` | L9 | 有 |
| arch | 是（下拉） | lipo 结果 | L10 | 有 |
| url | 是 | 选中资产 `browser_download_url` | L1、L2 | 有 |
| format | 是（下拉 dmg/zip/tar/iso） | url 后缀推断（`.dmg`/`.iso`/`.zip`/`.tar.gz`/`.tgz`/`.tar`）；无法推断时为 zip | L13（含 iso） | 有 |
| sha256 | 是 | digest 或计算值 | L2 | 有 |
| size | 否（只读） | `asset.size` | 无 | 否 |
| update.strategy | 是（下拉 self/managed/manual） | §7.2 推断 | L12 | 有 |

【必须】每个字段旁显示来源徽标：`plist`、`github`、`calculated`、`user`；用户编辑后变为 `user`，重置恢复推断值。

### 4.7 预览面板

1. 等宽字体（SF Mono 13 pt），2 空格缩进，与落盘字节一致【必须】。
2. 顶部工具条：折叠/展开（⌥⌘P）、复制（⌘⇧C）、字号增减（⌘+/⌘-）、行号开关（⌘L）。
3. 校验失败时，错误字段对应的 JSON 行背景高亮为警示色；点击横幅中的错误项滚动到该行【应当】。
4. 超过 2000 行时降低渲染频率（见 §9.5），不得出现输入卡顿。

### 4.8 直接导入到源仓库

预览面板底部可展开「直接导入到源仓库」，把当前 manifest 直接提交到指定仓库的默认分支，不建分支、不开 PR（个人自用源场景）。

| 控件 | 默认 | 说明 |
| --- | --- | --- |
| 仓库 | `Melieahs/mup-personal` | `owner/repo`，必须是两段式 |
| 分支 | `main` | 必须已存在，不自动创建 |
| 目录 | `manifests` | manifest 目录；索引路径由它推导（见下） |
| 同时更新 `index.json` | 开 | 按 id 合并条目后排序；索引不存在时新建 |

索引路径推导【必须】：目录恰为 `manifests` → 仓库根 `index.json`；目录以 `/manifests` 结尾（如 `manual/manifests`）→ 其父目录下的 `index.json`；其他目录 → 仓库根 `index.json`。

流程【必须】：

1. 「导入预检」调用 `DirectImporter.dryRun`：验证 token 有效、对目标仓库有 push 权限、分支存在，并读取目标 manifest 判断状态；预检不写远端。
2. 状态：`new`（新建）、`overwrite`（内容不同，需勾选「覆盖已有 manifest」后重新预检）、`equivalent`（已存在且等价——剥离 `provenance.convertedAt` 与 `upstream.syncedAt` 后比较——无需导入）、`conflict`（内容不同且未勾选覆盖，禁止导入）。
2b. 界面（0.2.4 起）【必须】：状态为 `conflict` / `overwrite` 时，预检结果区直接显示勾选框「覆盖已有 manifest（update）」（与 PR 通道共用同一个 `allowOverwrite` 状态），勾选后立即自动重跑预检；0.2.3 及更早只有 PR 通道渲染该勾选框，直接导入面板仅显示一条指向它的提示，属界面缺陷。
3. 「直接导入」在一次提交内完成：创建 manifest blob（索引有变更时再加 index blob）→ 以分支树为 `base_tree` 建 tree → 建 commit（`parents=[分支头]`）→ PATCH 分支 ref（`force:false`）。预检后分支被前移时返回 422，提示重新预检后再试。
4. 成功后显示 commit URL。

边界：导入本身不删除任何文件、不修改分支保护设置；等价值时零写入；token 只读自设置（钥匙串优先，回退 `~/.mup/credentials.json` 的 `github.token`，不回写）。删除见 §4.9。

### 4.9 源包管理（删除）

面板内「源包」区复用 §4.8 的仓库/分支/目录输入，点「刷新列表」列出该目录下的 manifest：只显示 `.json` 文件，按 id 排序，最多显示 40 个（更多时提示剩余数量）。

删除流程【必须】：

1. 点某个包的「删除」→ 确认对话框（说明将删除 manifest、从 `index.json` 移除条目，并创建一个提交）。
2. `DirectImporter.deleteDryRun`：读取远端 manifest 的 blob sha（404 → E34「源仓库中没有这个包」），读取索引并算出移除该 id 后的新索引；索引里本来没有这个包时只删 manifest、不动索引。
3. `DirectImporter.delete`：一次提交内删除 manifest（tree entry `sha: null`），索引有变更时再加 index blob → 以分支树为 `base_tree` 建 tree → commit `mup-gen: remove <id>` → PATCH ref（`force:false`；预检后分支前移返回 422，提示重新加载列表）。
4. 成功后刷新列表并显示 commit URL。

边界：只删 manifest 与索引条目，不动其他文件、不改分支保护；删除必须经确认；token 要求同 §4.8。

### 4.10 下载链接模式（直链）

左栏分段控件第三项「下载链接」（`InputMode.directUrl`）：只粘贴一个 https 安装包直链，由 mup-gen 自己下载、识别容器、计算 SHA-256，不经过 GitHub API。

流程【必须】：

1. 输入框接受 https 链接；空输入或非法 URL → E21「只支持 https 链接」；http 明文不下载。
2. 格式推断：按链接 pathname 后缀（`.dmg` / `.zip` / `.tar.gz` / `.tgz` / `.tar` / `.iso`）；识别不到时使用用户在字段中手选且来源为「用户」的 format；仍无法确定 → E23 并提示先在字段里选 format。`.pkg` → E22。
3. 点「下载并读取应用信息」→ 复用 `AssetDownloader`（600s 超时、`maxDownloadMB` 上限）与 `ArchiveInspector`；按钮下方显示进度与「取消」（取消文案「已取消下载」，E19）。
4. 成功后写字段：url（来源 url）、format（来源 url）、size、sha256（来源「计算」）、bundleName / bundleId / vendor / name / version / os.min / arch / strategy（来源 plist）；用户已手改的字段不覆盖。id 默认取链接文件名去扩展名后按 §9.1 的规范化算法生成（用户改过则保留）。
5. manifest 的 upstream：`source = "direct-url"`、`ref = host + path`（丢弃 query，签名参数会过期）、`url = 完整链接`；`provenance.sourceRepo = "direct-url"`；homepage 留空。详见 `manifest-generator.md` §5B。
6. 中栏结果区显示应用名、bundleId、版本、架构、format、大小与 SHA-256；失败显示完整错误信息。
7. 下载失败时临时目录保留，路径写进错误信息，便于重试与诊断。

边界：直链模式产出的 manifest 与其它模式走同一套保存 / 提交 PR / 直接导入源仓库流程（§4.8、§4.9）；不额外写入任何"来源"标记以外的状态。

## 5. 状态机

### 5.1 状态定义

| 状态 | 名称 | 进入条件 | 主操作 |
| --- | --- | --- | --- |
| S0 | 空 | 启动 / 清空 | 等待输入 |
| S1 | 识别输入 | 收到任一输入 | 解析 URL 或扫描 .app |
| S2 | 待选资产 | GitHub release 已取回 | 选择资产 |
| S3 | 检查中 | 用户点「检查」 | 取消 |
| S4 | 就绪 | 草稿生成且 L 校验通过 | 保存 / 复制 / 提交 |
| S5 | 校验失败 | 草稿存在但 L 校验有错 | 修正字段 |
| S6 | 保存中 | 点保存 | 取消（写盘不可中断，仅提示） |
| S7 | 已保存 | 写盘成功 | 再次保存 / 复制 / 提交 |
| S8 | 提交中 | 提交 sheet 确认 | 取消（中止网络请求） |
| S9 | 已提交 | PR 创建成功 | 打开 PR |
| S10 | 错误 | 任一异步失败 | 重试 / 返回上一状态 |

### 5.2 转换表

| 当前 | 事件 | 目标 | 副作用 |
| --- | --- | --- | --- |
| S0 | 拖入/选择 .app | S1 | 记录 origin=localApp |
| S0 | 粘贴 URL | S1 | 记录原始文本 |
| S1 | 本地 .app 解析成功 | S4 或 S5 | 生成草稿、跑 L 校验 |
| S1 | GitHub 解析成功 | S2 | 填充资产列表 |
| S1 | 识别失败 | S10 | 错误 E3，保留输入文本 |
| S2 | 选中资产并点检查 | S3 | 启动下载/解包任务 |
| S2 | 不检查直接生成 | S4 或 S5 | 字段标记「未验证」 |
| S3 | 检查成功 | S4 或 S5 | 回填字段、重跑校验 |
| S3 | 检查失败 | S10 | 保留已得字段，可重试 |
| S4 | 字段被编辑 | S4 或 S5 | 重新校验、预览刷新 |
| S5 | 修正至无错 | S4 | 启用保存 |
| S4 | 保存成功 | S7 | 记录保存路径与时间 |
| S4/S7 | 提交确认 | S8 | dry-run 结果附在 sheet |
| S8 | 成功 | S9 | 记录 PR 编号与 URL |
| S8 | 失败 | S10 | 本地草稿与保存文件不变 |
| S10 | 重试 | 失败前状态 | 保留全部已得数据 |
| 任意 | 新输入（有改动时确认） | S1 | 清空草稿与临时文件 |

### 5.3 禁止的转换

1. 【禁止】S5（校验失败）直接进入 S6：保存必须先通过 L 校验。
2. 【禁止】S3 未结束时开始第二次检查：第二次点击应取消并重启，或置灰。
3. 【禁止】S8 期间编辑字段：提交 sheet 打开时主窗口只读。
4. 【禁止】`github` 模式下输入为资产直链时，把 `sourceRepo` 写成 `github:` 前缀以外的值（§7.1）。

### 5.4 并发与过期结果

【必须】每次产生新输入或新选择时递增 `generation: Int`；所有异步任务回调检查 `generation` 是否仍为当前值，不等则丢弃结果（不写状态、不弹错）。

【必须】同一时刻最多一个下载任务；取消时终止 `URLSessionTask` 并删除临时目录。

### 5.5 按钮可用性矩阵

| 按钮 | S0 | S1 | S2 | S3 | S4 | S5 | S7 | S8 | S9 | S10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 选择 .app | 是 | 否 | 否 | 否 | 是 | 是 | 是 | 否 | 是 | 是 |
| 解析 URL | 否 | 否 | 否 | 否 | 是 | 是 | 是 | 否 | 是 | 是 |
| 检查资产 | 否 | 否 | 是 | 否 | 是 | 是 | 是 | 否 | 是 | 是 |
| 保存 | 否 | 否 | 否 | 否 | 是 | 否 | 是 | 否 | 是 | 否 |
| 复制 JSON | 否 | 否 | 否 | 否 | 是 | 是 | 是 | 否 | 是 | 是 |
| 提交 | 否 | 否 | 否 | 否 | 是 | 否 | 是 | 否 | 是 | 否 |

## 6. 界面线框

### 6.1 线框 A：空状态（S0）

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ mup-gen　Manifest 生成器                                    [设置] [帮助]   │
├───────────────┬──────────────────────────────┬───────────────────────────────┤
│ 来源          │ 资产与字段                    │ 预览                          │
│               │                              │                               │
│ ┌───────────┐ │   ┌──────────────────────┐   │   尚未生成 manifest。          │
│ │ 拖入 .app │ │   │                      │   │                               │
│ │           │ │   │   把 .app 拖到窗口    │   │   完成输入后，这里会实时显示   │
│ │ 或 选择…  │ │   │   或粘贴 GitHub 链接  │   │   将要保存的 JSON。           │
│ └───────────┘ │   │                      │   │                               │
│               │   └──────────────────────┘   │                               │
│ GitHub 链接   │                              │                               │
│ ┌───────────┐ │                              │                               │
│ │ owner/repo│ │                              │                               │
│ └───────────┘ │                              │                               │
│ [解析]        │                              │                               │
├───────────────┴──────────────────────────────┴───────────────────────────────┤
│ 就绪　拖入 .app 或粘贴 GitHub 链接开始                    [保存] [复制] [提交] │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 6.2 线框 B：GitHub 已解析、资产已检查（S4）

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ mup-gen　Manifest 生成器                                    [设置] [帮助]   │
├───────────────┬──────────────────────────────┬───────────────────────────────┤
│ 来源          │ 资产与字段                    │ 预览                  [复制] │
│ GitHub        │ 资产（3 个可用 / 共 5 个）    │ {                             │
│ alacritty/    │ ┌──────────────────────────┐ │   "schemaVersion": 1,         │
│ alacritty     │ │ ● Alacritty-v0.15.1.dmg  │ │   "id": "alacritty",          │
│ tag: latest   │ │   dmg  x86_64  12.4 MB   │ │   "name": "Alacritty",        │
│               │ │   SHA ca0d765e…          │ │   "version": "0.15.1",        │
│ [重新解析]    │ ├──────────────────────────┤ │   "homepage": "https://…",    │
│               │ │ ○ Alacritty-v0.15.1.zip  │ │   "os": { "min": "11.0",      │
│ 检查状态      │ │   zip  arm64   11.8 MB   │ │            "arch": ["x86_64"]},│
│ ✓ 已检查      │ ├──────────────────────────┤ │   "artifacts": [{             │
│   bundleId    │ │ ⊘ .pkg（不支持）          │ │     "type": "app",            │
│   arch        │ └──────────────────────────┘ │     "format": "dmg",          │
│   minOS       │ [✓ 显示全部]                 │     …                         │
│               │                              │ }                             │
│               │ 字段                          │                               │
│               │ id      [alacritty      ]    │                               │
│               │ version [0.15.1         ]    │                               │
│               │ bundleId[org.alacritty  ]    │                               │
│               │ minOS   [11.0           ▾]   │                               │
├───────────────┴──────────────────────────────┴───────────────────────────────┤
│ 就绪　校验通过（L1-L13）                                  [保存] [复制] [提交] │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 6.3 线框 C：本地 .app 解析完成（S4）

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ mup-gen　Manifest 生成器                                    [设置] [帮助]   │
├───────────────┬──────────────────────────────┬───────────────────────────────┤
│ 来源          │ 字段                          │ 预览                          │
│ 本地应用      │ id        [alacritty    ]    │ {                             │
│ ⌘ /Applications│ name     [Alacritty    ]    │   "schemaVersion": 1,         │
│   /Alacritty.app│ version [0.15.1       ]    │   "provenance": {             │
│               │ bundleId  [org.alacritty]    │     "converter": {            │
│ 拖放或 [更换] │ bundleName[Alacritty.app]    │       "name": "mup-gen",      │
│               │ os.min    [11.0       ▾]     │       "protocol": 1 },        │
│ 检查状态      │ arch      [x86_64     ▾]     │     "sourceRepo": "local-app" │
│ ✓ Info.plist  │                              │   }                           │
│ ✓ lipo        │ 下载地址（必填）              │ }                             │
│ ! sha256 未填 │ [https://…/Alacritty.dmg]    │                               │
│               │ [计算并填入]                  │                               │
├───────────────┴──────────────────────────────┴───────────────────────────────┤
│ 校验失败　1 项：sha256 不能为空（L2）                     [保存] [复制] [提交] │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 6.4 线框 D：校验失败（S5）

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ mup-gen　Manifest 生成器                                    [设置] [帮助]   │
├───────────────┬──────────────────────────────┬───────────────────────────────┤
│ 来源          │ ⚠ 2 项校验失败                │ 预览                          │
│ GitHub        │  • id 必须匹配                 │ {                             │
│ foo/bar       │    ^[a-z0-9][a-z0-9._-]*$     │   "schemaVersion": 1,         │
│               │    （当前 Foo Bar）      [定位]│   "id": "Foo Bar",   ← 高亮   │
│               │  • 下载地址必须为 https        │   "version": "1.0",           │
│               │    （当前 http://…）     [定位]│   "artifacts": [{             │
│               │                              │     "url": "http://…"  ← 高亮  │
│               │ 字段                          │   }]                          │
│               │ id [Foo Bar        ] ← 红框   │                               │
│               │ url[http://…       ] ← 红框   │                               │
├───────────────┴──────────────────────────────┴───────────────────────────────┤
│ 校验失败　修正后可保存                             [保存(禁用)] [复制] [提交]  │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 6.5 线框 E：提交 sheet（S8 前）

```
┌──────────────────────────── 提交到 mup-packages ──────────────────────────────┐
│ 目标仓库  Melieahs/mup-packages                                              │
│ 目标分支  manual/<id>（不存在则创建）                                          │
│ 写入路径  manual/manifests/alacritty.json                                     │
│ 基础分支  main                                                                │
│                                                                              │
│ PR 标题   manual: add alacritty                                               │
│ PR 说明   由 mup-gen.app 生成；manifest 详情见文件。                            │
│                                                                              │
│ [✓] 先执行 dry-run（校验权限与冲突，不写入）                                    │
│                                                                              │
│ dry-run 结果：✓ 有写权限　✓ 分支不存在　✓ 路径无冲突                            │
│                                                                              │
│                                    [取消]  [仅保存到本地]  [创建 PR]           │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 6.6 线框 F：设置（token 与默认目录）

```
┌──────────────────────────── 设置 ─────────────────────────────────────────────┐
│ 默认保存目录  [~/Documents/mup-manifests          ] [选择…]                   │
│ 记住上次目录  [✓]                                                             │
│                                                                              │
│ GitHub token  [••••••••••••••••  ] [粘贴] [清除]                              │
│               仅存放于钥匙串（Keychain），不写入任何文件。                      │
│               需要权限：repo（读写 public 仓库的 fork 与 PR）。                 │
│                                                                              │
│ 检查资产大小上限  [500] MB   （超过时先询问再下载）                             │
│ 界面语言          [简体中文 ▾]（v0.1 仅一项）                                  │
│                                                                              │
│                                                          [关闭]               │
└──────────────────────────────────────────────────────────────────────────────┘
```

## 7. 数据模型

### 7.1 Origin

| 枚举值 | 来源 | `upstream.source` | `upstream.ref` | `provenance.sourceRepo` |
| --- | --- | --- | --- | --- |
| `github` | 仓库 / release / 资产 URL | `github` | `owner/repo` | `github:owner/repo` |
| `localApp` | 拖入或选择 `.app` | `local-app` | `.app` 文件名（不含目录） | `local-app` |

【必须】`assetURL` 不作为独立 origin：资产直链识别后仍归 `github`，只是预选了资产。

### 7.2 GenFields（可编辑字段集合）

```swift
struct GenFields: Equatable {
    var id: String
    var name: String
    var version: String
    var description: String
    var homepage: String
    var license: String
    var bundleId: String
    var bundleName: String
    var minOS: String
    var arch: Arch
    var url: String
    var sha256: String
    var size: Int?
    var strategy: UpdateStrategy
    var fieldOrigins: [FieldKey: Origin]   // plist / github / calculated / user
}
```

【必须】`GenFields` 是值类型；任何编辑产生新实例并递增 `generation`，界面通过 `@Observable`（macOS 14+）或 `ObservableObject` 发布。

### 7.3 AssetCandidate

```swift
struct AssetCandidate: Identifiable, Equatable {
    let id: Int                // GitHub asset id
    let name: String
    let size: Int
    let downloadURL: URL
    let digest: String?        // "sha256:<hex>" 或 nil
    let contentType: String?
    var format: ArtifactFormat // dmg / zip / tar / pkg / unknown
    var archHint: Arch?        // 由文件名推断
    var inspected: InspectedBundle?
    var eligibility: Eligibility
}

enum Eligibility: Equatable {
    case eligible
    case excluded(reason: ExclusionReason)
}
```

| `ExclusionReason` | 界面文案 |
| --- | --- |
| `.unsupportedFormat` | 不支持的格式（仅 dmg/zip/tar） |
| `.pkgNotSupported` | pkg 资产不支持 |
| `.archMismatch` | 架构不匹配（当前筛选 x86_64） |
| `.notReleaseAsset` | 不是发布附件 |

### 7.4 ManifestDraft

```swift
struct ManifestDraft {
    var origin: Origin
    var fields: GenFields
    var repo: RepoRef?          // github 模式
    var tag: String?            // 解析出的 tag；nil 表示 latest
    var commit: String?         // 40 hex 才写
    var descriptionSource: String?  // "repo" | "body" | nil（M5、`manifest-generator.md` §7.1.1 优先级）
    var unchecked: Set<FieldKey> // 未经检查的字段
    var issues: [ValidationIssue]
}
```

【必须】`unchecked` 非空时保存前必须弹确认（§4.5），并且 JSON 中 `notes` 追加一行 `"字段未经资产检查"`【应当】。

### 7.5 ValidationIssue

```swift
struct ValidationIssue: Identifiable, Equatable {
    let rule: String        // "L3"
    let code: String        // "local.id.pattern"
    let field: FieldKey?    // 用于高亮；nil 表示整体问题
    let message: String
    let severity: Severity  // error / warning
}
```

| 严重度 | 影响 |
| --- | --- |
| `error` | 禁用保存与提交；预览对应行高亮 |
| `warning` | 允许继续，但状态条显示黄色提示；保存前确认一次 |

### 7.6 会话状态

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `phase` | `Phase`（§5.1） | 状态机当前状态 |
| `generation` | `Int` | 过期结果丢弃 |
| `draft` | `ManifestDraft?` | nil 表示尚未生成 |
| `savedPath` | `URL?` | 最近一次成功写盘的路径 |
| `lastError` | `AppError?` | 结构化错误（§13） |
| `task` | `Task<Void, Never>?` | 当前异步任务句柄 |
| `submitState` | `SubmitState` | idle / dryRun / running / done(pr) |

【必须】会话状态不写磁盘（除设置项）；应用崩溃后重开为空状态，不自动恢复半成品草稿（v0.1 明确不做，见 §17 Q5）。

## 8. 解析与展示

### 8.1 GitHub 请求

| 用途 | 端点 | 备注 |
| --- | --- | --- |
| 仓库元数据 | `GET /repos/{owner}/{repo}` | 取 `description`、`html_url`、`license.spdx_id`、`default_branch` |
| 最新 release | `GET /repos/{owner}/{repo}/releases/latest` | 无 release 时 404 → E10 |
| 指定 tag | `GET /repos/{owner}/{repo}/releases/tags/{tag}` | tag 不存在 → E10 |
| 资产列表 | 上面响应内 `assets[]` | 字段：`id`、`name`、`size`、`browser_download_url`、`digest`、`content_type` |
| 提交 PR | 见 §11.3 | 需要 token |

公共请求头【必须】：`Accept: application/vnd.github+json`、`X-GitHub-Api-Version: 2022-11-28`、`User-Agent: mup-gen-app/<version>`。有 token 时附 `Authorization: Bearer <token>`（仅提交时必需，读取时可选用以提高限额）。

### 8.2 错误映射

| HTTP / 情况 | 错误码 | 界面文案要点 | 可操作 |
| --- | --- | --- | --- |
| 404 仓库 | E9 | 仓库不存在或为私有 | 检查拼写 / 配置 token |
| 404 release/tag | E10 | 该 tag 没有 release | 打开 release 页 / 改用 latest |
| 403 + `rate limit` | E11 | 未认证限额 60 次/小时已用尽 | 显示重置时间；提供 token 设置入口 |
| 403 其他 | E11 | 无权限 | 检查 token scope |
| 5xx | E12 | GitHub 服务异常 | 重试 |
| 断网 / DNS / TLS | E13 | 无法连接 github.com | 检查网络；提供离线降级（§13.4） |
| 响应非 JSON | E14 | 响应无法解析 | 重试；附响应前 200 字符 |

### 8.3 资产筛选与评分（实现 `AssetResolver.swift`）

> 本节按 t67/t68 落地后的实现重写（v0.2）。GUI 侧**有意不采用** CLI（`manifest-generator.md` §4.3）的 kindScore 全序公式：CLI 是无交互的确定性生成器（同一 release 两次运行必须选同一资产），GUI 是交互式候选列表——需要保留并展示不合格候选（eligibility 五通道）并在用户切换目标架构时重排。两个实现以「同一 release 的选中资产一致」（§15.3 跨实现夹具）对齐，而不是以评分公式逐项一致对齐。早期稿「与 §4.3 完全一致」的说法作废。

实现规则（`AssetResolver.swift`，纯函数，输入 `[ReleaseAsset] + Arch`）：

1. **后缀排除**：`name` 以 `.sha256`、`.sha256sum`、`.sig`、`.asc`、`.json`、`.txt`、`.md` 结尾 → `unsupportedFormat`。
2. **平台排除**（F2 修复，词边界、大小写不敏感）：`name` 含 `windows`、`win32`、`win64`、`win`、`linux`、`ubuntu`、`debian`、`fedora`、`appimage`、`raspberry`、`rpi`、`android`、`ios`、`osx32`、`freebsd`、`openbsd`、`netbsd` 之一 → `unsupportedPlatform`。
3. **格式识别**：`.tar.gz`/`.tgz`/`.tar` → tar；`.dmg`；`.zip`；`.pkg` → `pkgUnsupported`；`.app` → app；其余 → `unsupportedFormat`。
4. **架构词**（词边界）：universal（`universal2` 亦算）；arm64 = `arm64e`/`arm64`/`aarch64`/`apple silicon`；x86_64 = `x86_64`/`x86-64`/`x64`/`amd64`/`intel`；同时出现 arm 与 x86 → universal。
5. **eligibility**：`target == universal` 时只接受 universal 候选；`x86_64`/`arm64` 时接受精确匹配、universal 与无架构标记；mismatch 候选保留展示（`architectureMismatch(expected:found:)`）但不自动选中。
6. **评分**：universal +50；与目标架构一致 +30；无架构标记 +10；`name` 含 `mac`/`macos`/`osx`/`darwin` +5；`.dmg` +5。
7. **排序**（全序、确定性）：eligible 优先 → score 降序 → `size` 降序 → `id` 降序；`best` 取首个 eligible。
8. 目标架构默认取 `uname -m` 映射（Intel 主机 → `x86_64`），可在界面切换。
9. 目标架构切换会重算全部 eligibility，但不强行改变已选资产（除非其变为不合格，则自动改选第一名并提示）。

【必须】评分与排序是纯函数；单元测试覆盖 §15.1 的 T-A 系列（t68：17 token 词边界回归 9 项，windows/linux/osx32 拒绝且 macos/mac 不误伤）。

### 8.4 sha256 来源优先级

| 优先级 | 来源 | 条件 | 界面标记 |
| --- | --- | --- | --- |
| 1 | `asset.digest` | 形如 `sha256:<64 hex>` | `github` |
| 2 | 本地计算（下载后） | 无 digest 且用户点了检查 | `calculated` |
| 3 | 用户手填 | 前两者不可用 | `user` |

【必须】digest 存在但与下载计算值不一致时，报 E15（严重），禁用保存，展示两个值。

### 8.5 下载与解包

| 步骤 | 细节 |
| --- | --- |
| 临时目录 | `FileManager.temporaryDirectory/mup-gen/<uuid>/`，成功后删除，失败保留供重试 |
| 下载 | `URLSession` 默认配置 + `httpMaximumConnectionsPerHost = 1`；超时 600s（与客户端 `DOWNLOAD_TIMEOUT_MS` 对齐）；跟随同 host 重定向 ≤ 5 |
| 大小限制 | 超过设置上限（默认 500 MB）先弹确认；`Content-Length` 未知时按已下载字节判断 |
| dmg | `hdiutil attach -nobrowse -readonly -mountpoint <tmp>/mnt <file>`，随后在挂载点找唯一 `.app`，`ditto` 复制到临时目录后 `detach` |
| zip | `ditto -x -k <file> <dest>` |
| tar | `tar -xzf <file> -C <dest>` |
| 找 .app | 递归查找深度 ≤ 3，取第一个 `.app`；多个时报 E6 并列出候选 |
| 清理 | `defer` 中 `hdiutil detach -force` + 删除临时目录 |

【必须】挂载点必须位于临时目录内，禁止挂载到 `/Volumes` 默认位置，避免残留。

### 8.6 架构判定

1. `lipo -archs <App>/Contents/MacOS/<CFBundleExecutable>`；输出同时含 `x86_64` 与 `arm64` → `universal`。
2. 只含一个 → 对应值；含其他（如 `arm64e`）→ 归一化到最近的 `arm64`/`x86_64`，并在备注中记录原始值【应当】。
3. 失败（无执行文件、非 Mach-O）→ E8；降级使用文件名推断值，字段标记 `unchecked`。

### 8.7 展示字段

| 字段 | 来源 | 展示格式 | 缺失时 |
| --- | --- | --- | --- |
| id | 规范化结果 | 等宽 | 「待生成」 |
| version | plist 或 tag | 原样 | 「待填写」 |
| bundleId | plist | 等宽 | 「未检查」 |
| arch | lipo 或文件名 | 徽标（x86_64 / arm64 / universal） | 「未验证」 |
| minOS | plist | `13.0` 形式 | 「未声明」 |
| url | 资产 | 截断显示，悬停显示全量，可复制 | 「未选择」 |
| sha256 | digest/计算 | 前 12 位 + 省略号，可展开 | 「未计算」 |
| size | asset.size | `12.4 MB (13002342)` | 「未知」 |
| 来源 | origin | 「GitHub · owner/repo · tag」 | —— |

## 9. 生成与校验

### 9.1 组装规则（引用 M1-M30）

manifest 的每个键严格按 `docs/manifest-generator.md` §7.1 的 M1-M30 生成，本文不重复定义。GUI 的差异只有三点：

1. M2 的 `id` 可被用户编辑，编辑后【必须】重新执行 §6.1 的规范化提示（若用户输入已合法则不自动改写）。
2. M5 的 `description` 在 GUI 中可编辑；默认值按 `manifest-generator.md` §7.1.1 取（`repo.description` 优先，否则 release body 首段去 Markdown），仍受 200 码点截断限制（超出时显示计数并截断）。
3. M30 的 `notes` 在字段未经检查时追加固定行（§7.4）。

【禁止】GUI 写入 M1-M30 之外的键；【禁止】省略 `schemaVersion`、`id`、`name`、`version`、`artifacts`。

### 9.2 本地校验规则（L1-L13）

| 规则 | 检查 | 错误码 | 字段 | 严重度 | 对应 V |
| --- | --- | --- | --- | --- | --- |
| L1 | url 非空且 scheme 为 `https` | `local.url.scheme` | url | error | V5 |
| L2 | sha256 匹配 `^[a-f0-9]{64}$` | `local.sha256.format` | sha256 | error | V7 |
| L3 | id 非空且匹配 `^[a-z0-9][a-z0-9._-]*$` | `local.id.pattern` | id | error | V3 |
| L4 | name 非空且 ≤ 100 字符 | `local.name.empty` | name | error | V2 |
| L5 | version 匹配 `^[A-Za-z0-9][A-Za-z0-9._+-]*$` | `local.version.pattern` | version | error | V4 |
| L6 | bundleId 非空、含至少一个点、字符集 `[A-Za-z0-9.-]` | `local.bundleid.format` | bundleId | error | V2 |
| L7 | bundleName 非空且以 `.app` 结尾 | `local.bundlename.suffix` | bundleName | error | V2 |
| L8 | homepage 为空或为 `http`/`https` 绝对 URL | `local.homepage.url` | homepage | warning | V2 |
| L9 | os.min 匹配 `^\d{1,2}(\.\d{1,2}){1,2}$` | `local.osmin.format` | minOS | error | V12（部分） |
| L10 | arch ∈ {x86_64, arm64, universal} | `local.arch.enum` | arch | error | V11（部分） |
| L11 | install 固定 `{scope:user, dir:~/Applications}` 且展开后在 `$HOME` 下 | `local.install.scope` / `local.install.dir` | — | error | V8 |
| L12 | update.strategy ∈ {self, managed, manual} | `local.strategy.enum` | strategy | error | V2 |
| L13 | url 后缀可识别时，其容器类型与 format 一致（`.dmg`→dmg、`.zip`→zip、`.tar.gz`/`.tgz`/`.tar`→tar）；不一致只警告 | `local.format.mismatch` | format | warning | V2 |

【必须】L 规则是纯函数 `validate(GenFields, Origin) -> [ValidationIssue]`，不访问网络与文件系统；单元测试逐条覆盖。

### 9.3 与客户端 V1-V12 的分工

| V 规则 | GUI 是否覆盖 | 说明 |
| --- | --- | --- |
| V1 JSON 可解析 | 是（序列化保证） | 保存前用 `JSONSerialization` 自检一次 |
| V2 schema | 部分 | GUI 只校验必需与枚举；完整 schema 由客户端执行 |
| V3 id 与文件名一致 | 部分 | GUI 校验 id 形态；保存时文件名强制 `<id>.json`，等价满足 |
| V4 version 非空 | 是（L5） | |
| V5 url scheme | 是（L1） | 客户端还额外拒绝 `file://` 之外的 scheme |
| V6 file:// 在源根内 | 否 | GUI 只产出 https，天然满足 |
| V7 sha256 | 是（L2） | |
| V8 install scope/dir | 是（L11） | |
| V9 uninstall/purge 路径安全 | 否 | GUI 不产出这两个字段（v0.1 不写 uninstall） |
| V10 pkg | 是（排除 pkg 资产） | 客户端在 `phase=install` 才报错 |
| V11 arch 匹配宿主 | 否 | 需要宿主信息与安装上下文；客户端执行 |
| V12 os.min 匹配宿主 | 否 | 同上 |

【必须】界面在帮助（§6.1 帮助按钮）中明确写出：「本应用校验 L1-L13；完整 V1-V12 由 `mup repo add` 与安装时复验，尤其 V6/V9/V11/V12」。

### 9.4 保存门禁

| 条件 | 行为 |
| --- | --- |
| 任一 `error` | 保存、复制、提交全部禁用；状态条红字「校验失败 N 项」；预览高亮 |
| 只有 `warning` | 允许；首次保存时弹确认（列出警告） |
| `unchecked` 非空 | 允许；保存前弹确认（§4.5） |
| 写盘失败 | 保持草稿，报 E16，提供「重试」与「另存为」 |

### 9.5 序列化与预览

| 要求 | 规定 |
| --- | --- |
| 键顺序 | `schemaVersion, id, name, version, description, homepage, license, vendor, upstream, os, artifacts, update, uninstall, notes, provenance`（省略空值后仍保持此相对顺序） |
| 缩进 | 2 空格，`JSONEncoder` 使用 `.prettyPrinted` + `.sortedKeys` 无法保证顺序，故【必须】手写有序字典或 `JSONSerialization` 后按序重建 |
| 末尾 | 单个换行符 |
| 编码 | UTF-8，非 ASCII 不转义 |
| 预览刷新 | 字段变更后 150 ms 防抖 |
| 大文档 | 超过 2000 行时预览按 500 行分块渲染，滚动时增量加载 |

【必须】预览与落盘调用同一 `ManifestSerializer.serialize(draft) -> Data`；禁止两套代码路径。

【必须】单元测试断言序列化结果与 `docs/manifest-generator.md` §12 示例（去掉时间戳）逐字节一致。

## 10. 输出

### 10.1 保存流程

| 步骤 | 行为 |
| --- | --- |
| 1 | 计算目标路径：`<保存目录>/manifests/<id>.json`（保存目录默认为 `~/Documents/mup-manifests`） |
| 2 | 目标目录不存在则创建（`withIntermediateDirectories: true`） |
| 3 | 目标文件已存在：弹出确认（覆盖 / 另存为 / 取消）；「另存为」走 `NSSavePanel` |
| 4 | 写入：先写 `<id>.json.tmp-<uuid>`，`fsync` 后 `rename` 原子替换 |
| 5 | 成功：状态条显示绿色「已保存到 …」，主按钮变为「在 Finder 中显示」 |
| 6 | 失败：保留草稿与预览，报 E16，提供「重试」「另存为」 |

【必须】保存不修改草稿中的任何字段；`provenance.convertedAt` 在每次保存时重新取当前时间（UTC，ISO8601 含毫秒），预览同步刷新。

【必须】文件名强制等于 `<id>.json`；若用户通过「另存为」改了文件名，保存前提示「文件名与 id 不一致，客户端会因 V3 拒绝加载」，并默认改回。

### 10.2 复制

| 操作 | 内容 | 快捷键 |
| --- | --- | --- |
| 复制 JSON | 与落盘完全一致的字符串 | ⌘⇧C |
| 复制路径 | 最近保存的绝对路径 | ⌘⌥C |
| 复制 `repo add` 命令 | `mup repo add <保存目录>` | 右键菜单 |

### 10.3 设置与记忆

| 项 | 存储 | 默认 |
| --- | --- | --- |
| 保存目录 | `UserDefaults` | `~/Documents/mup-manifests` |
| 记住上次目录 | `UserDefaults` | 开 |
| 资源大小上限 | `UserDefaults` | 500 MB |
| GitHub token | Keychain（`kSecClassGenericPassword`，service `dev.melieahs.mup-gen`） | 空 |
| 目标架构 | `UserDefaults` | 主机架构 |

【禁止】把 token 写入 `UserDefaults`、日志、崩溃报告或任何导出文件。

## 11. 提交到 mup-packages

### 11.1 前提

1. 目标仓库固定为 `Melieahs/mup-packages`，基础分支 `main`；仓库内 `manual/README.md` 与 `manual/manifests/` 已存在（2026-12-07 已建）。
2. 用户拥有 fork 或对该仓库有写权限；无写权限时提示先 fork 并说明如何改目标（v0.1 不支持切换目标仓库，见 §17 Q6）。
3. 已配置 token（scope 至少 `public_repo`；私有仓库需要 `repo`）。
4. 本地已保存且通过 L1-L13 校验。

### 11.2 分支与路径约定

| 项 | 值 |
| --- | --- |
| 分支名 | 新建 `manual/<id>`；覆盖 `manual/<id>-<yyyyMMddHHmm>` |
| 文件路径 | `manual/manifests/<id>.json` |
| 提交信息 | 新建 `manual: add <id> <version>`；覆盖 `manual: update <id> <version>` |
| PR 标题 | 新建 `manual: add <id> <version>`；覆盖 `manual: update <id> <version>` |
| PR 正文 | 见 §11.6 |
| 冲突策略 | 目标路径已存在时先比较：等价（忽略 `provenance.convertedAt` 与 `upstream.syncedAt`）→ 提示无需提交（E36），不建分支；不等价 → 默认停止（E31），用户勾选「覆盖已有 manifest」后继续（见下） |

【必须】等价判定与 CLI 一致（`manifest-generator.md` §10.3.1）：两侧 `JSON.parse` 后删除 `provenance.convertedAt` 与 `upstream.syncedAt`，再按 JSON 值语义比较（对象键序无关、数组顺序敏感、`null` 与缺失键不同）。该比较只用于提交前判定，不改变预览与写入字节。

【必须】覆盖流程（用户显式确认后）：

1. 提交 sheet 中增加「覆盖已有 manifest（update）」勾选项，默认不勾选；未勾选且内容不同 → E31 停止；
2. 勾选后分支名改用 `manual/<id>-<yyyyMMddHHmm>`；
3. 步骤 2 已取得远端文件的 `sha`，步骤 4 的 PUT body 必须带该 `sha`；
4. 提交信息与 PR 标题为 `manual: update <id> <version>`；PR 正文追加一行「覆盖已有 manifest：<旧 version> → <新 version>」。

【必须】与 `manual/README.md` 的提交流程保持一致；应用只是把其中 `mup-gen --submit` + `git push` 的步骤换成 API 调用。

### 11.3 API 流程

| 步骤 | 请求 | 失败处理 |
| --- | --- | --- |
| 1 | `GET /repos/Melieahs/mup-packages/git/ref/heads/main` | E30 |
| 2 | `GET /repos/Melieahs/mup-packages/contents/manual/manifests/<id>.json?ref=main` | 404 → 继续新建；200 → 读取内容与 `sha`：等价 → E36 并停止（无需提交）；不等价且未勾选覆盖 → E31；已勾选覆盖 → 记录 `sha` 继续 |
| 3 | `POST /repos/Melieahs/mup-packages/git/refs`，body `{ref: "refs/heads/<§11.2 的分支名>", sha: <main sha>}` | 422（分支已存在）→ 新建改用 `manual/<id>-<yyyyMMddHHmm>` 并重试 |
| 4 | `PUT /repos/Melieahs/mup-packages/contents/manual/manifests/<id>.json`，body `{message, content: base64(JSON), branch, sha?}`；覆盖时 `sha` 必填 | 409 → E32；403 → E33；422（`sha` 不匹配）→ 重新 dry-run 后重试 |
| 5 | `POST /repos/Melieahs/mup-packages/pulls`，body `{title, head: <§11.2 的分支名>, base: main, body}` | 422（无差异或已存在 PR）→ E34，附已有 PR 链接（若返回） |
| 6 | 展示 PR 编号与 `html_url`，提供「在浏览器打开」 | —— |

【必须】步骤 4 的内容必须是当前预览的字节，不得在提交时重新序列化出不同结果。

【必须】所有请求串行执行，任一步失败即停止，并在界面上标出失败步骤；已完成的分支不自动删除（保留现场供人工检查），并在文案中说明。

### 11.4 dry-run

执行步骤 1、2 与权限探测（`GET /repos/Melieahs/mup-packages` 读取 `permissions.push`；无该字段时用 `GET /user` + 仓库 `owner` 判断），**不创建分支、不写文件、不建 PR**。结果在 sheet 中逐项显示：

| 检查项 | 通过文案 | 失败文案 |
| --- | --- | --- |
| token 有效 | 已认证为 `<login>` | token 无效或过期（E33） |
| 写权限 | 对目标仓库有写权限 | 无写权限，请先 fork（E33） |
| 基础分支 | `main` 存在（sha 前 7 位） | 基础分支不存在（E30） |
| 路径冲突 | 路径可用 | 已存在且等价：无需提交（E36）；已存在且不同：需勾选覆盖（E31） |
| 分支名 | `manual/<id>`（覆盖时为 `manual/<id>-<yyyyMMddHHmm>`）可用 | 分支已存在，将改用带时间戳的名字 |

【必须】dry-run 结果有效期为 5 分钟；超时后创建 PR 前重新校验一次（仅步骤 1、2）。

### 11.5 失败与恢复

| 场景 | 行为 |
| --- | --- |
| 网络中断 | 停止；草稿与本地文件不变；可重试 |
| token 过期 | 提示重新设置；不清空已填内容 |
| 分支已建、写入失败 | 保留分支；重试时复用同一分支（先 GET 该分支是否已有文件） |
| PR 创建失败但分支已有提交 | 显示分支名与 compare 链接，允许手动开 PR |
| 用户取消 | 中止当前请求；已创建的远端分支保留，提示如何删除 |
| 远端 manifest 已存在且等价 | 提示无需提交（E36），不创建分支、不写入 |
| 覆盖时 `sha` 过期（422） | 重新执行步骤 2 取最新 `sha`，再提交 |

### 11.6 PR 正文模板

```markdown
由 mup-gen.app <version> 生成。

- id: `<id>`
- version: `<version>`
- 来源: `<sourceRepo>` / `<upstream.ref>`
- 资产: `<asset.name>`（<size> 字节）
- sha256: `<sha256>`
- 本地校验: L1-L13 通过

说明：字段由 GUI 解析并人工确认；完整 V1-V12 由 mup 客户端在 `repo add` 时复验。
```

覆盖场景（用户勾选「覆盖已有 manifest」）在模板末尾追加一行：

```markdown
- 覆盖已有 manifest：`<旧 version>` → `<新 version>`
```

【禁止】PR 正文包含本机绝对路径、用户名、token 或任何个人信息。

## 12. 打包与分发

### 12.1 SPM 工程

```swift
// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "mup-gen-app",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "mup-gen", targets: ["MupGenApp"]),
        .library(name: "MupGenCore", targets: ["MupGenCore"]),
    ],
    targets: [
        .executableTarget(name: "MupGenApp", dependencies: ["MupGenCore"], path: "Sources/MupGenApp"),
        .target(name: "MupGenCore", path: "Sources/MupGenCore", resources: [.copy("VERSION")]),
        .testTarget(name: "MupGenCoreTests", dependencies: ["MupGenCore"], path: "Tests/MupGenCoreTests"),
    ]
)
```

【必须】`Package.swift` 中的工程名固定为 `mup-gen-app`，工程目录固定为 `mup/gui/`；可执行 product 名为 `mup-gen`，SwiftUI target 仍叫 `MupGenApp`，核心库为 `MupGenCore`。版本唯一来源是 `Sources/MupGenCore/VERSION`。不引入任何第三方依赖（与 D6 零依赖原则一致）。

### 12.2 `scripts/build-gui.sh`

| 参数 | 取值 | 默认 | 说明 |
| --- | --- | --- | --- |
| `--arch` | `x86_64`、`arm64`、`universal` | `x86_64`（主机架构；无 `--universal` 简写别名的说法——`--universal` 等价 `--arch universal`） | 输出架构 |
| `--configuration` | `debug`、`release` | `release` | 传给 `swift build -c` |
| `--out` | 目录 | `dist/` | 产物根目录 |
| `--sign` | `adhoc`、`none` | `adhoc` | 签名方式（P1 增加 `developer-id`） |
| `--version` | 字符串 | 从 `gui/Sources/MupGenCore/VERSION` 读取（缺失/为空 exit 1） | 仅覆盖产物 Info.plist；应用内版本仍来自 VERSION |

步骤【必须】按顺序执行，任一步失败即 `set -e` 退出非零：

1. 检查 `swift --version` ≥ 5.9，`lipo`、`plutil`、`codesign` 可用。
2. 单架构：`swift build -c release --arch <arch>`；universal：分别 `--arch x86_64` 与 `--arch arm64` 构建。
3. 取产物 `.build/<arch>-apple-macosx/release/mup-gen`。
4. 组装 `mup-gen.app/Contents/{MacOS,Resources}`；universal 时 `lipo -create` 合并。
5. 生成 `Contents/Info.plist`（§12.4），`plutil -lint` 校验。
6. 复制图标（存在 `assets/AppIcon.icns` 时）。
7. `codesign --force --deep --sign - mup-gen.app`（`--sign none` 时跳过）。
8. 自检：`lipo -archs`、`codesign -dv`、`plutil -extract CFBundleIdentifier raw`；输出摘要。

```
$ ./scripts/build-gui.sh --arch universal
[1/8] toolchain ok: swift 6.3.2
[2/8] build x86_64 / arm64
[3/8] lipo create
[4/8] bundle layout
[5/8] Info.plist ok
[6/8] icon skipped
[7/8] codesign adhoc
[8/8] dist/mup-gen.app  x86_64 arm64  dev.melieahs.mup-gen 0.1.0
```

### 12.3 `.app` 结构

```
mup-gen.app/
└── Contents/
    ├── Info.plist
    ├── MacOS/
    │   └── mup-gen            # universal 时含 x86_64 + arm64
    ├── Resources/
    │   ├── AppIcon.icns      # 可选
    │   └── zh-Hans.lproj/    # 可选本地化
    └── _CodeSignature/       # 签名后生成
```

【必须】`Contents/MacOS/` 下只能有可执行文件；不得放入 .swift、.json、.md 等源文件。

### 12.4 Info.plist 键

| 键 | 值 | 必需 |
| --- | --- | --- |
| `CFBundleIdentifier` | `dev.melieahs.mup-gen` | 是 |
| `CFBundleName` | `mup-gen` | 是 |
| `CFBundleDisplayName` | `mup-gen` | 是 |
| `CFBundleExecutable` | `mup-gen` | 是 |
| `CFBundlePackageType` | `APPL` | 是 |
| `CFBundleShortVersionString` | `0.1.0`（构建注入） | 是 |
| `CFBundleVersion` | 递增构建号 | 是 |
| `LSMinimumSystemVersion` | `14.0` | 是 |
| `NSHighResolutionCapable` | `true` | 是 |
| `LSApplicationCategoryType` | `public.app-category.developer-tools` | 是 |
| `NSHumanReadableCopyright` | `Copyright © 2026 Melieahs` | 否 |
| `NSPrincipalClass` | `NSApplication` | 是 |
| `CFBundleIconFile` | `AppIcon` | 否 |

【禁止】`NSAppleEventsUsageDescription`、`NSDownloadsFolderUsageDescription` 等无关用途声明；需要访问文件时通过用户选择的 URL 与安全作用域书签（§17 Q7）。

### 12.5 universal 构建

1. 两个架构分别构建，产物路径见 §12.2 步骤 3。
2. `lipo -create <x86_64> <arm64> -output mup-gen.app/Contents/MacOS/mup-gen`。
3. `lipo -archs` 必须输出同时含 `x86_64` 与 `arm64`（顺序不限）。
4. 若使用 SPM resource bundle，需对 `MupGenApp_MupGenApp.bundle` 内的可执行资源分别验证（v0.1 不使用资源 bundle）。

### 12.6 签名与公证（P1）

| 项 | v0.1 | P1 |
| --- | --- | --- |
| 签名 | ad-hoc（`codesign --sign -`） | Developer ID Application + hardened runtime |
| 公证 | 不做 | `notarytool submit` + `stapler` |
| Gatekeeper | 首次打开需右键「打开」 | 直接打开 |
| 分发 | 本地构建 / 压缩包 | 带签名的 dmg + Sparkle 之外的手动下载 |

【必须】应用在「关于」中显示构建架构与是否 ad-hoc 签名，避免用户误以为已公证。

### 12.7 版本与发布

1. `gui/Sources/MupGenCore/VERSION` 为唯一版本源（build-gui.sh 强制读取，`--version` 仅覆盖产物 Info.plist）；应用内从该资源读取，`.app` 内优先读 Info.plist。
2. 应用内「关于」显示：版本、构建号、架构、Swift 版本、`GitHub API 版本`。
3. 发布产物命名：`mup-gen-<version>-universal.zip`，内含 `mup-gen.app`。
4. 【禁止】把 `.app` 提交进主仓库；产物只进 release 附件。

## 13. 错误与空状态

### 13.1 错误码表

| 码 | 场景 | 界面表现 | 可操作 |
| --- | --- | --- | --- |
| E1 | 拖入的不是 `.app` | 内联提示（3 秒淡出） | 说明支持的类型 |
| E2 | 一次拖入多个 `.app` | 提示框 | 说明 v0.1 一次一个（N11） |
| E3 | URL 无法识别 | 输入框红框 + 错误行 | 列出支持的四种形态（§4.3） |
| E4 | 拖入 `.dmg`/`.zip`/`.tar` | 内联提示 | 建议先解压或选择其中的 `.app` |
| E5 | Info.plist 缺失或损坏 | 错误横幅 | 显示路径；允许手填字段继续 |
| E6 | 解包后找到多个 `.app` | 选择弹窗 | 列出候选，用户选一个 |
| E7 | 解包失败 | 错误横幅 + 详情 | 展示 stderr 尾部 200 字符；重试 |
| E8 | `lipo` 失败 | 黄色警告 | 使用文件名推断值并标记未验证 |
| E9 | 仓库不存在或私有（404） | 错误横幅 | 检查拼写；提示配置 token |
| E10 | tag 无 release（404） | 错误横幅 | 打开 release 页；改用 latest |
| E11 | 限流或无权限（403） | 错误横幅 | 显示限额重置时间；打开 token 设置 |
| E12 | GitHub 5xx | 错误横幅 | 重试 |
| E13 | 网络不可达 | 错误横幅 | 检查网络；提供离线降级（§13.4） |
| E14 | 响应无法解析 | 错误横幅 + 详情 | 重试；附响应前 200 字符 |
| E15 | digest 与计算值不一致 | 红色严重警告 | 禁用保存；展示两个值 |
| E16 | 保存失败 | 提示框 | 重试；另存为 |
| E17 | 文件名与 id 不一致 | 保存前提示 | 默认改回 `<id>.json` |
| E18 | 保存目录无写权限 | 提示框 | 选择其他目录；打开「隐私与安全性」说明 |
| E19 | 下载中断 | 进度条转错误 | 保留临时文件；重试续传（v0.1 重下） |
| E20 | 资产超过大小上限 | 确认框 | 继续 / 取消（可调上限） |
| E21 | 切换输入会丢弃草稿 | 确认框 | 放弃 / 取消 |
| E22 | 存在未检查字段 | 确认框 | 仍保存 / 返回检查 |
| E23 | 目标文件已存在 | 确认框 | 覆盖 / 另存为 / 取消 |
| E30 | 提交：基础分支读取失败 | sheet 内错误 | 重试 |
| E31 | 提交：`<id>` 路径已存在且内容不同 | sheet 内错误 | 勾选「覆盖已有 manifest（update）」后重试，或改用其他 id |
| E36 | 提交：远端 manifest 已存在但内容等价（忽略时间戳） | sheet 内提示（非错误） | 无需提交；关闭 sheet，状态回 S7 |
| E32 | 提交：写入冲突（409） | sheet 内错误 | 重新 dry-run 后重试 |
| E33 | 提交：认证失败或无权限 | sheet 内错误 | 重新设置 token；提示 fork |
| E34 | 提交：PR 创建失败 | sheet 内错误 | 附分支名与 compare 链接 |
| E35 | 提交：dry-run 结果过期 | 静默重做 | 重新校验后继续 |

### 13.2 空状态

| 位置 | 触发 | 文案 | 主操作 |
| --- | --- | --- | --- |
| 输入区 | S0 | 「把 .app 拖到这里，或粘贴 GitHub 链接」 | 「选择 .app…」 |
| 资产区 | release 无可用资产 | 「该 release 没有可用的 dmg/zip/tar/iso 附件」 | 「打开 release 页面」 |
| 资产区 | 全部被排除 | 「N 个附件均不支持（pkg 或其他格式）」 | 「显示全部」 |
| 预览区 | S0/S1 | 「尚未生成 manifest」 | 无 |
| 预览区 | 用户折叠面板 | 「预览已折叠」 | 「展开预览」 |
| 搜索资产 | 过滤无结果 | 「没有匹配的附件」 | 「清除过滤」 |

### 13.3 文案规范

1. 【必须】每条错误包含三段：发生了什么、为什么、可以做什么；不得只显示系统错误原文。
2. 【必须】错误详情可折叠，默认收起；网络与命令错误附「复制详情」按钮。
3. 【禁止】文案中出现本机绝对路径以外的个人信息；路径中的用户名在截图模式下打码（§17 Q9）。
4. 中文标点用全角，英文术语与命令用等宽字体。

### 13.4 离线降级（唯一允许的降级路径）

当且仅当 E13（网络不可达）时，提供「手动填写」入口：

1. 用户可手填：id、name、version、url（必须 https）、sha256、bundleId、bundleName、minOS、arch。
2. 所有字段标记 `user`，`unchecked` 包含全部，保存前必须确认（E22）。
3. 【禁止】降级路径下自动推断 `update.strategy` 为 `managed`：无 digest 时只能用 `manual`。
4. 【禁止】降级路径下把 `sourceRepo` 写成 `github:…`（无仓库上下文时用 `local-app`）。

## 14. 可访问性与键盘

### 14.1 VoiceOver

| 控件 | `accessibilityLabel` | `accessibilityHint` | `accessibilityValue` |
| --- | --- | --- | --- |
| 投放区 | 「应用投放区」 | 「拖入或选择 .app 文件」 | 已选文件名或「空」 |
| 链接输入框 | 「GitHub 链接」 | 「支持 owner/repo、仓库、release 与资产直链」 | 当前文本 |
| 解析按钮 | 「解析链接」 | 「读取仓库与 release 信息」 | 不可用时说明原因 |
| 资产列表 | 「可用资产」 | 「上下键切换，回车检查」 | 「第 n 项，共 m 项，文件名，格式，架构，大小」 |
| 字段输入框 | 字段中文名 | 字段来源与校验规则 | 当前值；错误时为错误文案 |
| 校验横幅 | 「校验结果」 | 「点击定位第一个错误」 | 「通过」或「N 项错误，M 项警告」 |
| 预览区 | 「manifest 预览」 | 「只读，可复制」 | JSON 前 200 字符 |
| 保存按钮 | 「保存 manifest」 | 「保存到当前目录」 | 不可用时说明原因 |

【必须】所有图标按钮必须带 label；纯装饰图标 `accessibilityHidden(true)`。

【必须】状态变化（校验通过、保存成功、提交成功、错误）通过 `NSAccessibility.post(element:notification:)` 广播，VoiceOver 用户无需寻找。

### 14.2 键盘流程

| 操作 | 按键 |
| --- | --- |
| 选择 .app | ⌘O |
| 聚焦链接输入框 | ⌘L（与行号开关冲突时，行号开关改为 ⌥⌘L） |
| 解析链接 | 输入框中按 Return |
| 在字段间移动 | Tab / Shift-Tab |
| 在资产列表移动 | ↑ / ↓ |
| 检查选中资产 | Return（列表聚焦时） |
| 保存 | ⌘S |
| 复制 JSON | ⌘⇧C |
| 折叠预览 | ⌥⌘P |
| 提交 | ⌘⇧U |
| 取消当前任务 / 关闭 sheet | Esc |
| 打开设置 | ⌘, |
| 显示帮助 | ⌘? |

【必须】Tab 顺序与视觉顺序一致：输入区 → 资产列表 → 字段 → 预览工具条 → 底部按钮。

【必须】主按钮（保存）为默认按钮，`keyEquivalent: "\r"`；当保存禁用时，Return 不触发任何破坏性操作。

### 14.3 显示设置

| 项 | 要求 |
| --- | --- |
| 减少动效 | 遵循 `NSWorkspace.accessibilityDisplayShouldReduceMotion`，关闭淡入与进度动画 |
| 提高对比度 | 遵循 `accessibilityDisplayShouldIncreaseContrast`，边框与高亮加深 |
| 字体 | 正文使用系统动态字体；JSON 预览字号独立可调 11-18 pt |
| 深色模式 | 全界面语义色；预览高亮在深浅色下均达 4.5:1 |

## 15. 测试

### 15.1 `swift test` 单元测试

| 组 | 用例 | 断言 |
| --- | --- | --- |
| T-A 资产评分 | `arm64` 与 `x86_64` 混合列表 | 目标 x86_64 时选 Intel 资产；存在 universal 时选 universal |
| T-A | 全部 pkg | 结果为空且每个候选 `pkgNotSupported` |
| T-A | 同分 | 选 size 大者；再同分选 id 大者 |
| T-B URL 识别 | 8 种形态（§4.3） | 输出 `(owner, repo, tag?, assetName?)` 与预期一致 |
| T-B | 带 query/fragment/.git | 归一化正确 |
| T-C id 规范化 | 大小写、空格、下划线、非 ASCII、含 `+` | 与 `manifest-generator.md` §6.1 完全一致 |
| T-C | 非法输入（空、纯符号） | 返回错误而非空串 |
| T-D 序列化 | 固定 draft | 键顺序、2 空格、末尾换行、UTF-8 不转义 |
| T-D | 与 CLI 夹具对比 | 去掉 `syncedAt`/`convertedAt` 后逐字节相等 |
| T-E L 校验 | 每条 L1-L13 一个正例一个反例 | 错误码与字段正确；纯函数无副作用 |
| T-E | 多错误 | 全部返回，不止第一条 |
| T-F plist 解析 | 正常 Info.plist、缺键、损坏 | 分别返回字段 / nil / E5 |
| T-F | `LSMinimumSystemVersion` 各种写法（13、13.0、13.0.0） | 规范化为 `13.0` |
| T-G 提交 payload | 固定 draft | base64、分支名、标题、正文符合 §11.2 |
| T-G | 两份草稿仅 `provenance.convertedAt`/`upstream.syncedAt` 不同 | 判定等价，走 E36，不创建分支 |
| T-G | 覆盖 payload | 分支名带时间戳、PUT 带远端 `sha`、标题为 `manual: update <id> <version>` |

【必须】测试不访问网络；GitHub 响应以 JSON 夹具注入（`Tests/Fixtures/github/*.json`）。

### 15.2 真机手测清单

| 编号 | 步骤 | 期望 |
| --- | --- | --- |
| M1 | 启动 | 空状态，无错误 |
| M2 | 拖入 `/Applications/Firefox.app` | 字段自动填充，`unchecked` 含 sha256 与 url |
| M3 | 拖入一个 `.txt` | E1 提示 |
| M4 | 同时拖入两个 `.app` | E2 提示 |
| M5 | `⌘O` 选择 `.app` | 同 M2 |
| M6 | 粘贴 `alacritty/alacritty` | 资产列表出现，第一名选中 |
| M7 | 粘贴 release 页面 URL | tag 正确，资产为该 release |
| M8 | 粘贴资产直链 | 预选该资产 |
| M9 | 粘贴 `https://example.com/x.dmg` | E3，提示用本地模式 |
| M10 | 关闭网络后解析 | E13；离线降级入口可见 |
| M11 | 用无效 token 解析私有仓库 | E9/E11，提示配置 token |
| M12 | 检查一个 dmg 资产 | 进度 → 解包 → 字段回填 → 校验通过 |
| M13 | 检查一个 zip 资产 | 同上 |
| M14 | 手填非法 id（含大写） | L3 错误，保存禁用，预览高亮 |
| M15 | 手填 `http://` 地址 | L1 错误 |
| M16 | 手填 63 位 sha256 | L2 错误 |
| M17 | `⌘S` 保存 | 文件写入 `<dir>/manifests/<id>.json`，内容与预览一致（`diff`） |
| M18 | 再次 `⌘S` | E23 覆盖确认 |
| M19 | `⌘⇧C` 后在终端 `pbpaste` | 与文件一致 |
| M20 | 提交 sheet dry-run（无 token） | E33，草稿保留 |
| M21 | 提交 sheet dry-run（有效 token） | 5 项检查全通过 |
| M22 | 创建 PR | 返回 PR 链接；`gh pr view` 可见 |
| M23 | 提交失败后重开 sheet | 本地字段未丢失 |
| M28 | 提交时远端已有同 id 且仅时间戳不同 | 提示无需提交（E36），不建分支 |
| M29 | 提交时远端已有同 id 且内容不同 | E31；勾选覆盖后可提交，分支带时间戳、PUT 带 `sha` |
| M30 | 覆盖提交后 `gh pr view` | 标题 `manual: update <id> <version>`，正文含旧→新版本 |
| M24 | VoiceOver 全程完成 M2 + M17 | 每个控件可读，状态有播报 |
| M25 | 只用键盘完成 M2 + M17 | 无鼠标依赖 |
| M26 | 深色模式 + 提高对比度 | 高亮与边框清晰 |
| M27 | 减少动效开启 | 无淡入动画 |

### 15.3 跨实现夹具

| 夹具 | 内容 | 用途 |
| --- | --- | --- |
| `github/alacritty-latest.json` | 完整 release 响应 | T-A、T-B、T-G |
| `github/rate-limited.json` | 403 + 限额头 | 错误映射 |
| `github/no-assets.json` | 空 assets | 空状态 |
| `app/Info-normal.plist` | 常见键 | T-F |
| `app/Info-missing-os.plist` | 无 minOS | T-F |
| `manifest/alacritty.expected.json` | 与 CLI 生成结果一致 | T-D 逐字节 |

### 15.4 持续集成

1. `swift test` 在 `macos-15-intel` 上执行（本机可用 runner 限制见全局环境说明）。
2. `scripts/build-gui.sh --arch x86_64` 与 `--arch universal` 均需成功，产物通过 `lipo -archs` 与 `plutil -lint` 检查。
3. GUI 交互与 VoiceOver 项不做自动化，按 §15.2 人工执行并记录。
4. 【必须】CI 不执行提交（需要 token），提交路径只做单元测试（T-G）。

## 16. 依赖与风险

### 16.1 依赖清单

| 类别 | 项 | 版本 | 说明 |
| --- | --- | --- | --- |
| 语言 | Swift | 5.9 语法 / 6.3.2 工具链实测 | 仅用 5.9 特性，避免 Swift 6 严格并发负担 |
| 框架 | SwiftUI | macOS 14+ | 界面 |
| 框架 | AppKit | 系统 | `NSOpenPanel`、`NSWorkspace`、`NSPasteboard`、无障碍 |
| 框架 | Foundation | 系统 | 网络、文件、JSON、plist |
| 框架 | Security | 系统 | Keychain 存取 token |
| 框架 | UniformTypeIdentifiers | 系统 | `.applicationBundle` 类型过滤 |
| 系统命令 | `hdiutil`、`ditto`、`tar`、`lipo`、`plutil` | macOS 14+ 自带 | 见 §3.3 白名单 |
| 第三方 | 无 | —— | 与 D6 零依赖原则一致 |

### 16.2 风险

| 编号 | 风险 | 影响 | 缓解 |
| --- | --- | --- | --- |
| R1 | 未认证 GitHub 限额 60 次/小时 | 多人共用 IP 时解析失败 | E11 显示重置时间；支持配置 token；缓存最近一次 release 响应 60 秒 |
| R2 | Swift 6 严格并发默认开启 | 编译失败或数据竞争 | 用 `swift-tools-version:5.9`；UI 状态标注 `@MainActor`；Core 类型 `Sendable` |
| R3 | `hdiutil` 挂载残留 | 磁盘映像占用、后续失败 | 临时挂载点 + `defer detach -force`；超时 120s |
| R4 | 大资产下载耗时长 | 用户以为卡死 | 明确进度与可取消；上限默认 500 MB |
| R5 | manual/ 合并规则变化 | 提交内容被忽略 | 提交前 dry-run 检查路径；文档引用 `manual/README.md` |
| R6 | token 权限过大 | 安全风险 | 只要求 `public_repo`；存 Keychain；界面显示 scope 提示；不写入任何文件 |
| R7 | universal 构建时间翻倍 | CI 超时 | 允许 `--arch x86_64` 快速构建；CI 分两个 job |
| R8 | VoiceOver 覆盖不足 | 可访问性不达标 | §15.2 M24 强制手测；控件 label 表逐项核对 |
| R9 | 与 CLI 生成器行为漂移 | 同一输入两份 manifest | 跨实现夹具 T-D；M 表为唯一来源 |

## 17. 待确认

| 编号 | 问题 | 现状/建议 | 影响 |
| --- | --- | --- | --- |
| Q1 | 允许「未检查字段」直接保存是否可接受？ | 建议允许 + 二次确认（§4.5、E22）；理由：离线用户与本地 app 的 sha256 可能一时拿不到 | 影响 S11 体验 |
| Q2 | 是否支持非 GitHub 的直链（任意 https 资产）？ | 建议 v0.1 不做（不在 §2.1 范围内）；理由：无法取得 name/version/homepage 等上下文 | 影响 §4.3 |
| Q3 | 用户改 id 后，保存文件名是否强制跟随？ | 建议强制 `<id>.json`，并提示（§10.1、E17）；理由：V3 会拒绝不一致 | 影响保存体验 |
| Q4 | 是否启用 App Sandbox？ | 建议不启用；理由：需要执行 `hdiutil`/`lipo` 并访问用户任意目录；不上架 Mac App Store（N5） | 影响打包与权限 |
| Q5 | 崩溃后是否恢复草稿？ | 建议 v0.1 不做；理由：草稿含未验证字段，恢复易误保存 | 影响 §7.6 |
| Q6 | 提交目标仓库是否可配置？ | 已定：PR 通道固定 `Melieahs/mup-packages`（与 CLI `--submit` 一致，减少误投）；直接导入通道（§4.8）可配置 `owner/repo`，默认 `Melieahs/mup-personal` | 影响 §4.8、§11.1 |
| Q7 | 是否需要安全作用域书签保存目录访问权？ | 建议不加（非沙盒）；若未来上沙盒再引入 | 影响 §10.3 |
| Q8 | 默认保存目录为 `~/Documents/mup-manifests`，而 CLI `--out` 默认 `.`，是否统一？ | 建议保持 GUI 的文档目录默认，但在帮助中说明差异 | 影响 S12 |
| Q9 | 截图/演示时是否打码用户名？ | 建议提供「演示模式」隐藏路径中的用户段（⌥ 点击关于面板） | 影响 §13.3 |
| Q10 | `CFBundleIdentifier` 用 `dev.melieahs.mup-gen` 是否符合团队命名？ | 建议确认；备选 `io.github.melieahs.mup-gen` | 影响 §12.4 |
| Q11 | 手写 manifest 与自动转换同 id 时后者被覆盖，是否在 PR 中提示评审者？ | 建议 PR 正文加「覆盖自动转换产物」标记；需 `mup-packages` 侧配合 | 影响 §11.6 |
| Q12 | v0.1 是否写 `uninstall` 字段？ | 建议不写（客户端缺省即可）；若需要，仅写 `bundleIds=[bundleId]` | 影响 M27 与 V9 |
| Q13 | L 规则是否需要覆盖 V9（uninstall/purge 路径安全）？ | 建议不需要（不产出该字段）；若 Q12 改为产出则必须补 L13 | 影响 §9.2 |
| Q14 | `manifest-generator.md` §8.2 的 V 规则表与 `src/core/manifest.ts` 不一致（该表把 V7 写成架构、V10 写成 size、V11 写成 sha256） | 已修正：t60 按代码重写该表（v0.1.1），t61 的 v0.2.0 继续沿用；本文 §9.2 与之一致 | 已关闭 |
| Q17 | 覆盖已有 manifest 时必须走 PR 评审，还是允许维护者直推？ | 建议一律走 PR（本文 §11.3 已按 PR 流程写），并保留「覆盖已有 manifest」勾选作为二次确认；理由：手写 manifest 被覆盖需人工复核 | 影响 §11.2、§11.6 |
| Q15 | 是否需要应用图标与本地化资源？ | 建议 v0.1 用一个 1024 图标占位；本地化留 P1 | 影响 §12.3 |
| Q16 | 打包产物是否纳入主仓库 CI？ | 建议单独 workflow（`build-gui.yml`），不阻塞主 CI | 影响 §15.4 |

## 18. 变更记录

| 版本 | 日期 | 变更 | 作者 |
| --- | --- | --- | --- |
| v0.3.5 | 2026-12-09 | 新增 §4.10 下载链接模式（输入分段第三项：只给 https 直链，自动下载、计算 SHA-256、读 Info.plist 并生成 manifest）；§4.2 输入由三种变四种；§4.3 非 GitHub 直链改为走下载链接模式 | captain |
| v0.3 | 2026-12-08 | 新增 §4.8 直接导入到源仓库（GUI 内一次 commit 直推可配置仓库/分支/目录，预检状态 new/overwrite/equivalent/conflict）；Q6 拆分为 PR 通道固定目标 + 直接导入可配置 | captain |
| v0.3.2 | 2026-12-08 | format 改为可编辑下拉并按 url 后缀推断（本地模式不再恒为 zip）；url 变化时若用户未手改 format 则跟随推断；新增 L13 校验（format 与 url 后缀不一致时警告，避免生成「声明 zip、实际下载 dmg」的 manifest 使安装时报 failed to unpack） | captain |
| v0.3.1 | 2026-12-08 | 新增 §4.9 源包管理（列出并删除源仓库中的 manifest，删除时同步移除 index 条目）；自动 id 改为只用仓库名（不再拼接 owner） | captain |
| v0.3.4 | 2026-12-09 | 修复 §4.8：直接导入面板在 conflict/overwrite 时缺少「覆盖已有 manifest（update）」勾选框（此前只有 PR 通道有，面板只给提示）；现两处共用 allowOverwrite，勾选即自动重新预检 | captain |
| v0.3.3 | 2026-12-09 | 新增 iso 容器支持：format 下拉可选 `iso`、资产筛选与 url 后缀推断识别 `.iso`（评分 iso=4、dmg=5）、L13 覆盖 iso；解包复用 dmg 的 hdiutil 挂载逻辑 | captain |
| v0.2 | 2026-12-08 | 实现对齐（t59，依据 t67/t68）：头部状态与实现状态；§3.1 模块树与 §3.2 边界表改为实际组件（`AssetResolver`/`GitHubAPI`/`ArchiveInspector`/`PlistReader`/`ArchDetector`/`ManifestValidator`/`GitHubSubmitter` 等，修正 t58 F-G1 命名不一致）；§8.3 按实现重写并声明与 CLI §4.3 的口径差异（R3-2）；§12.2 默认架构改 `x86_64`（与 `build-gui.sh` 一致）、版本源路径补全 `gui/` 前缀 | software-architect |
| v0.1.1 | 2026-12-07 | 同步 `manifest-generator.md` v0.2.0（t61）：§11.2/§11.3/§11.4/§11.5 提交幂等改为剥离 `provenance.convertedAt` 与 `upstream.syncedAt` 后比较（等价 → E36，不等价 → 确认覆盖、分支带时间戳、PUT 带 `sha`、标题 `manual: update`）；§4.6/§9.1 description 改为 `repo.description` 优先、release body 首段去 Markdown、截断 200 码点；§13.1 新增 E36；§15 新增 T-G 两条与 M28-M30；§17 关闭 Q14、新增 Q17 | requirements-analyst |
| v0.1 | 2026-12-07 | 初稿：范围 S1-S14、非目标 N1-N16、架构与 Node 边界、交互与状态机、6 个线框、L1-L12 与 V1-V12 分工、输出与提交、打包脚本与 Info.plist、错误码 E1-E35、可访问性、测试与手测清单、待确认 Q1-Q16 | requirements-analyst |
