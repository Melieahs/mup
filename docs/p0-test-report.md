# mup P0 端到端验证与测试报告

- 任务：t6 — P0 端到端验证与测试报告
- 验证方：qa-engineer（独立验证，不修改源码；本任务唯一写入文件为 `docs/p0-test-report.md`）
- 被测对象：`mup 0.1.0`（TypeScript ESM CLI，入口 `dist/index.js`）
- 被测源码：`/Users/cyu/Documents/deepseek-harness/develop/mup`（无 git 元数据，`git rev-parse HEAD` 报 not a git repository；`/Users/cyu/Documents/mup` 是指向该目录的符号链接）
- 验证日期：2026-12-06
- 需求基线：`docs/p0-requirements.md`（§7 验收 A01–A58 / B01–B22 / C01–C03）
- 架构基线：`docs/p0-architecture.md` v0.2
- 执行结论：**86 条用例，80 PASS / 6 FAIL**；构建与单元测试全绿；P0 骨架可运行，但 §7 验收**未全绿**，另有 3 项健壮性/一致性问题（见 §7 F7–F9）。

---

## 1. 结论摘要

| 维度 | 结果 | 证据 |
| --- | --- | --- |
| 构建（`npm run build`） | 通过，exit 0 | §4.1 |
| 单元/集成测试（`npm test`） | 通过，15 文件 126 项，exit 0 | §4.2 |
| 端到端正向链路 | repo add → update → install → list → show → search → remove 全部可执行 | §5、§6 |
| 验收用例 | A 组 54/58 通过（另 A30b 附加通过）；B 组 20/22；C 组 3/3；X 组 2/2 | §6 |
| 错误路径 | 退出码 1/2/3/4/5/6/7/10 均有实测命中，见 §6.2、§7 | §6 |
| `--json` | 单一 JSON 对象，`node -e JSON.parse` 全部成功 | §5.9 |
| `--dry-run` | 目录快照前后一致，零写入 | §5.10 |
| 锁 | 冲突 E6、version 不受锁影响、kill -9 陈旧锁自动清理 | §5.11 |
| 未通过用例 | A30、A31、A45、A54、B01、B17 | §6、§7 |

**总体判定**：mup 的核心链路（本地源索引、SHA-256 校验、zip/dmg 安装、卸载、状态与锁、JSON 输出）在隔离环境下**实际可用**；但 §7 要求的 6 条验收未通过，其中 3 条属于「需求与实现不一致」（A30、A54、B17），3 条属于「输出文案/诊断缺失」（A31、A45、B01）。P0 可以进入修复迭代，**不能用本报告声称 §7 验收全部通过**。

---

## 2. 验证方法与环境

### 2.1 隔离方式

每个用例都使用独立的临时目录（`mktemp -d`），并显式设置：

```
HOME=$TB/home                       # 每用例新建
MUP_ROOT=$TB/root                   # 每用例新建
NO_COLOR=1                          # 禁止 ANSI
MUP="node <repo>/dist/index.js"     # 需求 §7.2 写的是 node dist/mup.js；两者等价（mup.js 仅 import ./index.js）
```

实测一个用例的环境变量快照（A01）：

```
ENV HOME=/tmp/mup-qa-out/tb.5yNVB8/home MUP_ROOT=/tmp/mup-qa-out/tb.5yNVB8/root
```

用例结束不删除临时目录，便于复查（证据链见 §11）。

### 2.2 测试数据（fixture）

需求 §7.3 指定的 `tests/fixtures/native-basic`、`native-broken`、`native-empty`、`tests/harness/https-server.ts` 在仓库中**不存在**（仓库只有 `tests/fixtures/repo`、`tests/fixtures/artifacts` 与 7 个 manifests fixture，且其中 URL 多为 `https://example.invalid/` 占位，不能真装）。因此本次验证**自建** fixture（见 §11.1），覆盖：

- 可安装 zip（`hello-zip` → `HelloZip.app`，sha256 `c9b9a533…e1b1`）
- 可安装 dmg（`hello-dmg` → `HelloDmg.app`，sha256 `9fa44495…eec4`）
- 无 sha256（`no-sha256`）、错误 sha256（`bad-sha256`）
- pkg 格式（`pkg-demo`）、https 源（`https-zip` + 本机回环 127.0.0.1:18443）
- 损坏源（`native-broken` 非法 JSON）、缺失 manifest（`native-missing`）、坏 manifest（`native-badmanifests`：缺 name、unsafe uninstall path）、http 源（`native-http`）
- 升级场景（`repo-v2`：hello-zip 2.0.0）、artifact 缺失场景（`repo-b16`）

> 这是**交付缺口**而非本次验证的取舍：按需求 §7.3，这些 fixture 本应在仓库内，任何人都能用一条命令复跑 §7。已记为 finding F9。

### 2.3 「实际执行」与「理论判断」的区分

本报告采用如下标记，正文逐处遵守：

- **实测**：由 `dist/index.js` 真实进程执行得到的 stdout/stderr/退出码/磁盘状态，附带命令与输出。
- **理论/源码阅读**：只根据源码推断、未实际触发或无法实际触发的结论，明确标注「（源码推断）」。
- **不可测**：在 macOS 上按设计不可达的用例（B17），标注「未覆盖/不可达」。

§6 用例表的每一行都来自实测（`/tmp/mup-qa-out/log` 有对应 `CASE` 段）；§7 的 finding 均给出实测复现命令。**本报告不存在把源码推断当成测试通过的情况。**

### 2.4 执行方式

```
bash /tmp/mup-qa/run.sh >/tmp/mup-qa-console.txt 2>&1
```

harness 位于 `/tmp`（不属于仓库，不产生源码改动）：

| 文件 | 作用 |
| --- | --- |
| `/tmp/mup-qa/lib.sh` | 用例框架：`newenv`（隔离 HOME/MUP_ROOT）、`run`（记录命令/输出/退出码）、断言 `x`（退出码）、`o/no`（stdout 含/不含）、`e/ne`（stderr 含/不含）、`f/nf`（文件存在/不存在）、`jf`（解析单个 JSON 并校验路径）、`norecord`（installed.json 无记录，缺文件也算） |
| `/tmp/mup-qa/cases-base.sh` | A01–A07、A43–A45、A51、B05–B08、B17、X01、X02 |
| `/tmp/mup-qa/cases-index.sh` | A08–A10、A25/A26/A28、A37–A39、A42、A50、A53–A56、B01–B04、B18–B21 |
| `/tmp/mup-qa/cases-install.sh` | A11–A24、A27、A29–A32、A34–A36、A40、A41、A46–A49、A52、A58、B09 |
| `/tmp/mup-qa/cases-mutate.sh` | B10–B16、B22、A30b、A57、C01–C03 |
| `/tmp/mup-qa/https-server.mjs` | 本机 https 回环服务（自签证书，127.0.0.1:18443），A57/B22 用 |

`--json` 断言统一由 `node -e` 解析 stdout 的单个 JSON 对象完成；`C02` 的 `<1s` 用 Python `time.time()` 计时；A17 的「零写入」用目录内容 sha256 快照前后比对。

---

## 3. 环境

| 项 | 值 |
| --- | --- |
| 机型 | MacBookPro16,1（2019 16" Intel） |
| 系统 | macOS 26.7.3（25G342），x86_64 |
| Node | v24.22.3（`node -v` 实测） |
| npm | 11.21.2 |
| Shell | zsh（脚本用 bash 执行） |
| 工具 | `ditto`、`hdiutil`、`plutil`、`codesign`、`spctl`、`pgrep`、`shasum` 均为系统自带；无 Homebrew/MacPorts 依赖参与运行 |
| 网络 | 用例不访问外网；https 仅连 127.0.0.1:18443 回环，且仅对被测进程设 `NODE_TLS_REJECT_UNAUTHORIZED=0`（自签证书） |
| 被测版本 | `mup 0.1.0`（`version` 实测输出） |

---

## 4. 构建与单测

### 4.1 构建

```
$ cd /Users/cyu/Documents/deepseek-harness/develop/mup && npm run build
> mup@0.1.0 build
> tsc -p tsconfig.json
exit=0
```

### 4.2 全量测试

```
$ npm test
> mup@0.1.0 pretest
> npm run gen:schema && npm run build
> mup@0.1.0 test
> vitest run

 Test Files  15 passed (15)
      Tests  126 passed (126)
   Duration  14.80s
exit=0
```

**Verify 契约命令实测**：`cd /Users/cyu/Documents/deepseek-harness/develop/mup && npm test && npm run build` → 两段均 exit 0（见 §11.3 日志）。

---

## 5. 命令级实测记录（真实命令 + 输出摘要 + 退出码）

以下每条均为真实执行。输出中的临时路径已保留原样以便溯源。

### 5.1 version

