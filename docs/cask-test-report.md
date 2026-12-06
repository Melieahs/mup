# Cask 转换与官方源端到端测试报告（t20）

> 独立验收对象：t16（mup-cask-convert）、t17（客户端 HTTPS 源同步）、t18（build-source + GitHub Actions）。
> 本报告所有 PASS/FAIL 均来自 2026-12-06 在本机实际执行的命令；仅 §9 列出无法实测、只能理论判断的项。
> 测试期间不修改任何源码或测试代码，只新增本报告。

## 1. 结论摘要

| 组 | 范围 | 判定 | 说明 |
| --- | --- | --- | --- |
| A | 离线转换（8 个 fixture + 5 个真实抓取 cask） | **PASS** | 5 个真实 cask 转换 5/5 ok；关键字段（version/url/sha256/bundleName/uninstall/strategy）与上游一致；生成 manifest 全部通过 `checkManifest`；vlc 的 tahoe 变体正确选中 intel64 包；vscode 需 `--format-hints`（符合规格 §4.7） |
| B | 官方源 file:// 与 https | **PASS** | build-source 生成 5 包源；file:// 与 https 均完成 repo add → update → search → show；幂等重建 wrote=nothing-new |
| C | 真实安装 ghostty | **PASS（链路）/ FAIL（安装位置）** | 34 MB dmg 下载 + 安装 20.1s，SHA/签名/版本证据完整，install→list→show→remove 全链路走通；但安装路径错位为 `$HOME/Applications/~/Applications/Ghostty.app`，见 F1（high） |
| D | 失败场景 | **PASS** | http 源拒绝=E7；坏 manifest 跳过且其余包可用；同步网络失败保留源副本（hash/mtime 不变）；部分失败=E10；单包 SHA 不匹配=E4 |
| E | CI 静态检查 | **PASS** | YAML 可被 Psych 解析；cron/`workflow_dispatch`/`permissions: contents: write`/commit+push 步骤齐全 |

**总体结论：功能链路可用，但 t16 的 `install.target` 输出与客户端 install/show 契约不一致，导致所有 cask 源安装的 .app 落到 `$HOME/Applications/~/Applications/` 下（F1，high）。在修复 F1 之前，本链路不能视为全绿。**

**v1.1 更新（2026-12-07）：F1 与 F2 已修复，独立回归通过（见 §12）。** 本报告 §3–§7 保留 v1.0（修复前）的实测记录作为历史证据，§12 给出修复后的复跑命令与结果；F1/F2 的关闭状态以 §12 为准。

### Findings 一览

| ID | 严重度 | 摘要 | 归属 |
| --- | --- | --- | --- |
| F1 | **high** | converter 生成 `install.target = ~/Applications/<X>.app`，客户端 install/show 把它当相对名拼接，安装路径错位（**v1.1 已修复，见 §12**） | t16 规格 §4.2 与 t5 install.ts/show.ts 的契约冲突 |
| F2 | medium | 同一根因下 remove 只删 .app，留下 `$HOME/Applications/~/Applications` 空目录（**v1.1 已修复，见 §12**） | F1 的副产物 |
| F3 | low | `mup-cask-convert --check` 仍强制要求 `--output`，与「只校验不写文件」的语义不符 | t16 CLI 可用性 |
| F4 | low | 同步网络失败时全局 `index/index.json` 被重写（generatedAt 变化），源级副本保留 | t17 观察项 |

## 2. 环境与方法

| 项 | 值 |
| --- | --- |
| 日期 | 2026-12-06（Asia/Shanghai） |
| 工作目录 | `/Users/cyu/Documents/deepseek-harness/develop/mup` |
| 机器 | MacBookPro16,1（Intel x86_64），macOS 26.7.3（25G342） |
| Node | v24.22.3；npm 自带 vitest |
| 被测入口 | `node dist/index.js`（先 `npm run build`）、`node bin/mup-cask-convert.mjs`、`node scripts/build-source.mjs` |
| 隔离 | 每组用例独立 `HOME=/tmp/t20/hN` + `MUP_ROOT=/tmp/t20/rootN`，不触碰真实 `~/.mup` 与 `~/Applications` |
| 网络 | formulae.brew.sh（抓 cask JSON）、release.files.ghostty.org（34 MB dmg）均可直连；下载耗时见 §5 |
| 测试资产 | 仓库 `tests/fixtures/casks` 8 个样本；真实抓取 5 个 cask（firefox/vlc/ghostty/visual-studio-code/iterm2，2026-12-06 抓取）；仓库 `tests/fixtures/https` 自签证书用于本地 TLS 源 |
| 临时目录 | `/tmp/t20/`（A-fixtures、A-live、source、partial、https-serve.mjs 等），均为测试产物，不进入仓库 |

方法边界：每个命令都记录真实 exit code 与关键 stdout/stderr；报告中的「期望」来自 docs/cask-conversion.md、docs/p0-requirements.md、docs/official-source.md 的明文条款，不是从源码推测。源码只用于定位 finding 根因，且在引用处标注文件:行号。

### 2.1 构建与全量测试基线

```
$ cd mup && npm test
 Test Files  19 passed (19)
      Tests  180 passed (180)
   Duration  17.81s
exit=0
$ npm run build
> tsc -p tsconfig.json && node scripts/make-cli-shim.mjs
exit=0
```

该基线覆盖 core / cli / platform / repo / converter / scripts 单测；本报告的 A–E 是在此之上独立执行的端到端与真实安装验证，不以单测结果替代 E2E 结论。

## 3. A — 离线转换

### A1. fixture 8 个样本

```
$ node bin/mup-cask-convert.mjs --input tests/fixtures/casks --output /tmp/t20/A-fixtures --index --report /tmp/t20/A-fixtures/report.json --now 2026-12-06T00:00:00Z
Converted 8 cask(s): 6 ok, 1 skipped, 1 failed.
exit=0
```

report 摘要：

| token | 状态 | version | format | variant | 备注 |
| --- | --- | --- | --- | --- | --- |
| 1password | ok | 8.12.48 | zip | tahoe | x86_64 变体；uninstall:launchctl 记 unsupported |
| firefox | ok | 161.0.1 | dmg | base | command_wrapper/manpage/language/zap unsafe 记 unsupported |
| ghostty | ok | 1.4.0 | dmg | base | 4 个 shell 补全/manpage 记 unsupported |
| google-chrome | ok | 158.0.8127.108 | dmg | base | notes=「未校验（上游 no_check）」 |
| installer-pkg-sample | **skipped** | — | — | base | reason=no-app-artifact（pkg-only 包不进源，符合规格 §4.3） |
| iterm2 | ok | 3.7.9 | zip | base | — |
| visual-studio-code | **failed** | — | — | tahoe | unknown-format：URL 无后缀，规格 §4.7 要求 `--format-hints`（预期行为） |
| vlc | ok | 3.0.24 | dmg | tahoe | command_wrapper 记 unsupported |

结论：6 ok / 1 skipped（pkg-only）/ 1 failed（缺 format hints）与规格 §4.3、§4.7 一致，**PASS**。

### A2. 真实抓取的 5 个 cask

抓取（真实网络）：

```
$ curl -sS -m 40 -o /tmp/t20/live-casks/<token>.json https://formulae.brew.sh/api/cask/<token>.json
firefox 200 27573B; vlc 200 3550B; ghostty 200 2816B; visual-studio-code 200 4256B; iterm2 200 2680B
```

无 hints 时：

```
$ node bin/mup-cask-convert.mjs --input /tmp/t20/live-casks --output /tmp/t20/A-live --index --now 2026-12-06T00:00:00Z
Converted 5 cask(s): 4 ok, 0 skipped, 1 failed.
exit=0
   failed: visual-studio-code (unknown-format: cannot infer download container from url (add --format-hints))
```

