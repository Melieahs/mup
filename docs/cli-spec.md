# mup CLI 规格 v0.3

> 状态：随实现更新。P0 全部命令、P1 阶段一命令（upgrade、hold/unhold、clean、autoremove、list --upgradable）与 v0.5.0 命令（purge、doctor）已实现；§2.15 converter、§2.16 contribute 为规划（描述保留为设计目标）。已实现命令的最终用法以 `mup help <cmd>` 为准；本版已将 P1 阶段一相关差异对齐实现并在小节内注明；原 v0.3 的终端启动器（launcher shim）已在 0.3.1 撤销（见 §2.3 注记与 docs/decisions.md D17）。

## 1. 全局约定

### 1.1 语法

```
mup <command> [arguments] [flags]
```

命令名与 APT 对齐，日常操作扁平、无子命令嵌套（软件源管理除外）。

### 1.2 全局 flag

| Flag | 说明 |
|------|------|
| `-y, --yes` | 对所有确认提示回答“是”（非交互脚本用） |
| `--dry-run` | 只展示将要执行的动作，不做任何修改 |
| `--json` | 输出机器可读 JSON（所有命令支持；此时抑制人类可读文字与颜色） |
| `-v, --verbose` | 增加日志（可重复：`-vv` 输出系统命令调用） |
| `-q, --quiet` | 只输出错误 |
| `--no-color` | 禁用颜色（等价于 `NO_COLOR=1`） |
| `-h, --help` | 显示帮助 |
| `--version` | 显示 mup 版本 |

颜色策略：仅当 stdout 是 TTY、未设置 `NO_COLOR`、且未传 `--no-color` 时启用。

实现注记（v0.2）：`--version` 为全局 flag（v0.1 表中缺）；`-v` 的 `-vv` 系统命令日志为规划项，尚未实现。

### 1.3 环境变量

| 变量 | 说明 |
|------|------|
| `MUP_ROOT` | 覆盖数据目录（默认 `~/.mup`），测试与多环境用 |
| `NO_COLOR` | 标准约定，禁用颜色 |
| `HTTPS_PROXY` / `https_proxy` | 下载与索引同步使用的代理 |

### 1.4 退出码

| 码 | 含义 |
|----|------|
| 0 | 成功（含“已是最新/无事可做”） |
| 1 | 通用运行时错误 |
| 2 | 用法错误（未知命令、参数缺失、互斥 flag） |
| 3 | 未找到包 / 未安装 / 源不存在 |
| 4 | 网络、下载、校验（SHA-256/签名）失败 |
| 5 | 用户取消，或权限不足 |
| 6 | 锁冲突（另一个 mup 实例正在操作） |
| 7 | 不支持的操作（如 pkg 安装、不支持的 Cask 特性） |
| 10 | 部分成功（批量操作中部分失败；失败项在 stderr 列出） |

实现注记（v0.2）：多包批量命令（install/upgrade/hold/remove）中单个包失败按其单包错误码退出（实测 `upgrade <不存在包>` 为 3），逐包结果在 `data.failed`（`--json`）与 stderr 列出；退出码 `10` 目前未由实现产出。`data.failed` 每项为 `{id, code, message, reason?, hint?}`（v0.9.1 起保留上游 MupError 的 reason/hint，并在 stderr 逐行打印 `reason:`/`hint:`）。另：pkg artifact 在索引构建阶段即被过滤（manifest 校验 reason `pkg artifacts are not supported`），`install` 对 pkg 包报 not found（退出码 3）而非 7，与 v0.1 §2.3 的描述不同（见 §2.3 实现注记）。

## 2. 命令

> **实现状态（v0.5.0 对齐）**：已实现——update / install / remove / purge / upgrade / hold / unhold / clean / autoremove / list（含 --upgradable）/ show / search / version / help / doctor / repo（本地 path、https URL、个人源 https 仓库、GitHub tap 简写；内网明文 http artifact 安装确认即放行）。未实现（描述保留为设计目标）——§2.15 converter、§2.16 contribute。已实现命令的输出样例均来自隔离环境实测（docs/p1-test-report.md，v1.1）。