```
$ node dist/index.js version
exit=0
mup 0.1.0
node v24.22.3
root /tmp/mup-qa-out/tb.5yNVB8/root

$ node dist/index.js version --json
exit=0
{"ok":true,"command":"version","data":{"mupVersion":"0.1.0","nodeVersion":"24.22.3","dataDir":"/tmp/mup-qa-out/tb.5yNVB8/root"}}
```

A02 实测：执行 `version` 后 `$MUP_ROOT` 目录不存在（! C）。

### 5.2 help

```
$ node dist/index.js help
exit=0
Usage: mup <command> [options]

Commands:
  version  help  update  install  remove  list  show  search  repo

Global options:
  -y, --yes   --dry-run   --json   -v, --verbose   -q, --quiet   --no-color   -h, --help

$ node dist/index.js help install
exit=0
mup install <pkg>... [--repo <name>] [--dry-run] [-y]
...
Options: （--repo / --dry-run / -y 等）
```

`-h`、`install -h`、`help install` 实测均 exit 0 且包含对应 usage（A05/A06/A07）；`help bogus` → exit 2，stderr 含 `未知命令`（A44）。

### 5.3 repo add / list / remove

```
$ node dist/index.js repo add fixture-local --path /tmp/mup-qa-fixtures/native-basic
exit=0
Added repository fixture-local (native, priority 100).
stderr: Indexed 6 package(s) from this repository. Run "mup update" to refresh.

$ node dist/index.js repo list
exit=0
Name                Priority  State     Last synced
fixture-local       100       ok        2026-12-06T09:06:29.762Z

$ node dist/index.js repo remove fixture-local
exit=0
Removed repository fixture-local.
```

`repo add x owner/repo` → exit 2，stderr `tap shorthand is not supported in P0`（A56）；重复 add → exit 1 `already exists`（B20）；remove 不存在 → exit 3 `not found`（B21）；非法源 → exit 1 `invalid repository at …`（B19）。

### 5.4 update

```
$ node dist/index.js update
exit=0
Hit:1 fixture-local /tmp/mup-qa-fixtures/native-basic (native)
Reading package lists... Done
6 packages indexed from 1 repository(s) (0 skipped).

$ node dist/index.js update --json
exit=0
{"ok":true,"command":"update","data":{"repos":[{"name":"fixture-local","state":"ok","packages":6}],"skipped":[],"total":6}}
```

无源时 exit 0 `No repositories configured.`（A42）；`update nope` → exit 3（A38）；MUP_ROOT 指向 alt 时索引写入 alt、不触碰 `$HOME/.mup`（A50 实测 `! C $HOME/.mup`）。

### 5.5 install（zip）

```
$ node dist/index.js install hello-zip -y
exit=0
Setting up hello-zip (1.0.0)...
1 installed, 0 upgraded, 0 removed.
stderr: warning: warning: hello-zip is not signed or its signature is invalid; installed anyway (P0 records signatures without blocking, A10)
```

安装后实测：`$HOME/Applications/HelloZip.app` 存在，`$MUP_ROOT/state/installed.json` 存在。

### 5.6 install（dmg）

```
$ node dist/index.js install hello-dmg -y
exit=0
Setting up hello-dmg (1.0.0)...
1 installed, 0 upgraded, 0 removed.
```

A15 额外断言：`hdiutil info` 中不存在以 `$MUP_ROOT` 为挂载点的残留（通过）。

### 5.7 install（https 回环）

```
$ NODE_TLS_REJECT_UNAUTHORIZED=0 node dist/index.js install https-zip -y
exit=0
Setting up https-zip (1.0.0)...
1 installed, 0 upgraded, 0 removed.
```

A57 附加实测：`installed.json` 中 `sha256` 为 64 位字符串，`signature` 为对象（`codesign/spctl/checkedAt`）。

### 5.8 list / show / search / remove

```
$ node dist/index.js list
exit=0
Package                 Version       Status     Source
hello-zip               1.0.0         installed  fixture-local

$ node dist/index.js show hello-zip
exit=0
Package: hello-zip
Version: 1.0.0
Source: fixture-local
Scope: user
Install: /tmp/.../home/Applications/HelloZip.app
Signature: codesign=fail spctl=pass (not enforced; P2)
Installed: 1.0.0 at /tmp/.../home/Applications/HelloZip.app

$ node dist/index.js search zip
exit=0
hello-zip - Hello Zip (1.0.0)
https-zip - Https Zip (1.0.0)

$ node dist/index.js remove hello-zip -y
exit=0
Removing hello-zip (1.0.0)...
1 removed, 0 upgraded, 0 installed.
```

### 5.9 --json

```
$ node dist/index.js search zip --json
exit=0
{"ok":true,"command":"search","data":{"keyword":["zip"],"results":[{"id":"hello-zip","name":"Hello Zip","version":"1.0.0","source":"fixture-local"},{"id":"https-zip","name":"Https Zip","version":"1.0.0","source":"fixture-local"}]}}

$ node dist/index.js show hello-zip --json
exit=0
{"ok":true,"command":"show","data":{"manifest":{...},"source":"fixture-local","priority":100,"sources":[...],"installed":{...}}}
```

A27 实测：stdout 以 `node -e` `JSON.parse` 解析成功，且只有**一个**对象；A51 实测 `--json version` 与 `version --json` 输出完全一致；A28 空环境 `list --json` → `{"ok":true,"command":"list","data":{"packages":[]}}`；A03/A10/A19/A41 均解析成功。

### 5.10 --dry-run（零写入）

```
$ node dist/index.js install hello-zip --dry-run -y
exit=0
Would install hello-zip (1.0.0) to /tmp/.../home/Applications/HelloZip.app
Dry run: nothing was changed.

$ node dist/index.js remove hello-zip --dry-run
exit=0
Would remove hello-zip (1.0.0) from /tmp/.../home/Applications/HelloZip.app
Dry run: nothing was changed.
```

A17 实测：`remove` 后先做目录快照，再执行 `install --dry-run`，前后快照 sha256 完全一致，且 `installed.json` 无 hello-zip 记录、`HelloZip.app` 不存在；A24 实测 remove --dry-run 后 app 仍在、记录仍在。

### 5.11 锁（C 组）

```
$ node tests/helper/hold-lock.mjs "$MUP_ROOT" update < fifo &   # 后台持锁
$ node dist/index.js install hello-zip -y
exit=6
mup: another mup instance is running (pid 68836)
  reason: hold by "update" since 2026-12-06T09:07:17.121Z
  hint: wait for the other mup command to finish, then retry

# 释放锁后再装
$ node dist/index.js install hello-zip -y
exit=0
Setting up hello-zip (1.0.0)...
1 installed, 0 upgraded, 0 removed.
```

- C02 实测：锁被占用时 `version` 仍在 **<1s** 内 exit 0（未加锁读路径，符合设计）。
- C03 实测：`kill -9` 持锁进程后 `state.lock` 残留，随后 `install` exit 0，`installed.json` 可解析且记录数 1，锁文件被清理。

### 5.12 错误路径退出码实测汇总

| 场景 | 命令 | 退出码 | stderr 摘要 |
| --- | --- | --- | --- |
| 未知命令 | `mup frobnicate` | 2 | `mup: mup: 未知命令 "frobnicate"` |
| 未知 flag | `mup --bogus version` | 2 | `未知选项` |
| 缺参数（install/remove/show） | `mup install` | 2 | `install 需要` / `show 需要 1 个包名` |
| 包不存在 | `mup install no-such-pkg -y` | 3 | `error: package "no-such-pkg" not found`（缺 `mup search` hint） |
| 未安装卸载 | `mup remove hello-zip -y`（重复） | 3 | `error: package "hello-zip" is not installed` |
| SHA-256 不符 | `mup install bad-sha256 -y` | 4 | `error: SHA-256 mismatch for bad-sha256`；无半成品 |
| artifact 缺失 | `mup install hello-zip -y`（删 payload） | 4 | `error: artifact not found …` |
| https 服务不可用 | `mup install https-zip -y` | 4 | `error: download failed for https-zip: …` |
| 用户取消（stdin EOF） | `mup remove hello-zip` | 5 | `The following packages will be removed: … [y/N] mup: Aborted.` |
| 权限不足 | `chmod 500 $HOME/Applications; mup install …` | 5 | `error: permission denied` |
| 锁冲突 | `mup install …`（另一进程持锁） | 6 | `another mup instance is running (pid N)` |
| pkg 格式 | `mup install pkg-demo -y` | 7 | `invalid manifest pkg-demo: V10 … pkg artifacts are not supported in P0` |
| http 明文（索引已含该 manifest） | `mup install http-zip --repo manual -y` | 7 | `refusing insecure http artifact for http-zip` |
| 部分成功（manifest 跳过） | `mup update`（含坏 manifest） | 10 | `invalid manifest …` |
| state 损坏 | `mup list`（installed.json 为 `{`） | 1 | `corrupt state file: …` |
| 源 index 非法 | `mup update` | 1 | `no usable repository` |
| 目标已被非 mup 占用 | `mup install hello-zip -y` | 1 | `not managed by mup` |
| 不安全卸载路径 | `mup remove hello-zip -y`（记录 path 含 `..`） | 1 | `unsafe path` |
| 应用运行中 | `mup remove hello-zip -y` | 1 | `is running (pid N)` |
| MUP_ROOT 不可写 | `MUP_ROOT=<只读父目录>/root mup repo add …` | 1 | **未捕获异常堆栈**（见 F8） |

