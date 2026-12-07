# mup — Mac Universal Packages

一个面向 macOS 的原生应用包管理器：APT 式操作体验，内部使用自有 JSON Manifest，不依赖 Homebrew / MacPorts / Nix 运行。

## 当前状态

**当前版本 0.5.0**（P0 于 v0.1.0 交付并验证），**v0.2 新增**：HTTPS 软件源（`mup repo add <https:// URL>`）、GitHub Cask tap 简写（`mup repo add deskflow/tap`，客户端静态解析 `.rb`）、Cask 转换器 `mup-cask-convert`（Homebrew Cask JSON → mup Manifest，独立零依赖 CLI）与官方源构建（`scripts/build-source.mjs` + GitHub Actions 模板）。**v0.3 新增（P1 阶段一）**：`upgrade`（备份/失败回滚/跳过策略/TeamID 阻断）、`hold`/`unhold`、`clean`、`autoremove`、`list --upgradable`（终端启动器 shim 已在 0.3.1 撤销，见 [docs/decisions.md](docs/decisions.md) D17）。**v0.4 新增**：个人源（GitHub 托管索引 + 任意 artifact 服务器，含内网 HTTP CDN）、明文 http artifact 安装确认即放行（`-y`/`--json` 视为确认；持久信任可用 `security.allowInsecureHttp`，SHA-256 仍校验）、`list` 列宽自适应。**v0.5 已交付**：`purge`（remove 的数据清理超集，见命令表）与 `doctor`（环境与状态自检）；两者含白名单校验、realpath 复验、中断续清 journal 与 `--json` 输出。Manifest V1–V12 校验、zip/dmg 安装、file:// 与 https 下载 + SHA-256 校验、安装状态与并发锁全部可用。单元/集成测试全绿（37 文件 330 项，含 SEA 版本一致性断言，当前以 `npm test` 输出为准），端到端验收已在隔离环境实测（见 [`docs/p0-test-report.md`](docs/p0-test-report.md)、[`docs/p1-test-report.md`](docs/p1-test-report.md)、[`docs/cask-test-report.md`](docs/cask-test-report.md) 与 [`docs/p0-release-notes.md`](docs/p0-release-notes.md)）。

## 安装

### 一行安装（推荐）

```bash
curl -fsSL https://raw.githubusercontent.com/Melieahs/mup/main/install.sh | sh
```

脚本会先尝试下载对应架构的 GitHub Release 二进制（当前为 `mup-<version>-darwin-x64`，运行时不需要 Node）；没有可用二进制时自动回退到从 GitHub 源码构建（需要 Node >= 20 与 npm）。默认安装到 `~/.local/bin/mup`；若该目录不在 `PATH` 中，脚本会打印提示。

> `curl | sh` 会执行远端脚本。介意的话先下载审阅：`curl -fsSLO https://raw.githubusercontent.com/Melieahs/mup/main/install.sh && less install.sh && sh install.sh`。

### 安装脚本参数

在仓库内可直接运行 `./install.sh`：

| 参数 | 行为 |
|------|------|
| （无参数） | 自动：优先下载 Release 二进制，不可用时从源码构建 |
| `--binary` | 强制下载 Release 二进制（要求存在对应架构的 release asset） |
| `--source` | 强制从源码构建（本地 checkout，或下载 GitHub tarball 后构建） |
| `--version <v>` | 指定 Release 版本，如 `--version 0.4.1`（二进制模式） |
| `--dir <path>` | 自定义安装目录（默认 `~/.local/bin`） |
| `--force` | 覆盖已存在且不是 mup 的同名文件 |
| `-h`, `--help` | 显示帮助 |

环境变量：`MUP_INSTALL_DIR`、`MUP_REPO`、`MUP_VERSION`、`MUP_SRC`（本地源码目录）、`MUP_REF`（源码 ref，默认 `main`）。

### 卸载

```bash
rm ~/.local/bin/mup          # 或安装时 --dir 指定的目录
rm -rf ~/.mup                # 可选：安装记录、软件源、缓存与备份
```

### 手动安装 / 开发构建

npm 上的 `mup` 包名已被其他项目占用，因此 mup 不通过 `npm install -g` 分发。克隆仓库后：

