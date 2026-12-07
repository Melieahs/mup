# mup P1 阶段一验收测试报告

> 验证对象：P1 阶段一（upgrade / hold / clean / autoremove；终端 launcher 已于 t31 撤销，原 AC1/AC2 记录仅作追溯）
> 验证方式：独立黑盒执行，隔离 HOME 与 $MUP_ROOT，不修改源码
> 报告日期：2026-12-07
> 历史基线（v1.0）：仓库 HEAD `51700d1` + t24 未提交工作树；测试用 `dist/` 构建于 2026-12-07 12:16（`npm run build`，exit 0）
> 最终基线（v1.2）：t31 完成后的工作树（launcher 已移除），`npm run build` 于 2026-12-07 13:30 重新构建；`npx vitest run` 29 files / 249 tests 全绿（见 §9.5.1）
> 版本号更新（2026-12-07）：package.json / `mup version` 由 0.1.0 升为 0.3.2，并新增 SEA 版本一致性断言（30 files / 254 tests）；本报告其余基线数字为版本号升级前实测，保留作历史。
> 报告版本：v1.2（定稿，2026-12-07）。§3–§8 为 t24 基线追溯记录，§9.1–§9.4 为 t28 基线（v1.1），§9.5 为 t31 撤销 launcher 后的定稿复测
> **launcher 撤销说明**：用户决定撤销终端 launcher shim（`~/.local/bin/<id>`）功能（t31 实现移除，避免与 app 自带 CLI 替身冲突）。本报告中 launcher / bin.dir / 旧 shim 迁移相关内容（§1 AC1/AC2/F4、§4.1、§4.2、§6 F4、§9.2 L-10/L-11）按『已撤销』处理，不作为已交付能力；撤销后的完整回归见 §9.5

## 1. 结论摘要

P1 阶段一在 t24 基线（v1.0）上 10 条验收 8 PASS / 1 FAIL / 1 未覆盖；t28 完成修复后（v1.1，2026-12-07 13:11 构建）复测：**AC4、AC9 转为 PASS，F1/F2/F3/F7 全部关闭**；t31 撤销 launcher 后（v1.2，13:30 构建，29 files / 249 tests；13:52 提交前复跑为 30 files / 253 tests，含并行新增 SEA 测试 4 项）完成一轮完整回归（§9.5）：**upgrade/hold/unhold/clean/autoremove/list/show/search/repo/`--json`/锁/错误码全部 PASS，磁盘无 shim、记录无 launcher 字段、旧 config 的 `bin` 键被保留**；AC1/AC2/F4 随功能撤销转为『已撤销』；仅 AC6 因本机无真实签名样本保持未覆盖。

| 验收条目 | 覆盖内容 | 结果 | 依据 |
| --- | --- | --- | --- |
| AC1 | launcher 生成/可执行/remove 清理/外来文件保护 | 已撤销（t31 移除 launcher；v1.0 曾 PASS，记录仅作追溯） | §4.1、L-01～L-07 |
| AC2 | bin.dir 配置生效与非法值拒绝 | 已撤销（随 launcher 移除，t31） | §4.2、B-01～B-06 |
| AC3 | upgrade 成功 / --dry-run / 未安装 | PASS | §4.3、U-01～U-05 |
| AC4 | 备份路径、失败回滚、--no-backup | PASS（t28 修复，§8.2/§9.2） | §4.4、§8.2、§9.2 |
| AC5 | 跳过 hold / self / disabled / 索引不存在 | PASS（附 F5 观察） | §4.5、S-01～S-04 |
| AC6 | TeamID 变化阻断升级 | 未覆盖（无 TeamID 签名样本） | §4.6、§7 |
| AC7 | list --upgradable / held 显示 | PASS | §4.7、LS-01～LS-03 |
| AC8 | hold / unhold 幂等与状态机 | PASS | §4.8、H-01～H-07 |
| AC9 | clean / autoremove（含 dry-run/--json） | PASS（clean 与 autoremove 均在锁内重建计划，§9.3） | §4.9、§9.3、C-01～C-05、A-01～A-05 |
| AC10 | build + vitest 全绿 | PASS（定稿 29 files / 249 tests；提交前复跑 30 files / 253 tests，§9.5.1；t28 撤销前 32 files / 276 tests，§9.1） | §3、§9.1、§9.5.1 |

**主要发现（详见 §6）**：

| 编号 | 严重度 | 最终状态（v1.1） | 一句话 |
| --- | --- | --- | --- |
| F1 | high | 已修（t28），t29 复审确认；§9.2 复测通过 | 磁盘版本字符串可逃逸备份目录；修复后 exit 1 拒绝 unsafe version |
| F2 | high | 已修（t28），t29 复审确认；§9.2 复测通过 | `--no-backup` 升级失败时旧 `.app` 被删除；修复后旧 app 保留、记录一致 |
| F3 | medium | 已修（clean.ts 锁内 scanCache、autoremove 锁内 buildPlan）；§9.3 | clean/autoremove 在取锁前计算计划；现在删除计划在锁内重建 |
| F4 | low | 已撤销（t31 移除 launcher，finding 不再适用；修复记录保留供追溯） | 修改 bin.dir 后，旧目录中的 launcher 不会被清理 |
| F5 | low | 未修（P2 backlog） | `repo remove` 后未 `update` 时 upgrade 使用 stale 索引，提示 `already at X` 而非 `not in the package index` |
| F6 | low（观察项） | 未修（P2 backlog，需求待裁决） | 多包部分失败时 `--json` 返回 `ok:true` 且退出码非 0，与 P0 需求 §4.3 的失败外壳不一致 |
| F7 | low | 已修（失败输出 `N upgraded, M failed.`）；§9.2 | upgrade 失败时仍在 error 前打印 `0 upgraded, 0 newly installed, 0 to remove.` 汇总行，易误读 |
| F8 | low | 未修（fixture 维护项，非产品缺陷） | 仓库 `tests/fixtures/native-basic` 已无 `pkg-demo`/`hello-zip` 等 manifest（只剩 5 个），P0 用例 A29（pkg → exit 7）无法用当前仓库资产直接复现；派生合法 pkg manifest 后实测 exit 7（§9.5.6） |
| F9 | low | 未修（文档） | `docs/p0-release-notes.md` §10.5 验证段仍以 `32 files / 276 tests` 为基线、未标『撤销前』（其余 launcher 描述已按 0.3.1 同步） |
| F10 | low | 未修（版本管理） | `package.json` 与 `mup version` 输出为 0.1.0，而 README/release-notes 称 0.3.0/0.3.1（v0.3 能力已交付但版本号未提升） |
| F11 | low | 未修（文档与实现不一致） | release-notes §10.3 第 4 条称 pkg artifact「索引阶段被过滤，install 报 not found exit 3」；实测合法 pkg manifest 可入索引，install 报 V10 exit 7（与 P0 需求 A29 一致，§9.5.6） |

**总评**：AC3/AC5/AC7/AC8/AC9/AC10 的核心行为已实测通过；AC4 在 t24 基线上不满足『失败可回滚』要求，t28 修复后已按 §8.2、§9.2 实测通过；AC1/AC2 因用户决定撤销 launcher 功能（t31）转为『已撤销』，相关记录不再作为交付能力；AC6 需具备 teamId 的签名样本才能验证（P1 阶段二 backlog）；F1/F2/F3/F7 已修复并复测，F4 随 launcher 撤销失效，F5/F6 保留为 P2 backlog。

## 2. 环境与测试方法

### 2.1 环境

| 项 | 值 |
| --- | --- |
| 主机 | MacBookPro16,1，macOS 26.7.3 (25G342)，x86_64 |
| Node | v24.22.3（MacPorts `/opt/local/bin/node`） |
| npm | 随 Node 安装 |
| 项目 | `/Users/cyu/Documents/deepseek-harness/develop/mup`，mup 0.1.0 |
| 构建产物 | `dist/`，2026-12-07 12:16（t24 工作树） |
| 隔离 HOME | `/tmp/t25/h1` |
| 隔离 $MUP_ROOT | `/tmp/t25/root1` |
| CLI wrapper | `/tmp/t25/bin/mup` → `node dist/index.js`（调用时显式传入 HOME/MUP_ROOT） |
| 日志 | `/tmp/t25/out.log`；每用例脚本 `/tmp/t25/case-*.sh` |

### 2.2 测试资产（自建，payload 复用仓库 fixture）

仓库现有 fixture（`tests/fixtures/repo`）只提供索引元数据，payload 指向不可达的占位 URL，无法用于安装/升级。因此本报告在 `/tmp/t25` 构造了最小可安装源：

| 资产 | 内容 | 生成方式 |
| --- | --- | --- |
| `repo-v1` | 4 包：hello-cli、self-cli、disabled-cli、gone-cli，均 1.0.0 | `/tmp/t25-mkfixtures.mjs`；payload 从 `tests/fixtures/artifacts/hello-1.0.0.zip` 解包，改 `Info.plist` 的 bundle id/版本后用 `ditto` 重新打包 |
| `repo-v2` | 前 3 包 2.0.0；self-cli 带 `update.strategy=self`，disabled-cli 带 `disabled` | 同上 |
| `repo-v3` / `repo-v4` | 3.0.0 正常 / 4.0.0（sha256 全 0） | `/tmp/t25-make-ver.mjs <ver> <repo> [bad]` |
| `repo-v7` / `repo-v8` | 7.0.0 / 8.0.0 正常 | 同上 |
| `repo-pkg` | 单包 pkg-demo，artifact `type=pkg` | 手工构造（见 X3） |
| 篡改样本 | 磁盘 `Hello.app` 的 `CFBundleShortVersionString=../../escape` | `ditto` 恢复 + `PlistBuddy Set` |