---

## 6. 验收用例表（逐条对照 docs/p0-requirements.md §7）

> 断言原语按需求：E=退出码，O=stdout 含，X=stdout 不含，XN=stderr 含，J=JSON 取值，C=文件存在。
> 所有行均为实测；「实测摘要」给出关键观测而非全部输出（完整输出见 §11）。

### 6.1 A 组（正向，58 条 + 附加 A30b）

| 用例 | 断言要点 | 实测摘要 | 结论 |
| --- | --- | --- | --- |
| A01 | E0；O `mup 0.1.0`、`node v`、`root $MUP_ROOT` | exit 0；三行齐全 | PASS |
| A02 | `version` 不创建 $MUP_ROOT | 执行后 root 不存在 | PASS |
| A03 | E0；J `.command=version`、`.ok=true`、`.data.dataDir=$MUP_ROOT` | 单个 JSON，解析成功 | PASS |
| A04 | E0；O `Usage: mup`；9 命令；X `purge` | 输出含 9 命令，无 purge | PASS |
| A05 | O `mup install`、`--repo`、`--dry-run` | 全部命中 | PASS |
| A06 | `-h` 等价 help | exit 0，Usage | PASS |
| A07 | `install -h` | exit 0，含 `mup install` | PASS |
| A08 | repo add E0 `Added repository fixture-local`；update E0 `Reading package lists... Done`、`packages indexed from 1 repository`；C config/index/repos manifest | 全部命中；索引 6 包 | PASS |
| A09 | 第二次 update 幂等（manifest cmp 不变） | cmp 一致，exit 0 | PASS |
| A10 | update --json J `.data.repos[0].name`、`.state=ok` | `{"repos":[{"name":"fixture-local","state":"ok","packages":6}],…}` | PASS |
| A11 | install hello-zip E0；O `Setting up hello-zip (1.0.0)...`、`1 installed, 0 upgraded, 0 removed.`；C app、installed.json | 全部命中 | PASS |
| A12 | list O Package/hello-zip/1.0.0/installed/fixture-local | 表头与行均正确 | PASS |
| A13 | 空环境 list O `No packages installed.` | 命中 | PASS |
| A14 | 重复 install E0 O `已安装`；记录数仍 1 | exit 0，记录 1 | PASS |
| A15 | install hello-dmg E0 O `Setting up hello-dmg`；C HelloDmg.app；hdiutil 无残留 | 全部命中 | PASS |
| A16 | install no-sha256 E0 XN `has no sha256`；C 目标 app | 命中（另有 signed 警告） | PASS |
| A17 | remove 后 install --dry-run E0 O hello-zip；! C app；无记录 | 快照前后一致 | PASS |
| A18 | show O Package/Version/Source fixture-local/Scope user/Install $HOME/Applications/ | 全部命中 | PASS |
| A19 | show --json J manifest.id=hello-zip、source=fixture-local | 解析成功 | PASS |
| A20 | search zip O `hello-zip - Hello Zip (1.0.0)`；X hello-dmg | 命中；输出还含 https-zip | PASS |
| A21 | search 无关键词列全部 | 列出全部 6 个包（bad-sha256/hello-dmg/hello-zip/https-zip/no-sha256/pkg-demo） | PASS |
| A22 | remove E0 O `Removing hello-zip (1.0.0)...`、`1 removed, 0 upgraded, 0 installed.`；app 删除；list 无记录 | 全部命中 | PASS |
| A23 | 再 remove E3 XN `is not installed` | exit 3，命中 | PASS |
| A24 | remove --dry-run E0 O hello-zip；app 仍在 | 命中 | PASS |
| A25 | 空环境 show E3 XN `not found`；! C root | exit 3，root 未创建 | PASS |
| A26 | 空环境 search E0 O `Run "mup update" first`；! C root | 命中 | PASS |
| A27 | search --json 单个可解析对象 | 解析成功 | PASS |
| A28 | list --json 空 J `.data.packages.length=0` | `"packages":[]` | PASS |
| A29 | install pkg-demo E7 XN `pkg`；! C PkgDemo* | exit 7 | PASS |
| A30 | install http-zip E7 XN `http`；O 无 Setting up | **exit 3 `package "http-zip" not found`** | **FAIL（F1）** |
| A31 | install no-such-pkg E3 XN `not found`、`mup search` | exit 3，但 stderr 无 `mup search` | **FAIL（F2）** |
| A32 | install bad-sha256 E4 XN `SHA-256 mismatch`；! C BadSha*；无记录 | 命中，无半成品 | PASS |
| A33 | list O installed 无 missing | 仅 installed | PASS |
| A34 | 删 app 后 list O hello-zip、missing | 命中（另有 stderr warning） | PASS |
| A35 | Stray.app 后 list O stray/orphaned；installed.json 未增 | 命中，记录数不变 | PASS |
| A36 | remove Stray E3 XN `is not installed` | exit 3 | PASS |
| A37 | update fixture-local E0 O fixture-local | 命中 | PASS |
| A38 | update nope E3 XN `not found` | exit 3 | PASS |
| A39 | show --repo O `Source: fixture-local` | 命中 | PASS |
| A40 | search zzzz E0 O `No packages found` | 命中 | PASS |
| A41 | search zip --json J `.data.results[0].id=hello-zip` | 命中 | PASS |
| A42 | 无源 update E0 O `No repositories configured.` | 命中 | PASS |
| A43 | version -v E0 O `mup ` | 命中 | PASS |
| A44 | help bogus E2 XN `未知命令` | exit 2 | PASS |
| A45 | list --upgradable E2 XN `未知选项`、`P1` | exit 2，但文案为「尚未在 P0 提供」，缺两词 | **FAIL（F3）** |
| A46 | NO_COLOR/--no-color stdout 无 ESC | 无 ANSI | PASS |
| A47 | remove 无 -y 且 stdin 关闭 E5；app 仍在 | exit 5，app 保留 | PASS |
| A48 | show 已装 O `Installed:` | 命中 | PASS |
| A49 | search 后 list 不含未装包 | 仅已装项 | PASS |
| A50 | MUP_ROOT alt update E0 C alt/index/index.json；! C $HOME/.mup | 命中 | PASS |
| A51 | --json 两种位置输出同名 JSON | 完全一致 | PASS |
| A52 | 批量 install hello-zip hello-dmg -y 两者 Setting up；installed.json 两条 | 命中 | PASS |
| A53 | repo add E0 `Added repository fixture-local`；config repos[] name/kind=native/priority=100 | 命中 | PASS |
| A54 | repo list O fixture-local、native、never；无目录创建 | 输出含 ok 与 lastSyncedAt，**无 native 列**，且 repos 目录已创建 | **FAIL（F4）** |
| A55 | repo remove config 不含源；! C repos/fixture-local；已装记录不变 | 命中 | PASS |
| A56 | repo add x owner/repo E2 XN `tap shorthand`；config 未变 | exit 2，命中 | PASS |
| A57 | 回环 https install https-zip E0 O Setting up；C app；installed.json 含 sha256/signature | 命中 | PASS |
| A58 | show O `Signature:`、`P2` | 命中 | PASS |
| A30b（附加） | 手工预置索引后 install http-zip --repo manual E7 XN http | exit 7 `refusing insecure http artifact for http-zip` | PASS（说明 E7 意图可达成） |

A 组小计：58 条中 54 PASS、4 FAIL（A30/A31/A45/A54）；附加 A30b PASS。

### 6.2 B 组（边界与错误，22 条）