```bash
git clone https://github.com/Melieahs/mup.git && cd mup
npm install && npm run build
node dist/mup.js version       # 或 ./dist/mup.js <command>
```

自建单文件二进制（Node SEA，约 80 MB，目前仅 darwin-x64 已实测）：

```bash
npm run build && npm run build:sea
./dist/mup-*-darwin-x64 version
```

二进制为 ad-hoc 签名、未公证；首次运行若被 Gatekeeper 拦截：右键 → 打开，或 `xattr -d com.apple.quarantine <binary>`。

## 环境要求

- **macOS**（用户级安装，无需管理员权限；仅支持 darwin 平台）
- **Node >= 20**（v24 实测）
- 运行时**零第三方依赖**（`package.json` `dependencies: {}`）；仅构建/测试使用 devDependencies（typescript、vitest）
- 系统自带工具：`ditto`、`hdiutil`、`plutil`、`codesign`、`spctl`、`pgrep`

## 构建与运行

```bash
cd mup
npm install        # 安装 devDependencies（首次）
npm run build      # 生成 dist/（tsc；prebuild 会先运行 npm run gen:schema）
node dist/mup.js version   # 验证安装
```

`dist/mup.js` 带 shebang 且可执行，也可以直接 `./dist/mup.js <command>`。日常使用可加别名：

```bash
alias mup="node /path/to/mup/dist/mup.js"
```


## 二进制分发说明

单文件二进制由 [`scripts/build-sea.mjs`](scripts/build-sea.mjs)（Node SEA）生成；CI 工作流 [`.github/workflows/build-binary.yml`](.github/workflows/build-binary.yml) 在 `macos-15-intel` 上构建并上传 artifact `mup-darwin-x64`（手动触发或打 `v*` tag，不自动创建 Release）。`install.sh --binary` 从 GitHub Release 下载与架构匹配的 asset；发布 Release 时同时提供 `.sha256` 校验文件，脚本会在存在时校验。平台：目前仅 darwin-x64 可用，Apple Silicon runner 尚未验证（arm64 本机可用 `--source` 自行构建）。

## 快速上手（本地 file:// 源，完全离线可复现）

```bash
# 1. 准备一个本地源目录（含 index.json 与 manifest）
mkdir -p demo-repo/manifests
cp tests/fixtures/native-basic/HelloZip.zip demo-repo/
# 写 demo-repo/index.json 与 demo-repo/manifests/hello-zip.json（格式见 docs/repo-design.md §3；
# artifact url 用 file://<绝对路径>/HelloZip.zip，sha256 用 shasum -a 256 计算）

# 2. 注册并安装
mup repo add demo "$(pwd)/demo-repo"   # 自动同步索引
mup install -y hello-zip
mup list
mup show hello-zip
mup search hello
mup remove -y hello-zip
```

完整演示（命令 + 真实输出 + 退出码）见 [`docs/p0-release-notes.md`](docs/p0-release-notes.md) §3。

## 安装真实应用（官方源）

官方源是一个由 CI 定期从 Homebrew Cask JSON 同步生成的 https 软件源（仓库规划地址：`github.com/Melieahs/mup-packages`；正式地址以 [`docs/official-source.md`](docs/official-source.md) 为准，发布进度见 [`docs/cask-test-report.md`](docs/cask-test-report.md)）。客户端不需要安装 Homebrew，只认 mup 自己的 JSON Manifest。

```bash
# 1. 注册官方 https 源（名称自动从 URL 派生，也可用 --name 指定）
mup repo add https://raw.githubusercontent.com/Melieahs/mup-packages/main/source
mup update

# 2. 搜索并安装（install 需要网络下载 artifact 并校验 SHA-256）
mup search ghostty
mup install -y ghostty
mup list && mup show ghostty
mup remove -y ghostty
```

> 说明：上面的 URL 就是官方源（`Melieahs/mup-packages` 数据仓库的 `source/`，当前 x86_64 + macOS 26，3,100+ 个可安装包（随上游每日同步变化））。`repo add <url>` 与 `mup update` 只同步 `index.json`（秒级完成）；单个包的 manifest 在首次 `show`/`install` 时按需拉取并缓存到 `~/.mup/repos/<name>/manifests/`。同步失败保留旧副本，`repo.json` 标记 state=error；http 明文 URL 会被拒绝（退出码 7）。
>
> 安装完成后 `mup` 会调用 Launch Services 注册应用；若应用 Info.plist 声明 `LSUIElement`/`LSBackgroundOnly`（菜单栏应用，例如 LocalSend），它按设计不会出现在启动台/「应用程序」，`mup` 会在安装输出里给出 note。`install` 的确认提示默认是 `[Y/n]`（回车即安装），`remove`/`purge` 仍保持 `[y/N]` 安全默认。