说明：所有可安装 payload 均来自仓库已有 `tests/fixtures/artifacts/hello-1.0.0.zip`（sha256 `389cdcc0…`），未新造二进制；v2/v3/v4/v7/v8 仅改 `Info.plist` 版本号与 manifest 元数据。

### 2.3 证据分级（本报告的读取约定）

报告对每个结论标注证据类型，三类严格区分：

- **实测**：本次真实执行的命令及其 stdout/stderr/退出码（所有 §4/§5 用例默认属此类，除显式标注外）。
- **代码审查**：只读源码得出、未通过执行验证的结论（如 F3 的锁内重算时序、F1/F2 的根因位置）。
- **未覆盖**：因环境限制无法执行的条目（如 AC6）。

## 3. 构建与回归基线

```console
$ cd /Users/cyu/Documents/deepseek-harness/develop/mup
$ npm run build
# exit 0（tsc 项目构建 + 资源拷贝；dist 写于 12:16）
$ npx vitest run
# Test Files  31 passed (31)
#      Tests  260 passed (260)
#   Duration  33.15s
# exit 0
```

结论（v1.0 历史基线）：构建与单测全绿，作为 t24 基线的黑盒验证依据。注意该 `dist/` 对应 t24 工作树；t27/t28 随后修改了源码但未重新构建（见 §8）。**v1.1 基线（t28 完成后的工作树，32 files / 276 tests）见 §9.1。**

撤销 launcher 后的定稿基线（v1.2，t31）：

```console
$ cd /Users/cyu/Documents/deepseek-harness/develop/mup
$ npm run build
# exit 0（dist/index.js 296B，写于 13:30）
$ npx vitest run
# Test Files  29 passed (29)
#      Tests  249 passed (249)
#   Duration  45.45s
# exit 0
```

提交前复跑（13:52，工作树已含并行新增的 `tests/sea/build.test.ts`）：`npm run build` exit 0，`npx vitest run` **30 files / 253 tests** 全绿（41.67s，exit 0）——差额 4 项全部来自该 SEA 打包测试（13:33 创建），与本报告验证范围无关。

源码核查：`src/platform/launcher.ts` 已删除，`grep -rn 'launcher|bin.dir' src/` 命中 0，`src/core/config.ts` 的 `defaultConfig` 只含 `schemaVersion`/`install`/`repos`。276 → 249 的差额来自 3 个 launcher 测试文件被一并移除。定稿复测见 §9.5。

## 4. 验收条目逐条对照

### 4.1 AC1 — launcher（功能已撤销，t31；以下为撤销前记录）

> 2026-12-07 用户决定撤销终端 launcher shim（`~/.local/bin/<id>`）功能，t31 移除实现。本节用例记录撤销前的实测结果，仅作追溯，不再作为交付能力。

断言（撤销前）：安装后生成可执行 shim；remove 删除自己创建的 shim；不覆盖、不删除用户自有同名文件。

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| L-01 | `mup install hello-cli -y` | 0 | PASS | `Setting up hello-cli (1.0.0)...` / `1 installed, 0 upgraded, 0 removed.`；stderr `note: run "hello-cli" from /tmp/t25/h1/.local/bin` |
| L-02 | 检查 shim | — | PASS | `~/.local/bin/hello-cli`，162B，`0755`，内容 `#!/bin/sh`、`# mup launcher for hello-cli`、`exec /usr/bin/open '/tmp/t25/h1/Applications/Hello.app' "$@"` |
| L-03 | 直接执行 shim | 0 | PASS | `open` 成功拉起 fixture app |
| L-04 | shim 运行中 `mup remove hello-cli` | 1 | PASS（保护） | `error: hello-cli is running (pid 96807); quit it and retry` |
| L-05 | 进程退出后 `mup remove hello-cli` | 0 | PASS | shim 被删除；`installed.json` 变 `{"schemaVersion":1,"packages":{}}` |
| L-06 | 预置外来 `~/.local/bin/self-cli`（28B，内容 `echo foreign-self`）后 `mup install self-cli -y` | 0 | PASS | stderr `warning: ... exists and was not created by mup; left unchanged`；文件内容与大小不变 |
| L-07 | `mup remove self-cli` | 0 | PASS | stderr `warning: ... was not created by mup and was left in place`；外来文件保留 |

### 4.2 AC2 — bin.dir（随 launcher 撤销，t31；以下为撤销前记录）

> `bin.dir` 是 launcher 的安装目录配置；launcher 功能撤销后该配置项一并移除，以下记录仅作追溯。

断言（撤销前）：config 的 `bin.dir` 生效；非法值（相对路径、$HOME 之外）被拒绝且报错明确。

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| B-01 | 默认配置 `install disabled-cli -y` | 0 | PASS | shim 位于 `~/.local/bin/disabled-cli` |
| B-02 | `config.json` 写入 `bin.dir=~/custom-bin` 后 `install disabled-cli -y` | 0 | PASS | shim 位于 `~/custom-bin/disabled-cli`；stderr note 指向 custom-bin |
| B-03 | 改回默认后 `remove disabled-cli` | 0 | PASS（附 F4） | `~/custom-bin/disabled-cli` 残留（旧 bin.dir 下的 shim 未清理） |
| B-04 | `bin.dir=relative/bin` 后 `mup list` | 1 | PASS | `mup: corrupt config file: /tmp/t25/root1/config.json`；reason `bin.dir must be an absolute path inside $HOME: relative/bin`；hint 提示修复或删除 |
| B-05 | `bin.dir=/tmp/t25/outside-bin` 后 `mup list` | 1 | PASS | 同 B-04 的 reason（$HOME 之外） |
| B-06 | 删除 config 后 `mup repo add` | 0 | PASS | 恢复默认配置，命令正常 |
| B-07 | `config.json` 缺 `schemaVersion` 后 `mup install` | 1 | PASS | `error: corrupt config file`；reason `schemaVersion must be 1 (found undefined)` |

### 4.3 AC3 — upgrade 成功 / --dry-run / 未安装

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| U-01 | 切源（`repo remove p1v1`、`repo add p2v2`）后 `mup list --upgradable` | 0 | PASS | 表头 `Package Installed Available Status Source`；hello-cli、disabled-cli 均 `1.0.0 → 2.0.0 upgradable p2v2` |
| U-02 | `mup upgrade hello-cli --dry-run` | 0 | PASS | `Calculating upgrade... Done` / `Would upgrade hello-cli (1.0.0 -> 2.0.0)` / `Dry run: nothing was changed.`；磁盘仍 1.0.0、记录 1.0.0、`backups/` 不存在（零写入） |
| U-03 | `mup upgrade hello-cli -y` | 0 | PASS | `The following packages will be upgraded:` / `  hello-cli   1.0.0 -> 2.0.0` / `Upgrading hello-cli (1.0.0 -> 2.0.0)...` / `1 upgraded, 0 newly installed, 0 to remove.`；磁盘 2.0.0、记录 2.0.0、`backups/hello-cli/1.0.0/Hello.app` 存在、launcher 保留 |
| U-04 | `mup upgrade nope-pkg -y` | 3 | PASS | `error: package "nope-pkg" is not installed`；hint `run "mup list"` |
| U-05 | `repo remove p1v1` 且未 update 时 `upgrade gone-cli -y` | 0 | PASS（附 F5） | `note: gone-cli: already at 1.0.0`（stale 索引；`mup update` 后改为 `note: gone-cli: not in the package index`） |

### 4.4 AC4 — 备份路径、失败回滚、--no-backup

断言：升级前把旧 bundle 备份到 `$MUP_ROOT/backups/<id>/<version>/`；升级失败恢复旧版本；`--no-backup` 不产生长期备份但不丢旧 app。

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| K-01 | 正常升级（1.0.0→2.0.0） | 0 | PASS | `backups/hello-cli/1.0.0/Hello.app` 存在 |
| K-02 | 清空 backups 后 `upgrade hello-cli --no-backup -y`（2.0.0→3.0.0） | 0 | PASS | `1 upgraded...`；`backups/` 目录不存在（--no-backup 生效） |
| K-03 | 有备份时用坏 sha 源升级（3.0.0→4.0.0） | 4 | PASS | 计划输出 `3.0.0 -> 4.0.0`；stderr `warning: restored the previous version of hello-cli (3.0.0)` / `error: SHA-256 mismatch for hello-cli`；磁盘 3.0.0、记录 3.0.0、`backups/hello-cli/3.0.0/Hello.app` 存在、cache 保留 `hello-cli-4.0.0.zip` |
| K-04 | `--no-backup` + 坏 sha 升级（3.0.0→4.0.0） | 4 | **FAIL（F2）** | stderr `warning: hello-cli has no backup (--no-backup); /tmp/t25/h1/Applications/Hello.app may be missing`；之后 `$HOME/Applications` 只剩 `Disabled.app`/`Self.app`，`Hello.app` 被删；记录仍 3.0.0 指向不存在路径；`backups/hello-cli/3.0.0` 仍在但未被使用 |
| K-05 | 篡改磁盘版本为 `../../escape` 后升级（3.0.0→7.0.0） | 0 | **FAIL（F1）** | 输出 `  hello-cli   ../../escape -> 7.0.0`；stderr `note: hello-cli on disk is ../../escape, the record says 3.0.0; using the disk version`；备份写到 `/tmp/t25/root1/escape/Hello.app`（`backups/hello-cli/../../escape` 逃出备份树） |