| 用例 | 断言要点 | 实测摘要 | 结论 |
| --- | --- | --- | --- |
| B01 | config 指向 native-broken 后 update E1 XN `invalid`/`JSON` | exit 1，但 stderr 仅 `no usable repository` / `every native source failed to sync` | **FAIL（F5）** |
| B02 | index 引用缺失 manifest E10 O `packages indexed`；XN `manifest not found` | exit 10，`1 packages indexed … (1 skipped)` + `manifest not found: …` | PASS |
| B03 | broken-schema E10 XN `invalid manifest broken-schema`；C 该 manifest 不存在 | exit 10，逐条 `invalid manifest …` | PASS |
| B04 | unsafe-paths E10 XN `unsafe`/`uninstall.paths` | exit 10，`V9 uninstall.paths[0]: unsafe path` | PASS |
| B05 | 未知命令 E2 XN `未知命令`；stdout 空 | exit 2，stdout 空 | PASS |
| B06 | install 缺参 E2 XN `需要` | 命中 | PASS |
| B07 | remove 缺参 E2 XN `需要` | 命中 | PASS |
| B08 | show 缺参 E2 XN `需要 1 个包名` | 命中 | PASS |
| B09 | installed.json=`{` 后 list E1 XN `corrupt state file` | exit 1，命中 | PASS |
| B10 | 目标 app 已存在无记录 install E1 XN `not managed by mup`；原内容不改 | exit 1，marker 未改 | PASS |
| B11 | chmod 500 $HOME/Applications install E5 XN `permission denied`；无记录 | exit 5 | PASS |
| B12 | 记录 path=$HOME/Applications/../evil.app remove E1 XN `unsafe path`；目录未删 | exit 1，未删 | PASS |
| B13 | 记录 path=/tmp/x.app remove E1 XN `unsafe path` | exit 1 | PASS |
| B14 | 运行中应用 remove E1 XN `is running`；结束后可删 | exit 1 `is running (pid N)`；杀进程后 exit 0 | PASS |
| B15 | 同 id 异版本 install E1 XN `remove`；不覆盖 | exit 1 `already installed with version 1.0.0`；记录仍 1.0.0 | PASS |
| B16 | artifact 删除后 install E4 XN `artifact not found`；无半成品 | exit 4，无 app/记录 | PASS |
| B17 | MUP_FORCE_PLATFORM=linux version E1 XN `macOS only` | **exit 0 正常输出**；平台检测不可被覆盖 | **FAIL（F6）** |
| B18 | MUP_ROOT=/root/x update E5 或 E1；XN 含路径；无半成品 | 在真实只读父目录下 exit 1，但输出为 Node 未捕获异常堆栈（含路径） | PASS（形式）/ 质量缺陷 F8 |
| B19 | repo add native-broken E1 XN `invalid repository`；config 未增 | exit 1，命中 | PASS |
| B20 | 重复 repo add E1 XN `already exists`；repos 仍 1 | exit 1 | PASS |
| B21 | repo remove nope E3 XN `not found`；config 不变 | exit 3 | PASS |
| B22 | https 关闭时 install E4 XN `download failed`；! C app；无记录 | exit 4，命中 | PASS |

B 组小计：20 PASS、2 FAIL（B01/B17）。

### 6.3 C 组（锁，3 条）与附加 X 组

| 用例 | 断言要点 | 实测摘要 | 结论 |
| --- | --- | --- | --- |
| C01 | 后台持锁时 install E6 XN `another mup instance is running`；第一进程 E0 | exit 6；释放后 install exit 0 | PASS |
| C02 | 锁占用时 version E0 且 <1s | exit 0，计时 <1s | PASS |
| C03 | kill -9 持锁进程后 install E0；锁清理；installed.json 可 parse | exit 0，记录 1，锁文件消失 | PASS |
| X01（附加） | 无参数 E2 | exit 2 | PASS |
| X02（附加） | 未知 flag E2 | exit 2 | PASS |

### 6.4 统计

| 组 | 条数 | PASS | FAIL |
| --- | --- | --- | --- |
| A（含 A30b） | 59 | 55 | 4 |
| B | 22 | 20 | 2 |
| C | 3 | 3 | 0 |
| X（附加） | 2 | 2 | 0 |
| **合计** | **86** | **80** | **6** |

---

## 7. Findings（缺陷与不一致；未自行修复）

> 每个 finding 都可用 §11.1 的 fixture 在隔离 HOME/MUP_ROOT 下复现。严重度：blocker / high / medium / low。

### F1（medium）A30 不可达：http manifest 在同步阶段被静默跳过，install 返回 3 而非 7

**复现**

```
export HOME=$(mktemp -d)/home; mkdir -p $HOME/Applications
export MUP_ROOT=$(mktemp -d)/root; export NO_COLOR=1
MUP="node /Users/cyu/Documents/deepseek-harness/develop/mup/dist/index.js"
$MUP repo add fixture-local --path /tmp/mup-qa-fixtures/native-basic   # exit 0
$MUP update                                                           # exit 0，6 packages indexed ... (0 skipped)
$MUP search http                                                      # 无 http-zip（不在索引）
$MUP install http-zip -y                                              # exit 3
```

**期望**（需求 A30）：E7，stderr 含 `http`，stdout 不含 `Setting up`，且不发起外网请求。

**实际**（实测）

```
$ node dist/index.js install http-zip -y
exit=3
error: package "http-zip" not found
```

**原因（源码推断）**：`src/repo/sync.ts:112` 调 `loadManifest` 时未传 `phase`（缺省 `'load'`，见 `src/core/manifest.ts:56`），V5「http 不允许」在同步阶段就把整个 manifest 判为无效并**不拷贝、不进索引**；由于该包不会出现在索引里，它也不计入 `skipped`（skipped 统计的是索引中列出但校验失败的 manifest），所以 update 仍报 `0 skipped`。install 因此在合并索引里找不到 `http-zip`，走「包不存在」分支返回 3。

**对照实验（实测）**：手工把 native-http 的 manifest/索引预置到 `$MUP_ROOT/repos/manual` 后 `install http-zip --repo manual -y` → exit 7，`refusing insecure http artifact for http-zip`（A30b PASS）。说明「拒绝 http」的安全意图已实现，缺的是「索引中可见 + install 时返回 7」这一路径。

**影响**：A30 无法按需求通过；用户对 http 源的包只会看到「不存在」，诊断误导。

### F2（low）A31：install 未知包缺少 `mup search` 提示

**复现**：`$MUP install no-such-pkg -y`

**期望**：E3，stderr 同时含 `not found` 与 `mup search`。
**实际**：

```
exit=3
error: package "no-such-pkg" not found
```

**原因（源码推断）**：`src/cli/commands/install.ts:214-222` 的 `fail(id, EXIT.NOT_FOUND, 'package "' + id + '" not found')` 没有传 hint；且渲染路径直接 `error: <message>`，即使有 hint 也不会带出（对比 show 的 E3 有 hint，见 A25 实测）。

**影响**：错误诊断质量不达 §7 断言。

### F3（low）A45：list --upgradable 的文案不符合验收断言

**复现**：`$MUP list --upgradable`

**期望**：E2，stderr 含 `未知选项` 与 `P1`。
**实际**：

```
exit=2
mup: mup: list --upgradable 尚未在 P0 提供
  hint: run "mup list" for installed packages
```

**原因（源码推断）**：`src/cli/commands/list.ts:23-26` 主动抛「尚未在 P0 提供」，与需求「未知选项 + P1」不是同一语义；消息本身已带 `mup: ` 前缀，而 `src/cli/output.ts:45` 又拼一次 `mup: `（F7）。

**影响**：脚本/文档按 §7 断言会失败。

### F4（medium）A54：repo add 自动同步 + repo list 缺 kind 列，与验收语义不一致

**复现**

```
$MUP repo add fixture-local --path /tmp/mup-qa-fixtures/native-basic
$MUP repo list
```

**期望**（需求 A54）：repo list 输出 `fixture-local`、`native`、`never`（尚未 update，lastSyncedAt 为空），且不创建 repos 目录。

**实际**（实测）

```
Name                Priority  State     Last synced
fixture-local       100       ok        2026-12-06T09:06:29.762Z
```

- `repo add` 内部自动执行 sync 并重建索引（t5 为让 search 立即命中而设计），于是 `repo.json` 里 `state=ok`、`lastSyncedAt` 已有值，**never 不可能出现**；`$MUP_ROOT/repos/fixture-local` 也被创建。
- repo list 表头只有 `Name/Priority/State/Last synced`，**没有 native 列**，断言 O `native` 失败。

**影响**：需求与实现的行为契约冲突，需要 requirements-analyst/architect 裁决：要么改实现（repo add 不自动同步、list 增列），要么改需求 A54（承认自动同步）。当前状态不能声称 A54 通过。

### F5（medium）B01：update 在全部源失败时丢弃每源诊断

**复现**

```
# 手写 config.json 指向 native-broken（index.json 非法 JSON）
$MUP update
```

**期望**：E1，stderr 含 `invalid` 或 `JSON`（需求 B01）。
**实际**：

```
exit=1
mup: no usable repository
  reason: every native source failed to sync
  hint: fix the source path or index.json and run "mup update" again
```