加 hints（把 tahoe 变体 URL 映射为 zip）后：

```
$ cat /tmp/t20/hints.json
{"https://update.code.visualstudio.com/1.149.0/darwin/stable":"zip"}
$ node bin/mup-cask-convert.mjs --input /tmp/t20/live-casks --output /tmp/t20/A-live --index \
    --format-hints /tmp/t20/hints.json --report /tmp/t20/A-live/report.json --now 2026-12-06T00:00:00Z
Converted 5 cask(s): 5 ok, 0 skipped, 0 failed.
exit=0
```

注意：第一次尝试把 hints 键写成顶层 `url`（darwin-arm64）无效，因为变体选择后实际使用的是 tahoe 变体 URL（darwin/stable）。这是测试构造问题，不是产品缺陷；vscode 的 tahoe 变体覆盖了 url/sha，转换器按变体取值，**行为正确**（见 A3 的 sha 对比）。

### A3. manifest 关键字段核对（cask → manifest）

| 包 | cask 选中值 | manifest | 结论 |
| --- | --- | --- | --- |
| firefox | 161.0.1 / dmg / sha ca0d765e… / Firefox.app / quit org.mozilla.firefox | version/url/sha256/bundleName 一致；bundleIds=[org.mozilla.firefox]；update.strategy=self | PASS |
| ghostty | 1.4.0 / dmg / sha 3a02075d… / Ghostty.app | version/url/sha/bundleName 一致；strategy=self；os.min=13 | PASS |
| iterm2 | 3.7.9 / zip / sha beb96a10… / iTerm.app | version/url/sha/bundleName 一致；strategy=self；os.min=13 | PASS |
| vlc | tahoe 变体：intel64.dmg / sha 1ef6c903… / VLC.app | version/url/sha/bundleName 一致；arch=[x86_64]；strategy=self；顶层 cask URL 为 arm64，转换器正确选中 tahoe intel64 变体 | PASS |
| visual-studio-code | tahoe 变体：darwin/stable（无后缀）/ sha fd8ec2f1… / Visual Studio Code.app | format=zip（由 hints）；sha=fd8ec2f1…（**不是**顶层 arm64 的 5e93e551…）；arch=[x86_64]；strategy=self；binary artifact 记 unsupported | PASS |

补充 fixture 包的核对：1password 选中 x86_64 zip、bundleName=1Password.app、bundleIds=[com.1password.1password]；google-chrome 无 sha（no_check），notes 明示「未校验」；installer-pkg-sample 不产出（pkg-only）。

### A4. 转换后自校验与 --check

```
$ node -e '…core.checkManifest over /tmp/t20/source/manifests…'
firefox.json OK / ghostty.json OK / iterm2.json OK / visual-studio-code.json OK / vlc.json OK
bad=0
$ node bin/mup-cask-convert.mjs --input /tmp/t20/live-casks --check --output /tmp/t20/A-check \
    --format-hints /tmp/t20/hints.json --now 2026-12-06T00:00:00Z
Converted 5 cask(s): 5 ok, 0 skipped, 0 failed.
Check passed; no files were written.
exit=0
$ ls /tmp/t20/A-check
No such file or directory
```

生成 manifest 100% 通过 V1–V12 规则校验，`--check` 零写入，**PASS**。观察：`--check` 不接受缺省 `--output`（见 F3）。


## 4. B — 官方源构建与两种源协议

### B1. build-source 离线生成

```
$ node scripts/build-source.mjs --input /tmp/t20/live-casks --output /tmp/t20/source \
    --arch x86_64 --macos 26 --format-hints /tmp/t20/hints.json --now 2026-12-06T00:00:00Z
build-source: total=5 ok=5 skipped=0 failed=0 unsupported=12 pruned=0 probes=0 wrote=true output=/tmp/t20/source fetchedAt=2026-12-06T00:00:00.000Z
exit=0
```

产物：`index.json`、`manifests/{firefox,ghostty,iterm2,visual-studio-code,vlc}.json`、`upstream.json`、`conversion-report.json`。index 条目含扩展字段 `download.format`（如 firefox: {"format":"dmg"}）与 `manifest` 相对路径；`upstream.json` 记录 `fetchedAt/source/converterVersion=1.0.0/converterProtocol=2/arch=x86_64/macos=26/counts/unsupportedByFeature`。

幂等重建（同一输入、同一 `--now`）：

```
$ node scripts/build-source.mjs --input /tmp/t20/live-casks --output /tmp/t20/source … --now 2026-12-06T00:00:00Z
build-source: total=5 ok=5 … wrote=nothing-new output=/tmp/t20/source fetchedAt=2026-12-06T00:00:00.000Z
exit=0
```

**PASS**：结构完整、确定性时间戳、幂等零写。

### B2. file:// 源全链路

环境：`HOME=/tmp/t20/h1 MUP_ROOT=/tmp/t20/root1`。

```
$ node dist/index.js repo add file:///tmp/t20/source --name live-file
Added repository live-file (native, priority 100).
exit=0
  stderr: Indexed 5 package(s) from this repository. Run "mup update" to refresh.

$ node dist/index.js update
Hit:1 live-file file:///tmp/t20/source (native)
Reading package lists... Done
5 packages indexed from 1 repository(s) (0 skipped).
exit=0

$ node dist/index.js search ghostty
ghostty - Ghostty (1.4.0)
exit=0

$ node dist/index.js show ghostty
Package: ghostty
Version: 1.4.0
Source: live-file
Install: /tmp/t20/h1/Applications/~/Applications/Ghostty.app   <-- 见 F1
Artifact: dmg https://release.files.ghostty.org/1.4.0/Ghostty.dmg
SHA256: 3a02075dbd24318d778426af41dee5507d53ecc4578ede96912ec9ce6d18d3e8
Update: self
Signature: not checked (P2)
Installed: not installed
exit=0

$ node dist/index.js list
No packages installed.
exit=0
```

### B3. https 源全链路（本地 TLS）

用仓库证书 `tests/fixtures/https/{cert,key}.pem` 起本地 https 服务（`/tmp/t20/https-serve.mjs`，端口 9443，root=/tmp/t20/source），客户端以 `NODE_TLS_REJECT_UNAUTHORIZED=0` 接受自签证书（仅测试环境；生产源为公共 CA）。

```
$ node /tmp/t20/https-serve.mjs /tmp/t20/source 9443   # 后台
listening https://127.0.0.1:9443 root=/tmp/t20/source
$ curl -sk -o /dev/null -w '%{http_code} %{size_download}' https://127.0.0.1:9443/index.json
200 1079

$ export HOME=/tmp/t20/h2 MUP_ROOT=/tmp/t20/root2 NODE_TLS_REJECT_UNAUTHORIZED=0
$ node dist/index.js repo add https://127.0.0.1:9443 --name live-https
Added repository live-https (native, priority 100).
exit=0
$ node dist/index.js update
Hit:1 live-https https://127.0.0.1:9443 (native)
Reading package lists... Done
5 packages indexed from 1 repository(s) (0 skipped).
exit=0
$ node dist/index.js search ghostty
ghostty - Ghostty (1.4.0)
exit=0
$ node dist/index.js show vlc
Package: vlc / Version: 3.0.24 / Install: /tmp/t20/h2/Applications/~/Applications/VLC.app (见 F1)
SHA256: 1ef6c903e2dc026d4e58ddf7b2a9ed0eb6f8caf80a9a9f46f96490340b962707
Signature: not checked (P2) / Installed: not installed
exit=0
$ node dist/index.js repo list
Name                Type      Priority  State     Last synced
live-https          https     100       ok        2026-12-06T16:03:57.294Z
exit=0
```