### 2.1 mup update

同步软件源索引，更新本地 Manifest 数据库。

```
mup update [repo...] [--force] [--reconvert]
```

- 无参数：同步所有启用的源。
- 只拉索引与 Manifest，**不安装、不升级**。
- 索引带 ETag/Last-Modified，未变化则跳过；`--force` 强制全量。
- 失败时保留上一份可用索引，并报告哪个源失败（不阻塞其他源）。
- Cask 源：上游 commit 或转换器版本变化时自动重新转换；`--reconvert` 强制全部重转。

输出：

```
Hit:1 official https://repo.mup.dev/official
Get:2 extra https://example.com/mup-repo (index)
Reading package lists... Done
```

### 2.2 mup upgrade

升级已安装应用。（已实现，P1 阶段一；用法与输出按 docs/p1-test-report.md 实测对齐）

```
mup upgrade [pkg...] [--repo <name>] [--no-backup] [--allow-signature-change] [--dry-run] [--yes]
```

- pkg 省略时升级全部可升级应用（尊重 hold 状态与 `update.strategy`）；端到端报告实测的是单包路径。
- `pkg@version`：按 install 相同的规则匹配当前版本或归档版本（归档位于源的 `/archive`，见 §2.3）；匹配则升级（或降级）到该版本并 pin（`hold: true` + `requestedVersion`），不匹配 exit 3 并列出可用版本。带 `@version` 时忽略该包的 held / pinned 跳过；升级完成后输出 `note: <id> is pinned at <to> (run "mup unhold <id>" to allow automatic upgrades)`。
- 每个包升级前把旧 bundle 备份到 `$MUP_ROOT/backups/<id>/<version>/`；`--no-backup` 跳过长期备份（升级失败时旧 bundle 仍会保留，不丢旧版本，实测 K-04'）。
- 失败自动回滚：恢复旧版本 bundle 与安装记录（实测坏 SHA-256 → exit 4 + `warning: restored the previous version of <id>`）。
- 升级成功保留旧版本备份；`mup autoremove` 负责清理不再对应已装版本的备份。
- 跳过策略（note 提示，exit 0）：held（`note: <id>: held at <ver> (run "mup unhold <id>" to allow upgrades)`）、pinned（`@version` 安装的包：`note: <id>: pinned at <ver> (...)`）、`update.strategy: self`（应用自身更新）、`update.strategy: disabled`、索引中不存在（`note: <id>: not in the package index`）。
- 版本判断以磁盘上 Bundle 的实际版本为准；磁盘版本与记录不一致时以磁盘版本为准并给出 note；磁盘版本含 `/` 等不安全字符时拒绝升级（`error: refusing to upgrade <id>: unsafe version ...`，exit 1）。
- 签名身份（TeamID）变化时阻断该包，`--allow-signature-change` 显式覆盖；该路径未做端到端实测（缺真实签名样本，见 p1-test-report AC6），行为按实现与单测。

输出（实测）：

```
Calculating upgrade... Done
The following packages will be upgraded:
  hello-cli   1.0.0 -> 2.0.0
Upgrading hello-cli (1.0.0 -> 2.0.0)...
1 upgraded, 0 newly installed, 0 to remove.
```

`--dry-run` 打印计划并输出 `Dry run: nothing was changed.`，零写入。`--json`：`data = {upgraded: [], skipped: [{id, reason}], failed: [{id, code, message, hint}], dryRun}`（部分失败时 `ok` 仍为 true，见 §1.4 注记）。

### 2.3 mup install

安装应用。

```
mup install <package>[@version]... [--force] [--no-quarantine] [--repo <name>] [--dry-run] [--yes]
```