**原因（源码推断）**：`src/repo/sync.ts` 会把 `invalid repository at …: index.json is not valid JSON: …` 写进 `repos/<name>/repo.json`（实测该文件存在，含错误文本），但 `src/cli/commands/update.ts` 在全部源失败时直接抛 `no usable repository`，先前收集的 `stderrLines`（per-repo `error: repository "broken" failed: …`）没有被渲染。诊断信息只留在磁盘上，用户看不到。

**影响**：B01 断言失败；源调试体验差。

### F6（medium）B17：`MUP_FORCE_PLATFORM` 在 macOS 上无法覆盖平台判定，用例不可达

**复现**：`MUP_FORCE_PLATFORM=linux $MUP version`

**期望**：E1，stderr 含 `macOS only`。
**实际**：exit 0，正常输出 `mup 0.1.0`（无任何提示）。

**原因（源码推断）**：`src/platform/proc.ts` 的 `detectPlatform()` 先判断 `process.platform === 'darwin'` 就直接返回 `'darwin'`，`MUP_FORCE_PLATFORM` 只用于把非 darwin 改判为 darwin；在 macOS 上反向覆盖无效。而 `main.ts` 的 `requireDarwin()` 又发生在 `version` 之外（version 在平台检查之前直接返回），所以 B17 既测不到门禁，也测不到覆盖开关。

**影响**：NF1/平台门禁不可测；需求与实现需对齐（或在 CI 用非 darwin 跑，或让 `requireDarwin` 尊重显式覆盖）。

### F7（low）人类可读输出前缀重复：`mup: mup:`、`warning: warning:`

**复现**

```
$MUP frobnicate            # stderr: mup: mup: 未知命令 "frobnicate"
$MUP install hello-zip -y  # stderr: warning: warning: hello-zip is not signed ...
$MUP repo add x owner/repo # stderr: mup: mup: tap shorthand is not supported in P0
```

**期望**：前缀只出现一次。
**实际**：命令自身消息已带 `mup:` / `warning:` 前缀——如 `src/cli/commands/list.ts:24` 的消息以 `mup: ` 开头，`src/platform/install.ts:196` 与 `:214` 的 warning 字符串以 `warning: ` 开头；而 `src/cli/output.ts:45` 在渲染错误时再拼 `mup: `，`src/cli/commands/install.ts:336` 在转存引擎 warnings 时再拼 `warning: `，于是出现双前缀（B05/A31/A44/A56、A11/A15/A16/A22/A52 等输出中均可见）。

**影响**：纯文案问题，不影响退出码；但会让后续按前缀解析日志的工具出错。

### F8（medium）MUP_ROOT 不可写时抛未捕获异常（Node 堆栈），不是友好的 E5/E1

**复现**

```
TB=$(mktemp -d); mkdir -p $TB/ro; chmod 500 $TB/ro
HOME=$TB/home MUP_ROOT=$TB/ro/root $MUP repo add r --path /tmp/mup-qa-fixtures/native-basic
```

**期望**（B18 精神）：退出码 5 或 1，stderr 是 `mup: permission denied: …` 一类可读消息（含路径），无半成品。
**实际**（实测）：

```
exit=1
node:fs:1410
  const result = binding.mkdir(
                         ^
Error: EACCES: permission denied, mkdir '/tmp/…/ro/root/locks'
    at mkdirSync (node:fs:1410:26)
    at acquireLock (…/dist/core/lock.js:93:5)
    at Object.runRepo (…/dist/cli/commands/repo.js:72:22)
    …
Node.js v24.22.3
```

**原因（源码推断）**：`acquireLock` 里 `fs.mkdirSync(locksDir, {recursive:true})` 的 EACCES/ENOENT 没有被转成 `MupError`；`main.ts` 只捕获 `MupError`，于是异常冒泡到 Node 顶层。

**影响**：B18 形式上通过（退出码 1、含路径、无半成品），但输出不符合 §4.3 的人类可读规范；`MUP_ROOT` 指向不存在的父目录（如 `/root/x`）时同样如此。

### F9（medium）交付缺口：需求 §7.3 指定的 fixture 与 https harness 不在仓库中

**实际**：仓库内 `tests/fixtures/` 只有 `repo/`、`artifacts/`、`manifests/`（7 个 manifest，URL 多为 `https://example.invalid/` 占位）；没有 `native-basic/`、`native-broken/`、`native-empty/`、`tests/harness/https-server.ts`。

**期望**（需求 §7.3）：上述 fixture 与回环 https 服务随仓库交付，任何人可按 §7.2 一条命令复跑 A/B/C。

**实际影响**：本次只能自建 fixture（§11.1），用例无法在干净 checkout 上直接复跑；也无法验证「仓库自带 fixture 本身是否正确」。

**建议**：t3/t4/t5 补 fixture，或由 requirements-analyst 下调 §7.3 要求并在 P1 补齐。

### 观察（不判失败，供参考）

1. **A14 中英混排**：重复安装输出 `hello-zip 1.0.0 已安装，使用 --force 重装（P0 不提供 --force）`。需求 A14 只要求 O `已安装`，通过；但与全英文输出风格不一致。
2. **A47 提示行拼接**：`The following packages will be removed: hello-zip (1.0.0) [y/N] mup: Aborted.` 提示与错误消息同一行（提示无换行）。
3. **update 在 config 缺失时是 no-op**：`No repositories configured.` exit 0（符合 A42），但不会创建 `$MUP_ROOT`；这与 A08「repo add 后才建目录」一致。
4. **A57 使用的自签证书**需要测试进程 `NODE_TLS_REJECT_UNAUTHORIZED=0`，会向 stderr 打 Node 自己的警告；这是测试环境噪音，不是产品问题。

---

## 8. 覆盖偏差与限制（明确区分「实测」与「理论」）

| 项 | 说明 | 类型 |
| --- | --- | --- |
| B17 | 在 macOS 上按实现不可达；报告记为 FAIL，未用源码推断冒充通过 | 实测 + 源码推断（原因） |
| A30 | 正常 CLI 流程不可达（http manifest 在 sync 被跳过）；A30b 用手工预置索引证明 E7 意图可达 | 实测（两条路径均实测） |
| A54 | 需求要求 `never`，实现自动同步；两者冲突，未擅自改断言 | 实测 |
| A57 | 用自签证书 + 回环 https 服务；未验证真实公网 CA 证书链 | 实测（回环） |
| B18 | 用真实只读父目录复现 EACCES；`/root/x` 在 macOS 不存在，首次触发的是 ENOENT 堆栈 | 实测 |
| dmg 挂载残留 | 仅检查 `hdiutil info` 中 `$MUP_ROOT` 路径；未做全盘挂载表对比 | 实测（限定范围） |
| 签名校验 | 只验证 `signature` 被记录、不阻断（A10/A57/A58）；未验证真实开发者签名/公证链 | 实测（信息性） |
| 应用运行检测 | 用 shell 脚本模拟 `Contents/MacOS/Hello` 常驻进程（`/bin/sleep` 被 macOS 以 SIGKILL 拒绝，系代码签名限制，非产品问题） | 实测 |
| 并发压力 | 仅验证两进程锁冲突与陈旧锁；未做 10+ 并发/长时间持锁压力 | 未覆盖 |
| 升级/清理 | P0 不提供 `upgrade`/`clean`，未测（按需求 N 系列非目标） | 不适用 |

> 说明：本报告没有「只读代码就判 PASS」的用例；所有 PASS/FAIL 都有 `/tmp/mup-qa-out/log` 中对应 `CASE` 段的命令与退出码。

---

## 9. 结论与建议

### 9.1 结论

1. **构建与单测健康**：`npm test` 15 文件 126 项全绿、`npm run build` exit 0；零运行时依赖。
2. **P0 主链路可用**：本地源 repo add/update、zip 与 dmg 安装（含 SHA-256、bundle 版本读取、codesign/spctl 信息记录）、list/show/search/remove、`--json`、`--dry-run`（零写入实测）、锁冲突与陈旧锁清理，均**实际执行**通过。
3. **§7 验收未全绿**：6 条未通过（A30/A31/A45/A54/B01/B17），另 2 项健壮性/文案问题（F7/F8）与 1 项交付缺口（F9）。
4. **最需要裁决的是需求与实现的三处冲突**（A30 http 路径、A54 repo add 自动同步/kind 列、B17 平台覆盖开关），它们不是简单改文案能解决的。

### 9.2 建议（按优先级）

1. **P0 阻塞项（需裁决）**：A30、A54、B17。建议 requirements-analyst + architect 开会明确：
   - A30：是否接受「http manifest 在 sync 阶段即被拒绝、不进入索引」？若接受，A30 改为断言 update 的 skipped 计数与非零退出；若不接受，sync 需保留 manifest 并在 install 时返回 7。
   - A54：repo add 是否保留自动同步？若保留，需求 A54 需改写并去掉 `never` 断言；同时 repo list 补 `Kind` 列（当前完全缺 native 信息）。
   - B17：让 `requireDarwin` 尊重 `MUP_FORCE_PLATFORM`（仅测试用途），或改为在 CI 的非 macOS 环境验证。