说明：K-04/K-05 是 t24 基线上的真实缺陷。§8.2 在 t28 修复构建（dist 12:30）上复测通过；§9.2 在最终工作树（v1.1，dist 13:11）上再次复测：K-04（F2）与 K-05（F1）均通过，且 F7 的失败汇总行已修正。上述基线失败记录保留，供追溯修复效果。

### 4.5 AC5 — 跳过策略

断言：held / `update.strategy=self` / `disabled` / 索引不存在时跳过并给出可操作提示，不误报失败。

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| S-01 | `mup hold self-cli` 后 `upgrade self-cli -y` | 0 | PASS | `note: self-cli: held at 1.0.0 (run "mup unhold self-cli" to allow upgrades)` |
| S-02 | `mup unhold self-cli` 后 `upgrade self-cli -y` | 0 | PASS | `note: self-cli: the application updates itself (update.strategy: self)` |
| S-03 | `upgrade disabled-cli -y` | 0 | PASS | `note: disabled-cli: updates are disabled for this package (update.strategy: disabled)` |
| S-04 | `mup update` 后 `upgrade gone-cli -y` | 0 | PASS | `note: gone-cli: not in the package index` |

### 4.6 AC6 — TeamID 变化阻断

**未覆盖**。原因：本机无带 teamId 的签名样本，且 fixture app 为临时签名（`codesign: fail`），无法构造『旧记录 teamId 非空、新包 teamId 不同』的场景。

理论判断（代码审查）：`src/platform/signature.ts` 只比较非空 teamId；两侧均空时跳过。仓库单测 `tests/platform/signature.test.ts` 覆盖该函数，但 P1 集成路径未实测。

### 4.7 AC7 — list --upgradable / held

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| LS-01 | `mup list`（4 包已装） | 0 | PASS | 表头 `Package Version Status Source`；4 行 |
| LS-02 | `mup list --upgradable` | 0 | PASS | 表头 `Package Installed Available Status Source`；disabled-cli、self-cli `1.0.0 → 2.0.0` |
| LS-03 | `mup hold self-cli` 后 `mup list` / `mup list --upgradable` | 0 | PASS | 状态列 `held`；stderr `note: self-cli is held at 1.0.0 (run "mup unhold self-cli")` |
| LS-04 | 空 `$MUP_ROOT` 下 `mup list` | 0 | PASS | `No packages installed.` |

### 4.8 AC8 — hold / unhold 幂等

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| H-01 | `mup hold self-cli` | 0 | PASS | `self-cli 1.0.0 held` / `1 held, 0 unchanged.` |
| H-02 | 再次 `mup hold self-cli` | 0 | PASS | `self-cli 1.0.0 is already held` / `0 held, 1 unchanged.` |
| H-03 | `mup unhold self-cli` | 0 | PASS | `self-cli unheld` / `1 unheld, 0 unchanged.` |
| H-04 | 再次 `mup unhold self-cli` | 0 | PASS | `self-cli 1.0.0 is already unheld` / `0 unheld, 1 unchanged.` |
| H-05 | `mup hold nope-pkg` / `mup unhold nope-pkg` | 3 | PASS | `error: package "nope-pkg" is not installed` |
| H-06 | `mup hold hello-cli --dry-run` | 0 | PASS | `Would hold hello-cli at 3.0.0` / `Dry run: nothing was changed.` / `0 held, 0 unchanged.`；状态未写（`hold=undefined`） |
| H-07 | `mup unhold hello-cli`（从未 hold） | 0 | PASS | `hello-cli 3.0.0 is already unheld` |

### 4.9 AC9 — clean / autoremove

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| C-01 | `mup clean --dry-run`（cache 1 文件） | 0 | PASS | `Would free 2.5 KB (1 file(s)).` / `Dry run: nothing was changed.`；文件保留 |
| C-02 | `mup clean`（无 `-y`，stdin EOF） | 5 | PASS | stderr `Remove 1 cache file(s) and free 2.5 KB? [y/N] mup: Aborted.`；hint `pass -y to assume yes` |
| C-03 | `mup clean -y` | 0 | PASS | `Freed 2.5 KB (1 file(s)).`；cache 空（目录保留） |
| C-04 | `mup clean`（无 cache） | 0 | PASS | `Nothing to clean.` |
| C-05 | `mup clean --json` | 0 | PASS | `{"ok":true,"command":"clean","data":{"freedBytes":0,"files":0}}`，`node -e JSON.parse` 通过 |
| A-01 | `mup autoremove`（无过期项） | 0 | PASS | `Nothing to remove.` |
| A-02 | 造 2 个过期备份 + 1 个孤儿 cache 后 `autoremove --dry-run` | 0 | PASS | `Would free 3.7 KB from 2 backup(s) and 1 cache file(s).`；列出备份路径与 cache 路径；全部未删 |
| A-03 | `mup autoremove -y` | 0 | PASS | `Freed 3.7 KB from 2 backup(s) and 1 cache file(s).`；保留当前版本备份 `backups/hello-cli/3.0.0` 与 owned cache `hello-cli-3.0.0.zip` |
| A-04 | `mup autoremove --json`（空） | 0 | PASS | `{"ok":true,"command":"autoremove","data":{"backupsRemoved":[],"cacheRemoved":[],"freedBytes":0}}` |
| A-05 | `mup autoremove`（无内容，stdin EOF） | 0 | PASS | `Nothing to remove.` |

关于 F3（v1.0 代码审查结论；v1.1 已修）：t24 基线时 `clean.ts:20-33` 在锁外计算 `entries`/`freedBytes`、`:52` 才取锁；`autoremove.ts` 的 preview 在锁外。t28 后 `clean.ts:73` 取锁、`:77` 锁内重新 `scanCache`、`:86` 删除锁内计划；`autoremove.ts:130` 取锁、`:133` 锁内 `buildPlan(loadState)`、`:137` `deletePlan`（见 §9.3，含持锁实测与代码定位）。『按锁外过期计划删除』的路径已消除；本次并发测试（L-03/L-04 与 §9.3）仍只验证『有变更时锁生效（exit 6）』，锁内状态漂移的注入测试未构造。

### 4.10 AC10 — 构建与回归

v1.0 历史基线见 §3（`npm run build` exit 0；31 files / 260 tests）。v1.1 基线见 §9.1：`npm run build` exit 0；`npx vitest run` 32 files / 276 tests 全绿，exit 0。**launcher 撤销后的定稿基线（v1.2）为 29 files / 249 tests，见 §9.5.1。**
## 5. 补充用例：锁、--json 与错误路径

### 5.1 锁与并发

锁文件：`$MUP_ROOT/locks/state.lock`。测试用 `node tests/helper/hold-lock.mjs <root> <command>` 持有锁，并通过 `< <(sleep 120)` 保持 stdin，避免 holder 因 EOF 提前退出。

| 用例 | 场景 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- | --- |
| L-01 | 无效测试（holder 立即 EOF 退出） | 读取 ready 后直接执行 | 0 | 无效，不采信 | 锁实际未被持有 |
| L-02 | 锁被持有（pid 1759），各命令**无实际变更** | `clean -y` / `upgrade hello-cli -y` / `autoremove -y` / `hold self-cli` | 0 | PASS（行为观察） | `Nothing to clean.` / `already at 3.0.0` / `Nothing to remove.` / `already held`——无操作提前返回，不取锁 |
| L-03 | 锁被持有，**有实际变更** | `clean -y`（cache 有文件） | 6 | PASS | `mup: another mup instance is running (pid 2196)` / reason `hold by "install" since ...` / hint |
| L-04 | 锁被持有 | `autoremove -y`（有过期备份） | 6 | PASS | 同 L-03 |
| L-05 | 锁被持有 | `upgrade hello-cli -y`（有可升级版本） | 6 | PASS | 同 L-03 |
| L-06 | 锁被持有 | `hold self-cli`（未 hold） | 6 | PASS | 同 L-03 |
| L-07 | 释放锁后 | `clean -y` | 0 | PASS | `Freed 5.0 KB (2 file(s)).` |
| L-08 | 释放锁后 | `autoremove -y` | 0 | PASS | `Freed 626 B from 1 backup(s) and 0 cache file(s).` |
| L-09 | 锁被持有 | `remove disabled-cli -y` | 6 | PASS | 同 L-03 |

结论：写操作在锁冲突时统一 exit 6，错误信息含 pid、reason、hint；无操作不取锁（设计选择，未违反需求）。

### 5.2 --json 输出合法性

全部用 `node -e 'JSON.parse(...)'` 校验；下表为实际输出字段（省略不影响结构的包内容）。