- 已安装且版本相同：提示“已安装，使用 --force 重装”，成功退出码 0；写成 `<package>@<version>` 且版本与已装版本一致时还会写入 pin（见下）。
- `<package>@<version>` 指定版本：先与源索引中的当前版本比较（`compareVersions` 相等即匹配），匹配则直接安装该版本；不匹配时查源的归档。
- 归档（archive）：源路径 / URL 以 `/source` 结尾时，归档基址为把末尾 `/source` 换成 `/archive`；`archive/index.json` 列出每个包可用的历史版本，manifest 位于 `archive/manifests/<id>/<version>.json`。归档索引与 manifest 缓存到 `$MUP_ROOT/repos/<name>/archive-index.json` 与 `.../archive/manifests/<id>/<version>.json`，二次安装不再重复下载。
- 指定版本安装成功即记为 pin：`installed.json` 写入 `hold: true` 与 `requestedVersion`。不带 `@version` 的 `upgrade` 跳过 pinned 包（`note: <id>: pinned at <ver> (run "mup unhold <id>" to allow upgrades)`）；`mup unhold <id>` 解除。`@latest` 等价于不写版本，不 pin。
- 版本不可用（包未安装时；已安装时先报 `already installed` 并 exit 1）：exit 3，消息形如 `package "<id>" version <v> is not available; source "<name>" has <可用版本...>`，列出当前版本与归档版本（最多 10 个），提示去掉 `@version` 或用 `mup upgrade <id>@<version>`。
- 源不支持归档（路径 / URL 不以 `/source` 结尾）且请求的不是当前版本：给出 `warning: ... has no version archive; only the current version <v> can be installed`，并按版本不可用 exit 3。
- 非法 `@version` 语法（空版本、多个 `@`、以 `@` 开头、版本不是合法版本）：exit 2。
- `--force`：重装或显式降级。
- 缺省安装到 `~/Applications`，可用 `config.json` 的 `install.dir` 覆盖。
- artifact 接受 https:// 与 file://；个人源使用明文 http（如内网 CDN）时，`install`/`upgrade` 会在确认提示中列出明文下载地址，回答 `y` 即放行（`-y`/`--json` 视为确认），回答 `n` 或 stdin 关闭则以退出码 5 取消；需要完全非交互时可在 `config.json` 设置 `security.allowInsecureHttp: true`。无论哪种方式 sha256 校验不变。
- 安装前校验：SHA-256（有则校验）、签名、公证；quarantine 默认保留（见 D3）。
- `--repo <name>`：指定从哪个源安装，用于多源同名冲突。
- pkg 类型：索引构建阶段即被过滤（manifest 校验 reason `pkg artifacts are not supported`），`install` 报 not found，退出码 3。实现注记（v0.2）：v0.1 的「`unsupported`/退出码 7」为设计目标，`install` 的 UNSUPPORTED 分支当前不可达（实测 t25 E-11）。

#### 终端启动器（launcher）与 bin.dir（已撤销）

> **已撤销（0.3.1，decisions.md D17）**：v0.3 曾在 install 成功后于 `bin.dir`（默认 `~/.local/bin`）生成与包 id 同名的终端启动器 shim（`exec /usr/bin/open <已装 .app> "$@"`），因与部分应用自带的 CLI 替身（同样放在 ~/.local/bin）冲突而于 0.3.1 整体移除。0.3.1 起 install/remove/upgrade 不再创建或清理 shim，config 的 `bin` 键与 `installed.json` 的 `launcher` 字段一并移除（坏 `bin.dir` 值也不再报 corrupt config）。需要启动已装应用时，用 `open <app>` 或应用自带的 CLI。

### 2.4 mup remove

卸载应用本体及 mup 管理记录，**不触碰用户数据**。

```
mup remove <package>... [--dry-run] [--yes]
```

- 只删除 `uninstall.bundleIds/paths` 声明的内容与安装记录。
- 若应用正在运行，提示先退出；`-y` 时尝试优雅退出（Cask `quit` 语义）。
- 不删除 `~/Library/Preferences`、缓存、文档等用户数据。
- 实现注记（v0.2）：（实现注记 0.3：原同时清理终端启动器 shim，0.3.1 已撤销 launcher，不再有此行为。）应用正在运行时报 `error: <id> is running (pid ...); quit it and retry`，退出码 1（实测）。