**B 组结论：PASS**。file:// 与 https 均能 add→update→search→show，index 合并 5 包、repo list 类型列正确；唯一异常是 show 的 Install 行路径错位（F1）。

## 5. C — 真实安装 ghostty（x86_64）

### C1. 下载与安装

源：B1 生成的官方源（file://，h1/root1）。上游 URL：`https://release.files.ghostty.org/1.4.0/Ghostty.dmg`。

```
$ curl -sSIL https://release.files.ghostty.org/1.4.0/Ghostty.dmg
HTTP/2 200
content-length: 34084491

$ time node dist/index.js install ghostty -y
Setting up ghostty (1.4.0)...
1 installed, 0 upgraded, 0 removed.
exit=0
real 0m20.105s   user 0m1.225s   sys 0m2.316s
```

网络与耗时：下载 34,084,491 字节 ≈ 1.7 MB/s，总耗时 20.1 s（含 dmg attach、ditto 拷贝、detach）。

### C2. SHA-256 / 签名 / 版本证据

```
$ node -e '…installed.json…'
{
 "version": "1.4.0",
 "source": "live-file",
 "installedAt": "2026-12-06T16:03:03.534Z",
 "path": "/tmp/t20/h1/Applications/~/Applications/Ghostty.app",
 "installDir": "/tmp/t20/h1/Applications",
 "bundleId": "com.mitchellh.ghostty",
 "sha256": "3a02075dbd24318d778426af41dee5507d53ecc4578ede96912ec9ce6d18d3e8",
 "artifactIndex": 0,
 "signature": { "codesign": "pass", "spctl": "pass", "teamId": "24VZTF6M5V",
                "checkedAt": "2026-12-06T16:03:01.388Z" }
}
$ node dist/index.js show ghostty
Signature: codesign=pass spctl=pass team=24VZTF6M5V (not enforced; P2)
Installed: 1.4.0 at /tmp/t20/h1/Applications/~/Applications/Ghostty.app
exit=0
$ hdiutil info | grep -i ghostty
none
```

- **SHA-256**：installed.json 记录 3a02…d3e8 与源 index/manifest 声明完全一致；install 成功本身也证明 SHA 校验通过（不匹配会 E4，见 D5）。
- **签名**：codesign=pass、spctl=pass、teamId=24VZTF6M5V，记录为信息性、未阻断（符合 A10/P2 决策）。
- **版本**：1.4.0，bundleId com.mitchellh.ghostty；dmg 挂载点已 detach（无残留）。

### C3. 实际安装路径（FAIL，F1）

```
$ find /tmp/t20/h1 -maxdepth 6 -name '*.app'
/tmp/t20/h1/Applications/~/Applications/Ghostty.app

$ node dist/index.js install ghostty -y --dry-run
Would install ghostty (1.4.0) to /tmp/t20/h1/Applications/~/Applications/Ghostty.app
Dry run: nothing was changed.
exit=0
$ node dist/index.js install ghostty -y --dry-run --json
{"ok":true,"command":"install","data":{"plan":[{"id":"ghostty","version":"1.4.0",
 "targetPath":"/tmp/t20/h1/Applications/~/Applications/Ghostty.app"}]}}
exit=0
```

期望（docs/cask-conversion.md §4.2 规则 4：install.target=~/Applications/<bundleName> 的语义是最终路径；docs/p0-requirements.md §5「install.dir + (install.target 或 bundleName)」以及 install.ts/show.ts 的注释都把它当**相对 install.dir 的 bundle 名**）：`/tmp/t20/h1/Applications/Ghostty.app`。
实际：多出一层字面 `~` 目录（`Applications/~/Applications/`）。dry-run 与实际安装一致地错位。

### C4. list / show

```
$ node dist/index.js list
Package                 Version       Status     Source
ghostty                 1.4.0         installed  live-file
exit=0
```

list 正确；show 的 Install/Installed 行携带错位路径（同一 F1）。

### C5. remove 与清理

```
$ node dist/index.js remove ghostty -y
Removing ghostty (1.4.0)...
1 removed, 0 upgraded, 0 installed.
exit=0
$ node dist/index.js list
No packages installed.
exit=0
$ cat /tmp/t20/root1/state/installed.json
{ "schemaVersion": 1, "packages": {} }
$ find /tmp/t20/h1 -maxdepth 6 -name '*.app'
(空)
$ ls -la /tmp/t20/h1/Applications
drwxr-xr-x@ 3 cyu wheel 96 Dec 7 00:03 .
drwxr-xr-x@ 3 cyu wheel 96 Dec 7 00:02 ..
drwxr-xr-x@ 3 cyu wheel 96 Dec 7 00:03 ~        <-- 空目录残留（F2）
```

remove 正确删除 .app 与记录、退出 0；但留下 `Applications/~/Applications` 空目录（F2）。

**C 组结论：链路 PASS（install→list→show→remove 全走通，SHA/签名/版本证据完整），安装位置 FAIL（F1 high）。**

## 6. D — 失败场景

### D1. http 源拒绝（E7）

```
$ node dist/index.js repo add http://127.0.0.1:9443 --name bad-http
exit=7
  stderr: mup: insecure repository URL rejected (http); use https
          reason: P0 only fetches native sources over https
          hint: ask the source maintainer for an https URL, or use a local directory or file:// URL
```

**PASS**：退出码 7 = UNSUPPORTED，且给出原因与替代方案。

### D2. manifest 校验失败跳过（坏包不入索引，其余可用）

构造 `/tmp/t20/source-bad`（复制 B1 源，index 增加 `badman`，manifest 缺 `bundleName`）：

```
$ node dist/index.js repo add file:///tmp/t20/source-bad --name bad-src
Added repository bad-src (native, priority 100).
exit=0
$ node dist/index.js update
Hit:1 bad-src file:///tmp/t20/source-bad (native)
Reading package lists... Done
5 packages indexed from 1 repository(s) (1 skipped).
exit=10
  stderr: invalid manifest badman: V2 $.artifacts[0]: must have required property "bundleName"
$ node dist/index.js search ghostty
ghostty - Ghostty (1.4.0)
exit=0
$ node dist/index.js search badman
No packages found matching "badman".
exit=0
$ node -e 'Object.keys(global index.packages)'
[ 'firefox', 'ghostty', 'iterm2', 'visual-studio-code', 'vlc' ]
```

**PASS**：坏包被隔离并给出规则级错误（V2），其余 5 包正常入索引；部分失败退出 10。

### D3. 同步网络失败保留旧副本

```
$ f=/tmp/t20/root2/repos/live-https/index.json
$ shasum -a 256 $f; stat -f %m $f
83b1649ac1c6fb92858d6dc887af9cbf0d49828edf0521d9abb7004d6608d73a  mtime=1796573037
$ kill <https server>
$ node dist/index.js update
Hit:1 live-https https://127.0.0.1:9443 (native)
5 packages indexed from 1 repository(s) (0 skipped).
exit=10
  stderr: error: repository "live-https" failed: failed to fetch https://127.0.0.1:9443/index.json: fetch failed
          warning: kept the last synced index of "live-https" (5 package(s))
$ shasum -a 256 $f; stat -f %m $f
83b1649a…  mtime=1796573037          <-- 源级副本 hash/mtime 完全不变
$ cat root2/repos/live-https/repo.json
{ "state": "error", "lastSyncedAt": "2026-12-06T16:03:57.294Z",
  "error": "failed to fetch https://127.0.0.1:9443/index.json: fetch failed", "etag": ""1079-1079"" }
$ node -e 'Object.keys(root2/index/index.json packages)'
firefox,ghostty,iterm2,visual-studio-code,vlc（5 包仍在；generatedAt 被重写为 16:05:17.953Z，见 F4）
```

