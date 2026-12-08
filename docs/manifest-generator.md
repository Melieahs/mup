# mup-gen：Manifest 生成器规格（manifest-generator.md）

v0.1 | Owner: requirements-analyst | 依赖：docs/p0-requirements.md、schema/manifest.schema.json、src/core/manifest.ts、docs/cask-conversion.md、docs/official-source.md

## 0. 文档约定

### 0.1 权威顺序

出现冲突时按以下顺序裁决，本文不重复定义上游内容：

1. `schema/manifest.schema.json` 与 `src/core/manifest.ts` 的 `checkManifest`（V1-V12）—— manifest 结构的唯一权威。
2. `docs/p0-requirements.md` 的退出码表与 `src/core/errors.ts` 的 `EXIT` 常量 —— 退出码的唯一权威。
3. 本文 —— mup-gen 的行为规格。
4. `docs/cask-conversion.md` 与 `docs/official-source.md` —— 命名、映射与源布局的既有约定，mup-gen 保持一致。

本文不修改上述任何文档；发现矛盾时记入 §13「待确认」，由 Captain 裁决后再修订。

### 0.2 标记

| 标记 | 含义 |
| --- | --- |
| 【必须】 | P0 必须实现，验收项直接引用 |
| 【建议】 | 实现自由裁量，但缺省行为必须可预期 |
| 【不做】 | 明确排除，不得因实现方便而顺带加入 |
| Qn | 待确认项，见 §13 |

### 0.3 术语

| 术语 | 含义 |
| --- | --- |
| release | GitHub Releases 中的一条发布记录，含 tag、资产列表与元数据 |
| asset | release 下的一个附件，具有 name、size、digest、browser_download_url |
| tag | release 的 git tag，例如 `v1.2.3`；manifest 的版本回退值来源之一 |
| digest | GitHub API 的 `asset.digest`，格式为 `sha256:<64 位小写 hex>` |
| inspect | 下载资产、解包、读取 `.app/Contents/Info.plist` 与 `lipo -archs` 的过程 |
| manual 源 | mup-packages 仓库中与 `source/` 平行的 `manual/` 目录，存放人工生成的 manifest（Q1） |

## 1. 背景与目标

### 1.1 现状

mup 主程序只消费 manifest，不生成 manifest。现有生成路径只有一条：`mup-cask-convert` 把 Homebrew Cask 官方 JSON 转换为 manifest，服务 `source/` 官方源。这条路径覆盖不到三类需求：

- 不在 Homebrew Cask 目录里的应用（独立开发者、内部工具、新上架应用）；
- 用户自建 release 或自建源（GitHub Releases 直发，不经 Cask）；
- 本地已有的 `.app`，希望先纳入自有源做测试或内部分发。

### 1.2 目标

提供一个独立开发时工具 `mup-gen`，用一条命令把「GitHub release」或「本地 `.app` + 下载 URL」变成符合 schema 的 manifest，可直接放进本地源目录，或经 `--submit` 进入官方源的 manual 目录。

### 1.3 设计原则

| 编号 | 原则 |
| --- | --- |
| G1 | 【必须】零第三方运行时依赖：只允许 Node 内置模块与 mup 仓库既有模块（`src/core`、`src/platform`） |
| G2 | 【必须】生成器是开发时工具，不进入 `mup` 运行时路径；`mup` 的 `dist/index.js` 不得 import `src/gen` |
| G3 | 【必须】复用既有能力，不重新实现：下载、校验、解包、Info.plist 读取、manifest 校验都调用现有函数（见 §12） |
| G4 | 【必须】输出确定性：给定相同输入与相同 `--now`，两次生成的文件逐字节相同（§9.4） |
| G5 | 【必须】默认安全：只写文件、只下载；不安装、不执行资产内的任何程序、不修改 `~/Applications` |
| G6 | 【必须】生成结果必须通过 `checkManifest` 的 V1-V12 全量校验后才允许写出（§8） |
| G7 | 【建议】人类输出简短，机器输出稳定；进度与警告走 stderr，结果摘要走 stdout |

## 2. 范围与非目标

### 2.1 P0 范围（mup-gen 的 P0）

| 编号 | 范围 | 对应章节 |
| --- | --- | --- |
| S1 | `mup-gen github <input>`：四种 GitHub 输入形态的解析 | §4.1 |
| S2 | release 获取：latest 与 `--tag` 指定 tag | §4.2 |
| S3 | 资产筛选：dmg/zip/tar/iso/pkg、`--asset` 正则、`--arch` 架构匹配、universal 优先 | §4.3 |
| S4 | sha256 获取：`asset.digest` 优先，缺失时下载计算；size 校验 | §4.4 |
| S5 | inspect：dmg attach / zip 解压 / tar 解包，定位唯一 `.app`，读 Info.plist 与 lipo | §4.5 |
| S6 | `--no-inspect` 降级路径：不下载，tag 作为版本 | §4.6 |
| S7 | `mup-gen app <Foo.app> --url`：Info.plist 字段、lipo 架构、`--archive` 打包与 sha256 | §5 |
| S8 | id 规范化与 `--id` 覆盖；name/version/bundleName 提取优先级 | §6 |
| S9 | manifest 字段映射（M1-M30）与序列化 | §7 |
| S10 | 生成后 V1-V12 校验与失败行为 | §8 |
| S11 | `--out` 布局、`--json` 外壳、原子写与幂等 | §9 |
| S12 | `--submit` 通道：写入 mup-packages 本地克隆的 `manual/` 目录 | §10 |

### 2.2 非目标（mup-gen P0 明确不做）

| 编号 | 不做 | 理由 |
| --- | --- | --- |
| N1 | 解析 Cask / Ruby DSL / Homebrew 数据 | 归 `mup-cask-convert`，见 docs/cask-conversion.md |
| N2 | 下载并安装到 `~/Applications`，或调用 `mup install` | 生成器只产出 manifest；安装归主程序 |
| N3 | pkg 资产生成 app artifact | schema 的 type=pkg 在 P0 安装时退出 7（V10）；选中 pkg 资产时 mup-gen 直接退出 7 |
| N4 | 签名、公证、spctl 校验 | 安装时由主程序记录（A10），生成阶段不阻断 |
| N5 | 自动探测上游更新地址（update.detect） | P0 的 detect 字段不消费；只做策略推断（§7.4） |
| N6 | 完整解析 release notes、CHANGELOG、README 生成 description | 只做有限提取：`repo.description` 优先；缺失时取 `release.body` 首个段落、去 Markdown、截断 200 字符；都无则省略（§7.1 M5、§7.1.1、Q10） |
| N7 | GitHub 之外的托管（GitLab、Codeberg、自建 Gitea） | P0 只支持 GitHub API 与资产直链；其他托管走 `app` 子命令 + `--url` |
| N8 | 私有仓库的鉴权矩阵（SSO、GitHub App、OAuth 流程） | 只支持环境变量 token（§4.7）；私有仓库不在 P0 验收范围 |
| N9 | App Store / TestFlight 应用 | 无稳定下载 URL 与 sha256；不属于 P0 |
| N10 | 一个 manifest 多个 artifact | P0 主程序只消费单个匹配 artifact；多资产选择超出范围（Q5） |
| N11 | 自动 push、自动创建 PR、合并 | `--submit` 只写文件并打印 git 命令；push 与 PR 由人执行（§10.4，Q2） |
| N12 | GUI、菜单栏、交互式向导 | mup 是纯 CLI 项目 |
| N13 | zip/dmg 内多个 `.app` 的选择 | 唯一 `.app` 才生成；多个视为 7（§4.5） |
| N14 | 文件系统锁、状态文件、`~/.mup` 的 config/state 读写 | mup-gen 不参与并发状态管理；不读写 `$MUP_ROOT` 下的任何文件 |

## 3. 命令总览

### 3.1 语法

```
mup-gen <github-input> [options]
mup-gen github <github-input> [options]
mup-gen app <path/to/Foo.app> --url <https-url> [options]
mup-gen url <https-artifact-url> [options]
mup-gen help
mup-gen version
```

`<github-input>` 的四种形态见 §4.1。裸输入等价于 `github` 子命令，便于粘贴 URL。

### 3.2 参数解析规则

与主程序 `src/cli/parser.ts` 保持一致的语义，但独立实现（mup-gen 不 import CLI 层）：

1. 第一个非选项 token 决定子命令：`github`、`app`、`url`、`help`、`version`；其余视为 github 输入（裸形态）。
2. 选项可出现在位置参数之前或之后；`--flag value` 与 `--flag=value` 等价。
3. 未知选项、缺少必需值、多余位置参数 → 退出 2，不猜测。
4. `--` 之后的 token 一律视为位置参数。
5. 短选项只定义 `-h`（help）、`-v`（verbose）、`-q`（quiet）；不接受短选项聚合（`-hq` 视为非法）。

### 3.3 全局选项

| 选项 | 值 | 默认 | 说明 |
| --- | --- | --- | --- |
| `--json` | 无 | false | stdout 只输出一行 JSON（§9.1）；与人类输出互斥 |
| `--quiet` / `-q` | 无 | false | 抑制 stdout 摘要；错误仍写 stderr |
| `--verbose` / `-v` | 无 | false | 在 stderr 打印 API 请求、资产评分、解包命令 |
| `--no-color` | 无 | false | 关闭 stderr 颜色（`--json` 时自动关闭） |
| `--now <iso>` | ISO 8601 | 当前 UTC 时间 | 强制 `convertedAt`/`syncedAt`/`generatedAt`，用于测试与确定性 |
| `--help` / `-h` | 无 | — | 打印用法并退出 0（子命令帮助打印该子命令的选项） |
| `--version` | 无 | — | 打印 `mup-gen <version>` 并退出 0 |

### 3.4 子命令与专属选项总表

| 选项 | 值 | 默认 | 适用 | 说明 |
| --- | --- | --- | --- | --- |
| `--tag <tag>` | 字符串 | release 页面/直链中解析到的 tag，否则 latest | github | 指定 release tag；不存在 → 3 |
| `--asset <regex>` | ECMAScript 正则（不区分大小写） | 无 | github | 在候选资产名上筛选；非法正则 → 2；无匹配 → 3 |
| `--arch <arch>` | `x86_64` / `arm64` / `universal` | 当前主机架构 | github、app、url | 目标架构偏好；inspect 后以 lipo 实测为准（§4.3、§5.3） |
| `--id <id>` | `^[a-z0-9][a-z0-9._-]*$` | 按 §6.1 规范化 | github、app、url | 覆盖生成的包 id；非法 → 2 |
| `--out <dir>` | 目录路径 | `.` | github、app、url | 输出根目录；写入 `<out>/manifests/<id>.json`（§9.1） |
| `--no-inspect` | 无 | false | github | 跳过下载与解包；version 取 tag；bundleId/bundleName 降级（§4.6） |
| `--url <https-url>` | https URL | 无（必填） | app | artifact 下载地址；http → 7，非 https/file 方案 → 2 |
| `--sha256 <hex>` | 64 位小写 hex | 无 | app、url | 显式 sha256；app 模式直接写入，url 模式作为下载校验期望值；格式错 → 2；与 `--archive` 冲突 → 1 |
| `--archive <zip-path>` | 绝对或相对路径 | 无 | app | 把 `.app` 打包成 zip、计算 sha256 与 size，写入该路径（§5.4） |
| `--format <dmg\|zip\|tar\|iso>` | dmg / zip / tar / iso | app 按 `--url` 后缀推断；url 按链接后缀推断 | app、url | 覆盖 artifact.format；与 `--archive` 同用时必须是 zip；与 url 后缀不一致时以本选项为准（§5.6） |
| `--submit <repo-root>` | mup-packages 克隆根（含 `source/index.json`） | 无 | github、app、url | 写入 `<repo-root>/manual/` 并打印 git 命令，不自动提交（§10）；与 `--out` 互斥 |
| `--bundle-id <id>` | 字符串 | 从 Info.plist 读 | github、app、url | 覆盖 bundleId（`--no-inspect` 或 Info.plist 缺失时） |
| `--bundle-name <Foo.app>` | 以 `.app` 结尾 | 从 .app 目录名读 | github、app、url | 覆盖 bundleName / install.target 的缺省值 |
| `--force` | 无 | false | github、app、url | 允许覆盖已存在的 `--archive` 目标文件，以及 `--submit` 下 `manual/` 中同 id 的 manifest、`--push` 下发往远端的同 id manifest（缺省拒绝，见 §5.4、§10.3、§10.7） |
| `--push <owner/repo>` | `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$` | 无 | github、app、url | 直接以 GitHub API 提交到该仓库的 `--push-branch`（不 clone、不开 PR），见 §10.7 |
| `--push-dir <dir>` | 仓库内相对目录 | `manifests` | 配合 `--push` | manifest 落点；`<dir>/../index.json` 作为索引文件（`--no-index` 可关闭索引更新） |
| `--push-branch <branch>` | 分支名 | `main` | 配合 `--push` | 目标分支；不存在 → 3 |
| `--no-index` | 无 | false | 配合 `--push` | 只提交 manifest，不改写索引（索引由仓库 workflow 重建时使用） |