### 2.5 mup purge

在 remove 基础上，清理 Manifest 明确声明的应用数据。（已实现，v0.5.0）

```
mup purge <package>... [--dry-run] [--keep-user-data] [-y|--json]
```

- **app 阶段**与 `mup remove` 完全一致：删除安装记录中的 .app（校验记录路径、应用运行中拒绝）、从 installed.json 移除记录；0.3.1 起终端启动器（launcher shim）已撤销（decisions.md D17），故没有 shim 或 launchctl 派生清理。
- **data 阶段**清理三类路径：`purge.paths`、`uninstall.paths`，以及按已安装 `bundleId` 派生的标准 `~/Library` 数据目录（Application Support、Caches、Containers、HTTPStorages、Logs、Saved Application State、WebKit，及 `Preferences/<bundleId>.plist`）；只处理实际存在的项。
- **安全白名单**：data 路径解析后必须位于 `$HOME` 之下且仅允许 `~/Library/<name>`（至少两级）或以 `.` 开头的隐藏树（如 `~/.config/<name>`），或位于 `/Library/Application Support|Caches|Preferences|Logs` 之下且不等于这些根；`~/Documents`、`~/Desktop`、`~/.ssh`、`~/.zshrc`、`~/Library` 本身、`/System`、`/usr` 等系统位置、相对路径与裸 `~` 一律拒绝（`refusing to purge unsafe path`，退出码 1，零修改）。app 路径保持 `$HOME` 下宽松。
- **通配符**：声明路径含 `*` 或 `?` 直接拒绝（`refusing to purge unsafe path`，退出码 1，Manifest 校验 V9 同样报错），请逐条列出真实路径。
- **realpath 复验**：确认并执行任何修改之前，对每个存在的路径做真实位置复验（含符号链接解析），越界按不安全路径拒绝（退出码 1，零修改）。
- 默认把数据移入 `~/.Trash`（可恢复；basename 重名追加 `YYYYMMDD-HHMMSS` 时间戳）；`purge.trash=false` 的条目按声明直接删除。
- 确认提示逐条列出 app 与 data 路径；回答 `n` 或 EOF 取消，退出码 5，零修改；`-y`/`--json` 视为确认。
- **中断恢复**：确认后 data 阶段开始前，计划写入 `$MUP_ROOT/state/purge-pending.json`，全部数据路径处理成功后删除；purge 启动时若发现该文件会先补完上次中断的清理（无需再次确认，持锁执行，失败项保留在 journal 供下次重试）。`--dry-run` 不恢复（只输出 `Would resume interrupted purge for <id> (N path(s))`，pending 与数据保留）；`--keep-user-data` 同样不恢复，提示 pending 因该 flag 处于 hold 状态。
- `--keep-user-data`：只做 remove；`--json` 输出中 `data[].action` 为 `kept`（清单同时出现在 `kept` 数组），不移动任何数据。

输出（确认通过后；`--dry-run` 时逐行改写为 `Would trash`/`Would remove`/`Would delete` 且零写入）：

```
The following paths will be purged:
  app  /Users/me/Applications/Foo.app   (foo 1.2.3)
  data /Users/me/Library/Caches/foo
Trashed /Users/me/Library/Caches/foo
Purged 1 package(s); 1 path(s) moved to the Trash, 0 deleted, 0 missing.
```

数据路径逐行动作：`Trashed <path>`（默认）、`Deleted <path>`（trash=false）、`Kept <path>`（--keep-user-data）、`Already missing: <path>`、`Failed: <path>`。

`--json`：`data = {purged: [{id, version, app: {path, action}, data: [{path, action}]}], failed: [{id, code, message, hint?}], kept?: string[]}`；`action` 取值：app ∈ `removed|missing|failed`，data ∈ `trashed|removed|missing|failed|kept`。