**PASS（有条件）**：源副本保留、repo 状态置 error、退出 10；全局 index 以旧内容重建但 generatedAt 更新（F4，low）。

### D4. 部分失败退出码 10（install 多包）

构造 `/tmp/t20/partial`：`hello`（sha 正确）与 `badsha`（sha 全 0，bundleName=BadSha.app）共用仓库内 `tests/fixtures/artifacts/hello-1.0.0.zip`（复制到源内 payloads/，满足 V6）。

```
$ node dist/index.js install hello badsha -y
Setting up hello (1.0.0)...
1 installed, 0 upgraded, 0 removed.
exit=10
  stderr: warning: hello is not signed or its signature is invalid; installed anyway (P0 records signatures without blocking, A10)
          error: SHA-256 mismatch for badsha
$ node dist/index.js list
hello  1.0.0  installed  partial
$ find /tmp/t20/h5 -name '*.app'
/tmp/t20/h5/Applications/Hello.app
```

**PASS**：成功包照常安装，失败包报 SHA-256 mismatch，整体退出 10（部分失败），未回滚成功包。

### D5. 单包 SHA 不匹配（E4）

```
$ node dist/index.js install badsha -y
0 installed, 0 upgraded, 0 removed.
exit=4
  stderr: error: SHA-256 mismatch for badsha
```

**PASS**：退出码 4 = VERIFY。

### D 组结论：**PASS**（4 类失败场景 + 单包校验失败均有实测退出码与输出）

## 7. E — CI 静态检查

```
$ ruby -ryaml -e 'y=YAML.load_file(".github/workflows/sync-casks.yml"); …'
parsed_keys=["name", true, "permissions", "jobs"]      # Psych 把 YAML 1.1 的 on: 解析为 true
schedule=[{"cron"=>"30 3 * * *"}]
cron_ok=true
dispatch=true
perm_ok=true
steps=["Checkout mup-packages","Clone mup toolchain","Set up Node 20","Build mup toolchain",
       "Generate official source","Commit and push changed source files only","Write step summary"]
runs_on="ubuntu-latest"
exit=0
```

结构断言（grep 实测）：

| 检查项 | 位置 | 结果 |
| --- | --- | --- |
| `on.schedule.cron = '30 3 * * *'` | sync-casks.yml:10-13 | PASS |
| `workflow_dispatch` | :14 | PASS |
| `permissions: contents: write` | :16-17 | PASS |
| `node scripts/build-source.mjs --casks …` | :44 | PASS |
| `CHANGED=$(git status --porcelain source)` + 空变更 exit 0 | :48-51 | PASS |
| `git add source / git commit -F / git push` | :66-68 | PASS |
| bot 身份 mup-sync-bot | :64-65 | PASS |
| YAML 可解析 | Psych | PASS |

**E 组结论：PASS**。风险（未实测）：`git clone https://github.com/Melieahs/mup` 要求该仓库公开可克隆；`npm ci` 依赖 lock 文件；全量 `--casks` 抓取 1 万+ 包在 120 min 超时内能否完成未经实测；Actions 运行日志与 commit 行为无法本地验证。


## 8. Findings

### F1（high）converter 的 install.target 与客户端 install/show 契约不一致，安装路径错位

**状态：已修复（v1.1，2026-12-07）。** 修复与回归证据见 §12；下述 v1.0 复现记录保留作为历史。

**现象**：从 cask 转换出的 manifest（`install.target = "~/Applications/<X>.app"`）安装后，.app 落在 `$HOME/Applications/~/Applications/<X>.app`，多出一层字面 `~` 目录。dry-run、install、show 三处输出一致地错位。

**复现步骤**（隔离环境）：

```
cd /Users/cyu/Documents/deepseek-harness/develop/mup
export HOME=/tmp/t20/h1 MUP_ROOT=/tmp/t20/root1
node dist/index.js repo add file:///tmp/t20/source --name live-file
node dist/index.js update
node dist/index.js install ghostty -y --dry-run
# 实际: Would install ghostty (1.4.0) to /tmp/t20/h1/Applications/~/Applications/Ghostty.app
node dist/index.js install ghostty -y
find /tmp/t20/h1 -name '*.app'
# 实际: /tmp/t20/h1/Applications/~/Applications/Ghostty.app
node dist/index.js show ghostty | grep Install
# 实际: Install: /tmp/t20/h1/Applications/~/Applications/Ghostty.app
```

**期望**：`/tmp/t20/h1/Applications/Ghostty.app`（docs/p0-requirements.md §5「install.dir + (install.target 或 bundleName)」；src/cli/commands/install.ts:158 注释「install.target is a bundle name relative to install.dir」；src/cli/commands/show.ts:70-71 同样假设）。
**实际**：`$HOME/Applications/~/Applications/Ghostty.app`。

**根因**：src/converter/map.ts 按 docs/cask-conversion.md §4.2 规则 4 生成 `install.target = ~/Applications/<bundleName>`（示例见该文档 :454），而客户端 install.ts:158-171 / show.ts:87-101 把 target 当作**相对 install.dir 的 bundle 名**用 `path.join(dir, target)` 拼接；''~'' 被当作普通目录名，manifest 校验 V1–V12 也不拦（target 含 `~` 不触发 `..` 检查）。两份规格（cask-conversion §4.2 与 p0-requirements §5 / install.ts）对同一字段语义不一致。

**影响**：所有由 mup-cask-convert / 官方源产出的 manifest 都会装到错位路径；remove 只删 .app，留下 `Applications/~/Applications` 空目录（F2）；与用户可见的「安装到 ~/Applications」预期不符。

**建议（需 architect/requirements 裁决，QA 不自行修复）**：
1. 优先改 converter：`install.target = <bundleName>`（@"Ghostty.app"），与 install.ts/show.ts 及 schema「最终名称/路径」描述一致；同时更新 docs/cask-conversion.md §4.2 规则 4 与 :454 示例、以及 A 组字段断言。
2. 或改客户端：展开 target 的 `~` 前缀，校验解析后路径等于 install.dir/<basename> 且位于 $HOME 下（兼容两种写法）。
3. 修复后回归：C3 的路径断言 + F2 的残留断言 + A3 的 target 字段断言。

### F2（medium）remove 后残留 `$HOME/Applications/~/Applications` 空目录

**状态：已修复（v1.1，2026-12-07）。** F1 修复后该残留自然消失，remove 回归见 §12。

**复现**：接着 F1 的环境执行 `node dist/index.js remove ghostty -y`（exit 0，"1 removed"），随后 `ls -la /tmp/t20/h1/Applications` 仍见 `~` 目录（内含空的 `Applications`）。
**期望**：remove 后安装目录恢复干净（至少不留下由 mup 创建的 `~` 层级；是否删除空 install.dir 由需求决定）。
**实际**：`Applications/~/Applications` 空目录残留。与 F1 同根因；F1 修复后自然消失。

### F3（low）`mup-cask-convert --check` 仍强制要求 `--output`

**复现**：

```
$ node bin/mup-cask-convert.mjs --input /tmp/t20/live-casks --check --format-hints /tmp/t20/hints.json
mup-cask-convert: --output is required
exit=1
```

**期望**：`--check` 只校验不写文件（帮助文案 "validate and report only; write no files"），不应要求输出目录；或帮助中明确「--check 仍需 --output 仅用于定位报告」。
**实际**：缺 `--output` 时 exit 1，用户需传一个不会使用的目录（如 `/tmp/t20/A-check`，事后该目录不存在）。低严重度，属 CLI 可用性。

