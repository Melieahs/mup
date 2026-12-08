# mup 发布说明（自 P0 / v0.1.0 起累计）

> §1–§9 为 P0（0.1.0）发布说明；§10 起为后续增量版本（0.3.x、0.4.x、0.5.0）的记录，按版本顺序追加。

- 日期：2026-12-06
- 任务：t8 — P0 集成交付
- 版本：`mup 0.1.0`（`mup version` 实测）
- 交付内容：P0 全量功能 + 验证报告（[`docs/p0-test-report.md`](p0-test-report.md)）+ 两轮修复（t9/t10，共 36 项 findings 全部关闭）+ 独立审查通过（t11）
- 本文写入者：software-architect（仅写本文件与 README.md，未改任何源码）

---

## 1. P0 能力清单

| 能力 | 说明 |
|------|------|
| `version` / `help` | 版本信息与帮助（`--version`/`-h` 等价） |
| `update` | 读已注册源的本地 `index.json` 合并全局索引（多源按 priority → official → lastSyncedAt 仲裁）；逐包 V1–V9 校验 |
| `install` | zip/dmg → .app 安装；file:// 复制与 https 下载（连接/空闲超时 600s、重定向 ≤5）；TTY 下载进度行；SHA-256 校验；quarantine 保留；codesign/spctl 结果记录不阻断；`--dry-run` 零写入 |
| `remove` | 只删记录中的 .app 本体与记录；运行中检测、路径安全校验；不触碰 uninstall.paths/用户数据 |
| `list` / `show` / `search` | 已安装列表（含 orphaned 检测）、包详情（多源聚合、Signature 标注 not checked (P2)）、关键词搜索 |
| `repo add/list/remove` | 本地 / file:// 源注册（写入 `config.json`）、状态查看、移除（保留已安装记录） |
| 校验内核 | manifest.schema.json 驱动的迷你校验器 + V1–V12 语义规则；system scope / http 明文 / pkg / arch/os 不符 → 退出码 7 |
| 状态与锁 | `state/installed.json` 原子写；O_EXCL 锁 + pid 存活检测 + 陈旧锁清理；SIGINT 释放锁并退出 5 |
| 全局选项 | `-y`、`--dry-run`、`--json`（单一 JSON 对象）、`-v`、`-q`、`--no-color` |
| 退出码 | 0/1/2/3/4/5/6/7/10 全部有实测命中（测试报告 §6.2、§7） |

## 2. 非目标（P0 明确不做）

- **pkg 格式安装**（安装引擎仅 zip/dmg）
- **Cask 转换**：`converter` 命令、转换器管理、`contribute` 提交
- **upgrade / 版本比较 / hold-unhold / 备份回滚**（P1）
- **purge / autoremove**：`remove` 不清理 Manifest 声明的用户数据（P2）
- **签名/公证强制校验**：仅信息性记录，`show` 标注 `not checked (P2)`
- **Tap 简写 / 网络克隆源**：P0 仅本地目录与 file:// 源；https 仅用于 artifact 下载
- **GUI 界面、依赖管理、clean/doctor/补全**

完整清单见 [`docs/p0-requirements.md`](p0-requirements.md) §2（N1–N18，含裁决修订）。

## 3. 演示记录（真实执行）

### 3.1 环境与复现

- 机器：MacBookPro16,1（2019 16" Intel），macOS 26.7.3（25G342, x86_64），Node v24.22.3
- 隔离：`HOME` 与 `MUP_ROOT` 指向 `mktemp -d` 新建目录，`NO_COLOR=1`
- fixture：以 `tests/fixtures/native-basic/HelloZip.zip`（sha256 `fe1792db…892a`，仓库自带）构造本地源，artifact 用 `file://` URL —— **完全离线可复现**
- 复现步骤（与下方记录一一对应）：

```bash
TB=$(mktemp -d); export HOME="$TB/home" MUP_ROOT="$TB/root" NO_COLOR=1; mkdir -p "$HOME" "$MUP_ROOT"
DEMO="$TB/demo-repo"; mkdir -p "$DEMO/manifests"
cp tests/fixtures/native-basic/HelloZip.zip "$DEMO/"
# 写 $DEMO/manifests/hello-zip.json（url: file://$DEMO/HelloZip.zip，sha256 如下）与 $DEMO/index.json
SHA=fe1792db3ea7c6b101ae9bfd26a4f3ee7ab17bb5933f94561c4ad81adde1892a
MUP="node <mup 目录>/dist/index.js"
$MUP version
$MUP repo add demo "$DEMO"
$MUP install -y hello-zip      # 非 TTY 下确认提示会 Aborted(5)，加 -y 自动确认
$MUP list
$MUP show hello-zip
$MUP search hello
$MUP remove -y hello-zip
$MUP list
```

> 注：非交互（非 TTY）环境下 `install`/`remove` 的确认提示遇到 EOF 会退出 5 并提示 `pass -y to assume yes`，因此演示脚本带 `-y`。首轮实测（不带 `-y`）输出：`The following packages will be installed: hello-zip (1.0.0) [y/N] mup: Aborted.` + `hint: pass -y to assume yes`，exit=5，行为符合设计。

### 3.2 实测转录（命令与输出原文，exit 为真实退出码）

```text

### ENV: HOME=/tmp/mup-demo.HUlxd9/home MUP_ROOT=/tmp/mup-demo.HUlxd9/root

### 1 version
mup 0.1.0
node v24.22.3
root /tmp/mup-demo.HUlxd9/root
exit=0

### 2 repo add demo
Added repository demo (native, priority 100).
Indexed 1 package(s) from this repository. Run "mup update" to refresh.
exit=0

### 3 install hello-zip
Setting up hello-zip (1.0.0)...
1 installed, 0 upgraded, 0 removed.
warning: warning: hello-zip is not signed or its signature is invalid; installed anyway (P0 records signatures without blocking, A10)
exit=0

### 4 list
Package                 Version       Status     Source
hello-zip               1.0.0         installed  demo
exit=0

### 5 show hello-zip
Package: hello-zip
Version: 1.0.0
Name: Hello Zip
Description: Demo zip fixture package (file:// artifact)
Source: demo
Priority: 100
Sources: demo (1.0.0)
License: MIT
Install: /tmp/mup-demo.HUlxd9/home/Applications/HelloZip.app
Scope: user
Artifact: zip file:///tmp/mup-demo.HUlxd9/demo-repo/HelloZip.zip
SHA256: fe1792db3ea7c6b101ae9bfd26a4f3ee7ab17bb5933f94561c4ad81adde1892a
Signature: codesign=fail spctl=pass (not enforced; P2)
Installed: 1.0.0 at /tmp/mup-demo.HUlxd9/home/Applications/HelloZip.app
exit=0

### 6 search hello
hello-zip - Hello Zip (1.0.0)
exit=0

### 7 remove hello-zip
Removing hello-zip (1.0.0)...
1 removed, 0 upgraded, 0 installed.
exit=0

### 8 list (after remove)
No packages installed.
exit=0

### 9 data layout
/tmp/mup-demo.HUlxd9/root
/tmp/mup-demo.HUlxd9/root/cache
/tmp/mup-demo.HUlxd9/root/config.json
/tmp/mup-demo.HUlxd9/root/index
/tmp/mup-demo.HUlxd9/root/index/index.json
/tmp/mup-demo.HUlxd9/root/locks
/tmp/mup-demo.HUlxd9/root/repos
/tmp/mup-demo.HUlxd9/root/repos/demo
/tmp/mup-demo.HUlxd9/root/repos/demo/index.json
/tmp/mup-demo.HUlxd9/root/repos/demo/manifests
/tmp/mup-demo.HUlxd9/root/repos/demo/repo.json
/tmp/mup-demo.HUlxd9/root/state
/tmp/mup-demo.HUlxd9/root/state/installed.json
---installed.json---
{
  "schemaVersion": 1,
  "packages": {}
}
---config.json---
{
  "schemaVersion": 1,
  "install": {
    "dir": "~/Applications"
  },
  "repos": [
    {
      "name": "demo",
      "kind": "native",
      "path": "/tmp/mup-demo.HUlxd9/demo-repo",
      "priority": 100,
      "enabled": true
    }
  ]
}

DEMO_TMP=/tmp/mup-demo.HUlxd9
```

### 3.3 演示后的数据目录观察

- `config.json` 由 `repo add demo` 写入（repos[] 含 name/kind/path/priority/enabled）。
- `repos/demo/{repo.json,index.json,manifests/}` 为自动同步产物（repo add 即索引，无需先 `mup update`；stderr 会提示 `Run "mup update" to refresh`）。
- 安装产生过 `cache/` 与 `state/installed.json`；`remove` 后 `installed.json` 回到 `{"schemaVersion":1,"packages":{}}`，`~/Applications/HelloZip.app` 已删除。
- `show` 中 `Signature: codesign=fail spctl=pass (not enforced; P2)`：fixture 未签名，结果仅记录不阻断，符合裁决 A10。

## 4. 验证结论（与 docs/p0-test-report.md 的一致性）

[`docs/p0-test-report.md`](p0-test-report.md)（t6，2026-12-06）记录的是**修复前**基线：86 条验收用例 80 PASS / 6 FAIL，findings F1–F9（§7）。该报告的总体判定「不能声称 §7 验收全部通过」针对的是当时的代码状态；其后状态如下，**两者不矛盾，阅读时应叠加**：