| 用例 | 命令 | 退出码 | JSON 结果 |
| --- | --- | --- | --- |
| J-01 | `list --json` | 0 | `{"ok":true,"command":"list","data":{"packages":[{id,version,status,source}...]}}` |
| J-02 | `list --upgradable --json` | 0 | `packages` 项含 `{id,installed,available,status,source}` |
| J-03 | `upgrade hello-cli --dry-run --json` | 0 | `{"ok":true,"command":"upgrade","data":{"upgraded":[],"skipped":[{"id":"hello-cli","reason":"already at 3.0.0"}],"failed":[],"dryRun":true}}` |
| J-04 | `upgrade nope-pkg --json` | 3 | `{"ok":true,"command":"upgrade","data":{"upgraded":[],"skipped":[],"failed":[{"id":"nope-pkg","code":3,"message":"package ... not installed","hint":"..."}]}}`（F6：ok 仍为 true） |
| J-05 | `hold self-cli --json` | 0 | `{"ok":true,"data":{"changed":[{"id":"self-cli","version":"1.0.0"}],"unchanged":[],"failed":[]}}`；重跑后 `changed:[]`、`unchanged:["self-cli"]` |
| J-06 | `unhold self-cli --json` | 0 | 结构同 J-05（`unheld`/`unchanged`） |
| J-07 | `install hello-cli --json`（已装） | 1 | `{"ok":true,"data":{"installed":[],"alreadyInstalled":[],"failed":[{"id":"hello-cli","code":1,...}]}}`（F6） |
| J-08 | `remove gone-cli --json` | 0 | `{"ok":true,"data":{"removed":[{"id":"gone-cli","version":"1.0.0","path":".../Gone.app"}],"failed":[]}}` |
| J-09 | `clean --json` | 0 | 见 C-05 |
| J-10 | `autoremove --json` | 0 | 见 A-04 |
| J-11 | `list --json --bogus` | 2 | `{"ok":false,"command":"","error":{"code":2,"message":"未知选项 \"--bogus\"","hint":"run \"mup help\" for usage"}}`（原始输出中转义引号为合法 JSON） |

说明：所有 `--json` 输出均可被 `JSON.parse` 解析，无混杂日志；错误外壳 `{ok:false,...}` 仅用于参数/命令级错误，多包执行结果用 `data.failed` 表达（见 F6）。

### 5.3 错误路径（按退出码断言）

| 用例 | 场景 | 命令 | 期望码 | 实际码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- | --- | --- |
| E-01 | 不存在包（upgrade） | `upgrade nope-pkg -y` | 3 | 3 | PASS | `error: package "nope-pkg" is not installed` |
| E-02 | 不存在包（hold/unhold） | `hold nope-pkg` / `unhold nope-pkg` | 3 | 3 | PASS | 同上 |
| E-03 | SHA-256 损坏 | 坏 sha 源 + `upgrade hello-cli -y` | 4 | 4 | PASS | `error: SHA-256 mismatch for hello-cli`；旧版本恢复（有备份时） |
| E-04 | 并发锁冲突 | 持锁 + `remove disabled-cli -y` | 6 | 6 | PASS | `another mup instance is running (pid 2196)` |
| E-05 | 未知命令 | `mup frobnicate` | 2 | 2 | PASS | `mup: 未知命令 "frobnicate"`；hint `run "mup help"` |
| E-06 | 未知选项 | `mup install hello-cli --bogus` | 2 | 2 | PASS | `mup: 未知选项 "--bogus"` |
| E-07 | 非 TTY 确认拒绝 | `mup clean`（stdin EOF） | 5 | 5 | PASS | `mup: Aborted.`；hint `pass -y to assume yes` |
| E-08 | 损坏 config | `bin.dir=relative/bin` + `mup list` | 1 | 1 | PASS | `corrupt config file`；reason 明确 |
| E-09 | config 缺 schemaVersion | 删字段 + `mup install` | 1 | 1 | PASS | `schemaVersion must be 1 (found undefined)` |
| E-10 | 运行中 remove | app 运行中 `remove hello-cli` | 1 | 1 | PASS | `hello-cli is running (pid ...); quit it and retry` |
| E-11 | pkg artifact 不支持 | `repo add` pkg 源 + `install pkg-demo -y` | 7（需求） | **3** | **观察项** | `Indexed 0 package(s)`（pkg manifest 在 `src/core/manifest.ts:209` 被 skip）；`install` 报 `package not found`，未到 `EXIT.UNSUPPORTED` |

E-11 说明：需求将『pkg 格式不支持』归为 7，但实现路径中 pkg artifact 在索引构建阶段被过滤（`manifest.ts:209`，reason `pkg artifacts are not supported in P0`），`install.ts:102-104` 的 `EXIT.UNSUPPORTED` 分支不可达。实际行为是『包不存在』exit 3，错误信息不含『pkg 不支持』。判断依据：实测 + 代码审查（分支可达性）。建议：索引阶段保留该包并标 unsupported，或在 `repo add`/`update` 的 skipped 汇总中显式提示。

## 6. Findings

### F1（high）— 磁盘版本字符串可逃逸备份目录

**状态**：已修复（t28），t29 复审确认；§8.2（dist 12:30）与 §9.2（最终工作树，dist 13:11）均实测通过。t24 基线失败记录保留供追溯。
**证据类型**：实测复现（基线）+ 实测复测（§8.2/§9.2）+ 代码审查根因。

复现步骤（t24 基线 dist 12:16）：

```console
# 1. 用备份恢复一个 app，并把磁盘版本改成路径穿越字符串
ditto /tmp/t25/root1/backups/hello-cli/3.0.0/Hello.app /tmp/t25/h1/Applications/Hello.app
/usr/libexec/PlistBuddy -c 'Set :CFBundleShortVersionString ../../escape' \
  /tmp/t25/h1/Applications/Hello.app/Contents/Info.plist
# 2. 切到 7.0.0 源并升级
mup repo add p7v7 --path /tmp/t25/repo-v7
mup repo remove p4v4
mup upgrade hello-cli -y
# 实际：exit 0
# 输出：  hello-cli   ../../escape -> 7.0.0
# stderr: note: hello-cli on disk is ../../escape, the record says 3.0.0; using the disk version
# 备份写到 /tmp/t25/root1/escape/Hello.app（逃出 backups/ 树）
```

**期望**：备份路径只接受合法版本段；非法版本应报错（如 exit 1/4）或拒绝升级。
**实际**：`path.join(root, 'backups', id, version)` 未校验 `version`，`../` 逃逸；升级仍 exit 0，记录被更新为 7.0.0。
**根因（代码审查，v1.0）**：`src/platform/bundle.ts` 读取 `CFBundleShortVersionString` 后直接用于备份目录拼接；`src/platform/backup.ts:backupVersionDir` 未做路径段校验。
**修复（t28）**：`src/cli/commands/upgrade.ts:200-206` 在备份/下载/替换前校验磁盘版本与目标版本，不安全时 exit 1 拒绝；`src/platform/backup.ts:43` 在拼接备份目录前调用 `assertSafeVersion(version, 'backup of ' + id)`；`src/platform/install.ts:141` 同样校验安装版本，形成三道防线。

### F2（high）— `--no-backup` 升级失败丢失旧 app

**状态**：已修复（t28），t29 复审确认；§8.2（dist 12:30）与 §9.2（最终工作树，dist 13:11）均实测通过。t24 基线失败记录保留供追溯。
**证据类型**：实测复现（基线）+ 实测复测（§8.2/§9.2）。

复现步骤（t24 基线 dist 12:16）：

```console
# 当前 hello-cli 3.0.0，backups/hello-cli/3.0.0 存在
mup repo add p4v4 --path /tmp/t25/repo-v4   # 4.0.0，sha256 全 0
mup repo remove p3v3
mup upgrade hello-cli --no-backup -y
# 实际：exit 4
# stdout: The following packages will be upgraded: / hello-cli 3.0.0 -> 4.0.0
# stderr: warning: hello-cli has no backup (--no-backup); /tmp/t25/h1/Applications/Hello.app may be missing
#         error: SHA-256 mismatch for hello-cli
ls /tmp/t25/h1/Applications   # 只剩 Disabled.app、Self.app，Hello.app 被删
node -e '...'  # 记录仍 3.0.0，路径指向不存在的 Hello.app
```

**期望**：`--no-backup` 只是不保留长期备份；失败时旧 app 必须恢复（或至少保留原文件）。
**实际**：旧 app 在下载/校验前被删除，失败后无源可恢复；`backups/hello-cli/3.0.0` 虽存在但流程不使用。
**根因（代码审查，v1.0）**：升级流程先移除旧 bundle 再安装新包；`--no-backup` 与『保留旧 bundle 直到成功』解耦，失败分支只提示 `may be missing`。
**修复（t28）**：`src/platform/install.ts:206-226` 在替换前把旧 bundle `renameSync` 到同目录旁路路径（`displaced`），成功后才删除；失败时 `renameSync(displaced, targetPath)` 恢复（`:322`）。`--no-backup` 只跳过长期备份副本，不再跳过该安全网（`:208` 注释）。

### F3（medium）— clean/autoremove 计划在锁外计算