### 3.5 模式互斥

- `--no-inspect` 与 `--asset` 可同时使用；`--no-inspect` 与 `--bundle-name` 强烈建议同用（§4.6）。
- `--tag` 只能用于 github 模式；在 app、url 模式出现 → 2。
- `--asset`、`--no-inspect` 只能用于 github 模式；在 app、url 模式出现 → 2。
- `--url`、`--archive` 只能用于 app 模式；在 github、url 模式出现 → 2（url 模式把链接作为位置参数）。
- `--sha256`、`--format` 可用于 app 与 url 模式；在 github 模式出现 → 2。
- `--format` 与 `--archive` 同用时必须是 `zip`（打包产物就是 zip），否则 → 2。
- `--arch universal` 在 app 模式下要求 lipo 实测为 universal，否则 7（§5.3）。
- `--push` 与 `--submit`、`--out` 三者互斥：同时给出任意两个 → 2。不给 `--push` 时 `--push-dir`/`--push-branch`/`--no-index` 出现 → 2。
- `--dry-run` 需要至少一个写出目标：`--submit` 或 `--push`；否则 → 2。

### 3.6 输入校验顺序

【必须】按以下顺序校验，先命中者决定退出码，避免同一输入报多种错误：

1. 参数解析（2）；
2. 模式互斥与必填项（2）；
3. 输入形态解析（GitHub 输入无法识别 → 2；app 路径的形态/存在/类型/结构按 §5.1.1 判定，退出码分别为 2/3/2/3）；
4. 网络与 release 获取（3/4）；
5. 资产筛选（3）；
6. 下载、sha256 与 size（4）；
7. 解包与 Info.plist（7/1）；
8. manifest 自校验（V1-V9 失败 → 1；V10-V12 只在安装期执行，触发时为 7）；
9. 写文件与 `--submit`（1）；`--push` 的网络往返与远端冲突（3/5/1）。

## 4. GitHub 模式

### 4.1 四种输入形态

| 形态 | 示例 | 解析结果 | 备注 |
| --- | --- | --- | --- |
| 仓库 URL | `https://github.com/owner/repo` | owner、repo，tag=latest | 允许结尾 `/`、`.git`、`?tab=readme` 查询串（忽略） |
| 简写 | `owner/repo` | owner、repo，tag=latest | 不允许空白；`owner` 与 `repo` 各匹配 `[A-Za-z0-9_.-]+` |
| release 页面 | `https://github.com/owner/repo/releases/tag/v1.2.3` | 额外得到 tag=`v1.2.3` | tag 段做 `decodeURIComponent`，支持含 `/` 的 tag |
| 资产直链 | `https://github.com/owner/repo/releases/download/v1.2.3/Foo-1.2.3.dmg` | 额外得到 tag 与 asset 名 | asset 名作为 `--asset` 的缺省精确匹配（正则转义） |
| 资产直链（latest） | `https://github.com/owner/repo/releases/latest/download/Foo.dmg` | tag=latest，asset 名同上 | 等价于 `--tag` 缺省 + `--asset` 精确名 |
| releases 列表 | `https://github.com/owner/repo/releases` | owner、repo，tag=latest | 与仓库 URL 等价 |

【必须】解析规则：

1. 输入含 `://` 时只接受 `https://github.com/` 前缀；`http://` → 2；`git@github.com:`、`ssh://`、`gist.github.com` → 2。
2. 路径段按 `/` 切分并去掉空段：`[owner, repo]`、`[owner, repo, "releases"]`、`[owner, repo, "releases", "tag", tag]`、`[owner, repo, "releases", "download", tag, asset]`、`[owner, repo, "releases", "latest", "download", asset]` 为合法形态；其他路径（`tree/`、`blob/`、`issues/`）→ 2。
3. 简写形态 `owner/repo` 只在第一个位置参数不含 `/releases/` 时匹配；`owner/repo/extra` → 2。
4. 显式 `--tag` 覆盖输入中解析到的 tag（包括直链中的 tag）；此时资产直链的 asset 名仍作为 `--asset` 缺省值，但若 release 中不存在同名资产，回退到常规筛选而不是直接失败（Q6）。
5. 解析失败的错误消息必须包含输入原文与期望形态（stderr），退出 2。

### 4.2 获取 release

| 情形 | 请求 | 说明 |
| --- | --- | --- |
| 未指定 tag | `GET https://api.github.com/repos/{owner}/{repo}/releases/latest` | 只返回已发布（非 draft、非 prerelease）的最新 release |
| 指定 tag | `GET https://api.github.com/repos/{owner}/{repo}/releases/tags/{encodeURIComponent(tag)}` | tag 含 `/` 时必须整体编码；404 表示 tag 不存在或不是 release |

【必须】请求头：

```
Accept: application/vnd.github+json
X-GitHub-Api-Version: 2022-11-28
User-Agent: mup-gen/<version>
Authorization: Bearer <token>   # 仅当环境变量提供（§4.7）
```

【必须】错误映射：

| 情形 | 退出码 | 消息要点 |
| --- | --- | --- |
| 404（仓库不存在、无权限、无 release、tag 不存在） | 3 | `release not found: owner/repo[@tag]`；提示：确认仓库名；latest 不含 prerelease/draft，可用 `--tag` 指定预发布 |
| 403/429 且 `x-ratelimit-remaining: 0` | 4 | `GitHub API rate limit exceeded`；提示设置 `MUP_GEN_GITHUB_TOKEN` |
| 5xx、超时、连接失败 | 4 | 重试 1 次（500ms 退避）后仍失败 |
| 响应体不是 JSON 或超过 2 MiB | 4 | `invalid GitHub API response` |
| 响应缺少 `assets` 数组 | 4 | 同上 |

### 4.3 资产筛选与架构评分

#### 4.3.1 候选池

【必须】按顺序做四层过滤：

1. **扩展名**：`name` 以 `.dmg`、`.iso`、`.zip`、`.tar.gz`、`.tgz`、`.tar`、`.pkg` 结尾（大小写不敏感）。其余资产直接丢弃。
2. **平台排除**：`name` 含以下 token（词边界、大小写不敏感）的丢弃：`windows`、`win32`、`win64`、`win-`、`linux`、`appimage`、`raspberry`、`msi`、`exe`、`deb`、`rpm`、`android`、`ios`、`pdb`、`symbols`、`debug`、`source`、`checksums`、`sha256sums`。
3. **`--asset` 正则**：对剩余资产名做 `new RegExp(pattern, "i")` 测试；非法正则 → 2；无匹配 → 3。
4. **架构匹配**：按 §4.3.2 给每个候选打分；`--arch universal` 时只保留 universal 候选；其余模式保留「精确架构、universal、无架构标记」三类。

#### 4.3.2 架构标记词表

| 类别 | token（词边界匹配，大小写不敏感） |
| --- | --- |
| universal | `universal`、`universal2`、`fat`、`multiarch` |
| arm64 | `arm64`、`aarch64`、`apple`、`apple-silicon`、`silicon`、`osx-arm64`、`mac-arm64`、`darwin-arm64` |
| x86_64 | `x86_64`、`x86-64`、`amd64`、`intel`、`x64`、`macos-x64`、`darwin-x64`、`osx-x64` |
| 无标记 | 以上均不出现（例如 `Alacritty-v0.17.0.dmg`） |

【必须】`apple` 只在它作为独立 `-` 分隔段出现时算 arm64（如 `macOS-Apple.dmg`）；同时出现 `intel`/`x64`/`x86_64` 时不算。`arm` 单独出现不算 arm64（避免产品名误判）。

#### 4.3.3 评分与排序

```
kindScore(asset):
  if universal token            -> { kind: "universal", score: 3 }
  else if arm64 token           -> { kind: "arm64",     score: 2 }
  else if x86_64 token          -> { kind: "x86_64",    score: 2 }
  else                          -> { kind: "unknown",   score: 1 }

formatRank(asset): dmg=5, iso=4, zip=3, tar=2, pkg=1

eligible(asset, want):
  if want == "universal" -> kind == "universal"
  else -> kind in { want, "universal", "unknown" }

sort: score desc, formatRank desc, name length asc, name asc   // 完全确定
pick: first eligible; none -> exit 3
```

【必须】排序必须是全序（最后以 name 字典序决出），保证相同 release 两次运行选择同一资产。

【必须】「universal 优先」的含义：当 `--arch x86_64` 或 `--arch arm64` 时，显式 universal 资产排在架构精确资产之前；架构精确资产仍可选中。`--arch universal` 时只接受 universal 候选，否则 3。

【必须】pkg 资产只在没有任何 dmg/iso/zip/tar 候选时才会被选中；被选中后直接退出 7（`pkg assets are not supported; see N3`），不生成 manifest。

#### 4.3.4 选中后的架构真值

【必须】inspect 成功后，artifact 的 `arch` 以 `lipo -archs` 实测为准，而不是资产名推断：

| lipo 输出 | artifact.arch | 与 `--arch` 的关系 |
| --- | --- | --- |
| `x86_64 arm64`（或 `arm64 x86_64`） | `["universal"]` | 任何 `--arch` 都接受 |
| `arm64` | `["arm64"]` | `--arch arm64` 接受；`--arch x86_64` → 7；`--arch universal` → 7 |
| `x86_64` | `["x86_64"]` | `--arch x86_64` 接受；`--arch arm64` → 7；`--arch universal` → 7 |
| `arm64e` | `["arm64"]` | 视为 arm64 |
| 其他/空/命令失败 | — | 7（`cannot determine architecture`） |

【必须】`--no-inspect` 时无法实测，artifact.arch 取资产名推断结果；无标记时取 `--arch` 的值（`universal` 时写 `["universal"]`）。

### 4.4 sha256：digest 优先，缺失时下载计算

【必须】回退链（按顺序，命中即停止）：

1. `asset.digest` 匹配 `^sha256:([a-f0-9]{64})$` → 取捕获组，标记 `sha256Source: "digest"`。
2. 否则下载资产到临时目录，流式计算 SHA-256，标记 `sha256Source: "download"`。
3. 下载后用 `asset.size` 校验字节数；不一致 → 4（`size mismatch`）。

【必须】下载约束（复用 `src/platform/download.ts`）：