### F4（low）同步网络失败时全局 index 被重写（generatedAt 变化）

**复现**：D3 场景（https 源同步成功后停服务再 update）：源级 `repos/live-https/index.json` 的 SHA-256 与 mtime 完全不变（保留正确），但全局 `index/index.json` 的 hash 变化、`generatedAt` 被刷新（内容仍是同样 5 包）。
**期望**：源同步失败时全局 index 最好保持原样（或至少不因失败路径产生无意义的 generatedAt 变更）。
**实际**：全局 index 重写，generatedAt 更新。低严重度；不影响可用包集合。
**证据**：D3 中 before/after 全局 index hash（d656… → 3818…）与重跑后的源级 hash（83b1649a… 不变）。

## 9. 未实测项与理论判断（与实测严格区分）

| 项 | 状态 | 说明 |
| --- | --- | --- |
| GitHub Actions 真实运行（schedule/commit/push） | **未实测** | 需要把 mup 推送到公开仓库并部署 mup-packages；本报告只做 YAML 解析与结构断言 |
| 公共 CA 的 https 官方源 | **未实测** | 用自签证书 + `NODE_TLS_REJECT_UNAUTHORIZED=0` 验证协议链路；生产证书校验路径未跑 |
| arm64 目标转换/安装 | **未实测** | 本机 x86_64；arm64 仅由单测覆盖（t16/t18） |
| pkg 安装 | 不适用 | P0 不支持；pkg-only cask 在转换阶段 skipped（A1 已验证） |
| 多 app / 语言变体 / 1password 真实安装 | **未实测** | 只验证转换输出字段，未下载安装 |
| no_check 包（chrome）安装 | **未实测** | manifest 无 sha、notes 标注；安装会跳过校验，未实测 |
| 签名失败是否阻断 | 未实测 | 设计为仅记录（A10）；ghostty 签名通过，未构造失败样本 |
| CI 全量 --casks 抓取耗时 / 120 min 超时 | **理论判断** | 静态检查 workflow；耗时依赖 Actions 网络，未运行 |
| 官方源发布后的客户端 repo add（GitHub 原始 URL） | **未实测** | 源尚未发布；本地 file:// 与 https 回环已覆盖协议 |
| workflow 里 `git clone Melieahs/mup` 的可克隆性 | **理论判断** | 依赖仓库公开状态，未实际 clone |

## 10. 结论与建议

1. **A/B/D/E 通过**：转换字段与上游一致、官方源可构建且幂等、两种源协议全部走通、4 类失败场景退出码符合预期、CI 文件结构正确。
2. **C 主链路通过，但存在 F1（high）**：ghostty 真实安装 20.1 s、SHA/签名/版本证据完整、remove 清理记录与 .app；安装位置错位到 `~/Applications/~/Applications`，属 converter 与客户端契约冲突，不是偶发。
3. **发布建议**：F1 修复前不要把官方源视为可发布——任何 cask 包都会装到错误路径。修复 F1（并顺带消除 F2）后再回归本报告 C3/A3；F3/F4 可随后处理。
4. 测试方法限制：自签 TLS 关闭证书校验、隔离 HOME/MUP_ROOT、依赖公网下载（34 MB）；这些在报告中均有标注，不改变 A–E 结论。

## 11. 复现命令汇总（关键路径）

```
# 构建（前置）
cd /Users/cyu/Documents/deepseek-harness/develop/mup && npm run build        # exit 0

# A 离线转换（fixture / 真实 cask）
node bin/mup-cask-convert.mjs --input tests/fixtures/casks --output /tmp/t20/A-fixtures --index \
  --report /tmp/t20/A-fixtures/report.json --now 2026-12-06T00:00:00Z               # exit 0, 6 ok/1 skipped/1 failed
node bin/mup-cask-convert.mjs --input /tmp/t20/live-casks --output /tmp/t20/A-live --index \
  --format-hints /tmp/t20/hints.json --report /tmp/t20/A-live/report.json \
  --now 2026-12-06T00:00:00Z                                                       # exit 0, 5 ok
node bin/mup-cask-convert.mjs --input /tmp/t20/live-casks --check --output /tmp/t20/A-check \
  --format-hints /tmp/t20/hints.json                                               # exit 0, 零写入

# B 官方源
node scripts/build-source.mjs --input /tmp/t20/live-casks --output /tmp/t20/source \
  --arch x86_64 --macos 26 --format-hints /tmp/t20/hints.json --now 2026-12-06T00:00:00Z   # exit 0, wrote=true
# 重跑同一命令 → wrote=nothing-new, exit 0
node /tmp/t20/https-serve.mjs /tmp/t20/source 9443 &                               # 本地 TLS 源

export HOME=/tmp/t20/h2 MUP_ROOT=/tmp/t20/root2
node dist/index.js repo add https://127.0.0.1:9443 --name live-https              # exit 0
node dist/index.js update                                                        # exit 0
node dist/index.js search ghostty                                                # exit 0
node dist/index.js show vlc                                                      # exit 0（Install 行见 F1）

# C 真实安装
export HOME=/tmp/t20/h1 MUP_ROOT=/tmp/t20/root1
node dist/index.js repo add file:///tmp/t20/source --name live-file               # exit 0
node dist/index.js update                                                        # exit 0
node dist/index.js install ghostty -y                                           # exit 0, 20.1s
node dist/index.js list                                                          # exit 0
node dist/index.js show ghostty                                                  # exit 0
node dist/index.js remove ghostty -y                                             # exit 0

# D 失败场景
node dist/index.js repo add http://127.0.0.1:9443 --name bad-http                 # exit 7
node dist/index.js repo add file:///tmp/t20/source-bad --name bad-src && node dist/index.js update
                                                                                  # exit 10, 1 skipped
node dist/index.js install hello badsha -y                                       # exit 10, 1 installed
node dist/index.js install badsha -y                                             # exit 4, SHA mismatch

# E CI 静态检查
ruby -ryaml -e 'y=YAML.load_file(".github/workflows/sync-casks.yml"); p y[true]["schedule"]'   # exit 0
```

## 12. v1.1 F1/F2 修复回归（2026-12-07）

### 12.1 修复内容（captain 实施，QA 独立验证，未改源码）

| 文件 | 变更 |
| --- | --- |
| src/converter/map.ts:683 | `artifact.install.target` 由 `~/Applications/<bundleName>` 改为 `bundleName`（如 `Ghostty.app`），即相对 `install.dir` 的 bundle 名 |
| docs/cask-conversion.md §4.2 规则 4/5、:454 示例 | 同步改为 `target = Firefox.app`，明确客户端要求相对路径、绝对路径（含 `~/Applications/...` 形式）会被拒绝 |

客户端 `src/cli/commands/install.ts`、`show.ts` 未改动；修复只改发布端转换输出，符合「客户端不内置转换器」的边界。

### 12.2 复跑命令（逐字执行，2026-12-07 00:16–00:23 Asia/Shanghai）

```bash
cd /Users/cyu/Documents/deepseek-harness/develop/mup
npm run build && npm test
rm -rf /tmp/mup-f1-regress
node bin/mup-cask-convert.mjs --input tests/fixtures/casks \
  --output /tmp/mup-f1-regress --arch x86_64 --macos 26
node scripts/build-source.mjs --input /tmp/t20/live-casks --output /tmp/t22/source \
  --arch x86_64 --macos 26 --format-hints /tmp/t20/hints.json --now 2026-12-06T00:00:00Z
export HOME=/tmp/t22/h1 MUP_ROOT=/tmp/t22/root1
node dist/index.js repo add t22 --path /tmp/t22/source
node dist/index.js show ghostty
node dist/index.js install --dry-run ghostty
node dist/index.js install -y ghostty
node dist/index.js remove -y ghostty
```