**状态**：已修复（t28）。`clean.ts:73` 取锁、`:77` 锁内重新 `scanCache`、`:86` 删除锁内计划；`autoremove.ts:130` 取锁、`:133` 锁内 `buildPlan(loadState)`、`:137` `deletePlan`。§9.3 含持锁实测与代码定位。
**证据类型**：代码审查（修复定位）+ 实测（锁行为）；『锁内状态漂移』的注入测试仍未构造。

**v1.0 问题（历史）**：`clean` 先扫描 cache 得到 `entries`/`freedBytes`，再 `acquireLock('clean')`；`autoremove` 的 preview 在锁外。若另一实例在取锁前修改 cache/backups，本实例会按过期计划删除/统计。
**期望**：持锁后重新 `loadState` 并重建计划，删除前校验文件仍属于计划。
**修复后的实际路径**：clean 的扫描、统计、删除全部在 `acquireLock('clean')` 之后（`clean.ts:73-86`）；autoremove 在 `acquireLock('autoremove')` 之后重新 `loadState` 并 `buildPlan`（`autoremove.ts:130-137`），锁外 preview 仅用于提前展示。
**残留风险**：低；锁内计划与删除之间仍有文件系统层 TOCTOU 窗口，但已不再跨锁使用过期计划，该窗口未构造实验。

### F4（low）— 修改 bin.dir 后旧 launcher 残留

**状态**：功能已撤销（t31，2026-12-07 用户决定移除终端 launcher shim），finding 随之不再适用；以下 v1.0/v1.1 记录保留供追溯。**证据类型**：实测（C2b/C2d、§9.2 L-10/L-11）。

**修复（t28，已随功能撤销）**：`InstalledRecord` 新增 `launcher` 字段（`src/types.ts:137`）；install 写入实际 shim 路径（`src/platform/install.ts:377-381`）；remove 按记录路径清理（`src/cli/commands/remove.ts:49`、`:98-110`）；upgrade 在 bin.dir 变化后迁移并删除旧 shim（`src/cli/commands/upgrade.ts:352-358`，输出 `note: removed the old launcher ... (bin.dir changed)`）。

**v1.0 复现（历史）**：

```console
# config.json: {"schemaVersion":1,"bin":{"dir":"/tmp/t25/h1/custom-bin"}}
mup install disabled-cli -y     # shim 写入 ~/custom-bin/disabled-cli
# 改回 {"bin":{"dir":"/tmp/t25/h1/.local/bin"}}
mup remove disabled-cli -y      # 只删除 ~/.local/bin/disabled-cli
ls ~/custom-bin/disabled-cli    # 仍存在（残留，指向已删除 app）
```

**期望**：remove 清理记录中 launcher 的实际路径（安装时记录，或扫描已知 bin.dir）。
**v1.0 实际（历史）**：remove 用当前 config 的 `bin.dir` 推导路径，旧目录文件不清理。
**影响**：残留 shim 执行时 `open` 找不到 app；用户需手工删除。修复后 remove 与 upgrade 均按记录路径清理（§9.2）。

### F5（low）— repo remove 后未 update 时 upgrade 使用 stale 索引

**状态**：未修（P2 backlog）。**证据类型**：实测（U-05、E3/E3g）。

复现：

```console
mup install gone-cli -y
mup repo remove p1v1          # gone-cli 只存在于 p1v1
mup upgrade gone-cli -y       # exit 0，note: gone-cli: already at 1.0.0
mup update                    # 重建全局索引
mup upgrade gone-cli -y       # exit 0，note: gone-cli: not in the package index
```

**期望**：`repo remove` 后立即可判定『不在索引』，或 `repo remove` 同步更新全局索引。
**实际**：`repo remove` 只改 repo 注册表；全局索引保留旧条目，`upgrade` 误判为『已是最新』。
**影响**：提示误导，不造成损坏；`mup update` 可恢复。

### F6（low，观察项）— 部分失败时 `--json` 仍 `ok:true`

**状态**：设计待确认（P2 backlog，需需求侧裁决）。**证据类型**：实测（J-04/J-07）。

现象：`mup upgrade nope-pkg --json` exit 3，但输出 `{"ok":true,"command":"upgrade","data":{"failed":[{...}]}}`；`install` 已装包同理（exit 1，`ok:true`）。
**对照**：P0 需求 §4.3 规定失败外壳为 `{"ok":false,"command":...,"error":{...}}`；参数错误（J-11）遵循该外壳。
**判断**：批处理命令（install/remove/upgrade/hold）用 `data.failed` 表达逐包结果、退出码反映总体失败；这与单错误外壳并存，但需求未明确『部分失败』的 `ok` 语义。
**建议**：在需求中补充：存在 `data.failed` 非空时 `ok` 应为 false（或引入 `partial:true`），并统一退出码规则。

### F7（low）— upgrade 失败时仍打印成功汇总行

**状态**：已修复（t28），t29 复审确认。**证据类型**：实测复现（§8.2 K-05'，v1.0 快照）+ 实测复测（§9.2 K-04''/K-05''）。

**v1.0 现象（历史）**：F1 复测中 `upgrade hello-cli -y` 因 unsafe version 失败（exit 1），但 stdout 先打印 `Calculating upgrade... Done` 与 `0 upgraded, 0 newly installed, 0 to remove.`，随后 stderr 才是 `error: refusing to upgrade ...`。该汇总行是成功路径模板，失败时易被脚本误读为成功。

**期望**：失败路径不输出成功汇总行，或改为带失败计数的汇总。
**修复**：`src/cli/commands/upgrade.ts:239-244` 在『无任何升级且有失败』时输出 `0 upgraded, N failed.`；`:416-421` 在部分成功时输出 `N upgraded, M failed.`。§9.2 实测输出 `0 upgraded, 1 failed.`。
**影响（v1.0）**：低（退出码正确）；依赖文本解析的日志/CI 可能误判。

## 7. 未实测与理论判断

| 项 | 原因 | 处理 |
| --- | --- | --- |
| AC6 TeamID 变化阻断 | 本机无带 teamId 的签名样本；fixture 为 ad-hoc 签名（codesign fail） | 环境受限（P1 阶段二 backlog）：代码审查 + 单测覆盖；集成路径未实测，需真实签名 app 的两个版本 |
| https 下载安装 | P1 阶段一聚焦 upgrade/hold/clean 等（launcher 已撤销），https 路径由 P0 报告（t6/t12）覆盖；本次 fixture 全用 `file://` | 未在本报告重复 |
| dmg 安装/卸载路径 | 同上，由 t4 单测与 P0 报告覆盖 | 未在本报告重复 |
| 锁内状态漂移（F3） | 需要精确的进程时序注入；本次只验证『有变更时锁冲突 exit 6』 | 代码审查判断；F3 已修复（§9.3），锁内删除窗口仍在但未构造实验 |
| 备份保留策略 | 代码显示备份按版本目录累积，未实现自动清理（autoremove 清理过期版本） | 已由 A-02/A-03 间接验证过期备份被 autoremove 删除 |

## 8. t28 修复后复测（dist 12:30，历史记录；最终复测见 §9）

### 8.1 复测基线

- 源码：t28 工作树（`backup.ts` 12:22、`install.ts` 12:25、`autoremove.ts` 12:27；`clean.ts` 12:07 未改）。
- 构建：`npm run build` exit 0，dist 12:30；`grep -c assertSafeVersion dist/platform/backup.js` = 2，`dist/platform/install.js` 含 rename 安全网。
- 回归：`npm test` 32 files / 273 tests 全绿，exit 0（12:34 契约 Verify 实测；t28 期间测试数 260→267→273，12:32 仍在补测试）。
- 环境：全新 `HOME=/tmp/t25/h2`、`MUP_ROOT=/tmp/t25/root2`；链路 p1v1 装 1.0.0 → p2v2 升 2.0.0 → p3v3 升 3.0.0。

### 8.2 F1 / F2 实测（PASS）

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| K-04' | `upgrade hello-cli --no-backup -y`（3.0.0→4.0.0，坏 sha） | 4 | PASS（F2 关闭） | `error: SHA-256 mismatch for hello-cli`；`$HOME/Applications/Hello.app` 仍存在；record `3.0.0` 且 path 有效 |
| K-05' | 篡改磁盘版本为 `../../escape` 后 `upgrade hello-cli -y`（→7.0.0） | 1 | PASS（F1 关闭） | `error: refusing to upgrade hello-cli: unsafe version "../../escape" -> "7.0.0"`；`/tmp/t25/root2/escape` 不存在；app 与 record 保持 3.0.0 |

K-04' 完整输出摘要：

```console
$ mup upgrade hello-cli --no-backup -y
Calculating upgrade... Done
The following packages will be upgraded:
  hello-cli   3.0.0 -> 4.0.0
Upgrading hello-cli (3.0.0 -> 4.0.0)...
0 upgraded, 0 newly installed, 0 to remove.
warning: hello-cli has no backup (--no-backup); /tmp/t25/h2/Applications/Hello.app may be missing
error: SHA-256 mismatch for hello-cli
exit=4
# ls $HOME/Applications -> Hello.app
# record -> {"v":"3.0.0","path":"/tmp/t25/h2/Applications/Hello.app"}
```