- 只允许 https；重定向 ≤ 5 且必须仍为 https；
- 超时 600s（`DOWNLOAD_TIMEOUT_MS`），进度写 stderr（`--quiet` 抑制）；
- 下载失败（DNS、TLS、404、5xx、超时）→ 4，消息含 URL 与原因；
- 临时目录：`fs.mkdtemp(path.join(os.tmpdir(), "mup-gen-"))`，进程结束前在 `finally` 删除；
- 不把 token 放进 URL 或日志。

【必须】`asset.digest` 为 `sha256:` 前缀但 hex 不是 64 位小写 → 视为缺失，走下载计算，并在 `--verbose` 提示 `digest malformed, falling back to download`。

### 4.5 inspect：解包与 Info.plist

#### 4.5.1 解包

| format | 命令 | 超时 | 清理 |
| --- | --- | --- | --- |
| dmg | `hdiutil attach -nobrowse -readonly -mountpoint <tmp>/mnt <file>` | 120s | `finally` 执行 `hdiutil detach <mnt> -force`（即使 attach 部分失败） |
| zip | `ditto -x -k <file> <tmp>/unpacked`（保留符号链接、扩展属性、权限） | 120s | 删除临时目录 |
| tar/tar.gz | `tar -xzf <file> -C <tmp>/unpacked` | 120s | 删除临时目录 |

【必须】解包只读取，不执行资产内任何可执行文件；不运行 `.pkg`、不执行 `installer`。

#### 4.5.2 定位 `.app`

1. 在解包根（dmg 为挂载点根）向下搜索最多 2 层，跳过 `__MACOSX`、`.Trashes`、`.fseventsd`；
2. 命中 `*.app` 目录即候选；
3. 唯一候选 → 使用；
4. 零候选 → 7（`asset contains no .app bundle`）；
5. 多个候选 → 7，stderr 列出全部候选名，提示用 `app` 子命令手工指定（N13）。

#### 4.5.3 读取字段

【必须】用 `plutil -extract <key> raw -o - <app>/Contents/Info.plist` 逐键读取（15s 超时，失败返回 undefined），字段与映射见 §5.2。

【必须】架构判定用 `lipo -archs <app>/Contents/MacOS/<CFBundleExecutable>`；`CFBundleExecutable` 缺失时回退到 `.app` 目录名（去掉 `.app`）。lipo 失败 → 7。

【必须】Sparkle 检测（决定 `update.strategy=self`，§7.4）：`SUFeedURL` 存在，或 `Contents/Frameworks/Sparkle.framework` 存在。

【必须】inspect 全过程失败时错误消息必须区分「下载失败（4）」「解包失败（7）」「无 .app（7）」「Info.plist 不可读（1）」，不得合并为一个笼统错误。

### 4.6 `--no-inspect` 降级

`--no-inspect` 跳过下载、解包与 lipo，只在元数据层生成 manifest。降级规则：

| 字段 | 降级来源 |
| --- | --- |
| version | tag 去掉一个前导 `v`/`V`；tag 不含数字 → 1（`cannot derive version from tag`，提示用 `--tag` 或去掉 `--no-inspect`） |
| bundleName | `--bundle-name` 优先；否则当资产名为 `<name>.app.zip` / `<name>.app.tar.gz` / `<name>.app.tgz` 时取 `<name>.app`；仍无法判断则取 `<id>.app` |
| bundleId | `--bundle-id` 优先；否则省略（schema 可选） |
| os.min | 省略（安装期 V12 不触发） |
| artifact.arch | 资产名 token（§4.3.2）；无标记取 `--arch`；`universal` 写 `["universal"]` |
| update.strategy | 有 digest → `managed`；无 digest → `manual` |

【必须】stderr 输出且 `--json` 的 `data.warnings` 包含：

```
warning: --no-inspect: bundleId and os.min are unknown; install verification is limited
warning: --no-inspect: bundleName "<computed>" was inferred from the asset name
```

【必须】`--no-inspect` 仍要执行 §8 的 V1-V12 校验；因为不下载，V7（sha256 格式）仍可校验；V11 属安装期规则，生成器只对写入的 `arch` 值负责。

### 4.7 认证与速率限制

【必须】token 只从环境变量读取，优先级：`MUP_GEN_GITHUB_TOKEN` > `GITHUB_TOKEN` > `GH_TOKEN`。不读取 `gh` 的 keyring、不执行 `gh auth token`（零依赖，且避免隐式凭据扩散）。

【必须】token 只用于 API 请求头；不得出现在 stderr、`--json` 输出、生成的 manifest、提交信息或 git 命令参数中。

【必须】匿名请求 60 次/小时；一次生成通常只消耗 1 次 API 调用（资产下载不占 API 配额）。剩余额度 < 5 时在 stderr 警告。

【必须】私有仓库在无 token 时 GitHub 返回 404（防枚举）：退出 3，但 hint 明确「若仓库为私有，请设置 MUP_GEN_GITHUB_TOKEN」（Q7）。

## 5. 本地 app 模式

### 5.1 语法

```
mup-gen app <path/to/Foo.app> --url <https-url> [options]
```

| 参数/选项 | 必填 | 说明 |
| --- | --- | --- |
| `<Foo.app>` | 是 | 已存在的 `.app` 目录；路径的形态/存在/类型/结构按 §5.1.1 判定 |
| `--url <https-url>` | 是 | 该 app 的下载地址（用户自建 CDN、release 直链、对象存储）；决定 artifact.url |
| `--sha256 <hex>` | 否 | 该 URL 内容的 sha256；与 `--archive` 互斥校验（§5.5） |
| `--archive <zip-path>` | 否 | 把 `.app` 打包为 zip、计算 sha256 与 size；决定 artifact.format 与 artifact.sha256 |
| `--id`、`--out`、`--arch`、`--json`、`--submit`、`--bundle-id`、`--bundle-name` | 否 | 语义同 §3.3、§3.4 |

【必须】本地模式不访问 Info.plist 之外的 app 内容，不执行 app 内代码；不复制 app（`--archive` 只读打包）。

### 5.1.1 路径判定顺序与退出码

【必须】`<path>` 按以下顺序判定，先命中者决定退出码，命中后不再继续：

| 顺序 | 条件 | 退出码 | 说明 |
| --- | --- | --- | --- |
| 1 | `<path>` 缺失或为空 | 2 | 参数解析阶段 |
| 2 | 不以 `.app` 结尾（大小写不敏感） | 2 | 纯字符串判断，不访问文件系统 |
| 3 | 路径不存在（含 broken symlink、父目录不存在） | 3 | `NOT_FOUND`：目标未找到 |
| 4 | 存在但不是目录 | 2 | 存在但形态不符，属用法错误 |
| 5 | `<path>/Contents/Info.plist` 不存在 | 3 | 不是有效 app bundle |
| 6 | Info.plist 存在但无读权限（EACCES） | 5 | 权限不足 |
| 7 | Info.plist 可读但 `plutil` 解析失败 | 1 | 内容损坏，运行期错误 |
| 8 | 版本键缺失且无可用回退（§5.2） | 1 | app 模式无 tag 可回退 |

【必须】「存在但不是 `.app`」统一为 2（第 2、4 步），不返回 3；3 只用于「路径不存在」与「不是有效 app bundle（缺 Info.plist）」。

【必须】第 6 步的 5 与 `docs/cli-spec.md` §1.4 的 5（用户取消或权限不足）一致；第 7、8 步的 1 与「其余运行期错误」一致。

【禁止】把「路径存在但类型/结构不符」报成 3 而不加区分，导致调用方无法区分「找不到」与「给错了」。

### 5.2 Info.plist 字段与映射

| Info.plist 键 | 映射到 | 缺失处理 |
| --- | --- | --- |
| `CFBundleIdentifier` | `artifacts[].bundleId`、`uninstall.bundleIds[0]`、`vendor`（取反向域名首段） | 省略 bundleId 与 uninstall；`--bundle-id` 可补 |
| `CFBundleDisplayName` | `name`（优先级最高） | 回退 `CFBundleName` |
| `CFBundleName` | `name`（第二优先级） | 回退 `.app` 目录名去 `.app` |
| `CFBundleShortVersionString` | `version`（优先级最高） | 回退 `CFBundleVersion` |
| `CFBundleVersion` | `version`（第二优先级）；inspect 时若与 Short 不同，写入 `notes` | 回退 tag（GitHub）或报错 1（app 模式） |
| `LSMinimumSystemVersion` | `os.min`，按 §5.2.1 规范化 | 省略 os.min（安装期 V12 不触发） |
| `LSUIElement` | `true` 时写入 `notes`（菜单栏应用，无 Dock 图标） | 无影响 |
| `CFBundleExecutable` | lipo 的目标文件（不写入 manifest） | 回退 `.app` 目录名去 `.app` |
| `SUFeedURL` / Sparkle 框架 | `update.strategy = "self"`（§7.4） | 按 §7.4 其他规则推断 |

#### 5.2.1 os.min 规范化

| 原始值 | 写入 os.min | 理由 |
| --- | --- | --- |
| `13.0`、`13.0.0`、`14` | `13`、`13`、`14` | 11 及以上只保留主版本，与官方源一致 |
| `10.15`、`10.15.7` | `10.15` | 10.x 保留两段 |
| `11.2.3` | `11` | 与 `13.0` 同规则 |
| 空、非数字开头、`10.15.7.1` | 省略 os.min | 无法可靠比较，宁可省略也不写错 |

【必须】规范化只影响 manifest 文本，不改变 `LSMinimumSystemVersion` 的语义判断；V12 由主程序在安装时用 `compareVersions` 再校验。

### 5.3 lipo 架构判定

【必须】执行 `lipo -archs <app>/Contents/MacOS/<CFBundleExecutable>`（30s 超时），按下表判定：

| lipo 输出（空格分隔的架构集合） | artifact.arch |
| --- | --- |
| 同时含 `x86_64` 与 `arm64`（任意顺序） | `["universal"]` |
| 只含 `arm64` 或 `arm64e` | `["arm64"]` |
| 只含 `x86_64` 或 `i386` | `["x86_64"]` |
| `arm64e` 与其他架构并存 | `["universal"]`（arm64e 视为 arm64） |
| 空、命令失败、非 Mach-O | 退出 7（`cannot determine architecture`） |

【必须】与 `--arch` 的一致性：`--arch arm64` 要求含 arm64；`--arch x86_64` 要求含 x86_64；`--arch universal` 要求 universal。不满足 → 7，错误消息给出 lipo 实测集合与 `--arch` 值。

### 5.4 `--archive` 语义

【必须】`--archive <zip-path>` 的行为：

1. 目标路径必须以 `.zip` 结尾（大小写不敏感），否则 2；
2. 父目录必须存在且可写，否则 1；
3. 目标已存在时：缺省退出 1（`refusing to overwrite <path>`），`--force` 才覆盖；
4. 打包命令：`ditto -c -k --sequesterRsrc --keepParent <Foo.app> <zip-path>`（120s 超时）；
5. 打包后计算 zip 的 SHA-256（流式）与字节数；
6. 写 manifest 时：`artifact.format = "zip"`、`artifact.url = --url`、`artifact.sha256 = 计算值`、`artifact.size = zip 字节数`；
7. `--sha256` 同时给了值时，与计算值比较；不一致 → 1（`sha256 mismatch between --archive output and --sha256`）；
8. 打包是幂等的：相同输入内容、相同 zip 路径，两次打包的字节内容应一致；`ditto` 保留 mtime，故重复打包内容相同（Q8）。

### 5.5 `--url` 与 `--sha256` 规则