退出码：0 全部成功（含无事可做）；1 不安全路径 / Manifest 损坏 / 执行错误；3 包未安装；5 用户取消；10 部分失败（多包操作部分成功）。

### 2.6 mup search

在已同步索引中搜索。

```
mup search [keyword...] [--json]
```

- 匹配包名、显示名、描述、别名；大小写不敏感。
- 索引未同步时提示先 `mup update`。

输出：

```
firefox - Mozilla Firefox (141.0.3)
firefox-developer-edition - Firefox Developer Edition (142.0b)
```

### 2.7 mup show

查看包详情。

```
mup show <package> [--repo <name>] [--json]
```

展示：名称、版本、简介、主页、架构/系统要求、来源（上游 Cask）、安装位置、更新策略、签名信息、unsupported 特性列表。

### 2.8 mup list

列出已安装应用。（已实现；实现注记 v0.2：v0.1 的 `[--orphaned]` 选项未实现——orphaned 是检测/状态，不是筛选选项）

```
mup list [--upgradable] [--json]
```

- 默认列出已安装应用并读取磁盘上的 Bundle 校验是否存在，状态列显示 `installed / upgradable / held / pinned / missing`；直接位于 install.dir 的孤儿 .app 一并提示（orphaned 检测，只列出，不自动接管）。
- `held`：被 `mup hold` 暂停的包，同时 stderr 给 `note: <id> is held at <ver> (run "mup unhold <id>")`。
- `pinned`：被 `install <id>@<version>` / `upgrade <id>@<version>` 固定的包（`hold: true` + `requestedVersion`），同时 stderr 给 `note: <id> is pinned at <ver> (run "mup unhold <id>")`。
- `--upgradable`：只列索引中存在更新版本的包，表头 `Package Installed Available Status Source`；无可升级时输出 `No packages are upgradable.`。

输出（实测）：

```
Package   Version   Status     Source
hello-cli 1.0.0     held       p2v2
```

### 2.9 mup autoremove

清理过期备份与孤儿缓存。（已实现，P1 阶段一）

```
mup autoremove [--dry-run] [--yes]
```

- 删除不再对应已安装版本的 `backups/<id>/<version>/` 备份，以及 cache 中不属于已装包/版本的文件（孤儿缓存）。
- 删除计划在持锁后重建，只用锁内计划。
- 默认交互确认，列出总释放空间；无内容时不取锁直接 `Nothing to remove.`（exit 0，实测）。

输出（实测）：

```
Would free 3.7 KB from 2 backup(s) and 1 cache file(s).   # --dry-run
Freed 3.7 KB from 2 backup(s) and 1 cache file(s).        # -y
Nothing to remove.                                        # 无内容
```

`--json`：`data = {backupsRemoved: [], cacheRemoved: [], freedBytes}`。

### 2.10 mup clean

清理下载缓存。（已实现，P1 阶段一；扫描/统计/删除均在锁内）

```
mup clean [--dry-run] [--yes]
```

- 只清 `cache/`，不动索引与安装记录；cache 目录本身保留。
- 默认交互确认 `[y/N]`；非交互 stdin EOF → `mup: Aborted.`，退出码 5，hint `pass -y to assume yes`（实测）。

输出（实测）：

```
Would free 2.5 KB (1 file(s)).   # --dry-run
Freed 2.5 KB (1 file(s)).        # -y
Nothing to clean.                # 无缓存
```

`--json`：`data = {freedBytes, files}`。

### 2.11 mup hold / mup unhold

暂停 / 恢复指定应用的包管理器升级。（已实现，P1 阶段一，幂等）

```
mup hold <package>...
mup unhold <package>...
```

- 状态写入 `state/installed.json` 的 `hold` 字段。
- 幂等：重复 hold/unhold 输出 `<id> <ver> is already held` / `is already unheld` 并计入 unchanged，exit 0。
- 未安装包报 `error: package "<id>" is not installed`，退出码 3。
- 支持 `--dry-run`：打印 `Would hold <id> at <ver>` + `Dry run: nothing was changed.`，不写状态。
- 被 hold 的应用出现在 upgrade 的跳过列表并说明原因。