隔离环境：`HOME=/tmp/t22/h1`、`MUP_ROOT=/tmp/t22/root1`（均为新建）；源由 `/tmp/t20/live-casks`（t20 抓取的真实 cask JSON）重新构建，避免旧 target 污染。

### 12.3 A3 回归：install.target 均为相对 bundle 名

转换输出：`Converted 8 cask(s): 6 ok, 1 skipped, 1 failed`（visual-studio-code 仍缺 `--format-hints`，与 v1.0 A1 相同，属输入限制而非回归）。

| id | artifacts[0].install.target | 判定 |
| --- | --- | --- |
| firefox | `Firefox.app` | PASS |
| vlc | `VLC.app` | PASS |
| ghostty | `Ghostty.app` | PASS |
| 1password | `1Password.app` | PASS |
| google-chrome | `Google Chrome.app` | PASS |
| iterm2 | `iTerm.app` | PASS |

6/6 均不含 `~/` 或 `/Applications/` 前缀。契约 Verify 打印 firefox/vlc/ghostty 三行（依次 `Firefox.app`、`VLC.app`、`Ghostty.app`），exit 0。

**A3 判定：PASS。**

### 12.4 C3/C5 回归：真实安装与卸载

| 断言 | v1.0（修复前） | v1.1（修复后） | 判定 |
| --- | --- | --- | --- |
| show 的 Install 行 | `/tmp/t20/h1/Applications/~/Applications/Ghostty.app` | `Install: /tmp/t22/h1/Applications/Ghostty.app` | PASS |
| install --dry-run 目标 | `.../Applications/~/Applications/Ghostty.app` | `Would install ghostty (1.4.0) to /tmp/t22/h1/Applications/Ghostty.app` | PASS |
| 实际安装路径 | `.../Applications/~/Applications/Ghostty.app` | `/tmp/t22/h1/Applications/Ghostty.app`（`ls -ld` 确认） | PASS |
| `~/Applications/~/Applications` 错位目录 | 存在 | 不存在（`ls` 报 No such file or directory） | PASS |
| remove 后 .app | 删除 | 删除（`ls` 失败；`1 removed`，exit 0） | PASS |
| remove 后记录 | 清空 | `packages: {}`（`state/installed.json`） | PASS |
| remove 后安装目录 | 残留 `~/Applications` 空目录 | `$HOME/Applications` 下无任何条目（目录本身保留为空），无 `~` 残留 | PASS |

安装证据：

- 首次安装 exit 0，`real 23.71s`（t20 为 20.105s，公网波动）；复装 exit 0，`real 16.66s`。
- 下载物 `Ghostty.dmg` 34,084,491 B；sha256 `3a02075dbd24318d778426af41dee5507d53ecc4578ede96912ec9ce6d18d3e8`（与源 manifest 一致）。
- 安装后 `du -sk` = 68,916 KB（67.3 MiB），959 个文件；`CFBundleIdentifier=com.mitchellh.ghostty`，`CFBundleShortVersionString=1.4.0`。
- 签名：`codesign=pass`、`spctl=pass`、`team=24VZTF6M5V`（信息性，P2 不阻断）；安装后 `mount | grep -i ghostty` 无输出（无残留挂载）。
- `--json`：`show` 与 `install --dry-run` 的输出经 `node -e` 解析成功，`plan[0].targetPath=/tmp/t22/h1/Applications/Ghostty.app`。

**C3/C5 判定：PASS。**

### 12.5 构建与全量测试

| 命令 | 结果 | 判定 |
| --- | --- | --- |
| `npm run build` | exit 0 | PASS |
| `npm test` | 19 files / 180 tests passed，17.06s，exit 0 | PASS |

### 12.6 附带复核与残留 findings

| 项 | 结果 |
| --- | --- |
| F3（`--check` 仍要求 `--output`） | 未修复：仍 exit 1，`mup-cask-convert: --output is required`；不在本次修复范围，保留 |
| F4（同步失败重写全局 index） | 本次未复测，状态不变 |
| F5（新，low）`repo add <file:// URL>` 位置参数被拒 | 见下 |

#### F5（low，v1.1 新发现）repo add 的位置参数 file:// URL 被当作 https URL 校验

**复现**：

```bash
export HOME=/tmp/t22/h1 MUP_ROOT=/tmp/t22/root1
node dist/index.js repo add file:///tmp/t22/source
# exit 2
# mup: unsupported repository scheme "file:" in file:///tmp/t22/source
#   hint: only https:// URLs, absolute directories and file:// URLs are supported
```

**期望**：帮助文本列出 `repo add <url>`，错误 hint 也明确声称支持 file:// URL；按提示应能注册本地源，或错误信息明确指引 `repo add <name> --path file://...`。
**实际**：位置参数形式 exit 2，提示语自相矛盾（声称支持 file:// 却报 scheme 不支持），且协议显示为 `file:`。
**根因（只读推断）**：`src/cli/commands/repo.ts` 的 `parseRepoAdd` 用 `isUrlLike`（含 `://`）把 `file://` 归入 URL 分支，随后 `deriveRepoName` → `normalizeRepoUrl`（`src/repo/http-source.ts:87-92`）只接受 https，抛 USAGE。改用 `repo add t22 --path file:///tmp/t22/source` 或绝对目录均 exit 0 并索引 5 包（本次即以此继续）。
**影响**：仅 CLI 可用性/提示一致性，不影响 cask 安装链路；未修复（QA 不改源码）。

### 12.7 结论

1. **F1（high）关闭**：converter 现输出相对 bundle 名，show / dry-run / 实际安装三处路径一致为 `$HOME/Applications/Ghostty.app`，无 `~/Applications/~/Applications` 错位。
2. **F2（medium）关闭**：remove 后 .app、记录、`~` 残留目录均无；安装目录仅剩空的 `$HOME/Applications`。
3. **A3 / C3 / C5 回归 PASS**；`npm run build` 与 19 files / 180 tests 全绿。
4. **残留**：F3（low）未修、F4（low）未复测、F5（low）新发现；均不阻塞 cask 链路发布，t20 的「F1 修复前不发布官方源」阻塞项解除。

## 13. v1.3 懒加载 manifest 同步与 CI 迁移验证（2026-12-07，t23）

### 13.1 目标与范围

对当前工作区 HEAD 的以下改动做独立只读验证：`src/repo/lazy-manifest.ts` 新增、`syncHttpsRepo` 改为 index-only、`install`/`show` 懒拉取 manifest、CI 工作流从 mup 主仓库迁移到 mup-packages、README 与 `docs/official-source.md` 文档同步。

- QA 角色：独立验证方，**未修改任何源码或测试**；本报告是唯一写入文件。
- 判定原则：下文所有结论均来自本次真实命令执行（附命令/输出/退出码）；无法执行或依赖推断的部分在 §13.11 明确标注。

### 13.2 环境

| 项 | 值 |
| --- | --- |
| 工作目录 | `/Users/cyu/Documents/deepseek-harness/develop/mup`（当前 HEAD，工作区无版本控制快照） |
| Node / npm | v24.22.3 / 11.x（MacPorts 前缀 `/opt/local`） |
| 系统 | macOS 26.7.3（25G342，x86_64） |
| 隔离 HOME | `/tmp/t23/home` |
| 隔离 MUP_ROOT | `/tmp/t23/root` |
| 官方源 | `https://raw.githubusercontent.com/Melieahs/mup-packages/main/source` |
| 验证日期 | 2026-12-07（本地时间） |
| 证据文件 | `/tmp/t23-build.log`、`/tmp/t23-test.log`、`/tmp/t23/show1.out`、`/tmp/t23/install.out`、`/tmp/t23/show.json`、`/tmp/t23/verify-add.out`、`/tmp/t23/verify-show.out` 等 |