K-05' 完整输出摘要：

```console
$ mup upgrade hello-cli -y   # 磁盘版本已被改为 ../../escape
Calculating upgrade... Done
0 upgraded, 0 newly installed, 0 to remove.
note: hello-cli on disk is ../../escape, the record says 3.0.0; using the disk version
error: refusing to upgrade hello-cli: unsafe version "../../escape" -> "7.0.0"
  hint: a version is used as a directory name; fix the bundle on disk or the manifest
exit=1
# /tmp/t25/root2/escape 不存在；app 与 record 保持 3.0.0
```

### 8.3 F3 复测状态（部分修复）

- `autoremove.ts:96` 的 preview 仍在锁外（仅用于展示）；`:130-137` 在 `acquireLock('autoremove')` 之后重新 `buildPlan` 并 `deletePlan`，删除只使用锁内计划 → F3 在 autoremove 上已修复（代码审查，dist 12:30 含）。
- `clean.ts:20-33` 仍在锁外扫描 `entries`、计算 `freedBytes`；`:52` 取锁后直接删除锁外 `entries` → clean 的 F3 未修。
- 本次未构造『锁内状态漂移』实测，以上为代码审查判断。

### 8.4 结论（v1.0 时点，最终结论见 §9.4）

- F1、F2 在 dist 12:30 快照上关闭；§4.4 的基线失败记录保留，供追溯。
- F3 部分修复：autoremove 已收敛到锁内，clean 仍待修。
- t28 修复后的构建与测试均通过（build exit 0、32 files / 267 tests）。

## 9. 复测记录（§9.1–§9.4 v1.1/t28 基线；§9.5 v1.2/t31 撤销 launcher 后定稿）

### 9.1 基线与复跑命令

- 工作树：t28 修复后 —— `src/platform/backup.ts` 含 `assertSafeVersion`（:43）、`src/platform/install.ts` 含旁路 rename 安全网（:206-226、:322）、`src/cli/commands/clean.ts`（:73/:77/:86）与 `autoremove.ts`（:130/:133/:137）改为锁内计划、`src/cli/commands/upgrade.ts` 失败汇总（:239-244、:416-421）与 launcher 迁移（:352-358）。
- 构建/测试（本任务复跑，2026-12-07 13:11）：

```console
cd /Users/cyu/Documents/deepseek-harness/develop/mup
npm run build     # exit 0；dist/index.js 写于 13:11
npx vitest run    # Test Files 32 passed (32)，Tests 276 passed (276)，46.29s，exit 0
```

> 该 276 项是 t28 基线（含 launcher 测试）。t31 移除 launcher 后测试文件/用例数会减少，最终数字以定稿复测为准。

- 环境：macOS 26.7.3（x86_64）、Node v24.22.3；`HOME=/tmp/t30/h1`、`MUP_ROOT=/tmp/t30/root1`（隔离）；wrapper `/tmp/t30/bin/mup` → `node /Users/cyu/Documents/deepseek-harness/develop/mup/dist/index.js`。
- 脚本与日志：`/tmp/t30/final.sh`、`/tmp/t30/final.log`（记录每条命令、退出码与输出）。
- 包链路：p1v1 装 `hello-cli` 1.0.0 → p2v2 升 2.0.0 → p3v3 升 3.0.0；p4v4（4.0.0，sha256 全 0）与 p7v7（7.0.0）用于失败路径。

### 9.2 F1 / F2 / F4 / F7 最终实测

> L-10/L-11（F4，launcher 迁移）是 launcher 撤销前（t30 复测时点）的证据，t31 移除后这两个用例不再适用；F1/F2/F7 与 launcher 无关，结论仍然有效。

| 用例 | 命令 | 退出码 | 结果 | 关键证据 |
| --- | --- | --- | --- | --- |
| K-04'' | `upgrade hello-cli --no-backup -y`（3.0.0→4.0.0，坏 sha） | 4 | PASS（F2/F7 关闭） | `0 upgraded, 1 failed.`；`error: SHA-256 mismatch for hello-cli`；`$HOME/Applications/Hello.app` 仍存在；record 3.0.0、path 有效、launcher 保留 |
| K-05'' | 磁盘版本改为 `../../escape` 后 `upgrade hello-cli -y`（→7.0.0） | 1 | PASS（F1/F7 关闭） | `error: refusing to upgrade hello-cli: unsafe version "../../escape" -> "7.0.0"`；`/tmp/t30/root1/escape` 不存在；app 与 record 保持 3.0.0 |
| L-10 | bin.dir=`~/custom-bin` 安装 hello-cli → 改回默认 bin.dir → `remove hello-cli -y` | 0 | PASS（F4 关闭） | 安装 shim `/tmp/t30/h1/custom-bin/hello-cli`（162B，0755）；remove 后该文件已删除；`~/.local/bin` 无残留 |
| L-11 | bin.dir 改为 `~/custom-bin` 后 `upgrade hello-cli -y`（2.0.0→3.0.0） | 0 | PASS（F4 关闭） | stderr `note: removed the old launcher at /tmp/t30/h1/.local/bin/hello-cli (bin.dir changed)`；新 shim 在 `~/custom-bin` |

K-04'' 输出摘要：

```console
$ mup upgrade hello-cli --no-backup -y
Calculating upgrade... Done
The following packages will be upgraded:
  hello-cli   3.0.0 -> 4.0.0
Upgrading hello-cli (3.0.0 -> 4.0.0)...
0 upgraded, 1 failed.
error: SHA-256 mismatch for hello-cli
exit=4
# ls $HOME/Applications -> Hello.app 仍存在
# record -> version 3.0.0 / path .../Hello.app / launcher .../custom-bin/hello-cli
```

K-05'' 输出摘要：

```console
$ mup upgrade hello-cli -y   # 磁盘版本已被 PlistBuddy 改为 ../../escape
Calculating upgrade... Done
The following packages will be upgraded:
  hello-cli   ../../escape -> 7.0.0
0 upgraded, 1 failed.
note: hello-cli on disk is ../../escape, the record says 3.0.0; using the disk version
error: refusing to upgrade hello-cli: unsafe version "../../escape" -> "7.0.0"
  hint: a version is used as a directory name; fix the bundle on disk or the manifest
exit=1
# /tmp/t30/root1/escape 不存在；app 与 record 保持 3.0.0
```

### 9.3 F3 修复证据（clean / autoremove 锁内计划）

- 持锁实测：`tests/helper/hold-lock.mjs` 持有 `$MUP_ROOT/lock` 时，`clean -y` 与 `autoremove -y` 均 exit 6，stderr `error: another mup process is running (pid 88495)`（reason 由测试 helper 写入）。
- 释放后：`clean -y` exit 0，输出 `Freed 2.5 KB (3 file(s)).`（2 个 cache 文件 + 1 个孤儿文件）；`autoremove -y` exit 0，输出 `Freed 627 B from 2 backup(s) and 0 cache file(s).`（删除 `backups/orphan-pkg/1.0.0`，保留当前版本备份）。
- 代码定位：`src/cli/commands/clean.ts:73` `acquireLock('clean')` → `:77` `const plan = scanCache(cacheDir)` → `:86` 按 `plan.entries` 删除；`src/cli/commands/autoremove.ts:130` `acquireLock('autoremove')` → `:133` `const plan = buildPlan(root, loadState(root))` → `:137` `deletePlan(...)`。
- 证据类型：实测（锁冲突、清理统计）+ 代码审查（锁内重建计划）。残留：锁内计划与删除之间的文件系统 TOCTOU 窗口未构造注入实验（低风险）。

### 9.4 结论

- F1、F2、F3、F7 全部关闭，每条均有最终工作树上的实测或代码定位证据（§9.2/§9.3）；F4 随 launcher 功能撤销（t31）不再适用。
- 构建与测试（v1.1 基线）：`npm run build` exit 0；`npx vitest run` 32 files / 276 tests 全绿，exit 0；launcher 撤销后的定稿基线为 29 files / 249 tests（§9.5.1）。
- 仍开放：F5/F6（P2 backlog，需需求侧裁决）、AC6（环境受限，P1 阶段二）。详见 §10。

### 9.5 launcher 撤销后定稿回归（v1.2，t31）

#### 9.5.1 基线与环境

```console
$ cd /Users/cyu/Documents/deepseek-harness/develop/mup
$ npm run build      # exit 0；dist/index.js 296B，写于 13:30
$ npx vitest run     # Test Files 29 passed (29)，Tests 249 passed (249)，45.45s，exit 0
```

> 提交前（13:52）在同一工作树复跑：`npm run build` exit 0；`npx vitest run` **30 files / 253 tests** 全绿（41.67s，exit 0）。新增的 `tests/sea/build.test.ts`（4 项，13:33 创建）属并行任务，非本报告验证对象；launcher 撤销相关的测试数仍为 249。