### 第三方 Cask tap（无需 Homebrew）

`mup` 可以直接消费 GitHub 上的 Homebrew tap：客户端下载仓库 tarball，静态解析 `Casks/**/*.rb`（不执行 Ruby、不调用 GitHub API），转换成 mup Manifest 后缓存到本地源，之后的 `install/show/update` 与普通源一致。

```bash
# owner/tap 会解析为 github.com/owner/homebrew-<tap>
mup repo add deskflow/tap        # → deskflow-tap（kind=tap）
mup update                       # 重新拉取并转换该 tap
mup search deskflow
mup install -y deskflow
mup remove -y deskflow
```

也接受完整仓库地址：`mup repo add https://github.com/deskflow/homebrew-tap`。解析失败或网络失败会保留上次成功副本并把源标记为 `state=error`；无法静态转换的 DSL（preflight/postflight、未识别的 artifact 等）记录在 Manifest 的 `unsupported` 中。已知限制：只支持 GitHub tap、每次 `update` 全量重转（无增量）、带 SLA 许可协议的 dmg 会自动回答 `Y`（见 [docs/decisions.md](docs/decisions.md) D16）。

### 个人源（自己维护的包）

除官方源与第三方 tap 之外，还可以维护一个完全属于自己的原生源：GitHub 仓库里放 `index.json` + `manifests/<id>.json`，artifact 放在任何可达位置（公共 https、自建对象存储、内网 CDN 均可）。示例仓库：[Melieahs/mup-personal](https://github.com/Melieahs/mup-personal)。

```bash
mup repo add https://raw.githubusercontent.com/Melieahs/mup-personal/main
mup install -y chrome-discrete-gpu
```

artifact 放在内网 HTTP 服务（例如自建 nginx `http://192.168.1.2:8090/artifacts/`）时不需要任何配置：`install` 会把明文下载地址列在确认提示里，回答 `y` 即放行（`-y`/`--json` 同样视为确认）：

```text
The following packages will be installed: chrome-discrete-gpu (158.0.8127.108)
Note: these artifacts are downloaded over plain HTTP (sha256 is still verified):
  chrome-discrete-gpu http://192.168.1.2:8090/artifacts/Chrome-158.0.8127.108-discrete-gpu.zip
 [Y/n]
```

回答 `n`（或 stdin 关闭）取消，退出码 5，不会发起任何下载。需要完全非交互（CI/脚本）时，也可以在 `~/.mup/config.json` 里持久信任：

```json
{
  "schemaVersion": 1,
  "install": { "dir": "~/Applications" },
  "repos": [],
  "security": { "allowInsecureHttp": true }
}
```

两种方式都只放宽 artifact 的传输协议：manifest 仍来自 https（或本地源），下载后仍按 Manifest 的 `sha256` 校验，不匹配即退出码 4；安装时 stderr 会打印一条 `warning: ... downloads over plain HTTP (confirmed at install time)` 提示。内网 CDN 的搭建与文件布局见数据仓库 README。

### 自己生成官方源（发布端）

官方源由 [`scripts/build-source.mjs`](scripts/build-source.mjs) 从 Cask JSON 批量转换生成，输出 mup 原生源布局（`manifests/<id>.json` + `index.json` + `upstream.json` + `conversion-report.json`）：

```bash
cd mup
npm run build
# 联网模式：抓取 Cask JSON API 并转换（CI 用）
node scripts/build-source.mjs --casks --output source --arch x86_64 --macos 26
# 离线模式：转换本地 Cask JSON 文件/目录
node scripts/build-source.mjs --input ./cask-json/ --output source --arch x86_64 --macos 26
```

单个 cask 转换（不需要 build，零依赖独立 CLI）——产物 `install.target` 是相对安装目录的 bundle 名（如 `Ghostty.app`），实际安装位置为 `install.dir`（默认 `~/Applications`）下的该名称：

```bash
node bin/mup-cask-convert.mjs --input cask.json --output ./converted --index
# --input 接受单个 Cask JSON 文件或 *.json 目录；--index 同时写出 index.json
# 可选：--arch/--macos 选变体、--report <path>、--check 只校验不写盘、--now <ISO> 固定时间戳
```

转换规则、变体选择与样本矩阵详见 [`docs/cask-conversion.md`](docs/cask-conversion.md)；GitHub Actions 定时同步工作流（只提交变化）位于数据仓库 [Melieahs/mup-packages](https://github.com/Melieahs/mup-packages) 的 `.github/workflows/sync-casks.yml`（clone 公开的 mup 仓库取转换器，逐日运行）。

## 命令

| 命令 | 说明 | 示例 |
|------|------|------|
| `version` | 打印 mup / Node / 数据目录版本 | `mup version` |
| `help [cmd]` | 帮助 | `mup help install` |
| `update [repo...]` | 同步已注册源的索引（读本地 index.json 合并） | `mup update` |
| `install <pkg>...` | 安装（提示默认回车即装 `[Y/n]`、SHA-256 校验，zip/dmg；完成后注册 Launch Services） | `mup install hello-zip` |
| `remove <pkg>...` | 卸载（只删 .app 本体与记录） | `mup remove -y hello-zip` |
| `purge <pkg>...` | remove 的数据清理超集：先按 remove 删 .app 本体，再按 manifest 清理声明数据（`purge.paths`/`uninstall.paths` + bundleId 派生的标准 `~/Library` 目录）；默认移入废纸篓，声明路径白名单校验，`--dry-run` 预演，`--keep-user-data` 只删本体 | `mup purge -y hello-zip` |
| `upgrade [pkg]...` | 升级已安装包（先备份到 `backups/<id>/<version>`，失败自动回滚；held / self 更新 / disabled 跳过并说明；TeamID 变化阻断） | `mup upgrade hello-zip --dry-run` |
| `hold <pkg>...` / `unhold <pkg>...` | 暂停 / 恢复该包的 mup 升级（幂等；状态记入 installed.json） | `mup hold hello-zip` |
| `clean [--dry-run]` | 清空下载缓存 `cache/`（不动索引与安装记录） | `mup clean` |
| `autoremove [--dry-run]` | 清理过期备份（不再对应已装版本）与孤儿缓存 | `mup autoremove` |
| `list [--upgradable]` | 列出已安装包（状态列 installed/upgradable/held/missing + orphaned 检测）；`--upgradable` 只列有新版本的包 | `mup list --upgradable` |
| `show <pkg>` | 包详情（多源聚合） | `mup show hello-zip` |
| `search [kw...]` | 关键词搜索（id/name/description） | `mup search hello` |
| `repo add <name> <path>` | 注册本地 / file:// 源（自动同步索引） | `mup repo add demo ./demo-repo` |
| `repo add <url> [--name n]` | 注册 https:// 原生源（名称可从 URL 派生） | `mup repo add https://example.org/source --name main` |
| `repo add <owner>/<tap>` | 注册 GitHub Cask tap（客户端静态转换，`--name` 可覆盖自动名） | `mup repo add deskflow/tap` |
| `repo list` | 列出源与同步状态 | `mup repo list` |
| `repo remove <name>` | 移除源（保留已安装记录） | `mup repo remove demo` |
| `doctor [--json]` | 环境与状态自检：数据目录、config、各源可达性、锁、磁盘空间、外部工具、installed.json 与磁盘一致性、缓存大小；任一 FAIL 退出码 1 | `mup doctor` |

`purge` 与 `remove` 的数据边界：`remove` 只删 .app 本体与安装记录；`purge` 在此之上按 manifest 声明（`purge.paths` / `uninstall.paths`）与 bundleId 派生的标准 `~/Library` 目录清理应用数据，默认移入废纸篓可恢复，且所有路径经过安全白名单校验（`~/Library/**`、`~/.config/**` 等隐藏目录、`/Library` 四个子根），绝不触碰 Documents/Desktop 等用户文件。

全局选项：`-y/--yes`（跳过确认）、`--dry-run`（预演，零写入）、`--json`（单一 JSON 对象输出）、`-v`（详细）、`-q`（安静）、`--no-color`、`-h/--help`、`--version`。

## 数据目录

默认 `~/.mup`，可用环境变量 `MUP_ROOT` 重定向（测试/多用户场景）：

```
$MUP_ROOT/
├── config.json          # 用户配置：install.dir（默认 ~/Applications）与 repos[]（repo add 写入）
├── repos/<name>/        # 各源同步副本：repo.json + index.json + manifests/<id>.json
├── index/index.json     # 合并索引（多源按 priority → official → lastSyncedAt 仲裁）
├── cache/               # 下载/复制暂存（clean / autoremove 清理）
├── backups/<id>/<version>/ # upgrade 前的旧版本备份（失败回滚源；autoremove 清理过期项）
├── state/installed.json # 安装记录（SHA-256、签名信息性结果与 hold 状态）
└── locks/state.lock     # 写命令互斥锁（O_EXCL + pid 存活检测，支持陈旧锁清理）
```

所有状态文件走原子写（tmp + fsync + rename）；进程被 kill 不损坏状态。

## 退出码

| 码 | 含义 |
|----|------|
| 0 | 成功（含无事可做） |
| 1 | 通用运行时错误 |
| 2 | 用法错误 |
| 3 | 包/源未找到、未安装 |
| 4 | 下载或校验失败（SHA-256 不匹配、https 下载失败、解包失败） |
| 5 | 用户取消 / 权限不足 |
| 6 | 锁冲突（另一 mup 实例正在写） |
| 7 | 不支持的操作（pkg、arch/os 不符、system scope、http 明文等） |
| 10 | 部分成功（多包操作部分失败） |

## 当前能力与限制

**已实现**：本地/file:// 源管理、索引合并、zip/dmg 安装、https 下载 + SHA-256、安装状态与锁、`--json`/`--dry-run`、签名信息性校验（记录不阻断）、quarantine 保留、陈旧锁自动清理。

**v0.2 已实现**：HTTPS 软件源（`repo add <https:// URL>`、条件请求 + 失败保留旧副本、http 明文拒绝）、Cask 转换器 `mup-cask-convert`（独立零依赖 CLI，app/dmg/zip 语义，pkg 与 binary/manpage 自动 skip 并入报告）、官方源构建 `scripts/build-source.mjs`（确定性输出 + 只提交变化的 CI 模板）。

**v0.3 已实现（P1 阶段一）**：`upgrade`（备份到 `backups/<id>/<version>`、失败自动回滚、held/self/disabled 跳过说明、TeamID 变化阻断 `--allow-signature-change` 覆盖、`--no-backup`）、`hold`/`unhold`（幂等）、`clean`、`autoremove`、`list --upgradable`（状态列 held）。错误路径（退出码 1/2/3/4/5/6）与锁冲突已在隔离环境实测（[`docs/p1-test-report.md`](docs/p1-test-report.md)）。

**v0.4 已实现**：个人源（GitHub 托管索引 + 任意 artifact 服务器）、明文 http artifact 在安装确认时放行（`-y`/`--json` 视为确认，持久信任可用 `security.allowInsecureHttp`，SHA-256 仍校验）、`list` 列宽自适应（长版本号不再与状态列粘连）。

**v0.5 已实现**：`purge`（remove 超集：app 阶段语义与 remove 完全一致，data 阶段按 manifest 声明与 bundleId 派生的标准 `~/Library` 目录清理，默认移入废纸篓、路径白名单 + realpath 复验、中断续清 journal、`--dry-run`/`--keep-user-data`/`--json`）、`doctor`（8 类检查 `[PASS]/[WARN]/[FAIL]`，FAIL 退出码 1，只读）。

**不做**（详见 [`docs/p0-requirements.md`](docs/p0-requirements.md) §2 与 [`docs/cask-conversion.md`](docs/cask-conversion.md) §11）：

- pkg 安装（converter 遇 pkg cask 记 skipped 不产出；客户端在索引阶段过滤该包，install 报 not found / 退出码 3）
- `binary` / `manpage` 等 app/dmg/zip/tar 之外的 artifact 类型（converter 标 unsupported）
- `converter` / `contribute` 主命令与转换器管理（转换能力由独立 `mup-cask-convert` 提供）
- 签名/公证强制校验（install 仅记录；upgrade 已做 TeamID 变化阻断，整体强制校验仍 P2）
- GUI 界面（tap 简写已实现，见上）

## 文档阅读顺序

1. [`docs/decisions.md`](docs/decisions.md) — 拍板决策（ADR）：为什么这么做
2. [`docs/cli-spec.md`](docs/cli-spec.md) — CLI 规格：命令、flag、退出码、输出格式
3. [`docs/repo-design.md`](docs/repo-design.md) — 软件源设计与本地布局
4. [`docs/p0-requirements.md`](docs/p0-requirements.md) — P0 需求范围、数据契约与验收基线
5. [`docs/p0-architecture.md`](docs/p0-architecture.md) — 技术方案：模块划分、类型、锁与原子写
6. [`docs/cask-conversion.md`](docs/cask-conversion.md) — Cask JSON → mup Manifest 转换规格与官方源设计
7. [`docs/official-source.md`](docs/official-source.md) — 官方源仓库布局与 build-source CLI 参考
8. [`docs/cask-test-report.md`](docs/cask-test-report.md) — cask 链路端到端 QA 报告（转换→官方源→安装实测）
9. [`docs/p0-test-report.md`](docs/p0-test-report.md) — 端到端验证报告（86 用例实测）
10. [`docs/p0-release-notes.md`](docs/p0-release-notes.md) — P0 发布说明与演示记录
11. [`schema/manifest.schema.json`](schema/manifest.schema.json) — Manifest JSON Schema（校验的唯一事实来源）

## 技术栈与目录

TypeScript（ESM）+ Node ≥ 20，零运行时依赖，构建用 tsc，测试用 vitest。

```
mup/
├── docs/            # 设计文档与报告（阅读顺序见上）
├── schema/          # manifest.schema.json（+ scripts/gen-schema.mjs 生成 TS 内联）
├── bin/
│   └── mup-cask-convert.mjs   # Cask JSON → mup Manifest（独立零依赖 CLI）
├── src/
│   ├── cli/         # parser/registry/output/confirm + 9 命令适配
│   ├── core/        # manifest 校验(V1–V12)/schema validator/config/state/lock/atomic/index
│   ├── repo/        # source-index/http-source/sync/manage/tap（file://、https 与 GitHub tap 源同步）
│   ├── converter/   # Cask JSON → Manifest 映射/变体选择/报告（converter 复用）
│   ├── platform/    # download/dmg/zip/bundle/exec/fsx/proc（macOS 副作用封装）
│   ├── types.ts     # 跨层类型
│   └── index.ts     # 入口
├── scripts/
│   ├── build-source.mjs       # 官方源构建（--casks 联网 / --input 离线）
│   ├── build-sea.mjs          # Node SEA 单文件二进制构建（npm run build:sea）
│   └── gen-schema.mjs / make-cli-shim.mjs
├── tests/           # vitest 单测/集成 + fixtures（含 https 回环 harness 与 casks 样本）
└── dist/            # 构建产物（mup.js 入口）
```

## 路线图

- **P0**：manifest 校验 + 原生源读取 + `install`（dmg/zip → .app）+ `list/show/search/remove` + 状态与锁 + `repo` 管理 + https 下载。
- **0.2**：HTTPS 软件源 + `mup-cask-convert`（独立 CLI）+ 官方源构建与 CI 模板。
- **0.3（P1 阶段一，已完成）**：`upgrade`（备份/失败回滚/跳过策略/TeamID 阻断）+ `hold/unhold` + `clean/autoremove` + `list --upgradable`（终端启动器 shim 已在 0.3.1 撤销，见 D17）。
- **0.5（已完成）**：`purge`（remove 数据清理超集）+ `doctor`（环境与状态自检）。
- **P1 阶段二（backlog）**：TeamID 阻断端到端补测（需真实签名样本，见 [`docs/p1-test-report.md`](docs/p1-test-report.md) AC6）、多包 `--json` 部分失败的 `ok` 语义统一（F6）、`repo remove` 后全局索引即时刷新（F5）。
- **P2**：`converter` 管理命令与 `contribute`、签名/Gatekeeper 强制校验、arch/OS 兼容版本回退（安装最后一个支持本机的版本）。
- **P3**：补全、man、CI 矩阵。