2. **诊断质量**：A31 补 hint（install not-found → `mup search`）；B01 在抛 `no usable repository` 前把 `stderrLines` 渲染出来；F7 去掉重复前缀；F8 把 `acquireLock` 的 EACCES/ENOENT 转成 `MupError`（E5，message 带路径）。
3. **交付补齐**：按 §7.3 提交 fixture 与 https harness；或下调需求并在 P1 挂账。
4. **回归**：修复后至少重跑本报告的 86 条用例；重点回归 A30/A31/A45/A54/B01/B17 与 F7/F8。

### 9.3 交付物定位

- 本报告：`docs/p0-test-report.md`（唯一写入文件）。
- 未修改任何源码、fixture 或 docs 下其他文件。
- harness 与 fixture 在 `/tmp`（临时，不属于交付物）：如需长期复跑，应把 §11.1 的 fixture 与 §2.4 的脚本迁入仓库（见 F9）。

---

## 10. 需求追溯（§7 → 本报告）

| 需求章节 | 覆盖情况 |
| --- | --- |
| §4.1 全局 flag（-y/--dry-run/--json/-v/-q/--no-color -h/--） | A43/A46/A51/A01–A07 实测；`--` 位置参数未单独构造用例（parser 支持，未覆盖） |
| §4.2 退出码 0/1/2/3/4/5/6/7/10 | 全部实测命中（§5.12） |
| §4.3 --json 单对象 | A03/A10/A19/A27/A28/A41/A51 实测 |
| §4.4 无参数/help | X01/A04/A06/A07/A44 实测 |
| §5.1 version | A01–A03/A43/A51 实测 |
| §5.2 help | A04–A07/A44 实测 |
| §5.3 update | A08–A10/A37/A38/A42/A50/B01–B04/B18 实测 |
| §5.4 install | A11/A15/A16/A17/A29–A32/A52/A57/B10/B11/B15/B16/B22 实测 |
| §5.5 list | A12/A13/A28/A33–A35/A45/A49 实测 |
| §5.6 show | A18/A19/A25/A39/A48/A58 实测 |
| §5.7 search | A20/A21/A26/A27/A40/A41 实测 |
| §5.8 remove | A17/A22–A24/A36/A47/B12–B14 实测 |
| §5.9 repo add/list/remove | A53–A56/B19–B21 实测 |
| §6 非功能（NF1 平台、NF2 原子写、NF8 锁…） | 锁 C01–C03、原子写由快照/损坏恢复间接验证；NF1 见 B17 限制 |
| §7.1 断言原语 | 全部用例按 E/O/X/XN/J/C 实现 |
| §7.2 隔离环境 | 每用例独立 HOME/MUP_ROOT/NO_COLOR，见 §2.1 |
| §7.3 fixture | 仓库缺失，自建（F9） |

---

## 11. 附录

### 11.1 自建 fixture 清单（/tmp/mup-qa-fixtures）

| 目录 | 内容 | 用途 |
| --- | --- | --- |
| `native-basic/` | `index.json`（6 包）、`manifests/{hello-zip,hello-dmg,no-sha256,bad-sha256,pkg-demo,https-zip}.json`、`payloads/{HelloZip.zip,HelloDmg.dmg,SHA256SUMS}` | A08–A24、A29–A36、A52、A57、A58、B10–B16、B22、C01–C03 |
| `native-broken/` | 非法 JSON 的 `index.json` | B01、B19 |
| `native-missing/` | index 引用不存在的 `ghost.json` + 可用的 hello-zip | B02 |
| `native-badmanifests/` | broken-schema（缺 name）、unsafe-paths（uninstall 路径 `/usr/bin/whatever`）、hello-zip | B03、B04 |
| `native-http/` | http-zip（`http://127.0.0.1:1/HelloZip.zip`） | A30 背景 |
| `repo-v2/` | hello-zip 2.0.0（自包含 payload） | B15 |
| `repo-b16/` | hello-zip 1.0.0（自包含 payload，用例中删除） | B16 |
| `tls/{cert,key}.pem` | 自签证书（CN=127.0.0.1，openssl 生成） | A57 |
| `/tmp/mup-qa/https-server.mjs` | 127.0.0.1:18443 回环 https 文件服务 | A57、B22 |

关键校验值（实测 `shasum -a 256`）：

- `HelloZip.zip`：`c9b9a5338eec4eb66e98d919e028225a944ec72e26ef8d1b7b6341ef5281e1b1`
- `HelloDmg.dmg`：`9fa44495faa51de1d48136565ef195daff9d39cb322e6a06914877cbce47eec4`

### 11.2 证据文件

| 路径 | 内容 |
| --- | --- |
| `/tmp/mup-qa-out/log` | 全量命令、逐个 stdout/stderr、退出码、FAIL 原因（本报告引用的所有输出均出自此文件） |
| `/tmp/mup-qa-out/cases.txt` | `CASE|PASS/FAIL|描述` 汇总（86 行） |
| `/tmp/mup-qa-out/out.<CASE>.<N>`、`err.<CASE>.<N>` | 每个用例每条命令的独立输出文件 |
| `/tmp/mup-qa-console.txt` | 套件控制台输出（TOTAL 行） |
| `/tmp/npmtest.log`、`/tmp/npmbuild.log` | Verify 命令的 `npm test` / `npm run build` 输出 |

### 11.3 Verify 命令输出

```
$ cd /Users/cyu/Documents/deepseek-harness/develop/mup && npm test && npm run build
> mup@0.1.0 pretest
> npm run gen:schema && npm run build
> mup@0.1.0 test
> vitest run
 Test Files  15 passed (15)
      Tests  126 passed (126)
   Duration  14.80s
exit=0
> mup@0.1.0 build
> tsc -p tsconfig.json
exit=0
```

### 11.4 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-06 | 初版：86 条用例实测，6 FAIL，findings F1–F9 |

## 12. v1.1 修复后回归（2026-12-06）

> 本章节是 t12 独立回归的新增记录。§1–§11 保留 t6 初版原文作为历史，本章不修改旧结论，只在其后记录修复后的实测结果与残留问题。

### 12.1 结论摘要

| 项目 | 结果 |
| --- | --- |
| 用例总数 | 86（A01–A58 含 A30b、B01–B22、C01–C03、X01–X02） |
| PASS | 83 |
| FAIL | 3（A44、A50、A56） |
| t6 的 6 个 FAIL | A30/A31/A45/A54/B01/B17 **全部转 PASS**（逐条实测，见 §12.5） |
| F7 双前缀 | **部分残留**：warning 路径已无双前缀，帮助/仓库/参数错误路径仍输出 `mup: mup:`（F7r） |
| F8 MUP_ROOT 不可写 | **已修复**：E1、含路径、无 Node 堆栈（B18 PASS） |
| F9 仓库内 harness | **可用**：tests/harness/https-server.ts 起服务并被 A32/A57/B22 使用；但仓库 fixture 仍缺可安装的 hello-zip/hello-dmg/no-sha256/pkg-demo payload 集合，本轮派生方式见 §12.2 |
| 判定 | P0 功能面（安装/查询/卸载/仓库/锁/错误路径/JSON）实测达标；残留 2 个实现问题（A44/A56 双前缀、A50 空配置不写索引）与 1 个需求漂移（A54），均不影响主链路可用性。 |

### 12.2 环境与方法

| 项 | 值 |
| --- | --- |
| 日期 | 2026-12-06（Asia/Shanghai） |
| 工作目录 | `/Users/cyu/Documents/deepseek-harness/develop/mup`（无 git 元数据，记录工作副本实测） |
| 系统 | macOS 26.7.3（25G342，x86_64） |
| Node | v24.22.3 |
| CLI 入口 | `node dist/index.js`（先执行 `npm run build`；`npm test` 的 pretest 也会重建） |
| 隔离 | 每条用例 `mktemp -d` 新建 `HOME`（含空 Applications）与 `MUP_ROOT`；不触碰真实 `~/.mup` |
| 回归脚本 | `/tmp/mup-qa-r2/run.sh` + `lib.sh` + `setup.sh` + `cases-a*.sh/cases-b.sh/cases-c.sh`（脚本在 /tmp，但所有 payload/证书/https 服务均来自仓库，见下） |
| 证据 | `/tmp/mup-qa-r2-out/log.txt`（逐命令 stdout/stderr/退出码）、`cases.txt`（86 行汇总）、`out.<CASE>.<N>`/`err.<CASE>.<N>` |
| 方法边界 | 本报告所有 PASS/FAIL 均来自上述真实执行；未用源码阅读替代执行结论。源码只在定位 finding 根因时引用（§12.6），且已注明文件行号。 |