- 源码核查（只读）：`src/platform/launcher.ts` 已删除；`grep -rn 'launcher\|bin.dir' src/` 命中 0；`src/core/config.ts` 的 `defaultConfig` 仅含 `schemaVersion`/`install`/`repos`。
- 环境：macOS 26.7.3（x86_64）、Node v24.22.3、mup 0.1.0；`HOME=/tmp/t30r/h1`、`MUP_ROOT=/tmp/t30r/root1`（隔离）；另一组 `HOME=/tmp/t30r4/h1`、`MUP_ROOT=/tmp/t30r4/root1` 用于 `--json`/dry-run 复核。wrapper 直接调用 `node dist/index.js`。
- fixture：复用 `/tmp/t25/repo-v1`（4 包 1.0.0）、`repo-v2`（3 包 2.0.0）、`repo-v4`（4.0.0，sha256 全 0）；pkg 派生源见 9.5.6。
- 脚本与日志：`/tmp/t30x/final.sh` → `final.log`（C01–C20）；`fix3.sh`（JSON/dry-run/平台门）、`fix5.sh`（陈旧锁）、`fix6.sh`（pkg）。每条用例均由 `run()` 记录命令、退出码、stdout/stderr。

#### 9.5.2 撤销行为与主链路（C 组，实测）

| 用例 | 命令 | 退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- |
| C01 | 旧 `config.json` 含 `bin.dir` 时 `mup list` | 0 | PASS | `No packages installed.`；随后配置文件仍为 `{"schemaVersion":1,"install":{"dir":"~/Applications"},"repos":[],"bin":{"dir":"~/custom-bin"}}`（未知字段保留，不报错） |
| C02 | `mup repo add p1v1 --path /tmp/t25/repo-v1` | 0 | PASS | `Added repository p1v1 (native, priority 100).` / `Indexed 4 package(s)…` |
| C03 | `mup install hello-cli -y` | 0 | PASS | `Setting up hello-cli (1.0.0)…` / `1 installed, 0 upgraded, 0 removed.`；stderr 未签名 warning；`~/.local/bin` 不存在、无 shim；record 字段 `version/source/installedAt/path/installDir/bundleId/sha256/artifactIndex/signature`，**无 `launcher`** |
| C04 | `mup list` | 0 | PASS | 表头 `Package/Version/Status/Source`；`hello-cli 1.0.0 installed p1v1` |
| C05 | `mup show hello-cli` | 0 | PASS | `Install: /tmp/t30r/h1/Applications/Hello.app`、`Artifact: zip file:///…/hello-cli-1.0.0.zip`、`Signature: codesign=fail spctl=pass (not enforced; P2)`、`Installed: 1.0.0 at …` |
| C07 | `mup install nope-pkg -y` | 3 | PASS | `error: package "nope-pkg" not found` + `hint: run "mup search nope-pkg" …` |
| C08 | `mup frobnicate` | 2 | PASS | `mup: 未知命令 "frobnicate"` + `hint: run "mup help" to list commands` |
| C10 | `repo remove p1v1` → `repo add p2v2 --path /tmp/t25/repo-v2` → `list --upgradable` | 0 | PASS | `Indexed 3 package(s)`；`hello-cli 1.0.0 2.0.0 upgradable p2v2`（表头 `Package/Installed/Available/Status/Source`） |
| C11 | `mup upgrade hello-cli --dry-run` | 0 | PASS | `Would upgrade hello-cli (1.0.0 -> 2.0.0)` / `Dry run: nothing was changed.`；record 仍 1.0.0、`backups/` 不存在（零写入） |
| C12 | `mup upgrade hello-cli -y` | 0 | PASS | `1 upgraded, 0 newly installed, 0 to remove.`；note 备份保留 `backups/hello-cli/1.0.0/Hello.app` |
| C13 | `hold hello-cli` → `list` → `upgrade -y` → `unhold` | 0 | PASS | `hello-cli 2.0.0 held` / `1 held, 0 unchanged.`；list 状态 `held` + note；upgrade `note: hello-cli: held at 2.0.0 …`；`hello-cli unheld` / `1 unheld, 0 unchanged.` |
| C14 | 切到 p4v4（4.0.0 坏 sha）后 `upgrade hello-cli -y` | 4 | PASS | `0 upgraded, 1 failed.`；`warning: restored the previous version of hello-cli (2.0.0)`；`error: SHA-256 mismatch for hello-cli`；record 2.0.0、`Hello.app` 保留 |
| C15 | `clean --dry-run` → `clean -y` | 0 | PASS | cache 有 `hello-cli-4.0.0.zip` 2585B；dry-run `Would free 2.5 KB (1 file(s)).`；执行 `Freed 2.5 KB (1 file(s)).` |
| C16 | `autoremove --dry-run` → `autoremove -y` | 0 | PASS | `Would free 626 B from 1 backup(s) and 0 cache file(s).` + backup 路径；执行同统计 |
| C17 | `mup remove hello-cli -y` | 0 | PASS | `1 removed, 0 upgraded, 0 installed.`；`installed.json` 为 `{"schemaVersion":1,"packages":{}}` |
| C20 | C01–C17 之后检查 `config.json` | — | PASS | `bin` 字段仍在（读-改-写保留未知键） |

> C06/C09/C18/C19 四条原始记录因测试脚本缺陷无效（见 9.5.5），已分别用独立脚本重测，结论见 9.5.3/9.5.4。

#### 9.5.3 错误路径与锁（按退出码表断言）

| 用例 | 命令 | 期望 | 实际退出码 | 结果 | 关键输出 |
| --- | --- | --- | --- | --- | --- |
| E-01 | `mup install nope-pkg -y` | 3 | 3 | PASS | 见 C07 |
| E-02 | `mup upgrade hello-cli -y`（4.0.0 坏 sha） | 4 | 4 | PASS | 见 C14 |
| E-03 | holder 持锁时 `mup install hello-cli -y` | 6 | 6 | PASS | `mup: another mup instance is running (pid 23295)`；`reason: hold by "install" since 2026-12-07T05:35:46.684Z`；释放后 `install` 0、`remove` 0 |
| E-04 | `mup frobnicate` | 2 | 2 | PASS | 见 C08 |
| E-05 | `mup repo add http://127.0.0.1:9/index.json` | 7 | 7 | PASS | `mup: insecure repository URL rejected (http); use https`；`reason: P0 only fetches native sources over https`；hint 提示 local dir / `file://` |
| E-06 | `MUP_FORCE_PLATFORM=linux mup list` | 1 | 1 | PASS | `mup: macOS only` + `reason: this build confirms it is running on darwin before touching the filesystem` |
| E-07 | `mup list --frobnicate` / `mup show` / `mup install` | 2 | 2 / 2 / 2 | PASS | `未知选项 "--frobnicate"`；`show 需要 1 个包名`；`install 需要 至少 1 个包名` |
| E-08 | 手写陈旧锁 `{pid:999999,…}` 后 `mup install hello-cli -y` | 0（自动清理） | 0 | PASS | 安装成功、`locks/` 目录随后为空 |

锁用例的真实做法（E-03）：`( sleep 300 | node tests/helper/hold-lock.mjs /tmp/t30r4/root1 install ) &` 保活 holder，`ps` 确认 pid 存活后再执行 install，避免 stdin EOF 导致 holder 秒退。

#### 9.5.4 `--json` 信封（逐条 `node -e` 解析）

所有命令的 stdout 均为单行合法 JSON（`JSON.parse` 通过），成功信封 `{"ok":true,"command":…,"data":…}`：

| 命令 | `data` 关键结构 | 结果 |
| --- | --- | --- |
| `repo list --json` | `repositories[1]`（name/type/priority/state） | PASS |
| `search hello --json` | `results[1]`：`hello-cli 1.0.0 p1v1` | PASS |
| `show hello-cli --json` | `manifest` + `installed`（未装为 `null`；已装含 `signature`） | PASS |
| `list --json` / `list --upgradable --json` | `packages[0]` / `packages[1 status installed]` | PASS |
| `update --json` | `repos[1 state ok packages 4]`、`total 4` | PASS |
| `version --json` | `{mupVersion 0.1.0, nodeVersion 24.22.3, dataDir …}` | PASS |
| `help --json` | `commands` 14 项 | PASS |
| `clean --json` / `autoremove --json` | `{freedBytes,files}` / `{backupsRemoved,cacheRemoved,freedBytes}` | PASS |
| `install -y --json` | `installed[hello-cli]` | PASS |
| `remove -y --json` | `removed[hello-cli path]` | PASS |

错误信封：`frobnicate` → exit 2 `{"ok":false,"command":"","error":{"code":2,…}}`；`repo add http…` → exit 7 `ok:false code 7`。**观察项（沿用 F6）**：`install nope-pkg --json` exit 3 但信封为 `ok:true` + `data.failed[{code:3,message,hint}]`，失败仍为顶层成功；这是已记录的 P2 语义问题，非本次回归新增。

#### 9.5.5 测试脚本自身缺陷（与产品无关，单独记录）

首轮 `final.sh` 有 3 处脚本错误，导致 4 条用例出现假阴性；已用独立脚本重测并修正结论：

1. `json()` helper 只 `echo` 了 `--json`，实际执行未追加该参数 → C06/C19 得到表格文本、`JSON.parse` 报 `Unexpected token 'P'`。直接用 `mup … --json` 重测后全部通过（9.5.4）。
2. C09 写成 `repo add insecure --url http://…`，而 `repo add` 只接受位置参数、无 `--url` 选项 → 实得 exit 2 `未知选项 "--url"`。正确写法见 E-05（exit 7）。
3. C18 的 holder `node tests/helper/hold-lock.mjs …` 在后台启动时 stdin 立即 EOF，holder 退出，install 未撞锁而继续执行到 sha 失败（exit 4）。改为 `sleep 300 | …` 保活后见 E-03（exit 6）。