输出（实测）：

```
$ mup hold self-cli
self-cli 1.0.0 held
1 held, 0 unchanged.
$ mup unhold self-cli
self-cli unheld
1 unheld, 0 unchanged.
```

`--json`：`data = {changed: [{id, version}], unchanged: [], failed: []}`（unhold 同构，`unheld`）。

### 2.12 mup doctor

环境与状态自检（已实现，v0.5.0）。除创建缺失的 `$MUP_ROOT`（检查无法在目录不存在时进行）外只读；`--dry-run` 被全局接受但本就零写入。

```
mup doctor [--json]
```

检查项（每项一行 `[PASS]`/`[WARN]`/`[FAIL]`，格式 `[状态] 名称: detail`，FAIL/WARN 行下可跟 `  hint: ...` 建议）：

- **data directory**：`$MUP_ROOT` 存在、是目录、可写；缺失时自动创建（创建失败 FAIL）。
- **config**：`config.json` 可解析；文件不存在 PASS（使用默认值）；解析/校验失败 FAIL（detail 带 JSON.parse/校验原因）。
- **sources**：每个已配置源一行。本地原生源 `index.json` 缺失/损坏为 FAIL（`mup update` 也无法恢复）；https 源不可达（5s 超时）只 WARN（离线是正常状态）；成功时 PASS 并报告包数。
- **lock**：无锁 PASS；陈旧锁（pid 不存活）WARN 并建议删除；活动锁 PASS 并显示持有 pid 与命令。
- **disk space**：安装盘剩余空间低于 2 GiB 时 WARN。
- **tools**：`hdiutil`/`codesign`/`spctl`/`plutil` 全部可用 PASS；缺失 WARN（列出缺哪些）。
- **installed state**：installed.json 与磁盘一致性；记录对应的 .app 缺失 FAIL；`install.dir` 中存在非 mup 管理的 bundle 时仍 PASS，仅附注 `N bundle(s) ... are not managed by mup`（检测提示，不是错误）。
- **cache**：缓存目录大小（只报告，不清理，清理用 `mup clean`）。

输出样例：

```
[PASS] data directory: /Users/me/.mup
[PASS] config: parsed /Users/me/.mup/config.json
[PASS] main: https index.json reachable (3178 package(s))
[PASS] lock: no lock file
[PASS] disk space: 348.2 GB free
[PASS] tools: hdiutil, codesign, spctl, plutil found
[PASS] installed state: 3 record(s) OK
[PASS] cache: 0 B
8 passed, 0 warnings, 0 failed
```

末行汇总 `<N> passed, <N> warnings, <N> failed`。

退出码：存在任一 FAIL → 1，否则 0。

`--json`：`data = {checks: [{name, status, detail, hint?}], summary: {pass, warn, fail}}`。

### 2.13 mup version

```
mup version [--json]
```

输出 mup 版本、Node 版本、数据目录。

### 2.14 mup repo

软件源管理。

```
mup repo list
mup repo add <name-or-url> [--kind native|cask] [--priority <n>] [--force]
mup repo remove <name>
```