| 报告 finding | 对应用例 | 现状 |
|--------------|---------|------|
| F1 | A30（http artifact → 7） | ✅ 已修（t10：sync 放行 http manifest 进索引，install 以 7 拒绝；端到端 12/12 PASS） |
| F2 | A31（install 未找到包缺 mup search 提示） | ✅ 已修（t10） |
| F3 | A45（list --upgradable 文案） | ✅ 已修（t10：exit 2 + P1 文案） |
| F4 | A54（repo add 自动同步 + repo list 无 kind 列） | ✅ 已修（t10：repo list 增加 Type 列；自动同步按设计保留） |
| F5 | B01（update 全源失败丢弃每源诊断） | ✅ 已修（t10：逐源诊断，不写半成品索引） |
| F6 | B17（MUP_FORCE_PLATFORM 不可达） | ✅ 已修（t10：平台门提前且环境变量可覆盖） |
| F7 | 双前缀 `mup: mup:` / `warning: warning:` | ✅ 已修（t10 修主路径；最终验收前补修 install 未签名 warning 路径与 dmg detach 路径，K1 关闭） |
| F8 | MUP_ROOT 不可写抛 Node 堆栈 | ✅ 已修（t10：包装为友好 MupError 5/1，无堆栈） |
| F9 | fixture/https harness 未随仓库交付 | ✅ 已修（t10：tests/fixtures/{native-basic,native-broken,https/}、tests/harness/https-server.ts 已入库） |

- **修复轮次**：t9（round 1，14 项 F1–F14 结构性修复）+ t10（round 2，A30/A31/A45/A54/B01/B17/F8/F9 等 22 条 acceptance 全部实现并验证，端到端脚本 12/12 PASS）。
- **独立审查**：t11 review-round-2 **PASS**——14 项修复逐条源码精读核实，零运行时依赖保持（`dependencies: {}`）。
- **本任务（t8）当日复跑**（2026-12-06 17:38，修复后代码）：

```
$ cd /Users/cyu/Documents/mup && npm run build
> tsc -p tsconfig.json
exit=0

$ npm test
 Test Files  16 passed (16)
      Tests  133 passed (133)
exit=0
```

即：测试报告的 6 条 FAIL 与 9 条 findings 在当前 HEAD 已全部关闭或有明确去向（F7/K1 已修复并复验；R2-1/R2-2 → §5 观察项）。

## 5. 已知问题与限制（截至本发布）

| # | 级别 | 描述 | 状态/出处 |
|---|------|------|-----------|
| K1 | low | `install` 未签名/签名无效的 warning 行存在双前缀：`warning: warning: hello-zip is not signed or its signature is invalid; installed anyway ...`（t8 演示 §3.2 第 3 步实测）。t10 修复 `mup: mup:` 与其它 warning 路径后此路径漏网，**最终验收前已修复**（src/platform/install.ts 与 dmg.ts 去掉 platform 层重复前缀，CLI 统一渲染；build + 133 tests 复验） | ✅ 已关闭（2026-12-06） |
| R2-1 | low | `src/repo/repo.ts:110` 附近：repo add 自动索引失败时静默降级，用户看不到失败原因 | t11 审查观察项，进 backlog |
| R2-2 | low | `src/repo/global-index.ts:102` 附近：合并索引读路径对 `manifestPath` 缺少二次 isUnder 断言（写路径已有 ID_PATTERN 约束，纵深防御缺失） | t11 审查观察项，进 backlog |
| L1 | 设计 | 签名/公证不强制校验（P0 仅记录，`show` 标注 not checked (P2)）；安装未签名包会有 warning 但成功 | 裁决 A10 |
| L2 | 设计 | `repo add` 自动同步索引（首次即 search 可命中），与需求 A54 字面（never 状态）不一致，按 t10 修复口径：显示 Type 列 + 保留自动同步 | t10 决策 |
| L3 | 覆盖 | 审查未覆盖 `dist/` 构建产物全文、docs 与实现全文对照、真实网络（非回环）E2E；https 测试仅 127.0.0.1 回环自签证书 | t11 §未覆盖 |
| L4 | 环境 | `remove` 摘要行文案为 `1 removed, 0 upgraded, 0 installed.`（install 风格的计数拼接），语义正确但措辞可改进 | t8 演示观察 |

## 6. 下一阶段建议（P1 优先级排序）

1. **upgrade 链路**：版本比较 + `list --upgradable` + 备份/回滚（P1 核心价值）。
2. **文案与诊断收口**：L4 计数措辞（K1 已在 P0 验收前修复）；统一 warning 渲染走单一入口。
3. **审查观察项**：R2-1 自动索引失败告警、R2-2 读路径纵深防御断言。
4. **repo 增强**：`repo add --no-sync` 可选项、`repo update <name>` 单源刷新、优先级语义文档化。
5. **打包分发**：单文件打包（esbuild）+ 安装脚本，使 `mup` 无需 node_modules 即可分发。
6. **CI**：GitHub Actions（macOS runner）跑 `npm run build && npm test` 与验收用例子集，防回归。

## 7. 变更记录

| 日期 | 版本 | 说明 |
|------|------|------|
| 2026-12-06 | 0.1.0 | 首版：P0 能力清单、非目标、隔离环境演示转录（9 步真实输出）、验证结论与测试报告一致性说明、已知问题 K1/R2-1/R2-2/L1–L4、P1 建议
| 2026-12-06 | 0.1.0（验收前修订） | K1 warning 双前缀修复（platform 层去重前缀）并复验 build + 133 tests；F7/K1 关闭 |
| 2026-12-06 | 0.1.0（最终验收） | t13 修复 F7r 错误双前缀与 A50 空配置索引；测试 135 项全绿；隔离环境 install→list→show→remove 冒烟通过 |
| 2026-12-07 | 0.2.0 | HTTPS 软件源（`repo add <https:// URL>`）、`mup-cask-convert` 独立转换器、官方源构建与 CI 模板；converter F1(high) `install.target` 错位修复（详见 §8） |
| 2026-12-07 | 0.2.1 | GitHub Cask tap 简写 `repo add <owner>/<tap>`（客户端静态解析 `.rb`，D16）；带 SLA 的 dmg 自动确认；测试 24 文件 206 项（详见 §9） |
| 2026-12-07 | 0.2.2 | `update` 的 `Hit:` 行按源递增编号（原先硬编码 `Hit:1`）；tap 的 `conflicts_with` 提示由每包一行合并为每源一行（`not enforced`） |
| 2026-12-07 | 0.3.0 | P1 阶段一：终端启动器（~/.local/bin shim + bin.dir 配置）、upgrade（备份/失败回滚/跳过策略/TeamID 阻断）、hold/unhold、clean、autoremove、list --upgradable；t25 findings F1–F4/F7 修复（详见 §10：launcher 于 0.3.1 撤销） |
| 2026-12-07 | 0.3.1 | 撤销终端启动器（launcher shim）：0.3.0 发布后发现与部分应用自带的 CLI 替身（~/.local/bin）冲突，整体移除（详见 §10.6 与 decisions.md D17）；upgrade/hold/unhold/clean/autoremove 与 list --upgradable 保留 |
| 2026-12-07 | 0.3.2 | Node SEA 单文件二进制分发（`npm run build:sea` → `dist/mup-<version>-darwin-x64`，约 80 MB，ad-hoc 签名未公证；CI `build-binary` 工作流上传 artifact，详见 §10.7 与 decisions.md D18） |

## 8. v0.2 增量发布说明（2026-12-07）

本节记录 v0.1.0 之后的增量能力（t15–t20 一轮）。本节写入者：software-architect（仅写本文件与 README.md，未改任何源码）。

### 8.1 新能力