所有命令均在干净环境执行：`rm -rf /tmp/t23 && mkdir -p /tmp/t23/home`，`HOME`/`MUP_ROOT` 通过环境变量注入，未触碰真实 `~/.mup` 或 `~/Applications`。

### 13.3 构建与测试

| 步骤 | 命令 | 退出码 | 实测结果 |
| --- | --- | --- | --- |
| 构建 | `npm run build` | 0 | 无错误输出 |
| 单元/集成测试 | `npm test` | 0 | `Test Files 19 passed (19)`、`Tests 180 passed (180)`、`Duration 17.56s` |

```bash
cd /Users/cyu/Documents/deepseek-harness/develop/mup
npm run build > /tmp/t23-build.log 2>&1; echo BUILD_EXIT=$?   # BUILD_EXIT=0
npm test > /tmp/t23-test.log 2>&1; echo TEST_EXIT=$?          # TEST_EXIT=0
grep -E 'Test Files|Tests |Duration' /tmp/t23-test.log
#  Test Files  19 passed (19)
#  Tests  180 passed (180)
#  Duration  17.56s (tests 95%, import 3%, transform 2%)
```

契约 Verify 二次复跑（2026-12-07 00:53，清空 `/tmp/t23` 后独立执行）：`npm run build` exit 0、`npm test` 19 files / 180 tests exit 0（17.93s）；随后逐字执行 `repo add https://…/source` exit 0（Indexed 3178，`manifests/` 空）与 `show ghostty` exit 0（完整 manifest 视图，缓存 1,589B）。

### 13.4 官方源 index-only 同步（repo add）

```bash
export HOME=/tmp/t23/home MUP_ROOT=/tmp/t23/root
node dist/index.js repo add https://raw.githubusercontent.com/Melieahs/mup-packages/main/source
# exit 0
# Added repository mup-packages (native, priority 100).
# Indexed 3178 package(s) from this repository. Run "mup update" to refresh.
# real 2.59  user 0.36  sys 0.08
```

同步后目录树（每个源只应有 `repo.json` + `index.json` + 空 `manifests/`）：

```text
/tmp/t23/root/repos/mup-packages/index.json
/tmp/t23/root/repos/mup-packages/manifests      # 空目录
/tmp/t23/root/repos/mup-packages/repo.json
```

| 断言 | 实测 | 结果 |
| --- | --- | --- |
| repo add 退出码 0 | 退出码 0，`Indexed 3178 package(s)` | PASS |
| 3178+ 包 | 索引 3178 条（`index.json` 612,022B；`upstream.json` counts.ok=3178） | PASS |
| 只拉 index、不拉 manifest | `repos/mup-packages/manifests/` 为空目录（`ls -A` 输出为空） | PASS |
| 秒级完成 | real 2.59s | PASS |
| repo list 反映 https 源 | `mup-packages  https  100  ok  2026-12-06T16:47:51.069Z` | PASS |
| repo.json 记录 etag | `"etag": "W/\"c8eb2b5b…\""`、`lastSyncedAt`、`packages: 3178` | PASS |
| 合并索引 | `index/index.json` 中 `packages` 对象 3178 键（0-ad…） | PASS |

对照旧行为：t20 阶段 `repo add`/`update` 会全量下载 manifest（3178 个），实测超时 120s；现在只拉 612KB index。

### 13.5 manifest 懒加载与缓存

| 步骤 | 命令 | 退出码 | 实测 |
| --- | --- | --- | --- |
| list / search 不触发下载 | `node dist/index.js list`、`node dist/index.js search ghostty` | 0 | `No packages installed.` / `ghostty - Ghostty (1.4.0)`；随后 `manifests/` 仍 0 文件 |
| show 首次触发懒拉取 | `node dist/index.js show ghostty` | 0 | real 2.35s；输出完整字段（见下）；生成 `manifests/ghostty.json` 1,589B |
| 缓存命中 | 再次 `show ghostty` | 0 | real 0.19s；文件 mtime 不变（1796575689），不再访问网络 |
| install 也懒拉取 | `rm manifests/ghostty.json && node dist/index.js install --dry-run ghostty` | 0 | `Would install ghostty (1.4.0) to /tmp/t23/home/Applications/Ghostty.app`，缓存重建 1,589B |
| update 304 保留缓存 | `node dist/index.js update` | 0 | `Hit:1 mup-packages …`（0 skipped，3178 indexed）；`repo.json` etag 命中；`manifests/` 仍 1 个（ghostty.json，未 prune） |

`show ghostty` 输出（首次加载后的完整视图，节选）：

```text
Package: ghostty
Version: 1.4.0
Name: Ghostty
Source: mup-packages
Priority: 100
Sources: mup-packages (1.4.0)
Install: /tmp/t23/home/Applications/Ghostty.app
Scope: user
Artifact: dmg https://release.files.ghostty.org/1.4.0/Ghostty.dmg
SHA256: 3a02075dbd24318d778426af41dee5507d53ecc4578ede96912ec9ce6d18d3e8
Signature: not checked (P2)
Installed: not installed
```

索引条目与 show 输出一致性（`repos/mup-packages/index.json`）：

```text
{"id":"ghostty","name":"Ghostty","version":"1.4.0","manifest":"manifests/ghostty.json"}
# show: Version 1.4.0 / Name Ghostty / Install …/Applications/Ghostty.app —— 一致
```

缓存文件内容抽查：`manifests/ghostty.json` version=1.4.0、id=ghostty、`artifacts[0].install.target=Ghostty.app`。

### 13.6 HTTPS 源 install / show / remove 真实链路

```bash
node dist/index.js install ghostty -y
# exit 0  real 17.18s
# Setting up ghostty (1.4.0)...
# 1 installed, 0 upgraded, 0 removed.
ls -ld /tmp/t23/home/Applications/Ghostty.app   # 存在（drwxr-xr-x@ 3 cyu staff）
node dist/index.js list
# ghostty  1.4.0  installed  mup-packages
node dist/index.js show ghostty | head -8        # Version 1.4.0 / Source mup-packages
node dist/index.js remove ghostty -y
# exit 0  Removing ghostty (1.4.0)... 1 removed, 0 upgraded, 0 installed.
ls -A /tmp/t23/home/Applications                 # 无输出（无残留）
cat /tmp/t23/root/state/installed.json
# {"schemaVersion":1,"packages":{}}
```

说明：下载与 SHA-256 校验由 install 内部完成（manifest sha256 与 t22 一致：`3a02075d…d3e8`），本次未单独抓取 dmg 字节核对（依赖 install 报错策略：不匹配会 exit 4）。dmg 真实安装 17.18s，明显快于 t22 的 23.71s（网络缓存差异，非代码回归）。

### 13.7 --json 输出合法性

```bash
node dist/index.js show ghostty --json > /tmp/t23/show.json   # exit 0
node -e "const j=require('/tmp/t23/show.json'); console.log(j.ok,j.command,Object.keys(j.data))"
# true show [ 'manifest', 'source', 'priority', 'sources', 'installed' ]
node dist/index.js list --json | node -e "...JSON.parse..."
# ok true command list packages []
```

两条输出均为合法 JSON（`JSON.parse` 通过）；结构符合 `{ok:true,command,data}` 契约。注意 show 的 data 键是 `manifest`（非 `package`），与 t6 报告 §5.9 记录一致，无回归。

### 13.8 文档与 CI 迁移一致性