- **Tap 简写**：`mup repo add deskflow/tap` 自动解析为 `https://github.com/deskflow/homebrew-tap`；若名称已以 `homebrew-` 开头则不重复添加；含 `://` 或 `git@` 的输入视为完整 Git URL，可直接使用非 GitHub 仓库。
- **自动类型检测**：根目录有 `index.json`/`manifests/` → 原生 mup 源；有 `Casks/` 或 `*.rb` → Cask 源；都不是 → 报错并回滚。
- `--kind`：强制指定 `native` 或 `cask`（跳过检测）。
- `--priority`：越大越优先，用于多源同名冲突；官方源默认 100，第三方默认 50。
- **Cask 源缺少转换器时自动安装**（等同 `mup converter install cask`）；安装失败则中止添加，不留半成品源。
- 本地源名规范化为 `<owner>/<name>`。
- **个人源**：`mup repo add https://raw.githubusercontent.com/<owner>/<repo>/main` 可注册任意满足原生源布局（`index.json` + `manifests/`）的 https 仓库；artifact 可另行托管（公共 https、自建对象存储或内网 CDN）。
- 明文 http artifact：安装确认时列出下载地址，回答 y 放行（-y/--json 视为确认）；非交互环境可设 `security.allowInsecureHttp: true` 持久放行；取消（n/EOF）退出码 5。sha256 仍强制校验，安装时 stderr 打印 warning。
- `repo add` 成功后自动执行一次该源同步。
- `repo list` 输出：名称、类型、URL、优先级、状态（ok/error/disabled）、最近同步时间。
- `repo remove` 只删本地副本与索引；已安装应用记录中的来源变 missing，升级时提示选择。

### 2.15 mup converter

可选转换器管理（Cask 转换器由官方源工具通道分发，见 D9）。

```
mup converter list
mup converter install cask [--version <v>]
mup converter remove cask
```

- `list`：显示可用与已安装的转换器、版本、协议版本、路径。
- `install`：从官方源 `tools/index.json` 下载对应架构的二进制，校验 SHA-256（与签名），安装到 `~/.mup/tools/`。
- `remove`：删除工具目录与注册记录；不影响已安装应用与已转换的 Manifest。
- 转换器以子进程运行，超时 60s/源；失败只标记该源为 `error`，保留上次成功的 Manifest。

### 2.16 mup contribute

> **实现状态（0.6.0 对齐）**：本节为规划（描述保留为设计目标）。在 `mup contribute` 主命令落地前，该流程由独立生成器 CLI `mup-gen` 承担：GitHub release / 本地 app 生成 manifest 并自校验（[`docs/manifest-generator.md`](manifest-generator.md)），`--submit` 写入 mup-packages `manual/` 后走 PR 通道（[`docs/submit-channel.md`](submit-channel.md)）。注意 `mup-gen` 的 token 顺序与下文不同：`MUP_GITHUB_TOKEN` 环境变量 → `~/.mup/credentials.json` 的 `github.token` → 无则退出码 5（不读 Keychain）。

把本地已转换并校验的 Manifest 提交到自己维护的官方源仓库（个人使用模式，无人工审核，见 D11）。

```
mup contribute <package>... [--repo <name>] [--allow-unsupported] [--dry-run]
```

- 定位 Manifest：`--repo` 指定源；否则唯一匹配则使用；多源冲突时报错要求 `--repo`。
- 校验：schema、必填字段、SHA-256 格式、URL scheme、架构、安装位置；含 `unsupported` 项默认拒绝（`--allow-unsupported` 强制）。
- 通过 GitHub API 查询官方仓库：不存在 → 创建；已存在 → 版本/内容有变化才更新，相同则跳过。
- 用 Git Data API 以一次 commit 更新 `manifests/<id>.json` 与 `index.json`，保证索引一致。
- **仅在用户主动执行时发生**；install/update/upgrade 绝不自动贡献。
- 凭据只在需要时读取：Keychain（`mup.github.token`）→ `~/.mup/credentials.json`（0600）→ `MUP_GITHUB_TOKEN` 环境变量；不打印、不落日志。
- 输出：提交结果、commit URL、变更摘要。

### 2.17 mup help

```
mup help
mup help <command>
```

## 3. 输出约定

- 人类可读输出模仿 APT 的紧凑风格，关键动作一行一个，失败信息进 stderr。
- `--json` 时输出单个 JSON 对象，结构按命令固定（后续补充 JSON schema），至少包含 `{ "ok": boolean, "command": string, "data": {...} }`。
- 下载进度：TTY 下显示百分比，非 TTY 下每 10% 一行或静默。
- 所有错误信息包含：问题、原因、建议动作。