| 能力 | 说明 | 参考 |
|------|------|------|
| HTTPS 软件源 | `mup repo add <https:// URL> [--name]`：同步只拉 `index.json`（etag 条件请求、60s 超时、8MiB 上限、重定向 ≤5）；单个包的 manifest 在首次 `show`/`install` 时按需拉取并缓存到 `repos/<name>/manifests/`（失败只影响该包）。同步失败**保留旧副本**并将 `repo.json` 标记 state=error；http 明文 URL 拒绝（退出码 7），跨 host 重定向拒绝（退出码 4） | [`docs/cask-conversion.md`](cask-conversion.md) §7、[`docs/cli-spec.md`](cli-spec.md) |
| `mup-cask-convert` | 独立零依赖 CLI（`node bin/mup-cask-convert.mjs`，不随 `mup` 主程序运行）：Homebrew Cask JSON → mup Manifest；`--input` 单文件或 `*.json` 目录，`--index` 同时写 `index.json`，`--report/--check/--now/--format-hints` 可选；产物 `install.target` 为相对安装目录的 bundle 名（如 `Ghostty.app`），实际安装到 `install.dir`（默认 `~/Applications`）下的该名称 | [`docs/cask-conversion.md`](cask-conversion.md) §8、`mup-cask-convert --help` |
| 官方源构建 | `scripts/build-source.mjs`：`--casks [url]`（联网，默认 formulae.brew.sh API）或 `--input <file\|dir>`（离线）批量转换，输出原生源布局（`manifests/<id>.json` + `index.json` + `upstream.json` + `conversion-report.json`）；确定性时间戳（`fetchedAt` 贯穿三份输出）、幂等写、单 cask 失败隔离、`ok=0` 拒写空源 | [`docs/official-source.md`](official-source.md) |
| CI 定时同步 | 工作流位于数据仓库 [`Melieahs/mup-packages`](https://github.com/Melieahs/mup-packages) 的 `.github/workflows/sync-casks.yml`（不在 mup 主仓库）：每日 03:30 UTC 定时抓取 → 克隆公开的 mup 仓库构建转换器 → 只提交 `source/` 变化 → 提交者 `mup-sync-bot`；非零退出则 job 失败不提交 | [`docs/official-source.md`](official-source.md) §5 |

### 8.2 本轮变更点（含缺陷修复）

- **F1(high) `install.target` 错位修复**：converter 原按 docs/cask-conversion.md §4.2 输出 `install.target='~/Applications/<X>.app'`，与客户端 P0 契约（target 必须是相对 `install.dir` 的 bundle 名）冲突，真实安装曾落到 `$HOME/Applications/~/Applications/<X>.app`。已修复：converter 改为输出 `bundleName` 相对名，规格 §4.2 与示例同步修订；回归由 QA 任务 t22 跟踪（[`docs/cask-test-report.md`](cask-test-report.md)）。
- **懒加载 manifest**：官方源 3,100+ 个包的 `index.json` 一次同步即完成（秒级）；此前 `repo add`/`update` 会全量拉取 manifest，实测超时 120s。现在缺失的 manifest 在 `show`/`install` 时按需拉取并缓存（`src/repo/lazy-manifest.ts`），单个失败只影响该包。
- **CI 工作流迁移**：`sync-casks.yml` 从 mup 主仓库移到 mup-packages 数据仓库（主仓库的 schedule 会 checkout 错仓库，且 `GITHUB_TOKEN` 不能跨仓库 push）。
- build-source 补传 `--format-hints`（原仅 HEAD 探测路径携带，离线 hints 不生效）。
- tests/scripts 用例由 `spawnSync` 改异步 spawn（`spawnSync` 阻塞 vitest worker 事件循环，导致同进程 fixture 服务超时）。

### 8.3 限制与已知问题（v0.2 仍有效）

| # | 级别 | 说明 |
|---|------|------|
| 1 | 边界 | `pkg` cask 不支持：converter 记 `skipped` 不产出（安装引擎仍仅 zip/dmg） |
| 2 | 边界 | `binary` / `manpage` 等 app/dmg/zip 之外的 artifact 类型不支持：converter 标 `unsupported` 入报告 |
| 3 | 边界 | `mup-cask-convert` 本身**不联网**：输入须是本地 Cask JSON（联网抓取由 `scripts/build-source.mjs --casks` 承担） |
| 4 | 边界 | 同步工作流在 mup-packages 数据仓库运行（主仓库不含 cask 数据，也不运行同步）；仓库默认 `GITHUB_TOKEN` 即可 push `source/` |
| 5 | 边界 | 官方源已上线：`https://raw.githubusercontent.com/Melieahs/mup-packages/main/source`（x86_64 + macOS 26，3,100+ 个可安装包，随上游每日同步变化）；Apple Silicon 源（`source-arm64/`）尚未生成 |
| 6 | backlog | cask-test-report F3（`--check` 仍要求 `--output`）、F4（同步失败时全局 index 重写 `generatedAt`，源级副本保留）为 low，进 backlog |
| 7 | 继承 | v0.1.0 的 L1–L4 与 R2-1/R2-2（见 §5）继续有效 |

### 8.4 验证

```
npm run build && npm test   →  Test Files 19 passed (19), Tests 180 passed (180), exit 0
node bin/mup-cask-convert.mjs --input tests/fixtures/casks/vlc.json --output /tmp/… --index → exit 0
node scripts/build-source.mjs --input tests/fixtures/casks --output /tmp/… → total=8 ok=6 skipped=1 failed=1, exit 0
隔离环境 file:// 源 version→repo add→install -y→list→show→search→remove 全链路 exit 0（同 §3 流程）
隔离环境 HTTPS 官方源：repo add（Indexed 3178 package(s)，秒级）→install ghostty -y→show（SHA256 3a02075d…d3e8，codesign/spctl pass）→remove 全链路 exit 0
```

## 9. v0.2.1 增量发布说明（2026-12-07）：第三方 Cask tap

### 9.1 新能力

| 能力 | 说明 | 参考 |
|------|------|------|
| Tap 简写 | `mup repo add deskflow/tap` → `github.com/deskflow/homebrew-tap`（`homebrew-` 不重复加）；`repo add https://github.com/<owner>/<repo>` 同样识别；自动命名 `<owner>-<tap>`，`--name` 可覆盖；源类型 `tap`，`repo list` 的 Type 列显示 | decisions [D16](decisions.md)、cask-conversion §6.11 |
| 客户端静态转换 | codeload 下载 tarball（main→master 回退，不调用 GitHub API/git/brew）→ 定位 `Casks/` → 静态解析 `Casks/**/*.rb`（字面量 DSL、`arch arm:/intel:`、`on_arm/on_intel`、`uninstall`、多行 `zap`）→ 复用 `mapCask` → 写 `repos/<name>/` 的 native 布局；**不执行 Ruby** | `src/repo/tap.ts`、`src/converter/ruby.ts` |
| 失败保留 | 网络/解包失败保留上次成功副本并标记 `state=error`；单包解析失败只记 skipped/warnings，不影响其他包 | `src/repo/tap.ts` |
| SLA dmg | `hdiutil attach` 通过 stdin 回答 `Y`，deskflow 等带许可协议的 dmg 可正常挂载；无 SLA 的 dmg 不受影响 | `src/platform/dmg.ts`、`src/platform/exec.ts` |

### 9.2 验证

```
npm run build && npx vitest run   →  Test Files 24 passed (24), Tests 206 passed (206), exit 0
隔离环境（HOME/MUP_ROOT 均指向 /tmp）：
  mup repo add deskflow/tap   → Added repository deskflow-tap (tap, priority 100). / Indexed 2 package(s)
  mup repo list               → Type=tap State=ok
  mup search deskflow         → deskflow 1.27.0、deskflow-dev 1.27.0.30
  mup install deskflow -y     → 1 installed（~/Applications/Deskflow.app；warning: bundle version 1.27.0.0 与 manifest 1.27.0 不同，不阻断）
  mup update                  → 2 packages indexed from 1 repository(s) (0 skipped)
  mup remove deskflow -y      → 1 removed
```

### 9.3 限制

1. 只支持 GitHub tap；不支持任意 git 主机。
2. 每次 `update` 重新下载 tarball 并全量转换（无增量缓存）。
3. 静态解析只覆盖常用 DSL 子集：`preflight`/`postflight`/`conflicts_with`/未识别 artifact 记入 Manifest 的 `unsupported`；`sha256 :no_check` 记为无校验值（安装警告）。
4. `arch/OS 兼容版本回退`（应用停止发布 x86_64 时安装最后一个支持本机的版本）尚未实现，已列入 P2。
## 10. v0.3 增量发布说明（2026-12-07）：P1 阶段一（upgrade / hold / clean / autoremove：launcher 于 0.3.1 撤销）

本节记录 P1 阶段一（t24 实现、t25 独立验证、t28 修复、t29 复审通过）的增量能力。本节写入者：software-architect（仅写本文件与 README.md，未改任何源码）。所有输出样例来自隔离环境实测（[`docs/p1-test-report.md`](p1-test-report.md) v1.1）。

### 10.1 新能力

| 能力 | 说明 | 参考 |
|------|------|------|
| 终端启动器（launcher）【0.3.1 已撤销，本行仅存历史】 | install 完成后在 `~/.local/bin`（config.json `bin.dir` 可覆盖，须为 $HOME 内绝对路径）生成与包 id 同名的可执行 shim（`# mup launcher` 标记 + `exec /usr/bin/open <已装 .app> "$@"`）；remove 按安装记录的 `launcher` 字段清理（兼容 bin.dir 变更）；upgrade 检测 bin.dir 变更并提示 `removed the old launcher at ... (bin.dir changed)`；同名外来文件不被覆盖或删除；应用运行中 remove 报错保护 | 已撤销（0.3.1 删除该模块，见 10.6） |
| `mup upgrade` | 升级已安装包：先备份到 `backups/<id>/<version>/`，失败自动回滚（实测坏 SHA-256 → exit 4 + `restored the previous version`）；`--no-backup` 跳过长期备份；held / `update.strategy: self` / `disabled` / 索引不存在跳过并给 note；版本以磁盘 bundle 实际版本为准，不安全版本字符串（含 `/`）拒绝升级 exit 1；TeamID 变化阻断（`--allow-signature-change` 覆盖，端到端路径未实测，见 10.3） | `src/cli/commands/upgrade.ts`、§4.3–4.5 |
| `mup hold` / `unhold` | 暂停 / 恢复包的 mup 升级，写入 `installed.json` 的 `hold` 字段；幂等（`is already held` / `is already unheld`）；支持 `--dry-run`；被 hold 的包在 `mup list` 状态列显示 `held` 并给 note | §4.7–4.8 |
| `mup clean` | 清空 `cache/` 下载缓存（不动索引与安装记录）；默认交互确认 `[y/N]`（非交互 EOF → exit 5，hint `pass -y to assume yes`）；支持 `--dry-run` / `--json`；扫描/统计/删除均在锁内 | §4.9 C-01–C-05 |
| `mup autoremove` | 清理不再对应已装版本的备份与孤儿缓存文件；持锁后重建删除计划；支持 `--dry-run` / `--json`（`data = {backupsRemoved, cacheRemoved, freedBytes}`） | §4.9 A-01–A-05 |
| `mup list --upgradable` | 只列有新版本的包，表头 `Package Installed Available Status Source`；无可升级输出 `No packages are upgradable.` | §4.7 |

### 10.2 本轮变更点（t25 findings 修复落地）

- **F1(high)**：磁盘版本字符串逃逸备份目录——升级前校验版本段安全性，不安全版本（如 `../../escape`）拒绝升级 exit 1（`error: refusing to upgrade <id>: unsafe version ...`），备份树不再可逃逸（实测 K-05'）。
- **F2(high)**：`--no-backup` 升级失败不再丢旧 app——失败时旧 bundle 保留且安装记录一致（实测 K-04'）。
- **F3(medium)**：clean 与 autoremove 的删除计划改为持锁后重建（autoremove 锁内 buildPlan+deletePlan；clean 扫描/统计/删除全部移入锁内）。
- **F4(low)**：bin.dir 变更后旧目录 launcher 残留——remove 按安装记录的 `launcher` 路径清理，upgrade 清理旧位置 shim 并提示。（→ 0.3.1 随 launcher 撤销一并移除）
- **F7(low)**：upgrade 失败时不再打印 `0 upgraded, 0 newly installed, 0 to remove.` 成功汇总行。
- launcher id 校验（`assertValidId`）三处覆盖，防止 id 写到 bin 目录之外。（→ 0.3.1 随 launcher 撤销一并移除）

### 10.3 限制与已知问题（v0.3）

| # | 级别 | 说明 |
|---|------|------|
| 1 | 未覆盖 | TeamID 变化阻断升级（`--allow-signature-change`）未做端到端实测：本机缺带 teamId 的真实签名样本（fixture 为 ad-hoc 签名）；行为按实现与单测（`src/platform/signature.ts` + `tests/platform/signature.test.ts`），补测列入 P1 阶段二 backlog（p1-test-report AC6） |
| 2 | backlog | `repo remove` 后未 `update` 时 upgrade 使用 stale 索引（提示 `already at X` 而非 `not in the package index`；`mup update` 可恢复）——F5 low |
| 3 | backlog | 多包批量命令部分失败时 `--json` 仍 `ok:true` 且退出码非 0，与 P0 需求 §4.3 失败外壳的语义差异待裁决——F6 low（观察项） |
| 4 | 边界 | pkg artifact 实测（2026-12-07 复核）：合法 pkg manifest 可进入索引，install 在 V10 校验处拒绝并退出 7（t25 E-11 的 exit 3 观察项已更正）；converter 对 pkg cask 仍记 skipped、不产出 manifest |
| 5 | 边界 | 升级仅限 mup 索引中的版本；无参数 `mup upgrade`（升级全部）在实现支持，但 t25 黑盒报告只实测了单包路径 |
| 6 | 继承 | v0.1.0 的 L1–L4 与 R2-1/R2-2、v0.2 的 §8.3 各项继续有效 |

### 10.4 升级到本版的行为变化

- `install` 开始在 `~/.local/bin` 生成启动器 shim，并在 shim 目录不在 PATH 时给 `note: run "<id>" from <dir> ...` 提示；不希望 shim 时暂无关闭开关（remove 会清理）。（→ 0.3.1 已撤销，install 不再生成 shim）
- `config.json` 新增可选 `bin.dir`（默认 `~/.local/bin`）；非法值（相对路径或 $HOME 之外）导致所有命令报 `corrupt config file` exit 1——修复或删除该字段即可恢复。（→ 0.3.1 已撤销，`bin` 键已移除）
- `state/installed.json` 记录新增 `launcher` 路径与 `hold` 字段；旧记录缺这两个字段可正常工作。（→ 0.3.1 `launcher` 字段移除，`hold` 保留）
- 出现新数据目录 `backups/<id>/<version>/`（upgrade 备份）；`mup autoremove` 会清理其中不再对应已装版本的条目。
- 新命令 `upgrade`/`hold`/`unhold`/`clean`/`autoremove` 与 `list --upgradable` 注册到 `mup help`；写命令在锁冲突时统一 exit 6。

### 10.5 验证

```
npm run build && npm test   →  30 files / 254 tests 全绿，exit 0（0.3.2；launcher 撤销前基线为 32 files / 276 tests，撤销并新增 SEA 测试后以此为准；tsc --noEmit 通过）
隔离环境（独立 HOME/MUP_ROOT + file:// fixture 源，t25 报告 v1.1）：
  install -y hello-cli        → 1 installed；shim 写入 ~/.local/bin/hello-cli（0755）+ PATH note（→ 0.3.1 已撤销）
  upgrade hello-cli --dry-run → Would upgrade ...（零写入）
  upgrade hello-cli -y        → 1 upgraded, 0 newly installed, 0 to remove.（备份保留）
  upgrade --no-backup + 坏 sha → exit 4，旧 app 保留（F2 关闭复测）
  hold / unhold（含幂等）      → 1 held, 0 unchanged. / already held / unheld
  list --upgradable           → 表头 + upgradable/held 状态行
  clean（dry-run / -y / 无缓存）→ Would free / Freed / Nothing to clean.
  autoremove（dry-run / -y）   → Would free 3.7 KB from 2 backup(s) and 1 cache file(s). / Freed ...
  锁冲突（持锁 + 写命令）      → exit 6，含 pid/reason/hint
  错误路径 11 条               → 退出码 1/2/3/4/5/6 均符合预期（pkg manifest 安装为 exit 7，见 §10.3 第 4 项）
```

### 10.6 0.3.1：撤销终端启动器（launcher，2026-12-07）

0.3.0 发布后（同日）撤销 §10.1 的终端启动器能力（decisions.md D17；t31 实现）。原因：部分应用自带的 CLI 替身也放在 `~/.local/bin`，与 mup 生成的同名 shim 冲突，mup 无法预知也无法协调，收益不稳定。

- 移除范围：`src/platform/launcher.ts` 与 3 个 launcher 测试文件删除；`config.json` 的 `bin` 键（`bin.dir`）与 `state/installed.json` 的 `launcher` 字段移除；install/remove/upgrade 不再创建/清理 shim、不再输出 PATH 提示；坏 `bin.dir` 不再报 corrupt config。
- 保留：`upgrade`/`hold`/`unhold`/`clean`/`autoremove` 与 `list --upgradable`（§10.1 其余行全部有效）；Launch Services 注册保留；§10.2 的 F1/F2/F3/F7 修复与 §10.3 限制表不受影响。
- 行为变化：旧版本安装记录中残留的 `launcher` 字段被忽略；启动已装应用请使用 `open <app>` 或应用自带的 CLI。
- 验证：`npm run build && npx vitest run` → 29 文件 249 项全绿 exit 0（t31）；端到端 repo add→install→list→show→update→upgrade→remove 实测无 shim、无 ~/.local 创建、installed.json 无 launcher。

### 10.7 0.3.2：二进制分发（Node SEA，2026-12-07）

新增单文件二进制构建与 CI 分发链路（t33，decisions.md D18）：

- 构建方式：`npm run build:sea`（`scripts/build-sea.mjs`）：esbuild 把编译后的入口 bundle 成 CJS → `node --experimental-sea-config` 生成 SEA blob → postject 注入 Node 二进制副本（Mach-O segment `NODE_SEA`，sentinel fuse）→ `codesign --sign -` ad-hoc 签名；产物 `dist/mup-<version>-darwin-<arch>`。
- 获取：GitHub Actions `build-binary` 工作流（`.github/workflows/build-binary.yml`，手动触发或 `v*` tag 触发，macos-15-intel + Node 24）构建并以 artifact `mup-darwin-x64` 上传；不自动创建 Release，由维护者校验后手动发布。
- 平台限制：当前仅 darwin-x64（Intel mac）；arm64 需实测可用的 Apple Silicon runner。
- 签名限制：ad-hoc 签名未公证——首次运行可能被 Gatekeeper 拦截（右键 → 打开，或 `xattr -d com.apple.quarantine <binary>`）。
- 二进制不需要 Node；与 npm 方式（`node dist/mup.js`）功能一致，二者并存按需选择。体积约 80 MB（内嵌 Node 运行时）。
- 验证：build / build:sea / vitest 全部 exit 0（30 文件 253 项）；`env -i` 隔离环境下二进制 repo add→install -y→list→show→remove 生命周期实测 exit 0，`--version` 输出正常。


### 10.8 0.4.0：个人源与明文 HTTP artifact opt-in（2026-12-07）

支持自维护的个人源，并为内网 CDN 提供显式的明文 HTTP 开关（decisions.md D19）：

- 新增 `config.json` 可选字段 `security.allowInsecureHttp`（默认 false）。开启后 `install`/`upgrade`/`show` 允许 http artifact 与 https→http 重定向，并在安装时打印一条 warning；关闭时与 P0 一致（退出码 7）。
- 无论开关如何，manifest 仍来自 https/本地源，artifact 下载后仍按 `sha256` 校验（不匹配退出码 4），arch/os 校验、签名记录与 quarantine 保留不变。
- `list` 表头列宽改为按内容自适应，长版本号（如 `158.0.8127.108`）不再与状态列粘连。
- 示例个人源：[Melieahs/mup-personal](https://github.com/Melieahs/mup-personal)（`index.json` + `manifests/chrome-discrete-gpu.json`，artifact 由内网 nginx `http://192.168.1.2:8090/` 提供）。
- 验证：`npm run build && npx vitest run` → 30 文件 257 项全绿 exit 0；隔离 HOME/MUP_ROOT 实测 `repo add https://raw.githubusercontent.com/Melieahs/mup-personal/main` → `install -y chrome-discrete-gpu`（360 MB zip，52 s，含解包）→ `list`（installed / mup-personal）→ 磁盘 `Google Chrome.app` 版本 158.0.8127.108，全部 exit 0；未开启开关时同一安装返回 exit 7。

### 10.9 0.4.1：明文 HTTP 改为安装确认放行（2026-12-07）

用户反馈「每次手动改 config.json 太麻烦，主要是方便自己装 app」。D19 的主路径因此从「配置开关」改为「安装确认」，`security.allowInsecureHttp` 保留为完全非交互场景的持久放行（decisions.md D19 修订段）：

- `install`/`upgrade` 的确认提示会列出明文下载地址（`Note: these artifacts are downloaded over plain HTTP (sha256 is still verified):` 后跟 `id url`）；回答 `y`、或 `-y`/`--json`（视为确认）即放行本次安装；`n` 或 stdin 关闭以退出码 5 取消，不发起下载。
- `show` 不再因 http artifact 拒绝（manifest 层 V5 只保留 URL 结构检查）。
- warning 文案区分来源：`confirmed at install time` / `confirmed at upgrade time` / `allowed by config security.allowInsecureHttp`。
- 新增 `tests/cli/insecure-http.test.ts` 6 项（-y 安装、交互 y、n、EOF、dry-run 提示、show），总数 31 文件 263 项。
- `upgrade` 输出降噪：`update.strategy` 为 `self`/`disabled` 的包不再打印磁盘版本与记录不一致的 note；`already at X` 默认折叠为一行汇总（`N package(s) already at the latest version`），加 `-v` 才逐条列出。
- 版本 0.4.1（`src/cli/env.ts` + `package.json`）。

### 10.10 0.5.0：purge 与 doctor 进入命令面（2026-12-07）

两个 P2 优先级命令提前落地为 v0.5.0 命令（cli-spec §2.5 / §2.12 同步为已实现，详见 `docs/p1-test-report.md` 与 decisions.md D19/D20）：

**`mup purge <pkg>...`（remove 的数据清理超集）**

- app 阶段语义与 `mup remove` 完全一致（删 .app、校验记录路径、拒运行中、移除 installed.json 记录）；data 阶段清理 `purge.paths`、`uninstall.paths` 与按已安装 `bundleId` 派生的标准 `~/Library` 目录（Application Support、Caches、Containers、HTTPStorages、Logs、Saved Application State、WebKit、`Preferences/<bundleId>.plist`），只处理实际存在的项。
- **安全默认值**：所有 data 路径在确认提示前解析并校验——`$HOME` 下仅允许 `~/Library/<name>`（≥2 级）与深度 ≥2 的隐藏目录（如 `~/.config/<name>`），或 `/Library/Application Support|Caches|Preferences|Logs` 之下且不等于这些根；`~/Documents`、`~/Desktop`、`~/.ssh`、`~/Library` 本身、`/System`、`/usr` 等系统位置、相对路径、裸 `~` 与通配符（`*`/`?`）一律拒绝（退出码 1，零修改）；删除前对存在路径做 `realpath` 复验，符号链接越界同拒。
- 默认移入 `~/.Trash`（重名追加时间戳，可恢复）；`purge.trash=false` 才直接删除。交互确认逐条列出 app 与 data 路径，`n`/EOF 取消（退出码 5，零修改），`-y`/`--json` 视为确认。
- **中断续清**：确认后 data 阶段计划写入 `$MUP_ROOT/state/purge-pending.json`，完成后删除；下次 purge 自动补完（持锁、无需再确认）。`--dry-run` 与 `--keep-user-data` 均不触发恢复（pending 与数据保留）。
- `--keep-user-data` 只做 remove；`--json` 输出 `{purged, failed, kept?}`，`data[].action` ∈ `trashed|removed|missing|failed|kept`。退出码：0 成功、1 不安全路径/坏 Manifest、3 未安装、5 取消、10 部分失败。

**`mup doctor`（环境与状态自检，除创建缺失 `$MUP_ROOT` 外只读）**

- 8 类检查，每项一行 `[PASS]/[WARN]/[FAIL]`（`[状态] 名称: detail` + hint）：data directory、config（解析失败 FAIL 并带原因）、sources（本地源 index 缺失 FAIL；https 源不可达 5s 超时只 WARN）、lock（陈旧锁 WARN）、disk space（<2 GiB WARN）、tools（`hdiutil`/`codesign`/`spctl`/`plutil` 缺失 WARN）、installed state（记录缺失 FAIL；`install.dir` 中非 mup 管理的 bundle 仅 PASS 附注 `not managed by mup`）、cache（只报告大小）。
- 末行汇总 `<N> passed, <N> warnings, <N> failed`；存在任一 FAIL 退出码 1，否则 0。`--json` 输出 `{checks: [{name, status, detail, hint?}], summary: {pass, warn, fail}}`。

验证：`npm run build` exit 0；全量 `npx vitest run` 37 文件 330 项全绿 exit 0（含 purge 28 项、doctor 11 项专项）；越界路径、symlink 白名单内逃逸、通配符、白名单正反例等对抗用例全部 exit 1 且零修改（`docs/p1-test-report.md` §16，R01–R10 PASS）。

**已知限制（v0.5.0）**

- `isAllowedHomePath` 对 `$HOME` 下任意隐藏二级路径放行，包括 `~/.Trash/<name>` 与 `$MUP_ROOT` 内的隐藏目录；一个恶意 manifest 因而可以声明删除 mup 自身状态（自伤，不跨用户）。当前判定为可接受风险，后续版本再收紧。
- `--dry-run` 与 `--keep-user-data` 遇到待续清的 `purge-pending.json`、且该应用的 `installed.json` 记录已被上次中断的 purge 删除时，主流程仍会报 `package is not installed`（退出码 3）；这是信息性退出码，数据与 pending 均未改动，正常 `purge` 重跑即可完成续清（exit 0）。
- 中断恢复完成、原安装记录已不存在时，`--json` 中该包的 `app` 为 `{path: "", action: "missing"}`（记录已删，无从得知原路径）。
### 10.11 0.6.0（未发布）：manifest 生成器 mup-gen

**新能力**

- 独立生成器 CLI `mup-gen`（`bin/mup-gen.mjs`；npm pack 后为全局命令，`package.json` bin 已注册）：
  - `mup-gen github <owner/repo | 仓库 URL | release/tag URL | 资产直链>`：latest 或 `--tag`，dmg/zip/tar 资产评分筛选（`--asset` 正则覆盖、`--arch`/`--format` 约束）；sha256 优先 release digest，缺失时下载计算；`--max-download-mb`（默认 500）超限退出码 4。
  - `mup-gen app <Foo.app> --url <https-url>`：读 Info.plist（bundleId/CFBundleShortVersionString/minOS）+ `lipo` 架构；`--archive` 用 ditto 打包并回填 sha256/size。
  - 共性：`--out <dir>` 写 `<out>/manifests/<id>.json`（`--id` 可覆盖），产物全部过 `checkManifest` V1–V11 自校验（V12 仅警告）后才写盘；`--dry-run`/`--json`/`--no-inspect` 等见 [`docs/manifest-generator.md`](manifest-generator.md)。
- `--submit <repo-root>`：把生成的 manifest 写入 mup-packages 工作树 `manual/manifests/<id>.json`（幂等按 `docs/manifest-generator.md` §10.3.1 规范：剥离 `provenance.convertedAt`/`upstream.syncedAt` 后比较；实现差异由 t69 跟进），打印后续 git/PR 命令；**只写文件，不自动 commit、不直推 main**。`mup-packages manual/` 同 id 覆盖 CI 自动转换产物，CI 合并规则与 `scripts/merge-manual.mjs` 见 [`docs/submit-channel.md`](submit-channel.md)（D20）。
- 库函数 `src/generator/submit.ts`（GitHub REST Git Data API）：blob/tree/commit/refs/PR 单 commit 原子上传；alreadyPresent 字节级幂等；同 id 不同内容冲突拒绝；PR 已存在（422）复用既有 PR；CLI 接线留待后续任务。

**安全注意事项**

- token 三级来源：`MUP_GITHUB_TOKEN` 环境变量 → `~/.mup/credentials.json` 的 `github.token`（0600）→ 无则退出码 5 明确提示；token 只用于 GitHub API 认证头，不打印、不落日志、不写入产物。
- `--submit` 仅写本地 `manual/` 文件；进入官方源必须走 PR 审查（人工或 CI 合并门 `merge-manual.mjs` 退出 0 方可合并），不存在绕过 PR 直推 main 的路径。
- 生成器下载 release 资产后以 digest/sha256 校验，`--max-download-mb` 防超大下载；pkg 资产直接退出码 7（UNSUPPORTED，N3 非目标）。

**限制与已知问题（0.6.0）**

- pkg 资产不受支持（选择到 pkg 资产退出码 7）；binary/manpage 等 artifact 类型同样不生成。
- `--submit` 的 GitHub REST 真实提交为库函数形态，`mup-gen` CLI 参数尚未接线（`docs/manifest-generator.md` §10 记录了接线状态与库调用示例）。
- F-G5（t69 跟进中）：t50 的 `--submit` 幂等比较为逐字节比较，未按 §10.3.1 剥离 `provenance.convertedAt`/`upstream.syncedAt`，重复 `--submit` 到已存在但时间戳不同的文件会报冲突。
- `mup contribute`（cli-spec §2.16）仍为规划；凭据顺序与 mup-gen 不同（contribute 计划含 Keychain）。

验证：`npm run build` exit 0；全量 `npx vitest run` exit 0（生成器专项 `tests/generator/`，`--submit` 通道 15 项 `tests/generator/submit.test.ts` 全绿）；`npx tsc -p tsconfig.json --noEmit` exit 0。

### 10.12 0.6.0（未发布）：GUI 生成器 mup-gen.app

**新能力**

- SwiftUI 原生生成器 `mup-gen.app`（规格 [`docs/gui-generator.md`](gui-generator.md) v0.2；测试报告 [`docs/gui-generator-test-report.md`](gui-generator-test-report.md)）：
  - 三种输入：GitHub 仓库/仓库 URL/release·tag URL/资产直链粘贴、本地 `.app` 拖拽或选择；GUI 内 L1-L12 校验，完整 V1-V12 仍由 mup 客户端在安装期复验。
  - 字段映射 M1-M30 与 CLI `mup-gen` 一致（相同输入逐字节相同的 manifest，忽略时间戳字段）。
  - 提交到 mup-packages `manual/`：dry-run 预览 + GitHub REST 直接开 PR；等价（剥离 `convertedAt`/`syncedAt`）提示无需提交，不等价默认停止、显式勾选覆盖后走 `manual/<id>-<yyyyMMddHHmm>` 分支。
  - 保存到目录 / 复制 JSON / 提交 PR 三出口；无 Node、零第三方依赖。
- 构建：`bash scripts/build-gui.sh`（`--arch x86_64|arm64|universal`，默认 x86_64，release，ad-hoc 签名）→ `dist/mup-gen.app`；版本唯一来源 `gui/Sources/MupGenCore/VERSION`；运行 `open dist/mup-gen.app`。
- 质量：`swift test` 68/68 全绿（含 redirect 重定向续传、平台资产排除词边界、提交等价/覆盖通道回归）；复审 t68 verdict=pass。

**安全注意事项**

- token 仅存储于本机 Keychain（提交时使用，scope 至少 `public_repo`），不上传日志；`dry-run` 零写入。
- GUI 提交一律走 PR 审查，与 `--submit` 相同的 manual/ 合并门（`merge-manual.mjs` V1-V11 阻断）适用。

**限制与已知问题（0.6.0）**

- 未签名/未公证（ad-hoc）：首次打开需右键「打开」绕过 Gatekeeper；Developer ID 签名与 notarization 为 P1。
- 当前产物为 x86_64 单架构（universal 为 `--arch universal` 可选）；最低 macOS 14.0（LSMinimumSystemVersion）。
- GUI 交互真机手测（VoiceOver/键盘 27 项）尚未执行，待用户授权（见 gui-generator-test-report.md）。

验证：`swift build` 0 警告；`swift test` 68/68 exit 0；`bash scripts/build-gui.sh` exit 0 产出 `dist/mup-gen.app`（x86_64，1,465,120B，ad-hoc）；`plutil -lint` / `otool -L`（26 条全系统库，无 node）/ `codesign -dv` 静态验收通过。


### 10.13 0.7.0：版本指定与历史版本归档

- 命令：`mup install <pkg>@<version>`、`mup upgrade <pkg>@<version>`；`@latest` 等价不带版本。非法语法 exit 2（空名/空版本/多个 `@`）。
- 解析顺序：先匹配源的当前版本（`compareVersions == 0`），不匹配时查源同级 `archive/index.json`，再懒拉 `archive/manifests/<id>/<version>.json`；缓存到 `$MUP_ROOT/repos/<name>/archive-index.json` 与 `repos/<name>/archive/manifests/`，`mup update` 会丢弃归档索引缓存以刷新版本列表。
- pin：指定版本安装/升级成功后 `installed.json` 写 `hold: true` + `requestedVersion`；`list`/`list --upgradable`/`show` 显示 pinned，自动升级跳过；`mup unhold <id>` 解除。
- 错误：版本不可用（未安装时）exit 3，列出当前版本与归档版本（≤10）；源 URL 不以 `/source` 结尾时 warning "has no version archive" 且只匹配当前版本。
- 源侧：`scripts/archive-manifests.mjs --source <dir> --archive <dir>` 只增不减地归档每个发布版本；mup-packages CI 在生成前后各归档一次（A→B→C），首份归档 3259 个版本。
- 测试：49 文件 443 项全绿；端到端验收见 [version-pin-verification.md](version-pin-verification.md)（8 场景 PASS）。

### 10.14 0.7.1：mup-gen.app dmg bundleName 修复

- 问题：GUI（0.1.0）对 dmg 资产把 `.app` 复制为固定名 `inspected.app` 再读 Info.plist，导致生成的 manifest `bundleName` 恒为 `inspected.app`（bundleId/版本正确），安装后应用名错误。CLI `mup-gen` 不受影响（`src/generator/inspect.ts` 用原始 basename）。
- 修复：`gui/Sources/MupGenCore/ArchiveInspector.swift` 改为按原始 `.app` 名落盘（`app.lastPathComponent`），新增 `ArchiveInspectorTests.testDMGBundleKeepsRealName` 回归测试（用 `tests/fixtures/artifacts/hello-1.0.0.dmg`）。
- 版本：CLI 0.7.1（无行为变化，仅版本号）、GUI 0.1.1；产物 `mup-0.7.1-darwin-x64`、`mup-gen-0.1.1-darwin-x64.zip`。
- 验证：`swift test` 69/69；`npm test`（以本次输出为准）；`bash scripts/build-gui.sh` 与 `node scripts/build-sea.mjs --smoke` 均 exit 0。
### 10.14 0.7.1：mup-gen.app dmg bundleName 修复\n\n- 问题：GUI（0.1.0）对 dmg 资产把  复制为固定名  再读 Info.plist，导致生成的 manifest  恒为 （bundleId/版本正确），安装后应用名错误。CLI  不受影响（ 用原始 basename）。\n- 修复： 改为按原始  名落盘（），新增  回归测试（用 ）。\n- 版本：CLI 0.7.1（无行为变化，仅版本号）、GUI 0.1.1；产物 、。\n- 验证： 69/69；
> mup@0.7.1 pretest
> npm run build


> mup@0.7.1 prebuild
> npm run gen:schema


> mup@0.7.1 gen:schema
> node scripts/gen-schema.mjs


> mup@0.7.1 build
> tsc -p tsconfig.json && node scripts/make-cli-shim.mjs


> mup@0.7.1 test
> vitest run


 RUN  v5.1.2 /Users/cyu/Documents/deepseek-harness/develop/mup

 ✓ tests/platform/dmg.test.ts (2 tests) 4946ms
   ✓ installPackage (dmg) (2)
     ✓ mounts the dmg, copies the app into install.dir and detaches the mount 3054ms
     ✓ unpackDmg extracts the app and leaves no mount behind 1887ms
 ✓ tests/generator/emit.test.ts (14 tests) 8331ms
   ✓ mup-gen --submit idempotency (5)
     ✓ reports already present for a second submit with a different --now 1157ms
     ✓ reports JSON Pointer differences and exits 1 when a field changed 1037ms
     ✓ caps the conflict report at ten pointers and summarizes the rest 819ms
     ✓ overwrites an equivalent manifest with --force and writes the new timestamps 849ms
     ✓ treats a corrupt existing manifest as different, then --force replaces it 1027ms
   ✓ mup-gen --submit --dry-run states (4)
     ✓ reports already present with a different --now and writes nothing 982ms
     ✓ reports would overwrite with --force and writes nothing 857ms
     ✓ reports conflict with pointers and writes nothing 1242ms
 ✓ tests/repo/https-source.test.ts (12 tests) 6283ms
   ✓ https sync (7)
     ✓ registers an https source, syncs its manifests and revalidates with an etag 1042ms
   ✓ repo add <url> (CLI) (2)
     ✓ derives the name, syncs and lists the source as https 2282ms
     ✓ accepts a custom name and refreshes through update 2315ms
 ✓ tests/generator/inspect.test.ts (7 tests) 13090ms
   ✓ inspect helpers (7)
     ✓ reads Info.plist and lipo from the Demo fixture 433ms
     ✓ keeps the real .app name when inspecting a dmg 12274ms
     ✓ unpacks an archive and locates its single .app bundle 371ms
 ✓ tests/cli/doctor.test.ts (11 tests) 6071ms
   ✓ mup doctor (11)
     ✓ reports a clean environment as all PASS and only creates the data dir 479ms
     ✓ fails on a corrupt config.json with a readable message and a hint 324ms
     ✓ puts the config parse reason in the --json detail too 469ms
     ✓ fails when a registered local source lost its index.json 1428ms
     ✓ warns for an unreachable https source and still exits 0 485ms
     ✓ warns about a stale lock whose pid is gone 491ms
     ✓ prints the cache size in human units 651ms
     ✓ warns when an installed record points at a missing bundle 355ms
     ✓ reports unmanaged bundles as PASS detail, not a WARN 395ms
     ✓ emits checks and a summary as JSON 324ms
     ✓ keeps the same failing report under --dry-run 667ms
 ✓ tests/scripts/archive-manifests.test.ts (9 tests) 4560ms
   ✓ archive-manifests (9)
     ✓ first run archives every source manifest and writes the index 526ms
     ✓ is idempotent: a second run keeps every byte and the old generatedAt 507ms
     ✓ skips unparseable manifests, counts them, and keeps going 613ms
     ✓ keeps history after the source drops a package and publishes a new version 955ms
     ✓ never overwrites the first archived bytes of an id@version 574ms
     ✓ rebuilds a deleted index from the archive tree 528ms
 ✓ tests/scripts/build-source.test.ts (9 tests) 6235ms
   ✓ build-source --input (offline) (6)
     ✓ produces manifests, index.json and upstream.json with the documented fields 856ms
     ✓ is idempotent: a second run with the same input writes nothing 1257ms
     ✓ honors --limit 573ms
     ✓ isolates a single failing cask and records the reason 1428ms
     ✓ rejects malformed input JSON with exit code 2 473ms
     ✓ rejects conflicting input modes with a usage error 327ms
   ✓ build-source --casks (network) (3)
     ✓ fetches the endpoint and derives fetchedAt/etag from the response 418ms
     ✓ probes extension-less artifact URLs with HEAD and recovers the format 530ms
     ✓ fails with exit code 3 on HTTP errors 367ms
 ✓ tests/generator/cli.app.test.ts (12 tests) 3873ms
   ✓ mup-gen app mode (12)
     ✓ writes <out>/manifests/<id>.json 536ms
     ✓ packs --archive as zip and backfills size and sha256 1025ms
     ✓ submits to manual/ once and reports an identical manifest as already present 884ms
     ✓ rejects a submit id already provided by the automatic source 359ms
 ✓ tests/generator/github.test.ts (16 tests) 19608ms
   ✓ mup-gen github mode (mocked API) (12)
     ✓ uses the latest release endpoint and prefers asset.digest without downloading 538ms
     ✓ uses --tag and the tags endpoint, leaving sha256 absent when the digest is missing 494ms
     ✓ downloads a file asset, unpacks it and reads Info.plist fields 1215ms
     ✓ keeps the real .app name for dmg assets 15697ms
     ✓ infers the format of an extensionless direct asset from content_type 461ms
     ✓ accepts --format for an extensionless direct asset without content_type 578ms
     ✓ returns NOT_FOUND for 404 and VERIFY for persistent 5xx 501ms
 ✓ tests/platform/install.test.ts (6 tests) 1520ms
   ✓ installPackage (zip) (5)
     ✓ installs a zip app into install.dir and records bundle metadata 817ms
     ✓ warns (but still installs) when the bundle version differs from the manifest 554ms
 ✓ tests/platform/backup.test.ts (8 tests) 1149ms
   ✓ listBackups / pruneBackups (1)
     ✓ lists versions newest first and prunes the rest 725ms
 ✓ tests/platform/https.test.ts (6 tests) 2976ms
   ✓ https artifacts (F9) (6)
     ✓ downloads over https and verifies the artifact sha256 425ms
     ✓ installs an app from an https artifact (A57) 421ms
     ✓ allows a slow but steady download to outlast the timeout window 1524ms
     ✓ fails with code 4 when the body stalls (idle timeout) 559ms
 ✓ tests/cli/insecure-http.test.ts (6 tests) 22150ms
   ✓ plain http artifacts (6)
     ✓ installs after -y (yes is the opt-in) and warns about the transport 6873ms
     ✓ installs when the interactive prompt is answered y 5101ms
     ✓ aborts with 5 when the prompt is answered n 2627ms
     ✓ aborts with 5 on EOF (closed stdin) instead of fetching over http 2873ms
     ✓ mentions the plain http transport on a dry run 2190ms
     ✓ shows an http package without failing validation 2481ms
 ✓ tests/converter/converter.test.ts (24 tests) 4711ms
   ✓ CLI (6)
     ✓ shows help and version without an input 766ms
     ✓ converts a single fixture end to end with --index and --report 447ms
     ✓ uses --format-hints to resolve an extension-less artifact URL 536ms
     ✓ writes nothing in --check mode 338ms
     ✓ reports partial success in --check mode when a container cannot be inferred 867ms
     ✓ rejects usage errors and unreadable input with the documented codes 1380ms
 ✓ tests/platform/remove.test.ts (4 tests) 1658ms
   ✓ removePackage (4)
     ✓ removes the app and its record but keeps unrelated user data 824ms
     ✓ --dry-run keeps both the bundle and the record 751ms
 ✓ tests/repo/tap.test.ts (5 tests) 1346ms
   ✓ syncTapRepo (2)
     ✓ records an error and keeps the previous copy when the tap cannot be fetched 672ms
 ✓ tests/scripts/merge-manual-install.test.ts (3 tests) 2300ms
   ✓ merge-manual install-phase validation (3)
     ✓ merges with --arch arm64 and warns on V12 without blocking 334ms
     ✓ defaults to --arch x86_64 and --macos 26 1752ms
 ✓ tests/generator/submit.test.ts (15 tests) 2169ms
   ✓ scripts/merge-manual.mjs (3)
     ✓ merges manual manifests over the build result and reports failures 535ms
     ✓ exits 0 on an empty manual directory 475ms
     ✓ does not write the index when every manual manifest fails validation 665ms
 ✓ tests/core/lock.test.ts (6 tests) 2101ms
   ✓ acquireLock (4)
     ✓ writes a LockInfo payload and releases it 361ms
   ✓ cross-process locking (2)
     ✓ a second process exits with code 6 while the first holds the lock 736ms
     ✓ recovers a lock left behind by a killed process 627ms
 ✓ tests/platform/download-headers.test.ts (4 tests) 844ms
   ✓ download headers (t40) (4)
     ✓ ignores headers on file:// acquisition 319ms
 ✓ tests/cli/cli.test.ts (26 tests) 26387ms
   ✓ version and help (5)
     ✓ prints mup, node and root versions without creating the data dir 461ms
     ✓ shows the command table including repo and purge 309ms
     ✓ shows per-command help 325ms
     ✓ rejects unknown help targets 696ms
   ✓ usage errors (6)
     ✓ exits 2 for unknown commands 301ms
     ✓ exits 2 when install gets no package 437ms
     ✓ reports commands outside P0/P1 with exit 7 376ms
   ✓ read-only commands in an empty environment (1)
     ✓ does not create the data dir 1366ms
   ✓ repositories (7)
     ✓ adds a local repository and indexes it 5145ms
     ✓ numbers Hit lines across repositories 3693ms
     ✓ rejects duplicate repositories with exit 1 1909ms
     ✓ rejects relative paths with exit 2 478ms
     ✓ rejects an invalid repository source with exit 1 and leaves no config 486ms
     ✓ removes a repository and reports missing ones with exit 3 1865ms
     ✓ rejects repo without a subcommand 705ms
   ✓ error envelopes (2)
     ✓ emits a JSON failure envelope with the exit code 454ms
     ✓ exits 3 for missing packages and missing index entries 1487ms
   ✓ platform gate and repo list (B17, A54) (3)
     ✓ B17: MUP_FORCE_PLATFORM=linux refuses every command with exit 1 664ms
     ✓ B17: MUP_FORCE_PLATFORM=darwin keeps working on macOS 551ms
   ✓ error prefixes and the empty merged index (F7r, F10/A50) (2)
     ✓ F7r: usage errors carry exactly one "mup: " prefix 2519ms
     ✓ F10/A50: update with an empty configuration still writes the merged index 893ms
 ✓ tests/platform/download.test.ts (6 tests) 930ms
 ✓ tests/platform/register.test.ts (3 tests) 1720ms
   ✓ registerApplication (3)
     ✓ flags menu-bar apps that declare LSUIElement 449ms
     ✓ flags background-only apps 665ms
     ✓ treats a regular GUI app as visible 604ms
 ✓ tests/generator/assets.test.ts (8 tests) 17ms
 ✓ tests/core/state.test.ts (9 tests) 676ms
 ✓ tests/converter/ruby.test.ts (6 tests) 70ms
 ✓ tests/core/config.test.ts (10 tests) 341ms
 ✓ tests/repo/source-index.test.ts (4 tests) 409ms
 ✓ tests/core/manifest.test.ts (22 tests) 45ms
 ✓ tests/platform/install-tar.test.ts (5 tests) 2636ms
   ✓ unpackTar (t40) (3)
     ✓ unpacks a gzip tar and finds the single .app 997ms
     ✓ fails with VERIFY when the tar has no .app 467ms
     ✓ routes format tar through unpackArtifact 679ms
   ✓ installPackage (tar, t40) (2)
     ✓ installs a tar.gz app into install.dir and records metadata 489ms
 ✓ tests/cli/progress.test.ts (5 tests) 10ms
 ✓ tests/core/paths.test.ts (11 tests) 14ms
 ✓ tests/core/manifest-headers.test.ts (4 tests) 148ms
 ✓ tests/converter/headers-tar.test.ts (11 tests) 244ms
 ✓ tests/generator/args.test.ts (8 tests) 16ms
 ✓ tests/core/validator.test.ts (7 tests) 176ms
 ✓ tests/core/version.test.ts (7 tests) 12ms
 ✓ tests/generator/naming.test.ts (6 tests) 22ms
 ✓ tests/cli/parser.test.ts (7 tests) 67ms
 ✓ tests/core/types.test.ts (4 tests) 9ms
 ✓ tests/cli/confirm.test.ts (5 tests) 86ms
 ✓ tests/sea/build.test.ts (5 tests) 48ms
 ✓ tests/generator/id.test.ts (3 tests) 8ms
 ✓ tests/platform/signature.test.ts (3 tests) 7ms
 ✓ tests/cli/maintenance.test.ts (11 tests) 40487ms
   ✓ clean (5)
     ✓ reports the freed space and removes every cache entry 2635ms
     ✓ does nothing on a dry run 1574ms
     ✓ takes the lock before scanning and deleting 1211ms
     ✓ aborts with 5 on EOF and keeps the cache 1912ms
     ✓ says nothing to clean for an empty cache 2299ms
   ✓ autoremove (6)
     ✓ removes obsolete backups and orphaned cache files only 5051ms
     ✓ removes the whole backup tree of a package that is no longer installed 4213ms
     ✓ reports the plan on a dry run without deleting 6619ms
     ✓ takes the lock before deleting 6800ms
     ✓ is idempotent 3962ms
     ✓ aborts with 5 on EOF 4209ms
 ✓ tests/cli/install.test.ts (10 tests) 46087ms
   ✓ install (7)
     ✓ installs from a native repository and records state 7220ms
     ✓ reports already installed packages without reinstalling 5550ms
     ✓ performs a dry run without touching the disk 2271ms
     ✓ emits a JSON envelope on success 7063ms
     ✓ exits 7 for pkg artifacts 5428ms
     ✓ exits 3 for an unknown repository 2471ms
     ✓ exits 6 when another process holds the lock 3645ms
   ✓ remove (3)
     ✓ removes the app and the state record 5090ms
     ✓ keeps the app when the confirmation is declined by EOF 4086ms
     ✓ performs a dry run without deleting anything 3259ms
 ✓ tests/cli/version-pin.test.ts (12 tests) 52859ms
   ✓ install pkg@version (7)
     ✓ installs the current version and records the pin 5579ms
     ✓ treats @latest as no version and does not pin 6107ms
     ✓ installs an archived version, caches it and reinstalls from the cache 7434ms
     ✓ exits 3 and lists the available versions for an unknown version 3003ms
     ✓ lists at most ten available versions 3435ms
     ✓ exits 2 for malformed @version syntax 4849ms
     ✓ warns and only matches the current version when the source has no archive 3091ms
   ✓ upgrade pkg@version (3)
     ✓ upgrades to an archived version and pins it 5651ms
     ✓ exits 3 for a version that does not exist 4342ms
     ✓ skips a pinned package and names the pin 3133ms
   ✓ pinned packages in list and show (2)
     ✓ shows pinned in list and list --upgradable 3172ms
     ✓ shows the installed version and the pin 3057ms
 ✓ tests/cli/upgrade.test.ts (18 tests) 95793ms
   ✓ upgrade (11)
     ✓ upgrades to the index version, backs up the old bundle and runs the new one 10659ms
     ✓ performs a dry run without writing anything 5995ms
     ✓ exits 3 for a package that is not installed 7513ms
     ✓ skips a held package and explains why 7728ms
     ✓ skips self-updating and disabled packages 5475ms
     ✓ does not explain a disk version mismatch for self-updating packages 4886ms
     ✓ folds "already at X" into one summary line unless -v is given 2959ms
     ✓ skips a package that is not in the index 3141ms
     ✓ --no-backup replaces without keeping a copy 4242ms
     ✓ rolls back the old bundle and record when the new artifact fails verification 3439ms
     ✓ --json returns the structured upgrade result 3996ms
   ✓ replace safety (3)
     ✓ keeps the old bundle when --no-backup is combined with a bad artifact 2973ms
     ✓ refuses a forged bundle version before backing up or downloading 5520ms
     ✓ rejects an index version that would escape the backup tree 3525ms
   ✓ hold / unhold and list (4)
     ✓ is idempotent and writes the hold flag 3772ms
     ✓ exits 3 for a package that is not installed 6728ms
     ✓ shows held in list and lists upgradable packages 6860ms
     ✓ lists nothing when every package is current 6372ms
 ✓ tests/cli/purge.test.ts (28 tests) 128382ms
   ✓ purge (28)
     ✓ removes the app and moves the declared data to the Trash 9060ms
     ✓ rejects declared paths outside $HOME and the /Library allow-list 5232ms
     ✓ rejects traversal and system paths 8962ms
     ✓ performs a dry run without changing anything 8386ms
     ✓ aborts on EOF without touching any path 3569ms
     ✓ exits 3 when the package is not installed 1791ms
     ✓ exits 10 for a partial failure and names every failed path 4185ms
     ✓ exits 10 when one of several packages is not installed 3548ms
     ✓ exposes the purge structure in --json 3086ms
     ✓ deletes the data directly when the manifest sets purge.trash=false 2972ms
     ✓ keeps the data with --keep-user-data 3103ms
     ✓ reports kept data paths with the kept action 4081ms
     ✓ rejects a declared path that escapes $HOME through a symlink 2889ms
     ✓ accepts a symlink that still resolves inside $HOME 2787ms
     ✓ resumes an interrupted purge from the pending journal 6149ms
     ✓ does not resume the journal during --dry-run 3881ms
     ✓ holds the journal when --keep-user-data asks to keep the data 5364ms
     ✓ finishes the journal even after the installed record is gone 6746ms
     ✓ exits 0 with a success summary when the interrupted record is gone 9159ms
     ✓ keeps exit 3 for a package that was never installed and has no journal 2231ms
     ✓ exits 0 for a journal whose package was never installed 2045ms
     ✓ exits 10 and journals only the failed paths when recovery cannot finish 3199ms
     ✓ includes a resumed recordless package in the --json purged array 6126ms
     ✓ rejects broad $HOME locations that are not Library or hidden trees 5196ms
     ✓ accepts hidden trees with two segments and ~/Library subtrees 3943ms
     ✓ rejects wildcard declarations instead of expanding them 3568ms
     ✓ cleans the standard per-bundle Library locations 3754ms
     ✓ ignores per-bundle Library locations that do not exist 3363ms

 Test Files  49 passed (49)
      Tests  443 passed (443)
   Start at  14:07:38
   Duration  128.98s (tests 99%, import 1%)（以本次输出为准）；Building mup-gen (release, x86_64)…
Built /Users/cyu/Documents/deepseek-harness/develop/mup/dist/mup-gen.app
  architectures: x86_64
Executable=/Users/cyu/Documents/deepseek-harness/develop/mup/dist/mup-gen.app/Contents/MacOS/mup-gen
Identifier=dev.melieahs.mup-gen
Format=app bundle with Mach-O thin (x86_64)
Run: open "/Users/cyu/Documents/deepseek-harness/develop/mup/dist/mup-gen.app" 与 [36mStart injection of NODE_SEA_BLOB in /Users/cyu/Documents/deepseek-harness/develop/mup/dist/mup-0.7.1-darwin-x64...[0m
[32m💉 Injection done![0m
Built dist/mup-0.7.1-darwin-x64 (78.9 MiB)
mup 0.7.1
node v24.22.3
root /Users/cyu/Documents/deepseek-harness/develop/mup/dist/sea-tmp/smoke-home/.mup 均 exit 0。\n
### 10.15 0.7.2：源内容修复后客户端缓存不刷新

- 问题：`mup update` 对 https 源只同步 `index.json`，manifest 由首次使用懒下载；当 `index.json` 未变（HTTP 304）时旧 manifest 缓存被永久保留，源端修正同版本 manifest 字段（如 `bundleName`、`sha256`）后客户端永远看不到。
- 修复：`src/repo/sync.ts` 的 304 分支同样丢弃 `repos/<name>/manifests/` 缓存与 `archive-index.json`，下次访问重新懒拉；不是 304 的全量同步行为不变。
- 测试：`tests/repo/https-source.test.ts` 新增回归（缓存建立 → 304 → 缓存被清 → 懒拉重取），全量 49 文件 444 项全绿。
- 验证：对 mup-personal 实跑 `mup update` → 缓存清空 → `mup show notadep-smartdock` 取到修正后的 `bundleName: SmartDock.app`。
