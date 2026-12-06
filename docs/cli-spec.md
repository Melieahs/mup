# mup CLI 规格 v0.1

> 状态：草案，随实现更新。所有命令在 P0/P1 阶段实现；标 `P2` 的命令后续版本提供。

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

颜色策略：仅当 stdout 是 TTY、未设置 `NO_COLOR`、且未传 `--no-color` 时启用。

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

## 2. 命令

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

升级已安装应用。

```
mup upgrade [package...] [--repo <name>] [--dry-run] [--yes] [--no-backup]
```

- 无参数：升级全部可升级应用（尊重 hold 状态与 `update.strategy`）。
- 升级前按 D4 备份旧版本；失败自动回滚。
- 自更新应用（`strategy: self`）跳过并提示“由应用自身更新”。
- 版本判断以磁盘上 Bundle 的实际版本为准，不看安装记录里的旧版本。
- 签名身份（TeamID）变化时阻断，除非显式 `--allow-signature-change`。

输出：

```
Calculating upgrade... Done
The following packages will be upgraded:
  firefox   141.0.3 -> 142.0
  vlc       3.0.20  -> 3.0.21
2 upgraded, 0 newly installed, 0 to remove.
```

### 2.3 mup install

安装应用。

```
mup install <package>[@version]... [--force] [--no-quarantine] [--repo <name>] [--dry-run] [--yes]
```

- 已安装且版本相同：提示“已安装，使用 --force 重装”，成功退出码 0。
- `@version` 指定历史版本（P1；P0 只支持最新）。
- `--force`：重装或显式降级。
- 缺省安装到 `~/Applications`，可用 `config.json` 的 `install.dir` 覆盖。
- 安装前校验：SHA-256（有则校验）、签名、公证；quarantine 默认保留（见 D3）。
- `--repo <name>`：指定从哪个源安装，用于多源同名冲突。
- pkg 类型：报错 `unsupported`，退出码 7（见 D2）。

### 2.4 mup remove

卸载应用本体及 mup 管理记录，**不触碰用户数据**。

```
mup remove <package>... [--dry-run] [--yes]
```

- 只删除 `uninstall.bundleIds/paths` 声明的内容与安装记录。
- 若应用正在运行，提示先退出；`-y` 时尝试优雅退出（Cask `quit` 语义）。
- 不删除 `~/Library/Preferences`、缓存、文档等用户数据。

### 2.5 mup purge

在 remove 基础上，清理 Manifest 明确声明的应用数据。

```
mup purge <package>... [--dry-run] [--yes] [--keep-user-data]
```

- 先列出将删除的每个路径（展开 `~` 与通配符），确认后执行。
- 默认移入废纸篓（可恢复），`purge.trash=false` 的条目按声明直接删除。
- `--keep-user-data`：只做 remove，给出“数据仍保留在”清单。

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

列出已安装应用。

```
mup list [--upgradable] [--orphaned] [--json]
```

- 默认读取磁盘上的 Bundle 校验是否存在，状态列显示 `installed / upgradable / held / missing / orphaned`。
- `missing`：记录存在但应用已被用户删除。
- `orphaned`：应用在磁盘但安装记录丢失（只列出，不自动接管）。

输出：

```
Package   Version   Status       Source
firefox   141.0.3   upgradable   official
vlc       3.0.20    installed    official
ghostty   1.0.0     held         official
```

### 2.9 mup autoremove

清理旧版本备份、中断残留和不再需要的临时文件。

```
mup autoremove [--dry-run] [--yes]
```

- 按 D4 保留策略清理 `backups/`；清理下载缓存中的孤儿文件。
- 默认交互确认，列出总释放空间。

### 2.10 mup clean

清理下载缓存。

```
mup clean [--yes]
```

- 只清 `cache/`，不动索引与安装记录。

### 2.11 mup hold / mup unhold

暂停 / 恢复指定应用的包管理器升级。

```
mup hold <package>...
mup unhold <package>...
```

- 状态写入 `state/installed.json` 的 `hold: true`。
- 被 hold 的应用出现在 upgrade 的跳过列表并说明原因。

### 2.12 mup doctor

检查环境与配置。

```
mup doctor [--json]
```

检查项：数据目录可写、网络与源可达、磁盘空间、`hdiutil`/`codesign`/`spctl` 可用、Gatekeeper 状态、quarantine 处理开关、转换器安装与版本、各源状态（ok/error/disabled）、索引与磁盘安装记录的一致性。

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