| 情形 | 结果 |
| --- | --- |
| `--url` 缺失 | 2（`app mode requires --url`） |
| `--url` 为 `https://` | 接受；写入 manifest |
| `--url` 为 `http://` | 7（install 期 V5 `http-artifact` 同为 7；提前给出一致结论） |
| `--url` 为 `file://` 或其他 scheme | 2（生成的 manifest 无法脱离源根通过 V6；请用 `--archive` 自建源） |
| `--sha256` 非 64 位小写 hex | 2 |
| `--sha256` 给了但 `--archive` 计算值不同 | 1 |
| 既无 `--sha256` 又无 `--archive` | 生成省略 sha256 的 manifest，`update.strategy` 降为 `manual`，stderr 警告；退出 0 |

### 5.6 format 推断

【必须】`artifact.format` 的确定顺序：

1. 给了 `--format` → 用该值（与 url 后缀不一致也照用，便于裸下载链接）；
2. 给了 `--archive` → `zip`（若同时给了 `--format` 则必须是 zip）；
3. 否则按 `--url` 的路径后缀：`.dmg` → `dmg`、`.iso` → `iso`、`.zip` → `zip`、`.tar.gz`/`.tgz`/`.tar` → `tar`、`.pkg` → 7（N3）；
4. 无后缀或无法识别 → 2，提示用 `--format`、`--archive` 或带后缀的 URL。

### 5.7 本地模式完整示例输出

```json
{
  "schemaVersion": 1,
  "id": "demo-app",
  "name": "Demo",
  "version": "1.2.3",
  "vendor": "com",
  "upstream": {
    "source": "local-app",
    "ref": "Demo.app",
    "url": "https://example.com/Demo-1.2.3.zip",
    "syncedAt": "2026-12-07T00:00:00.000Z"
  },
  "os": { "min": "13", "arch": ["universal"] },
  "artifacts": [
    {
      "type": "app",
      "format": "zip",
      "url": "https://example.com/Demo-1.2.3.zip",
      "sha256": "<64 hex>",
      "size": 1234567,
      "arch": ["universal"],
      "bundleId": "com.example.demo",
      "bundleName": "Demo.app",
      "install": { "scope": "user", "dir": "~/Applications" }
    }
  ],
  "update": { "strategy": "managed" },
  "uninstall": { "bundleIds": ["com.example.demo"] },
  "provenance": {
    "converter": { "name": "mup-gen", "version": "0.1.0", "protocol": 1 },
    "convertedAt": "2026-12-07T00:00:00.000Z",
    "sourceRepo": "local-app"
  }
}
```

## 5B. 下载链接模式（`mup-gen url`）

【目标】只给一个 https 下载链接，不进 GitHub API、不做本地准备，直接产出该 artifact 的完整 manifest。

### 5B.1 语法

```
mup-gen url <https-artifact-url> [options]
```

`<https-artifact-url>` 是应用安装包的直链（`.dmg` / `.zip` / `.tar.gz` / `.tgz` / `.tar` / `.iso`）。链接可以带 query（签名参数），manifest 中保留完整链接。

### 5B.2 流程

1. 校验链接：非 https → 2；http 明文 → 7；`.pkg` 链接或 `--format pkg` → 7（pkg 不受支持）。
2. 推断容器格式（与 §5.6 同一算法）：按 pathname 后缀；识别不到时用 `--format`；仍无法确定 → 2 并提示用 `--format`。
3. 下载到临时目录 `artifact.<ext>`（600s 超时）：非 2xx、空文件、网络错误 → 4；给出 `--sha256` 时作为期望值，不匹配 → 4。
4. 超过 `--max-download-mb`（默认 500）→ 4，不会部分写入 manifest。
5. 计算 SHA-256，解包并读取 Info.plist；架构以 lipo 实测为准（`--arch` 只是偏好，见 §5.3）。
6. 组 manifest：`upstream.source = "direct-url"`、`upstream.ref = host + path`（丢弃 query，避免签名参数过期）、`upstream.url = 完整链接`；`provenance.sourceRepo = "direct-url"`；其余字段映射同 §7。
7. 输出、提交与直推路径与其它模式一致：`--out` / `--submit` / `--push`（§9、§10）。

### 5B.3 与其它模式的区别

- 不调用 GitHub API：`--tag`、`--asset`、`--no-inspect` 在此模式出现 → 2。
- 不需要 `--archive`：artifact 已经下载；`--archive` 在此模式出现 → 2。
- id 默认取链接文件名去扩展名后按 §6.1 规范化；文件名不可用时需要 `--id`，否则 → 1。
- 失败时临时目录保留（便于重试），成功或 dry-run 结束后清理。

### 5B.4 示例

```text
$ mup-gen url https://downloads.example.com/apps/Demo-1.2.3.dmg --id demo
Downloaded Demo-1.2.3.dmg (3.4 MB)
Inspected Demo.app: com.example.demo 1.2.3 (universal)
wrote manifests/demo.json
```

manifest 中与其它模式不同的部分：

```json
"upstream": {
  "source": "direct-url",
  "ref": "downloads.example.com/apps/Demo-1.2.3.dmg",
  "url": "https://downloads.example.com/apps/Demo-1.2.3.dmg",
  "syncedAt": "2026-12-09T00:00:00.000Z"
},
"provenance": {
  "converter": { "name": "mup-gen", "version": "0.2.5", "protocol": 1 },
  "convertedAt": "2026-12-09T00:00:00.000Z",
  "sourceRepo": "direct-url"
}
```

## 6. 标识与命名

### 6.1 id 规范化算法

【必须】GitHub 模式按以下步骤生成 id（顺序固定，v0.9.0 起只用 repo 名，不再拼接 owner）：

```
base = repo
1. toLowerCase()
2. 非 [a-z0-9._-] 的字符 -> "-"
3. 连续 "-" 折叠为一个；去掉首尾的 "-" 与 "."
4. 首字符不是 [a-z0-9] -> 前置 "p-"
5. 长度 > 64 -> 取前 55 字符 + "-" + sha256(base) 前 8 位 hex
6. 用 ID_PATTERN (^[a-z0-9][a-z0-9._-]*$) 断言；不通过 -> 1
```

| 输入（owner/repo） | id |
| --- | --- |
| `alacritty/alacritty` | `alacritty` |
| `Melieahs/Mup.Gen` | `mup.gen` |
| `owner/my_repo` | `my_repo` |
| `_owner/foo` | `foo` |
| `.hidden/x` | `x` |
| `a---b/c` | `c` |
| 65 字符以上的 repo 名 | 前 55 + `-` + 8 位哈希 |

> 变更说明：v0.9.0 之前 id 为 `owner-repo` 拼接形式；旧 id 的包仍可安装/升级，本次只改变新生成 manifest 的缺省 id。仓库重名时用 `--id` 区分。

【必须】`--id` 覆盖时不做规范化：原值直接按 `ID_PATTERN` 校验，非法 → 2（不静默修正用户输入）。

【必须】app 模式的缺省 id：`.app` 目录名去 `.app` 后按上述 1-6 步处理；结果为空 → 1，提示用 `--id`。

### 6.2 name 提取优先级

| 模式 | 优先级 |
| --- | --- |
| github + inspect | `CFBundleDisplayName` > `CFBundleName` > repo 名 title-case |
| github + `--no-inspect` | repo 名 title-case |
| app | `CFBundleDisplayName` > `CFBundleName` > `.app` 目录名去后缀 |

repo 名 title-case：把 `-` 与 `_` 替换为空格，按空格分词，每个全小写词首字母大写（已含大写或数字的词保持原样）。示例：`visual-studio-code` → `Visual Studio Code`；`iTerm2` → `iTerm2`；`my-app_2` → `My App 2`。

### 6.3 version 提取优先级

| 模式 | 优先级 | 全部缺失时 |
| --- | --- | --- |
| github + inspect | `CFBundleShortVersionString` > `CFBundleVersion` > tag 去前导 v | 1 |
| github + `--no-inspect` | tag 去前导 v | 1 |
| app | `CFBundleShortVersionString` > `CFBundleVersion` | 1 |

【必须】最终 version 必须匹配 `VERSION_PATTERN`（`^[A-Za-z0-9][A-Za-z0-9._+-]*$`，见 src/core/version.ts）；不匹配 → 1，错误消息给出原值与来源键名。不做字符替换（Q5）。

### 6.4 bundleName 与 install

【必须】`bundleName` 取 `.app` 目录名（含 `.app`），`--bundle-name` 可覆盖；覆盖值必须以 `.app` 结尾，否则 2。

【必须】`install` 固定为：

```json
{ "scope": "user", "dir": "~/Applications" }
```

不写 `target`（缺省即等于 bundleName）；P0 不支持 system scope（V8 会拒绝并在安装时退出 7）。

## 7. Manifest 字段映射

### 7.1 映射总表（M1-M30）

| 编号 | manifest 字段 | github 模式来源 | app 模式来源 | 规则 |
| --- | --- | --- | --- | --- |
| M1 | `schemaVersion` | 常量 `1` | 同左 | 必填 |
| M2 | `id` | §6.1 规范化 | §6.1（app 名） | 必填；`--id` 覆盖 |
| M3 | `name` | §6.2 | §6.2 | 必填 |
| M4 | `version` | §6.3 | §6.3 | 必填，非空 |
| M5 | `description` | `repo.description` 非空则用它；否则取 `release.body` 首段、去 Markdown、截断 200 字符；都无则省略 | 省略 | 单行纯文本，Unicode 码点 ≤ 200（§7.1.1、Q10） |
| M6 | `homepage` | `repo.html_url` | 省略 | https URL |
| M7 | `license` | `repo.license.spdx_id`（非 `null` 且非 `NOASSERTION`） | 省略 | 否则省略 |
| M8 | `vendor` | `owner`（原大小写） | `bundleId` 第一段（如 `com.example.demo` → `com`） | 无则省略 |
| M9 | `upstream` | 对象（M10-M14） | 对象（M10-M14） | 可选对象，但 mup-gen 总是写 |
| M10 | `upstream.source` | `"github"` | `"local-app"` | schema 只要求 string |
| M11 | `upstream.ref` | `owner/repo` | `.app` 目录名（`Demo.app`） | 人类可读标识，不含本机绝对路径 |
| M12 | `upstream.url` | `repo.html_url` | `--url` | https URL |
| M13 | `upstream.syncedAt` | `--now` 或当前 UTC | 同左 | ISO 8601，含毫秒 |
| M14 | `upstream.commit` | `release.target_commitish` 为 40 位 hex 时写入；否则省略 | 省略 | 分支名不写入 |
| M15 | `os.min` | §5.2.1 规范化后的 `LSMinimumSystemVersion`；`--no-inspect` 省略 | §5.2.1 | 省略则不写 `os` 的 min 键 |
| M16 | `os.arch` | `[artifact.arch]` | `[artifact.arch]` | 与 artifact.arch 一致 |
| M17 | `artifacts[].type` | `"app"` | `"app"` | pkg 资产不生成（N3） |
| M18 | `artifacts[].format` | §4.3 选中资产的扩展名：dmg/zip/tar/iso | §5.6 | 必填 |
| M19 | `artifacts[].url` | 选中资产的 `browser_download_url` | `--url` | 必须是 https |
| M20 | `artifacts[].sha256` | §4.4 | §5.4 计算值或 `--sha256`；都没有则省略 | 64 位小写 hex |
| M21 | `artifacts[].size` | 选中资产的 `size` | `--archive` 的 zip 字节数；无则省略 | 非负整数 |
| M22 | `artifacts[].arch` | §4.3.4 实测值 | §5.3 实测值 | `["universal"]` 或单一架构 |
| M23 | `artifacts[].bundleId` | `CFBundleIdentifier`（或 `--bundle-id`） | 同左 | 可省略 |
| M24 | `artifacts[].bundleName` | `.app` 目录名（或 `--bundle-name`） | 同左 | 必填（type=app），以 `.app` 结尾 |
| M25 | `artifacts[].install` | 常量 | 常量 | `{ "scope": "user", "dir": "~/Applications" }` |
| M26 | `update.strategy` | §7.2 | §7.2 | 四选一，不允许 `disabled` |
| M27 | `uninstall.bundleIds` | `[bundleId]`（有则写） | 同左 | 数组元素去重 |
| M28 | `provenance` | 对象（M29） | 对象（M29） | 总是写 |
| M29 | `provenance` 子字段 | `converter{name:"mup-gen",version,protocol:1}`、`convertedAt`、`sourceRepo:"github:owner/repo"` | 同左，`sourceRepo:"local-app"` | protocol 常量 1（Q3） |
| M30 | `notes` | §7.3 | §7.3 | 可省略；多条用 `; ` 连接 |