fixture 来源与派生方式（如实记录，对应 F9 的残余部分）：

| 资产 | 来源 | 用途 |
| --- | --- | --- |
| `repo`（hello-zip、fixture-hello） | `tests/fixtures/repo` 原样 | A08–A10、A37–A39、A42、A50、A54–A56 等索引/查询/仓库用例 |
| `native-basic`（https-zip、http-zip、broken-schema、bad-sha256、unsafe-paths） | `tests/fixtures/native-basic` 原样 | A30、A30b、A32、A53、A57、B03、B04、B20、B22 |
| `native-broken` | `tests/fixtures/native-broken` 原样 | B01 |
| https 回环服务 + 自签证书 | `tests/harness/https-server.ts` + `tests/fixtures/https/{cert,key}.pem` 原样 | A32、A57、B22（`NODE_TLS_REJECT_UNAUTHORIZED=0`，仅测试进程内） |
| 可安装源 `installable`（hello-zip/hello-dmg/no-sha256/pkg-demo） | **派生**：payload 直接复制 `tests/fixtures/native-basic/HelloZip.zip` 与 `tests/fixtures/artifacts/hello-1.0.0.{zip,dmg}`，未新建任何二进制；仅 manifest/index.json 元数据在 /tmp 生成 | A11–A24、A27、A29、A31–A36、A40、A41、A46–A49、A52、A58、B05–B16、C01–C03 |
| `v2`（hello-zip 2.0.0）、`b16`（删 payload）、`missing`（缺 manifest） | 派生：复用同一 zip 副本 | B15、B16、B02 |

说明：仓库当前 fixture 只能覆盖「索引 + 校验 + https 下载」类用例，无法安装出 `HelloZip.app`（repo 源 URL 为 example.invalid）。为完成 86 条回归，安装类用例使用上述派生源；派生只涉及元数据，payload 全部来自仓库资产。这与 §7.3 要求仍有差距，记为 F9 残余（见 §12.7）。

### 12.3 构建与单测（Verify）

```
$ cd /Users/cyu/Documents/deepseek-harness/develop/mup && npm test
 Test Files  16 passed (16)
      Tests  133 passed (133)
   Duration  14.43s
exit=0
$ npm run build
exit=0
```

相对 t6：测试文件 15→16、用例 126→133（新增 tests/platform/https.test.ts 与 harness 相关用例）。

### 12.4 逐条用例结果（86/86 实际执行）

| 用例 | 场景 | 结果 | 备注 |
| --- | --- | --- | --- |
| A01 | version: identity lines | PASS |  |
| A02 | version must not create data dir | PASS |  |
| A03 | version --json | PASS |  |
| A04 | help lists P0 commands only | PASS |  |
| A05 | help install | PASS |  |
| A06 | -h | PASS |  |
| A07 | install -h | PASS |  |
| A08 | repo add + update index | PASS |  |
| A09 | idempotent update | PASS |  |
| A10 | update --json | PASS |  |
| A11 | install hello-zip | PASS |  |
| A12 | list installed | PASS |  |
| A13 | list empty | PASS |  |
| A14 | reinstall same version | PASS |  |
| A15 | install dmg | PASS | payload 取自 tests/fixtures/artifacts/hello-1.0.0.dmg（内含 Hello.app） |
| A16 | install no-sha256 warns | PASS | payload 取自 artifacts/hello-1.0.0.zip；stderr 两条 warning，无双前缀 |
| A17 | dry-run install after remove | PASS |  |
| A18 | show installed/indexed | PASS |  |
| A19 | show --json | PASS |  |
| A20 | search keyword | PASS |  |
| A21 | search all | PASS |  |
| A22 | remove | PASS |  |
| A23 | remove again | PASS |  |
| A24 | remove --dry-run | PASS |  |
| A25 | show empty env | PASS |  |
| A26 | search empty env | PASS |  |
| A27 | search --json single object | PASS |  |
| A28 | list --json empty | PASS |  |
| A29 | pkg format refused | PASS |  |
| A30 | http manifest indexed, install refused | PASS | repo add 后索引含 http-zip（3 indexed/2 skipped），install→7 |
| A30b | pre-seeded index still refuses http | PASS | 手工预置索引仍拒绝 |
| A31 | unknown package hint | PASS |  |
| A32 | SHA-256 mismatch | PASS |  |
| A33 | list status installed | PASS |  |
| A34 | list status missing | PASS |  |
| A35 | list orphaned | PASS |  |
| A36 | remove orphaned refused | PASS |  |
| A37 | update named repo | PASS |  |
| A38 | update unknown repo | PASS |  |
| A39 | show --repo | PASS |  |
| A40 | search no match | PASS |  |
| A41 | search --json | PASS |  |
| A42 | update without config | PASS |  |
| A43 | version -v | PASS |  |
| A44 | help bogus | **FAIL** | **FAIL**：`mup: mup: 未知命令` 双前缀 |
| A45 | list --upgradable P1 | PASS |  |
| A46 | no color | PASS |  |
| A47 | remove with stdin closed | PASS |  |
| A48 | show installed line | PASS |  |
| A49 | search vs list consistency | PASS |  |
| A50 | MUP_ROOT override | **FAIL** | **FAIL**：`update` 空配置未写 alt/index/index.json |
| A51 | global flag position | PASS |  |
| A52 | batch install | PASS |  |
| A53 | repo add writes config | PASS |  |
| A54 | repo list shows type | PASS | Type 列存在；lastSyncedAt=ok（t10 自动同步，与需求原文 never 不一致，见 F11） |
| A55 | repo remove | PASS |  |
| A56 | tap shorthand rejected | **FAIL** | **FAIL**：`mup: mup: tap shorthand` 双前缀 |
| A57 | https install + signature record | PASS |  |
| A58 | show signature P2 | PASS |  |
| B01 | broken source index | PASS |  |
| B02 | index references missing manifest | PASS |  |
| B03 | broken manifest skipped | PASS |  |
| B04 | unsafe uninstall paths skipped | PASS |  |
| B05 | unknown command | PASS |  |
| B06 | install missing arg | PASS |  |
| B07 | remove missing arg | PASS |  |
| B08 | show missing arg | PASS |  |
| B09 | corrupt installed.json | PASS |  |
| B10 | unmanaged target exists | PASS |  |
| B11 | unwritable Applications | PASS |  |
| B12 | record path escapes via .. | PASS |  |
| B13 | record path outside install.dir | PASS |  |
| B14 | running app refused | PASS |  |
| B15 | same id newer version installed | PASS |  |
| B16 | artifact missing | PASS |  |
| B17 | non-macOS platform | PASS |  |
| B18 | unwritable MUP_ROOT | PASS |  |
| B19 | repo add invalid source | PASS |  |
| B20 | duplicate repo add | PASS |  |
| B21 | repo remove unknown | PASS |  |
| B22 | https server down | PASS |  |
| C01 | concurrent install refused with E6 | PASS | 持锁时 E6，stderr 含 XN 原文 |
| C02 | lock-free command not blocked | PASS |  |
| C03 | stale lock after SIGKILL | PASS | kill -9 后陈旧锁被清理 |
| X01 | no arguments | PASS |  |
| X02 | unknown global flag | PASS |  |
### 12.5 关键复验证据（命令 + 输出摘要 + 退出码）

**A30 http manifest 入索引但 install 拒绝（原 FAIL → PASS）**

```
$ repo add fixture-local --path tests/fixtures/native-basic
  exit=0  Indexed 3 package(s) from this repository.   # 5 包中 broken-schema/unsafe-paths 被跳过
$ node -e 'JSON.parse(index/index.json).packages["http-zip"]'   # 断言：索引中存在 http-zip
$ install http-zip -y
  exit=7  error: refusing insecure http artifact for http-zip
```

**A30b 预置索引仍拒绝**：手工写入含 http-zip 的 `index/index.json` 后 `install http-zip -y` → exit=7，同上报文；未下载、未创建 App。

**A31 未找到包 hint（原 FAIL → PASS）**

```
$ install no-such-pkg -y
  exit=3  error: package "no-such-pkg" not found
          hint: run "mup search no-such-pkg" to find the package id
```

**A45 list --upgradable（原 FAIL → PASS）**

```
$ list --upgradable
  exit=2  mup: 未知选项 "--upgradable"（list --upgradable 属于 P1，P0 未实现）
          hint: run "mup list" for installed packages
```

**A54 repo list Type 列（原 FAIL → PASS，需求口径见 F11）**

```
$ repo add fixture-local --path tests/fixtures/native-basic
  exit=0  Added repository fixture-local (native, priority 100).
$ repo list
  exit=0  Name            Type    Priority  State  Last synced
          fixture-local   native  100       ok     2026-12-06T09:54:24.723Z
```

**B01 源全失败诊断且不写半成品（原 FAIL → PASS）**