> 这三条属验证工具缺陷，不计入产品 findings；报告中保留原始记录并在此更正，避免把脚本错误当成产品失败。

#### 9.5.6 pkg artifact 与 fixture 漂移

- 仓库 `tests/fixtures/native-basic/manifests/` 现有 5 个 manifest（`bad-sha256`、`broken-schema`、`http-zip`、`https-zip`、`unsafe-paths`），**没有** `pkg-demo` 或 `hello-*`；`repo add` 该源得 `Indexed 3 package(s)`（2 个 schema 不合法被跳过），`install pkg-demo` → exit 3 `not found`。这是 fixture 漂移（F8），不是 pkg 行为结论。
- 为验证 P0 需求 A29，派生最小 pkg 源 `/tmp/t30r7/src`：manifest `type=pkg`，含 `install.scope`/`install.dir`，payload 复用仓库 zip。`repo add` 得 `Indexed 1 package(s)`；`install pkg-demo -y` → exit 7 `error: invalid manifest pkg-demo: V10 artifacts[0]: pkg artifacts are not supported in P0`；`--json` 同为 exit 7（`ok:true, data.failed[code 7]`）。
- 代码定位（只读）：`src/core/manifest.ts:207-214` 的 V10 仅在 `phase === 'install'` 触发，因此 pkg manifest 能通过索引校验、在安装阶段被拒绝——与需求 A29 一致，但与 release-notes §10.3 第 4 条「索引阶段过滤 → not found exit 3」的描述不符（F11）。

#### 9.5.7 本轮新增 findings

| ID | severity | 状态 | 问题 | 证据 |
| --- | --- | --- | --- | --- |
| F8 | low | 未修（fixture 维护） | `tests/fixtures/native-basic` 缺少 pkg/hello fixture，P0 的 A29 等用例无法用仓库资产直接复现 | 9.5.6：Indexed 3、`pkg-demo` not found；派生源可复现 exit 7 |
| F9 | low | 未修（文档） | `docs/p0-release-notes.md` §10.5 验证段仍写 `32 files / 276 tests`，未标注为 launcher 撤销前历史 | `sed -n '350,360p' docs/p0-release-notes.md`；同文件 0.3.1 段已写 29/249 |
| F10 | low | 未修（版本管理） | `package.json:3` 与 `mup version` 为 0.1.0，README/release-notes 称 0.3.0/0.3.1 | `mup version` → `mup 0.1.0`；`version --json` → `mupVersion 0.1.0` |
| F11 | low | 未修（文档与实现不一致） | release-notes §10.3 第 4 条称 pkg「索引阶段被过滤，install 报 not found exit 3」，实测为 install 阶段 V10 exit 7 | 9.5.6 |

#### 9.5.8 结论

- 撤销 launcher 后，非 launcher 功能（install/list/show/search/repo/upgrade/hold/unhold/clean/autoremove/remove/`--json`/锁/错误码/平台门）全部按需求工作；`~/.local/bin` 不再产生任何文件，`installed.json` 不再写 `launcher`，旧配置的 `bin` 键被保留而不报错。
- 构建与测试基线为 29 files / 249 tests 全绿（exit 0），提交前复跑 30 files / 253 tests（§9.5.1）；本轮有效用例 33 条（C 组 15 + 错误路径 8 + `--json` 10）全部 PASS；另有 4 条原始记录因脚本缺陷作废（9.5.5），已用独立脚本重测通过。
- 本轮无阻塞性缺陷；F8–F11 均为 low（fixture/文档/版本号），不影响 P1 交付，建议归入 P2 backlog 或由 Captain 决定是否在发布前修文档。

## 10. 结论与建议

1. **P1 阶段一功能完成、验收关闭（不含已撤销的 launcher）**：upgrade 主路径与回滚、hold/unhold 幂等、list/list --upgradable、clean/autoremove、锁冲突、`--json`、错误码均按需求工作；AC4（F1/F2）与 AC9（clean/autoremove 锁内计划）在 §9 最终复测中转 PASS。终端 launcher shim 与 `bin.dir` 已按用户决定撤销（t31），AC1/AC2 转为『已撤销』；撤销后的定稿基线（29 files / 249 tests；提交前复跑 30 files / 253 tests）已按 §9.5 完成全链路回归：非 launcher 路径全 PASS、无 shim、记录无 `launcher` 字段、旧配置 `bin` 键保留。
2. **findings 状态**：F1/F2/F3/F7 已修复并由 t29 复审确认（§9 有最终实测/代码定位证据）；F4 随 launcher 撤销失效；F5（repo remove 后 stale 索引提示）、F6（`--json` 部分失败 `ok` 语义）保留 P2 backlog，需需求侧裁决。§9.5 新增 F8（native-basic fixture 漂移）、F9（release-notes §10.5 仍写 276）、F10（版本号 0.1.0 vs 0.3.0/0.3.1）、F11（release-notes 的 pkg 描述与实现不符），均为 low、不影响交付，建议随发布文档一并修。
3. **AC6 未覆盖**：本机无带 teamId 的真实签名样本，TeamID 变化阻断只有代码审查 + 单测证据（环境受限，P1 阶段二 backlog）。
4. **P1 阶段二建议**：
   - 用真实签名 app 的两个版本补测 AC6 集成路径。
   - 明确 `--json` 部分失败的 `ok` 语义（F6），同步修订 P0/P1 需求。
   - `repo remove` 后自动刷新全局索引或提示 `mup update`（F5）。
   - pkg artifact 的文档描述对齐实现：实测合法 pkg manifest 可入索引、install 报 V10 exit 7（需求 A29），release-notes §10.3 第 4 条的「索引阶段过滤 → exit 3」需修订（F11）。
   - 为锁内计划/删除窗口补时序注入测试（§9.3 残留风险）。

## 11. 复现步骤（环境准备）

```console
# 1. 构建
cd /Users/cyu/Documents/deepseek-harness/develop/mup
npm run build
# 2. 隔离环境
export HOME=/tmp/t25/h1
export MUP_ROOT=/tmp/t25/root1
mkdir -p "$HOME" "$MUP_ROOT"
# 3. wrapper
mkdir -p /tmp/t25/bin
printf '#!/bin/sh\nexec /opt/local/bin/node /Users/cyu/Documents/deepseek-harness/develop/mup/dist/index.js "$@"\n' > /tmp/t25/bin/mup
chmod +x /tmp/t25/bin/mup
# 4. fixture（需要 node 脚本）
node /tmp/t25-mkfixtures.mjs /tmp/t25
# 5. 典型链路
/tmp/t25/bin/mup repo add p1v1 --path /tmp/t25/repo-v1
/tmp/t25/bin/mup install hello-cli -y
/tmp/t25/bin/mup list
/tmp/t25/bin/mup upgrade hello-cli --dry-run
```

用例脚本位于 `/tmp/t25/case-*.sh`，日志 `/tmp/t25/out.log`；fixture 生成脚本在 `/tmp`（非仓库文件，未提交）。

v1.1 最终复测使用 `/tmp/t30/final.sh`，日志 `/tmp/t30/final.log`，环境 `HOME=/tmp/t30/h1`、`MUP_ROOT=/tmp/t30/root1`；p1v1/p2v2/p3v3/p4v4/p7v7 源由 `/tmp/t25-mkfixtures.mjs` 与 `/tmp/t25-make-ver.mjs` 生成。

v1.2 定稿复测（launcher 撤销后）使用 `/tmp/t30x/final.sh` → `final.log`（C01–C20），辅助脚本 `/tmp/t30x/fix3.sh`（`--json`/dry-run/平台门）、`fix5.sh`（陈旧锁）、`fix6.sh`（pkg 派生源）；环境 `HOME=/tmp/t30r/h1`、`MUP_ROOT=/tmp/t30r/root1`（JSON 复核用 `/tmp/t30r4/*`），结果见 §9.5。

## 12. 变更记录

| 版本 | 日期 | 内容 |
| --- | --- | --- |
| v1.0 | 2026-12-07 | 基于 t24 基线（dist 12:16）完成 P1 阶段一独立验证；10 条验收 8 PASS / 1 FAIL / 1 未覆盖；F1–F6 |
| v1.1 | 2026-12-07 | t28 修复后最终基线复测（dist 13:11）：F1/F2/F3/F4/F7 关闭、AC4/AC9 转 PASS；复跑 `npm run build` exit 0 + `npx vitest run` 32 files/276 tests 全绿；新增 §9 最终复测，§10 结论重写，§11/§12 顺延 |
| v1.2 | 2026-12-07 | t31 撤销 launcher 后定稿：基线 29 files / 249 tests（dist 13:30），提交前复跑 30 files / 253 tests（含并行新增 SEA 测试）；新增 §9.5 全链路回归（C01–C20、错误路径 3/4/6/2/7/1、`--json` 全命令、陈旧锁、pkg V10）；AC1/AC2/F4 标『已撤销』；新增 findings F8–F11（均 low）；§10 结论、§3 基线、§11 复现同步更新 |