`unsupported` 字段在 mup-gen 中【不做】：生成器只产出能被 P0 主程序完整安装的 manifest；任何无法支持的资产直接以退出码 7 拒绝，不写 `unsupported` 占位。
#### 7.1.1 description 提取规则（M5）

【必须】按以下优先级取第一个非空结果；全部为空则省略 `description`：

| 顺序 | 来源 | 处理 |
| --- | --- | --- |
| 1 | `repo.description`（GitHub API 的仓库描述） | `trim` 后非空则用；换行与连续空白折叠为单个空格 |
| 2 | `release.body` 的首个段落 | 按下方「取首段」「去 Markdown」「截断」处理 |
| 3 | 无 | 省略字段，不写空串 |

【必须】`release.body` 的首段定义与清洗：

| 步骤 | 规则 |
| --- | --- |
| 取首段 | 以第一个空行（匹配 `\n\s*\n`）为界；首段为空或是代码块围栏时跳过，继续取下一段 |
| 去 Markdown | 删 ATX 标题前缀 `#{1,6} `、列表符 `[-*+] `、引用 `> `；删行内代码反引号与粗体/斜体标记 `**` `__` `*` `_`；链接与图片 `[t](u)`、`![a](u)` 只保留显示文本；删 HTML 标签 |
| 折叠空白 | 换行与连续空白折叠为单个空格，去首尾空白 |
| 截断 | 按 Unicode 码点计数（等价于 JS `Array.from(s).length`），超过 200 截断到 200，不加省略号 |
| 空结果 | 清洗后为空则视为该来源无值，继续下一个来源 |

【必须】app 模式恒省略 `description`：本地 `.app` 没有仓库元数据，也不从包内文件提取文本。

【必须】`--no-inspect` 不影响 description：它只依赖 `repo` 与 `release` 元数据。

【禁止】按字节截断（多字节字符会被截到半个字符）；【禁止】把 Markdown 原文写入 manifest。

### 7.2 update.strategy 推断

【必须】按顺序判断，先命中者生效：

| 顺序 | 条件 | strategy |
| --- | --- | --- |
| 1 | inspect 成功，且 `SUFeedURL` 存在或 `Sparkle.framework` 存在 | `self` |
| 2 | artifact.sha256 存在（digest、下载计算、`--archive`、`--sha256` 任一来源） | `managed` |
| 3 | 其余（无 sha256，或 `--no-inspect` 且无 digest） | `manual` |

`disabled` 永不生成（它表示上游明确停更，生成器无法判断）。`update.detect` 不写（N5）。

### 7.3 notes 规则

| 触发条件 | 写入内容 |
| --- | --- |
| `LSUIElement` 为 true | `Declares LSUIElement in Info.plist (menu-bar/background mode; still visible in Applications)` |
| `CFBundleVersion` 与 `CFBundleShortVersionString` 不同（inspect 时） | `CFBundleVersion <value>` |
| `--no-inspect` | `Generated without inspecting the bundle; bundleId and os.min unknown` |
| sha256 缺失（app 模式） | `sha256 not provided; update.strategy=manual` |

多条按上表顺序用 `; ` 连接，整体不超过 500 字符。

### 7.4 字段省略与序列化

【必须】省略规则：

1. 值为 `undefined`、`null`、空字符串 → 整个键不写；
2. 数组为空 → 不写该键（不写 `"arch": []`）；
3. 不写 `unsupported`、`purge`、`pkgReceipts`（P0 生成器不产出）；
4. 不写 schema 未定义的键（schema 的 `additionalProperties: false`）。

【必须】序列化规则：

1. `JSON.stringify(manifest, null, 2) + "\n"`（2 空格缩进、LF、末尾换行）；
2. 键顺序固定为：`schemaVersion`、`id`、`name`、`version`、`description`、`homepage`、`license`、`vendor`、`upstream`、`os`、`artifacts`、`update`、`uninstall`、`notes`、`provenance`；
3. 非 ASCII 字符不转义（`JSON.stringify` 默认行为），保证中文 description 可读；
4. 数字不加引号（`size` 为整数）；sha256 为字符串。

### 7.5 GitHub 模式完整 manifest 示例

以下为 `mup-gen alacritty/alacritty`（tag v0.17.0，资产 `Alacritty-v0.17.0.dmg`）的期望形态；digest 与 size 取自 2026-12-07 的 GitHub API 实测值，bundleId/minOS 为示例值（实际以 inspect 结果为准）：

```json
{
  "schemaVersion": 1,
  "id": "alacritty-alacritty",
  "name": "Alacritty",
  "version": "0.17.0",
  "description": "A cross-platform, OpenGL terminal emulator.",
  "homepage": "https://github.com/alacritty/alacritty",
  "license": "Apache-2.0",
  "vendor": "alacritty",
  "upstream": {
    "source": "github",
    "ref": "alacritty/alacritty",
    "url": "https://github.com/alacritty/alacritty",
    "syncedAt": "2026-12-07T00:00:00.000Z"
  },
  "os": { "min": "10.14", "arch": ["universal"] },
  "artifacts": [
    {
      "type": "app",
      "format": "dmg",
      "url": "https://github.com/alacritty/alacritty/releases/download/v0.17.0/Alacritty-v0.17.0.dmg",
      "sha256": "ad8d7de35fb38e43184776cac6dfee05ca325caa0b6639a06a55e54e4b026620",
      "size": 6136240,
      "arch": ["universal"],
      "bundleId": "org.alacritty",
      "bundleName": "Alacritty.app",
      "install": { "scope": "user", "dir": "~/Applications" }
    }
  ],
  "update": { "strategy": "managed" },
  "uninstall": { "bundleIds": ["org.alacritty"] },
  "provenance": {
    "converter": { "name": "mup-gen", "version": "0.1.0", "protocol": 1 },
    "convertedAt": "2026-12-07T00:00:00.000Z",
    "sourceRepo": "github:alacritty/alacritty"
  }
}
```

【必须】该示例必须通过 `checkManifest`（V1-V12）且 `mup show`/`mup install` 可消费；测试夹具直接使用该 JSON（§12.3）。

## 8. 生成后自校验

### 8.1 校验入口

【必须】mup-gen 在输出前必须调用主程序的 `checkManifest`（src/core/manifest.ts:308），参数固定为：

| 参数 | 取值 |
| --- | --- |
| `manifestPath` | `<out>/manifests/<id>.json`；未给 `--out` 时用 `<tmp>/manifests/<id>.json` |
| `sourceRoot` | `--out` 的值；未给时用 `<tmp>` |
| `expectedId` | 生成的 id（V3 要求 id 等于文件名） |
| `home` | `os.homedir()` |
| `hostArch` | `process.arch === "arm64" ? "arm64" : "x86_64"` |
| `osVersion` | `os.release()` 规范化后的版本（与主程序一致） |
| `phase` | `"load"` |
| `allowInsecureArtifacts` | `false` |

【必须】`checkManifest` 返回非空数组即失败（退出 1，不写 `--out`），错误逐条打印 `V<n>: <message>`。

【必须】V2（JSON Schema）不通过时，不再执行 V3-V12 的逐条解释（V1 已在 JSON 解析阶段完成），只打印 schema 错误路径与 message（与主程序一致）。

### 8.2 V1-V12 与生成器的对应

| 规则 | 主程序检查点（`src/core/manifest.ts`） | 失败退出码 | 生成器如何保证不触发 |
| --- | --- | --- | --- |
| V1 | JSON 可解析：`loadManifest` 内的 `JSON.parse`（280-297） | 1 | 由 `JSON.stringify` 产出；自校验入口再解析一次 |
| V2 | JSON Schema：`checkManifest`（247-254）；非对象 107-108；`artifacts` 的 `minItems:1` 同属此规则 | 1 | §7.4 省略规则 + §6 输入校验；自校验兜底 |
| V3 | id 等于索引条目（`expectedId`，117-121）或文件名（122-130） | 1 | §6.1 规范化 + 文件名固定 `<id>.json`（由 `--id` 决定） |
| V4 | `version` 不得为空串（113-115） | 1 | §6.3 保证非空；`VERSION_PATTERN` 是生成器更严的输入规则，不属于 V4 |
| V5 | `artifact.url` 必须是绝对 URI（137-138）；`https`/`file` 允许，`http` 拒绝（139-142，code `http-artifact`），其他 scheme 拒绝（143-144） | 1；install 时 `http-artifact` 映射为 7（`install.ts:134-139`） | github：`browser_download_url` 恒为 https 并重新断言；app：`--url` 预校验（§5.5） |
| V6 | `file://` 解析后的绝对路径必须位于 `sourceRoot` 内（145-156）；畸形 file URL 同规则 | 1 | 生成器不产出 `file://`（N7） |
| V7 | `artifact.sha256` 若存在必须是 64 位小写 hex（159-164） | 1 | §4.4/§5.4 统一小写；`--sha256` 预校验（§5.5） |
| V8 | `install.scope` 必须是 `user`（168-175，code `system-scope`）；`install.dir` 必须绝对或 `~/` 开头（176-184）；解析后必须在 `$HOME` 下（185-191） | 1；install 时 `system-scope` 映射为 7（`install.ts:128-133`） | 常量 `{scope:"user", dir:"~/Applications"}`（M25） |
| V9 | `uninstall.paths` / `purge.paths` 不得为 unsafe 路径，且不得含 `*` 或 `?`（194-215） | 1 | 生成器只写 `uninstall.bundleIds`，不写 paths/purge |
| V10 | `artifact.type === "pkg"`，仅 `phase=install` 执行（217-224） | 7（`exitCodeForRule`，66-68） | 生成器自校验固定 `phase: "load"`，不触发；pkg 资产在筛选阶段即被排除（§4.3.1） |
| V11 | `artifact.arch`（缺省回退 `os.arch`）不含宿主架构且不含 `universal`，仅 `phase=install` 执行（225-231） | 7（66-68） | 只写 lipo 实测值；生成器不安装，不触发 |
| V12 | `os.min` 高于宿主 macOS，仅 `phase=install` 执行（233-240） | 7（66-68） | 不阻断生成；`--json` 的 warnings 提示 `os.min` 高于宿主（§8.1） |

**核对证据（2026-12-07，以代码为准）**

1. `exitCodeForRule`（`src/core/manifest.ts:66-68`）只对 `V10`/`V11`/`V12` 返回 `EXIT.UNSUPPORTED`（7），其余规则返回 `EXIT.RUNTIME`（1）。
2. 命令层覆盖：`src/cli/commands/install.ts:121-141` 的 `translateManifestError` 把 `V8 + code=system-scope` 与 `V5 + code=http-artifact` 提升为 7，其余沿用核心退出码；加载/索引路径不覆盖。
3. 阶段门：`src/core/manifest.ts:217` 的 `if (opts.phase === "install")` 包住 V10-V12；§8.1 的自校验固定 `phase: "load"`，故生成阶段不会触发这三条。
4. V1 不在 `checkManifestRules` 中：它在 `loadManifest` 的 `JSON.parse` 失败时抛出（280-297），因此不存在 V1 的 `rule` 记录，退出码固定为 1。
5. 与 `docs/p0-requirements.md` §3.6 的措辞差异（不改设计，仅记录）：§3.6 把「artifacts 非空」并入 V5，实际由 V2 的 schema `minItems: 1` 保证；§3.6 把 V10 写成「type 或 format 为 pkg」，代码只判 `artifact.type`，`format` 在安装的 `selectArtifact` 中另判（`install.ts:153-156`）。