```
$ update    # config 仅含 native-broken（index.json 非法 JSON）
  exit=1  error: repository "broken" failed: index.json is not valid JSON: ...
          mup: no usable repository
            reason: every native source failed ... none has a previous index ...
$ [ ! -f index/index.json ]   # 断言通过：未写半成品
```

**B17 非 macOS 平台门（原 FAIL → PASS）**

```
$ MUP_FORCE_PLATFORM=linux version
  exit=1  mup: macOS only
            reason: this build confirms it is running on darwin before touching the filesystem
```

**B18 MUP_ROOT 不可写（F8，原 FAIL → PASS）**

```
$ MUP_ROOT=/root/mup-qa-r2-13201 update
  exit=1  mup: filesystem error (ENOENT): /root/mup-qa-r2-13201/locks
            reason: mkdir ENOENT on /root/mup-qa-r2-13201/locks
            hint: check that $MUP_ROOT points at a writable directory and retry
# 断言：含路径、无 "    at "、无 "node:internal"
```

**A32 SHA-256 损坏**

```
$ install bad-sha256 -y     # native-basic，sha256 全 0
  exit=4  error: SHA-256 mismatch for bad-sha256
          stdout: 0 installed, 0 upgraded, 0 removed.
# 断言：$HOME/Applications 无 BadSha/HelloZip.app，installed.json 无记录
```

**A57 https 安装 + 签名记录**

```
$ install https-zip -y      # tests/harness/https-server.ts（:8443，自签证书）
  exit=0  Setting up https-zip (1.0.0)...
          1 installed, 0 upgraded, 0 removed.
          warning: https-zip is not signed or its signature is invalid; installed anyway (P0 records signatures without blocking, A10)
# 断言：installed.json 中 sha256 与 signature 字段均非空
```

**B22 https 服务关闭**

```
$ install https-zip -y      # harness 未启动
  exit=4  error: download failed for https-zip: fetch failed
          stdout: 0 installed, 0 upgraded, 0 removed.
```

**C01/C02/C03 锁**

```
# C01：hold-lock.mjs 持锁（FIFO 保持 stdin 打开）
$ install hello-zip -y
  exit=6  mup: another mup instance is running (pid 16783)
            reason: hold by "install" since 2026-12-06T09:54:50.967Z
            hint: wait for the other mup command to finish, then retry
# 释放后重试 exit=0，App 落盘

# C02：持锁时 version
  exit=0，耗时 179ms（< 1s 断言通过）

# C03：持锁进程 kill -9 后立即 install
  exit=0  Setting up hello-zip (1.0.0)...    # 陈旧锁自动清理；installed.json 可 JSON.parse
```

**A15/A16 dmg 与无 sha256（安装类）**

```
$ install hello-dmg -y    # payload = tests/fixtures/artifacts/hello-1.0.0.dmg
  exit=0  Setting up hello-dmg (1.0.0)... / 1 installed, 0 upgraded, 0 removed.
  # 断言：Hello.app 存在；hdiutil info 未残留挂载点
$ install no-sha256 -y    # payload = tests/fixtures/artifacts/hello-1.0.0.zip
  exit=0  warning: no-sha256 has no sha256; installed without verification
          warning: no-sha256 is not signed or its signature is invalid; ...
```

**B14 运行中拒绝卸载**

```
$ perl -e 'sleep 30' "$HOME/Applications/HelloZip.app/Contents/MacOS/Hello" &
$ remove hello-zip -y
  exit=1  error: ... is running ...      # App 保留
# 结束进程后 remove exit=0，App 删除
```

### 12.6 残留 findings

| ID | 严重度 | 问题 | 复现 | 期望 vs 实际 | 根因（定位用，未修改） |
| --- | --- | --- | --- | --- | --- |
| **F7r**（F7 残余） | low | 部分错误报文仍有 `mup: mup:` 双前缀 | `node dist/index.js help bogus`；`repo add x owner/repo`；`install --bogus`；`repo add n --path`（缺值） | 期望单前缀 `mup: ...`；实际 `mup: mup: ...`（exit=2 正确） | `src/cli/output.ts:45` 统一加 `mup: `，而 `src/cli/parser.ts:14`、`src/cli/commands/help.ts:57`、`src/cli/commands/repo.ts:53` 等 message 自身已带 `mup: `。t10 只清理了 warning 路径 |
| **F10** | medium | A50：`MUP_ROOT` 指向新目录、无仓库时 `update` 不生成 `index/index.json` | `export MUP_ROOT=$TB/alt; node dist/index.js update` → exit=0 `No repositories configured.`；`find $TB/alt` 仅 `locks/` | 需求 `docs/p0-requirements.md:922`：E0 且 C:`$TB/alt/index/index.json`；实际缺索引文件 | `src/cli/commands/update.ts:35-43` 空配置分支只 `ensureDir(locksDir)` 后 return，未写空索引。该项在 t6 记为 PASS，属 t10 改动后的行为变化，本轮判 FAIL |
| **F11** | low（需求漂移） | A54 需求原文要求 `lastSyncedAt=never`，但 t10 裁决 `repo add` 自动同步 | `repo add ...; repo list` → State=`ok`、Last synced 有值 | 需求 `docs/p0-requirements.md:926` 写 `never`；实际已同步。功能上更合理，但文档未同步 | 设计裁决未回写需求；建议 requirements-analyst 更新 A54 文本。本轮按 t10 口径判 PASS 并在此标注 |

已确认修复、无残留的 t6 findings：**F8**（B18 实测 E1 + 路径 + 无堆栈）；**F7 的 warning 部分**（A16/A57 等无双前缀）；**F9** 部分（harness 可跑、https/native-basic/native-broken 已交付；仍缺可安装 payload 集合，见 §12.7）。

### 12.7 覆盖偏差与口径说明（与 t6 的差异）

1. **A15/A16 期望值修正（非缺陷）**：t6 期望 `HelloDmg.app`/`NoSha.app`，但仓库 dmg 与 artifacts zip 内实际 bundle 均为 `Hello.app`（`CFBundleIdentifier=com.example.hello`）。本轮按真实 bundle 名断言，安装结果与记录正确。
2. **A54 口径**：按 t10 裁决（repo add 自动同步 + Type 列）断言 `native/ok/Type`，不再要求 `never`；需求漂移见 F11。
3. **F9 残余**：仓库 fixture 缺 `hello-zip/hello-dmg/no-sha256/pkg-demo` 的可安装 payload 与 `payloads/` 布局，安装类用例必须用 §12.2 的派生源。若要求「零派生」，需在 `tests/fixtures/` 增补这些 fixture（本轮任务禁止改源码/测试，故未做）。
4. **C01 持锁方式**：`tests/helper/hold-lock.mjs` 依赖 stdin 存活；后台进程 stdin 为 EOF 时会立即退出（退出即释放锁），本轮用 FIFO 保持 stdin 打开。这不是产品缺陷，但后续复用该 helper 需注意。
5. **B14 运行检测**：实现用 `pgrep -f <app>/Contents/MacOS/`（`src/platform/proc.ts:31-45`）；用 `bash -c 'sleep 30' <path>` 会被 bash exec 优化掉路径参数，导致检测不到。本轮改用 `perl -e 'sleep 30' <path>` 保留 argv 后 PASS。
6. **A50 附带实测**：`MUP_ROOT=$TB/alt` 时未创建 `$HOME/.mup`（隔离生效），仅缺空索引文件（F10）。

### 12.8 复现方式

```bash
cd /Users/cyu/Documents/deepseek-harness/develop/mup
npm test && npm run build          # Verify：exit 0（16 文件 133 项）
bash /tmp/mup-qa-r2/run.sh         # 86 条全量重跑；先跑 setup.sh 派生 fixture
grep '|FAIL|' /tmp/mup-qa-r2-out/cases.txt   # 本轮：A44、A50、A56
tail -2 /tmp/mup-qa-r2/console.txt           # TOTAL: PASS=83 FAIL=3
```

单点复现（不依赖 harness）：

```bash
node dist/index.js help bogus                       # F7r：mup: mup: 未知命令
node dist/index.js repo add x owner/repo            # F7r：mup: mup: tap shorthand
TB=$(mktemp -d); MUP_ROOT=$TB/alt node dist/index.js update   # F10：无 index/index.json
```

### 12.9 本章变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-06 | t12 回归：86 条全量重跑，83 PASS / 3 FAIL；6 个历史 FAIL 全部转 PASS；新增 F7r/F10/F11；F8 关闭；F9 标注残余 |
| 2026-12-06 | t13 修复 F7r/F10 并新增 2 项测试（135 项）：四条 F7r 复现命令双前缀=0；空 MUP_ROOT 下 update 生成 index/index.json；Captain 最终验收 install→list→show→remove 冒烟通过 |