| 检查项 | 证据 | 结果 |
| --- | --- | --- |
| README 官方源段落说明懒加载 | `README.md:67`：`repo add <url>` 与 `mup update` 只同步 `index.json`（秒级），单个 manifest 首次 `show`/`install` 按需拉取并缓存到 `~/.mup/repos/<name>/manifests/` | PASS |
| README 指向数据仓库的 workflow | `README.md:90`：工作流位于 `Melieahs/mup-packages` 的 `.github/workflows/sync-casks.yml` | PASS |
| official-source.md Client usage 懒加载说明 | `docs/official-source.md:75-97`：only `index.json` sync；manifest lazily fetched on first show/install and cached；单包失败只影响该包 | PASS |
| mup 主仓库不再含 sync-casks.yml | `ls .github` → `No such file or directory`；`find . -name sync-casks.yml` 无输出 | PASS |
| 迁移目的地存在 workflow | `curl …/mup-packages/main/.github/workflows/sync-casks.yml` → HTTP 200，2,799B；`name: sync-casks`、`cron: '30 3 * * *'`、`workflow_dispatch`、`permissions: contents: write`、`concurrency: sync-casks` | PASS |
| 文档 cron 与远程 workflow 一致 | `docs/official-source.md:186` 每日 `30 3 * * *`；远程一致 | PASS |
| 文档「模板在本仓库」表述 | `docs/official-source.md:184-188` 仍称 “The workflow lives in this repository as a template”，但主仓库文件已删除 | **FAIL（F6）** |
| cask-conversion 规格 cron | `docs/cask-conversion.md:809` 要求每小时 `0 * * * *`，实际每日 `30 3 * * *` | **FAIL（F7）** |
| 文档包数 | README/release-notes 写 3181，实测 index 3178 | **FAIL（F8）** |

### 13.9 验收对照

| 契约验收项 | 结果 | 证据 |
| --- | --- | --- |
| npm run build && npm test 全绿（19 files / 180 tests），记录退出码 | **PASS** | §13.3：exit 0/0，19 files 180 tests 17.56s |
| 隔离环境下 repo add 官方源成功（Indexed 3178+），manifests 为空目录 | **PASS** | §13.4：Indexed 3178，2.59s，manifests 空 |
| show 触发懒拉取，manifest 出现在 repos/<name>/manifests/<id>.json；输出与 index 一致 | **PASS** | §13.5：ghostty.json 1,589B；name/version/target 与 index 一致 |
| 文档与实现一致（README、official-source Client usage、主仓库无 sync-casks.yml） | **PASS（含 F6/F7/F8 文档小偏差）** | §13.8：核心懒加载说明与实现一致；三处文案偏差见 findings |
| 报告更新（新章节 + 变更记录行），列出每条检查命令与结果 | **PASS** | 本节 + §14 v1.3 行 |

### 13.10 Findings（本阶段新增，未修复）

#### F6（low）official-source.md §5 仍称 workflow 模板在本仓库

- **位置**：`docs/official-source.md:184-188`。
- **期望**：迁移后应写「workflow 位于 mup-packages 数据仓库，本仓库不再保留副本」，与 README:90 一致。
- **实际**：原文 “The workflow lives in this repository as a template (`.github/workflows/sync-casks.yml`) and is executed in the mup-packages repository: 1. Copy … to mup-packages”。主仓库 `.github/` 目录已不存在（`ls .github` 报 No such file or directory），无文件可 copy。
- **复现**：`cd mup && ls .github; grep -n 'lives in this repository' docs/official-source.md`。
- **影响**：纯文档误导（发布者按文档找不到模板）；不影响客户端行为。

#### F7（low）cask-conversion.md §6.8 的 cron 规格与实现不一致

- **位置**：`docs/cask-conversion.md:809`：“触发：schedule（每小时一次，cron 0 * * * *）”。
- **实际**：远程 workflow 与 `docs/official-source.md:186` 均为每日 `30 3 * * *`。
- **复现**：`curl -s https://raw.githubusercontent.com/Melieahs/mup-packages/main/.github/workflows/sync-casks.yml | head -14`；`grep -n '0 \* \* \* \*' docs/cask-conversion.md`。
- **影响**：规格文档（v1）与最终实现/另一份文档不一致，读者可能误判同步频率；不影响运行。

#### F8（low）文档包数 3181 与实测 3178 不一致

- **位置**：`README.md:67`（3181）、`docs/p0-release-notes.md:249/262/273`（3181）、本报告 §14 变更记录 v1.2 行（3181）。
- **实测**：官方源 `index.json` packages=3178；`upstream.json` counts.ok=3178（total 7883 / skipped 4618 / failed 87 / unsupported 4723）。`repo add` 输出同样 3178。
- **复现**：`curl -s …/source/index.json | node -e "…packages.length…"` → 3178；`grep -rn '3181' README.md docs/*.md`。
- **影响**：数字漂移（可能来自更早一次全量构建），不阻塞；建议统一为「约 3.1k」或由同步脚本回填实际值。

### 13.11 未实测 / 理论判断

- **show 懒拉取失败时的回退行为**（源码 `show.ts:125` 的 `catch {}` 静默回退 index-only 视图）：未构造网络失败场景实测，属代码阅读推断；若需验证，可在隔离环境把 repo path 指向已下线地址后执行 show。
- **install 遇到失效 manifest URL**（单包失败不影响其它包）：§13.6 未覆盖，t20 D 组已覆盖类似路径（单包 SHA 失败 exit 4）。
- **repo add 的 304/etag 条件请求细节**：仅观察 `update` 输出 `Hit:1` 与 repo.json etag 保留缓存，未抓包验证 If-None-Match 头。
- **索引 prune**：update 200 响应路径会清空 manifests（源码 `pruneManifests(manifestsDir, new Set())`），本次上游返回 304 未触发，未实测。

### 13.12 结论

1. **index-only 同步 + manifest 懒加载成立**：`repo add` 2.59s 完成 3178 包索引，`manifests/` 空；`show`/`install` 首次按需拉取并缓存（1,589B），二次 show 0.19s 命中本地缓存；`update` 条件请求（304）保留缓存。
2. **客户端行为正确**：show 输出与 index 一致（Ghostty 1.4.0、Install `~/Applications/Ghostty.app`）；HTTPS 源 install 真实安装 17.18s、list 显示 installed、remove 清理 .app 与记录（installed.json 空），无残留。
3. **CI 迁移完成**：主仓库无 `.github/`、无 sync-casks.yml；mup-packages 远程 workflow HTTP 200（2,799B，每日 03:30 UTC，contents: write，concurrency）。
4. **构建/测试**：`npm run build` exit 0、`npm test` 19 files 180 tests exit 0（17.56s）。
5. **findings**：F6/F7/F8 均为 low 级文档偏差（§5 模板表述、cask-conversion cron、3181 vs 3178），不影响功能与发布；F1/F2 已关闭，F3/F4/F5 状态不变。

## 14. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-06 | t20 独立验收首次交付：A–E 五组实测、F1–F4 findings、未实测清单与复现命令 |
| v1.1 | 2026-12-07 | F1/F2 修复回归（§12）：A3 target 断言、C3 真实安装路径/大小/SHA、C5 remove 残留、F3 复核、新 F5；F1/F2 状态更新为已修复 |
| v1.2 | 2026-12-07 | 官方源上线：index-only 同步 + manifest 懒加载（3181 包 repo add 秒级）、CI 工作流迁移至 mup-packages、隔离环境 HTTPS 源 install ghostty 实测通过（captain 记录，见 release notes §8） |
| v1.3 | 2026-12-07 | t23 独立验证（§13）：index-only 同步 3178 包 2.59s、manifests 空；show/install 懒拉取与缓存；HTTPS 源 install/show/remove 实测；CI 迁移与文档一致性检查；新增 F6–F8（low） |