【必须】V12 的处理例外：生成器不因宿主版本不满足而失败（生成器面向所有 macOS 版本，产物在低版本机上可用）。若 `os.min` 高于宿主，写入 warnings，退出码仍为 0。

### 8.3 自校验失败示例

```
$ mup-gen app Demo.app --url https://example.com/demo.zip --archive demo.zip --id Bad_ID
mup-gen: --id must match ^[a-z0-9][a-z0-9._-]*$
  reason: invalid id "Bad_ID"
  hint: use lowercase letters, digits, dot, dash or underscore
$ echo $?
2
```

## 9. 输出、错误与退出码

### 9.1 输出通道

| 场景 | stdout | stderr |
| --- | --- | --- |
| 无 `--out`（默认） | 纯 manifest JSON，末尾一个换行；不混入任何其他文本 | 警告与（`-v` 时）进度 |
| 有 `--out` | `Wrote: <out>/manifests/<id>.json` 一行 | 警告与进度 |
| 有 `--submit`（新建） | `Wrote: <path>` 与 `Updated: <path>` 两行 + `Next steps:` 块（§10.4） | 警告与进度 |
| 有 `--submit` 且 `--force` 覆盖 | `Overwrote: <path>` 与 `Updated: <path>` 两行 + `Next steps:` 块（§10.4） | 警告与进度 |
| 有 `--submit` 且已存在等价（无 `--force`） | `Already present: <path>` 一行 | 空 |
| 有 `--json` | `{"ok":true,"command":"gen","data":{"manifest":{...},"path":"<path or null>","warnings":[]}}` 一行 | 空 |
| 失败（任意模式） | 空 | `mup-gen: <message>` + 可选 reason/hint |
| 失败 + `--json` | `{"ok":false,"command":"gen","error":{"code":"<ERROR_CODE>","message":"...","hint":"..."}}` | 空 |

【必须】默认模式（无 `--out`、无 `--json`）的 stdout 必须可被 `| jq .` 直接消费；`-v`/`-q` 不改变 stdout。

【必须】`--out` 写入是原子的：先写 `<path>.tmp-<pid>`，再 `rename`；失败时删除临时文件，不留半成品。

### 9.2 退出码

| 退出码 | 含义 | 典型场景 |
| --- | --- | --- |
| 0 | 成功 | 生成并（可选）写入、自校验通过；含 `--no-inspect` 降级与 V12 警告 |
| 1 | 运行时/输入内容错误 | Info.plist 无法解析、版本非法、自校验失败、`--archive` 目标已存在、sha256 不一致、`--submit` 内容冲突且未给 `--force` |
| 2 | 用法错误 | 未知选项、缺参、模式互斥、`--id`/`--sha256` 格式非法、`--url` scheme 非法、无法推断 format、`--out` 已存在且不是目录 |
| 3 | 未找到 | GitHub repo 404、release/tag 404、app 模式路径不存在、app bundle 缺少 `Contents/Info.plist`、无匹配资产 |
| 4 | 校验失败 | 下载字节数/大小不符、下载内容 sha256 与 digest 不符、zip 解包失败、dmg 挂载失败（内容损坏） |
| 5 | 用户取消或权限不足 | 交互确认被拒绝（当前无交互确认，保留）；SIGINT；app 路径或 Info.plist 无读权限（EACCES） |
| 7 | 不支持 | 资产为非 macOS（exe/msi/AppImage/deb/rpm）、架构为 arm64+Linux、资产为 `.pkg`、lipo 判不出架构、`--arch` 与实测冲突、`--url` 为 http |

【必须】不使用 6（锁）与 10（部分成功）：mup-gen 单任务无并发锁、不批量产出多包。

### 9.3 退出码决策顺序

【必须】同一失败有多个可能码时，按以下优先级取第一个命中的：

1. 参数解析失败 → 2
2. 路径/URL scheme 预检失败 → 2（app 路径的形态与类型：§5.1.1 第 2、4 步）
3. 目标不存在 → 3（GitHub 404/无匹配资产；app 路径不存在或缺 Info.plist：§5.1.1 第 3、5 步）
4. 内容校验失败 → 4
5. 语义不支持（pkg、非 macOS、架构冲突）→ 7
6. 权限不足（EACCES）→ 5（§5.1.1 第 6 步）
7. 其余（IO、Info.plist 解析失败、自校验、版本非法）→ 1

### 9.4 错误码字符串（--json）

| `error.code` | 对应退出码 | 含义 |
| --- | --- | --- |
| `USAGE` | 2 | 用法错误 |
| `NOT_FOUND` | 3 | 未找到 |
| `VERIFY` | 4 | 校验失败 |
| `CANCELLED` | 5 | 取消 |
| `UNSUPPORTED` | 7 | 不支持 |
| `RUNTIME` | 1 | 其余 |

【必须】与主程序 `EXIT` 常量同名同值（src/core/errors.ts:12）；mup-gen 直接 import 该常量，不复制字面量。

### 9.5 退出码示例

| 命令 | 退出码 | 原因 |
| --- | --- | --- |
| `mup-gen owner/repo` | 0 | 正常生成 |
| `mup-gen owner/repo --tag nope` | 3 | tag 不存在 |
| `mup-gen owner/repo --arch arm64`（资产只有 universal dmg） | 0 | universal 同时满足两种架构 |
| `mup-gen owner/repo --arch arm64`（资产只有 Intel dmg） | 7 | 无 arm64 资产 |
| `mup-gen owner/repo --asset "\.pkg$"` | 7 | 选中 pkg 资产 |
| `mup-gen app Demo.app` | 2 | 缺 `--url` |
| `mup-gen app Demo.app --url http://x/demo.zip` | 7 | http 明文 |
| `mup-gen app Demo.app --url https://x/demo.zip --archive out.zip`（out.zip 已存在） | 1 | 拒绝覆盖 |
| `mup-gen app Demo.app --url https://x/demo.zip --sha256 0000` | 2 | sha256 格式非法 |
| `mup-gen app /tmp/nope.app --url https://x/demo.zip` | 3 | 路径不存在（§5.1.1 第 3 步） |
| `mup-gen app /tmp/notes.txt --url https://x/demo.zip` | 2 | 不以 `.app` 结尾（§5.1.1 第 2 步） |
| `mup-gen app /tmp/Demo.app --url https://x/demo.zip`（缺 `Contents/Info.plist`） | 3 | 不是有效 app bundle（§5.1.1 第 5 步） |

## 10. `--submit` 通道

### 10.1 语义

`--submit <repo-root>` 把生成的 manifest 以「人工贡献」方式放进 mup-packages 的本地 clone。它**不做**网络提交、不开 PR、不 push；只写文件并打印后续 git 命令。

| 项 | 约定 |
| --- | --- |
| 参数形态 | `--submit <path>`，path 是 mup-packages 仓库根（其下必须有 `source/index.json`） |
| 路径校验 | 目录不存在或没有 `source/index.json` → 2（`not a mup-packages checkout`） |
| 与 `--out` 的关系 | 互斥：同时给 → 2。`--submit` 隐含写出，不需要 `--out` |
| 与 `--dry-run` 的关系 | 允许；只打印将写入的路径与内容摘要，不落盘 |

### 10.2 目标目录布局

mup-packages 根下新增 `manual/`（与 CI 生成的 `source/` 并列，互不覆盖）：

```
mup-packages/
├── source/              # CI 自动生成，勿手工编辑
│   ├── index.json
│   ├── manifests/
│   └── upstream.json
└── manual/              # 人工贡献，mup-gen --submit 写入
    ├── index.json
    └── manifests/
        └── <id>.json
```

【必须】`manual/index.json` 结构：

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-07T00:00:00.000Z",
  "packages": [
    { "id": "demo-app", "name": "Demo", "version": "1.2.3", "manifest": "manifests/demo-app.json" }
  ]
}
```

字段与 `source/index.json` 相同但**不含** `download`/`arch`（客户端按需读 manifest）；`packages` 按 `id` 字典序排列，保证 diff 稳定。

### 10.3 写入流程

```
1. 校验 <repo-root>/source/index.json 存在                   否则 2
2. 校验 <repo-root>/manual/manifests/ 存在（不存在则创建）且可写  否则 1
3. 读 <repo-root>/manual/index.json（不存在则视为空，稍后创建）
4. 冲突检查（顺序固定，先命中者决定结果）：
   a. source/index.json 已有同 id -> 1（该 id 由自动源提供；--force 不适用）
   b. manual/manifests/<id>.json 不存在 -> 继续写入
   c. 存在 -> 读入后按 §10.3.1 与待写内容比较：
      - 等价（忽略 provenance.convertedAt 与 upstream.syncedAt）：
          · 未给 --force -> 打印 "Already present: <path>"，退出 0，不写文件
          · 给了 --force -> 重写 manifest 与 index 条目，打印 "Overwrote: <path>" 与 "Updated: <path>"，退出 0
      - 不等价：
          · 未给 --force -> 退出 1，消息列出差异路径并提示 "re-run with --force to overwrite"
          · 给了 --force -> 覆盖 manifest 与 index 条目，打印 "Overwrote: <path>" 与 "Updated: <path>"，退出 0
5. 原子写 manual/manifests/<id>.json
6. 原子写 manual/index.json（插入或替换该条目后按 id 排序）
7. 打印 git 命令（不执行）
```

#### 10.3.1 幂等比较（剥离时间戳）

【必须】「相同」的判定不是逐字节比较，而是规范化后的 JSON 值比较：

| 步骤 | 规则 |
| --- | --- |
| 1 | 两侧都 `JSON.parse`；解析失败的一侧视为不等价（已有文件损坏时不自动修复，`--force` 可覆盖） |
| 2 | 删除 `provenance.convertedAt` 与 `upstream.syncedAt`（对象或键不存在时跳过），不删除其他任何字段 |
| 3 | 按 JSON 值语义递归比较：对象键序无关；数组顺序敏感；`null` 与缺失键视为不同；数字按数值比较 |
| 4 | 差异报告用 JSON Pointer（如 `/artifacts/0/sha256`），最多列 10 条，其余写 `... and N more` |

【必须】剥离时间戳的理由：`convertedAt` 与 `syncedAt` 每次生成都取当前时间（`--now` 可固定，§3.3），逐字节比较会让重复 `--submit` 永远判冲突，幂等不可达。GUI 提交侧采用同一规则（`docs/gui-generator.md` §11.2）。

【必须】比较只用于冲突判定；真正写入的字节仍是当前生成的完整 manifest（含新时间戳）。因此判定「等价」且给了 `--force` 时，写盘后的文件仍会因时间戳不同而与旧文件不同。

【必须】`--dry-run` 与 `--submit` 同用时同样执行本节比较，只打印判定结果（`would write` / `already present` / `would overwrite` / `conflict`），不写文件。

### 10.4 打印内容

```
$ mup-gen app Demo.app --url https://example.com/Demo-1.2.3.zip --archive demo.zip --submit ../mup-packages
Wrote: ../mup-packages/manual/manifests/demo-app.json
Updated: ../mup-packages/manual/index.json

Next steps:
  cd ../mup-packages
  git add manual/
  git commit -m "manual: add demo-app 1.2.3"
  git push origin HEAD:manual/demo-app
  gh pr create --title "manual: add demo-app 1.2.3" --body "Generated by mup-gen 0.1.0"
```

【必须】分支名固定为 `manual/<id>`；新建时提交信息模板为 `manual: add <id> <version>`，覆盖时（`--force`）为 `manual: update <id> <version>`；PR 标题同提交信息。覆盖场景的 stdout 为 `Overwrote: <path>` 与 `Updated: <path>`，`Next steps` 同新建（提交信息换成 `manual: update`）。

### 10.5 与自动源的合并规则

| 规则 | 行为 |
| --- | --- |
| id 仅出现在 manual | 客户端可安装 |
| id 同时出现在 source 与 manual | manual 优先，stderr 警告 `id <id> shadowed by manual/` |
| id 仅出现在 source | 正常 |
| manual manifest 校验失败 | 客户端跳过该条并警告，不影响 source 内其他包 |

【必须】该合并规则由客户端 `src/repo/source-index.ts` 实现；mup-gen 只负责写入，不改变客户端逻辑（N8）。

### 10.6 安全约束

1. `--submit` 的 manifest 必须先通过 §8 自校验；校验失败不写任何文件；
2. 不写入 `source/` 下任何路径；
3. 不写入下载的二进制、解包中间产物、临时目录内容；
4. 不自动 commit/push；不读取或写入 git 凭据；
5. `manual/index.json` 更新只保留 `schemaVersion`/`generatedAt`/`packages` 三个键，其余键原样保留（若有）。

### 10.7 `--push` 通道（直推源仓库）

`--push <owner/repo>` 生成后直接把 manifest（与索引）提交到目标仓库的 `--push-branch`，**不 clone、不建分支、不开 PR**。它面向自己维护的源（例如 `Melieahs/mup-personal`），一次生成一次 commit；公共源贡献仍走 `--submit` + PR。

| 项 | 约定 |
| --- | --- |
| 默认仓库 | `--push` 的值必填；内部常量 `DEFAULT_PUSH_REPO = 'Melieahs/mup-personal'` 只作为未传 repo 时的兜底（CLI 层总是显式校验） |
| 默认分支 | `main`；分支不存在 → 3 |
| 默认目录 | `manifests`；manifest 写到 `<dir>/<id>.json` |
| 索引文件 | `<dir>/../index.json`（即默认布局下的 `index.json`）；`--no-index` 跳过 |
| 凭据 | `MUP_GITHUB_TOKEN` → `~/.mup/credentials.json`（0600，`{"github":{"token":"…"}}`）→ 都没有则 5，提示如何配置；token 不打印、不落日志 |
| 幂等 | 远端已有同 id manifest 且与本次内容等价（剥离 `provenance.convertedAt`/`upstream.syncedAt`，规则同 §10.3.1）→ 打印 `Already present` 并退出 0，不写任何东西 |
| 冲突 | 内容不等价且未给 `--force` → 1，提示 `re-run with --force`；给了 `--force` 才覆盖 |
| `--dry-run` | 只做本地校验并打印将提交的文件列表，**不联网、不需要 token** |
| 远端写操作 | 只用 Git Data API：blob → tree（`base_tree`=当前分支树）→ commit（父提交=当前分支头）→ PATCH ref（`force:false`）。非快进失败即 1，不自动重试、不 force push |

【必须】索引更新规则（`nextSourceIndex`）：

1. 读现有 `index.json`（404 视为空）；只接受 `schemaVersion:1` 与 `packages` 数组；
2. 同 id 条目整条替换为 `{ id, name, version, manifest: "<dir>/<id>.json" }`，其余条目原样保留（含其额外键）；
3. `packages` 按 `id` 字典序排序，保证 diff 稳定；
4. 顶层只写 `schemaVersion` 与 `packages`，**不写 `generatedAt`**（由源仓库的 `build-index` workflow 重建时补齐）。

【必须】单次 push = 单次 commit：manifest 与 index 的 blob 放进同一棵树、同一个 commit、一次 ref 更新；任一步失败都不留下半成品（远端不存在「只更新了一个文件」的中间态）。

输出（人类可读）：

```text
Pushed demo-app 1.2.3 to Melieahs/mup-personal@main
  create manifests/demo-app.json
  update index.json
Commit: https://github.com/Melieahs/mup-personal/commit/<sha>
```

`--json` 时 `data` 为 `{ manifest, pushed, warnings }`，其中 `pushed` 含 `dryRun/repo/branch/dir/files/alreadyPresent?/commitSha?/commitUrl?`。

## 11. 实现约定

### 11.1 文件布局（按 t50/t51 实现对齐）

实际模块目录为 `src/generator/`（12 文件），构建并入主 `npm run build`（tsc 全量），无独立 build-gen 脚本：

| 路径 | 职责 |
| --- | --- |
| `bin/mup-gen.mjs` | launcher：`import { main } from "../dist/generator/cli.js"; process.exitCode = await main(process.argv.slice(2));` |
| `src/generator/cli.ts` | 参数解析、模式分派、错误映射、退出码 |
| `src/generator/args.ts` | flag 定义表与校验（与 §3 一一对应） |
| `src/generator/github.ts` | URL 形态识别、owner/repo 解析、API 请求与 404 映射 |
| `src/generator/assets.ts` | 资产筛选、评分排序、format 推断 |
| `src/generator/inspect.ts` | 解包（dmg/zip/tar）、定位 `.app`、读 Info.plist、lipo、流式 sha256 下载计算 |
| `src/generator/generate.ts` | 模式编排：github / 本地 app、`--archive` 打包、checkManifest 自校验封装 |
| `src/generator/id.ts` | §6.1 id 规范化（复用 src/core/id.ts 的断言） |
| `src/generator/naming.ts` | name/version/bundleName 提取与 title-case |
| `src/generator/emit.ts` | manifest 组装、键顺序、序列化、`--out` 原子写 |
| `src/generator/submit.ts` | GitHub REST 提交库（§10.7；CLI 参数接线留后续任务） |
| `src/generator/types.ts` / `index.ts` | 共享类型与门面导出 |

### 11.2 复用与隔离

| 依赖 | 用法 |
| --- | --- |
| `src/core/id.ts` | `isValidId`、`assertValidId` |
| `src/core/version.ts` | `VERSION_PATTERN`、`compareVersions` |
| `src/core/errors.ts` | `EXIT`、`MupError` |
| `src/core/manifest.ts` | `checkManifest`（只用于自校验） |
| `src/platform/exec.ts` | `runCmd`、`commandAvailable` |
| `src/platform/bundle.ts` | `readBundleInfo` 的 plutil 调用方式（mup-gen 另行实现 CFBundleDisplayName 等扩展键） |

【必须】不 import `src/cli/parser.ts`（全局 flag 集不同）、不 import `src/converter/*`、不 import `src/repo/*`；mup-gen 与主程序共享 core，不共享 CLI 与 repo 层。

### 11.3 网络与临时文件

| 项 | 约定 |
| --- | --- |
| HTTP 客户端 | Node 全局 `fetch`；`AbortSignal.timeout(60_000)`；重定向 ≤5 |
| User-Agent | `mup-gen/<version>`；有 `GITHUB_TOKEN`/`GH_TOKEN` 时附 Authorization |
| 限流 | 响应头 `x-ratelimit-remaining: 0` → 1，hint 提示设置 token |
| 下载 | 流式写文件，边写边算 sha256，不整块读入内存 |
| 临时目录 | `fs.mkdtemp(path.join(os.tmpdir(), "mup-gen-"))`；`finally` 中 `rm -rf` |
| 挂载点 | dmg 挂载到临时目录下的 `mnt-<rand>`，`finally` 中 `hdiutil detach -force` |

### 11.4 测试计划

| 用例 | 断言 |
| --- | --- |
实际测试目录为 `tests/generator/`（t50/t51，7 文件 52 项 + submit 15 项）：`args` / `assets` / `cli.app` / `github` / `helpers` / `id` / `inspect` / `naming` + `submit.test.ts`。

【必须】测试不访问公网：GitHub API 响应、dmg/zip 内容全部用 fixture；GitHub REST 提交用注入 `fetchImpl` 的 mock（`tests/generator/submit.test.ts`）。

### 11.5 版本与发布

1. `mup-gen --version` 输出版本，取自 `package.json.version`；
2. 不随主程序 npm 包发布（N13），构建产物 `dist/gen/` 进 `bin/` 的 launcher 由本机使用；
3. `provenance.converter.version` 写同一版本号。

### 11.6 GUI 生成器（mup-gen.app）

GUI 形态的生成器见 [`docs/gui-generator.md`](gui-generator.md)（SwiftUI 原生实现，t56/t67/t68 交付）：

- **实现边界**：`gui/Sources/MupGenCore` 纯 Swift 无 UI、无 Node（零第三方依赖，与 D6 一致）；GUI 内执行 L1-L13 本地校验子集，完整 V1-V12 由 mup 客户端在 `repo add`/安装期复验——**GUI 产出的 manifest 不因此豁免客户端校验**。
- **字段映射**：M1-M30 由 `ManifestBuilder.swift` 独立重写，与本文 §7 一致；跨实现一致性由「相同输入逐字节相同的 manifest（忽略 `provenance.convertedAt`/`upstream.syncedAt`）」夹具保证（gui-generator.md §3.5、§15.3）。
- **评分口径差异（R3-2 已修）**：GUI 资产评分（`AssetResolver.swift`）与本文 §4.3 的 kindScore 全序**有意不同**——CLI 面向可复现生成，GUI 面向交互式候选列表（保留不合格候选展示）；两端口径差异见 gui-generator.md §8.3 注记。
- **提交通道**：GUI 直接经 GitHub REST 开 PR（`GitHubSubmitter.swift`），幂等/覆盖语义与本文 §10.3.1 一致（等价剥离 `convertedAt`/`syncedAt` → E36；不等价默认停止 → E31，显式勾选覆盖后走 `manual/<id>-<yyyyMMddHHmm>` 分支 + PUT 带 `sha`）；CLI 侧为 `--submit <repo-root>` 写本地工作树 + 打印 git/PR 命令。
- **构建**：`bash scripts/build-gui.sh` → `dist/mup-gen.app`（默认 x86_64、release、ad-hoc 签名）；未签名/未公证为已知限制（P1）。

## 12. 端到端示例

以下示例的期望输出基于 2026-12-07 的 GitHub API 实测数据（alacritty v0.17.0、obs-studio 33.0.3）；网络失败场景另行标注。

### 12.1 示例 A：repo 简写到 stdout

```
$ mup-gen alacritty/alacritty --tag v0.17.0 > /tmp/alacritty.json
$ echo $?
0
$ jq -r "[.id, .version, .artifacts[0].format, .artifacts[0].arch[0]] | join(\" \")" /tmp/alacritty.json
alacritty-alacritty 0.17.0 dmg universal
```

【必须】无 `--out` 时 stdout 只有 JSON；`--tag v0.17.0` 产生的 `version` 为 `0.17.0`（去前导 v）。

### 12.2 示例 B：release 资产直链 + `--json`

```
$ mup-gen "https://github.com/alacritty/alacritty/releases/download/v0.17.0/Alacritty-v0.17.0.dmg" --json \
    | jq -r "\"\(.data.manifest.artifacts[0].sha256) \(.data.manifest.artifacts[0].size)\""
ad8d7de35fb38e43184776cac6dfee05ca325caa0b6639a06a55e54e4b026620 6136240
```

【必须】资产直链模式下 owner/repo/tag 从 URL 解析；sha256 取 `asset.digest`，不需要下载。

### 12.3 示例 C：本地 app + `--archive`

```
$ mkdir -p out
$ mup-gen app ~/build/DemoApp.app \
      --url https://cdn.example.com/Demo-1.2.3.zip \
      --archive out/Demo-1.2.3.zip \
      --id demo-app --out out
archived out/Demo-1.2.3.zip (1234567 bytes, sha256 3f2a...)
Wrote: out/manifests/demo-app.json
$ echo $?
0
```

第一行 `archived ...` 属于 stderr（进度），第二行 `Wrote: ...` 属于 stdout。生成的 manifest 中 `artifacts[0]` 为 `format=zip`、`sha256` 与 `size` 取自 zip。

### 12.4 示例 D：本地 app + `--submit`

```
$ mup-gen app ~/build/DemoApp.app \
      --url https://cdn.example.com/Demo-1.2.3.zip \
      --archive out/Demo-1.2.3.zip \
      --id demo-app \
      --submit ../mup-packages
archived out/Demo-1.2.3.zip (1234567 bytes, sha256 3f2a...)
Wrote: ../mup-packages/manual/manifests/demo-app.json
Updated: ../mup-packages/manual/index.json

Next steps:
  cd ../mup-packages
  git add manual/
  git commit -m "manual: add demo-app 1.2.3"
  git push origin HEAD:manual/demo-app
  gh pr create --title "manual: add demo-app 1.2.3" --body "Generated by mup-gen 0.1.0"
$ echo $?
0
```

### 12.4.1 示例 D2：重复 `--submit`（幂等）

```
$ mup-gen app ~/build/DemoApp.app \
      --url https://cdn.example.com/Demo-1.2.3.zip \
      --sha256 3f2a... \
      --id demo-app \
      --submit ../mup-packages
Already present: ../mup-packages/manual/manifests/demo-app.json
$ echo $?
0
```

再次执行时 `convertedAt`/`syncedAt` 已变，但按 §10.3.1 剥离后与磁盘上的文件等价，故不写文件、退出 0。

```
$ mup-gen app ~/build/DemoApp.app \
      --url https://cdn.example.com/Demo-1.2.3.zip \
      --sha256 3f2a... \
      --id demo-app \
      --force --submit ../mup-packages
Overwrote: ../mup-packages/manual/manifests/demo-app.json
Updated: ../mup-packages/manual/index.json
$ echo $?
0
```

【必须】若两次生成的内容不等价（例如 `--url` 改变），不带 `--force` 时退出 1 并列出差异 JSON Pointer（§10.3.1）；带 `--force` 时按上例覆盖，提交信息改为 `manual: update demo-app 1.2.3`。

### 12.4.2 示例 D3：本地 app + `--push` 直推个人源

```text
$ mup-gen app Demo.app --url https://example.com/Demo-1.2.3.zip --archive demo.zip \
    --push Melieahs/mup-personal --dry-run
Dry run: no files written
Would push demo-app 1.2.3 to Melieahs/mup-personal@main
  create manifests/demo-app.json
  update index.json

$ mup-gen app Demo.app --url https://example.com/Demo-1.2.3.zip --archive demo.zip \
    --push Melieahs/mup-personal
Pushed demo-app 1.2.3 to Melieahs/mup-personal@main
  create manifests/demo-app.json
  update index.json
Commit: https://github.com/Melieahs/mup-personal/commit/abc1234

$ # 再跑一次同一命令：内容等价，不写任何东西
$ mup-gen app Demo.app --url https://example.com/Demo-1.2.3.zip --archive demo.zip \
    --push Melieahs/mup-personal
Already present: Melieahs/mup-personal@main manifests/demo-app.json
```

### 12.5 示例 E：`--no-inspect` 降级

```
$ mup-gen alacritty/alacritty --tag v0.17.0 --no-inspect --out .
warning: --no-inspect: bundleId and os.min are unknown; install verification is limited
warning: --no-inspect: bundleName "Alacritty.app" was inferred from the asset name
Wrote: ./manifests/alacritty.json
$ echo $?
0
$ jq -r ".update.strategy, (.artifacts[0].bundleId // \"absent\")" ./manifests/alacritty.json
managed
absent
```

【必须】`--no-inspect` 不下载资产；alacritty 的资产带 `digest`，故上例 `update.strategy` 为 `managed`；无 digest 的仓库则为 `manual`。

### 12.6 示例 F：pkg 资产被拒绝

```
$ mup-gen owner/repo --asset "\.pkg$"
mup-gen: selected asset is a pkg; mup cannot install it
  reason: N3: pkg artifacts are out of scope for P0
  hint: pick the dmg asset with --asset or --arch
$ echo $?
7
```

### 12.7 示例 G：release 页面 URL

```
$ mup-gen "https://github.com/obsproject/obs-studio/releases/tag/33.0.3" --arch x86_64 \
    | jq -r ".artifacts[0].url"
https://github.com/obsproject/obs-studio/releases/download/33.0.3/OBS-Studio-33.0.3-macOS-Intel.dmg
```

【必须】`--arch x86_64` 时 arm64 单架构资产不 eligible（§4.3.3），故在 Apple(arm64) 与 Intel(x86_64) 之间选中 Intel；若 release 另有 universal 资产，则 universal 评分最高、优先选中。

## 13. 待确认

| 编号 | 问题 | 现状 | 建议 |
| --- | --- | --- | --- |
| Q1 | `mup-packages` 仓库当前**没有** `manual/` 目录，§10 的通道是本文档新提出的约定 | 需仓库侧配合 | 在 mup-packages 建 `manual/{index.json,manifests/}` + README，CI 的 `build-source.mjs` 只写 `source/`，不得清理 `manual/` |
| Q2 | `--submit` 只写本地 clone 并打印 git 命令，不自动开 PR | 已定 | 保持：自动 push/PR 需要凭据与网络，超出生成器职责 |
| Q3 | `provenance.converter.protocol` 的取值：cask 转换器用 `2`，mup-gen 用 `1` | 已定 1 | 语义应统一为「生成器契约版本」；若主程序按 protocol 分派校验规则，需要一份登记表 |
| Q4 | `--no-inspect` 时 `bundleName` 从资产名推断不可靠（如 `OBS-Studio-33.0.3-macOS-Intel.dmg`） | 已定「资产名去扩展名 + `.app`」 | 建议改为：去掉版本号与架构词后取前缀；仍不可靠时退 1 并要求 `--bundle-name` |
| Q5 | `version` 不匹配 `VERSION_PATTERN`（如 `1.2.3 (456)`、`1.2.3b`）一律退出 1 | 已定 | 建议允许提取首个连续 `[A-Za-z0-9._+-]` 片段并写 notes；或保留严格并列入文档 |
| Q6 | 下载资产可达数百 MB（OBS 约 210-222 MB）用于读 Info.plist | 已定下载 inspect | 建议加 `--max-download-mb`（缺省 500），超出退 7 并提示 `--no-inspect` |
| Q7 | 私有仓库需要 `GITHUB_TOKEN`；匿名配额 60 次/小时 | 已定支持环境变量 | 文档化为 P0 外的可选增强；CI 场景应使用 token |
| Q8 | `ditto --sequesterRsrc --keepParent` 的 zip 是否跨机器字节一致（mtime、扩展属性） | 未验证 | `--archive` 只承诺「同机重复打包一致」；不承诺跨机器可复现 |
| Q9 | app 模式无后缀 URL 一律退 2，是否需要 `--format` | 已加（0.9.1，0.10 扩 iso） | `--format dmg\|zip\|tar\|iso` 可覆盖推断；无后缀 URL 仍不带 `--format` 时退 2 |
| Q10 | `description` 的来源与长度（原写「`release.body` 优先、截断 500」，与 N6 矛盾） | 已定：`repo.description` 优先；缺失取 `release.body` 首段、去 Markdown、截断 200 码点（§7.1.1、M5） | 保持；Q11 是 `--asset` 正则，与本条无关 |
| Q11 | `--asset` 用正则，shell 转义在 zsh/bash 差异大（与 `description` 无关） | 已定正则 | 保持正则；文档给出 `--asset "\.pkg$"` 的双引号写法 |
| Q12 | 不同 owner 的同名 repo 归一后仍可能撞 id（大小写、`.` 与 `-`） | §6.1 只保证格式合法 | `--submit` 时对 manual 与 source 索引查重并退 1；纯生成不查重 |
| Q13 | V12 警告（os.min 高于宿主）是否让 `--json` 的 `ok` 为 false | 已定 `ok:true` + warnings | 保持；只有自校验失败才 `ok:false` |
| Q14 | CLI 覆盖时分支名固定 `manual/<id>`（§10.4），远端已有同名分支且历史不同则 `git push` 非快进失败；GUI 侧用 `manual/<id>-<yyyyMMddHHmm>`（`gui-generator.md` §11.2） | 两端口径不一致 | 建议 CLI 覆盖时也用 `manual/<id>-<yyyyMMddHHmm>`，或在 `Next steps` 注释提示先 `git fetch` / 改用新分支名（§10.4） |

## 14. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.3.1 | 2026-12-08 | app 模式新增 `--format dmg\|zip\|tar` 覆盖后缀推断（解决裸下载链接与 CDN 无后缀 URL）；与 `--archive` 同用必须是 zip；§5.6 推断顺序更新；Q9 关闭 | captain |
| v0.3.2 | 2026-12-09 | 新增 iso 容器支持：`--format iso`、资产扩展名/Content-Type 识别 `.iso`、inspect 用 hdiutil 挂载 ISO；`formatRank` 改为 dmg=5、iso=4、zip=3、tar=2、pkg=1 | captain |
| v0.3.0 | 2026-12-08 | 新增 `--push` 直推通道（§10.7）：Git Data API 单 commit 提交 manifest+索引、幂等剥离时间戳、冲突需 `--force`、单 commit、不 force push；§3.4 增 `--push`/`--push-dir`/`--push-branch`/`--no-index`，§3.5 增互斥与 `--dry-run` 前提，§3.6 增 `--push` 失败码，§12.4.2 增示例 D3 |
| v0.2.1 | 2026-12-08 | 按 t59 对齐实现与 GUI（t50/t51/t56/t67/t68）：§11.1 文件布局改为实际 `src/generator/`（12 模块，`src/gen/` 与 `scripts/build-gen.mjs` 旧规划作废）；§11.4 测试目录改为实际 `tests/generator/`；新增 §11.6 GUI 生成器（mup-gen.app）交叉引用与实现边界（L1-L13 vs 客户端 V1-V12、评分口径差异 R3-2、提交通道对照） |
| v0.2.0 | 2026-12-07 | 按 t52 复审 F1/F2/F4 统一规格：§10.3/§10.3.1 幂等改为剥离 `provenance.convertedAt` 与 `upstream.syncedAt` 后深比较，定义 `--force` 覆盖 manual manifest 的语义与 `manual: update` 提交信息；§7.1.1 统一 description 为 `repo.description` 优先、`release.body` 首段去 Markdown 截 200 码点（M5、N6、Q10）；新增 §5.1.1 app 路径判定顺序与退出码（2/3/2/3/5/1），同步 §3.4、§3.6、§9.1、§9.2、§9.3、§9.5、§11.4 |
| v0.1.1 | 2026-12-07 | 按 `src/core/manifest.ts` 实况修正 §8.2：V1 改为 JSON 可解析、V4 改为非空、V7 改为 sha256 格式、V10 改为 type=pkg（仅 install）、V11 改为 arch（仅 install）；表增退出码与代码行号两列并补「核对证据」；同步修正 §3.2、§4.6、§5.2.1、§5.5、§8.1 中错位的 V 规则引用 |
| v0.1 | 2026-12-07 | 初版：github 与 app 两模式、资产筛选、digest 优先、Info.plist 与 lipo、M1-M30 映射、V1-V12 自校验、退出码 0/1/2/3/4/5/7、`--submit` 通道、实现约定与 7 个端到端示例 |
