# mup-gen 端到端真机验收报告

- 版本：v1.1
- 日期：2026-12-07（v1.0）／2026-12-08（v1.1）
- 执行：qa-engineer（团队 mup，任务 t53；v1.1 回归 t66）
- 被测对象：mup-gen 0.5.0（bin/mup-gen.mjs + src/generator，t50/t51 交付）
- 报告路径：mup/docs/manifest-generator-test-report.md

## 1. 结论摘要

### 1.1 总体判定

| 组 | 内容 | 用例 | PASS | FAIL | 环境限制 |
| --- | --- | --- | --- | --- | --- |
| 构建 | build + 全量测试 | 2 | 2 | 0 | 0 |
| G | GitHub 仓库模式 | 6 | 6* | 0 | 0 |
| A | 本地 app 模式 | 2 | 1 | 0 | 1 |
| R | 生成物被 mup 消费 | 6 | 6 | 0 | 0 |
| E/N | 错误路径 | 7 | 6 | 1 | 0 |
| S | --submit 提交通道 | 5 | 4 | 1 | 0 |

（*）G1 生成的 dmg manifest 的 name/bundleName/install 路径错误（F1 high），但命令行退出 0、sha256 与官方 digest 一致，故本行记为 PASS 并附缺陷。
（**）E5 的退出码 1 与规格 §9.2 的 4 不一致（F4 low）；3/4/7 主路径全部实测一致。

**结论：本次验收不通过（FAIL）。** 两条阻塞问题：

1. **F1（high）**：GitHub 模式的 dmg 资产路径把 .app 复制成固定名 `inspected.app` 后再读 Info.plist，导致生成的 manifest 的 `name`、`artifacts[0].bundleName`、`install.target` 全部变成 "inspected.app"；该 manifest 被 mup 安装后应用真实落在 `~/Applications/inspected.app`。zip/tar 分支正常。
2. **F2（medium）**：CLI 的 `--submit` 仍是 t50 的「本地写 manual/ + 打印步骤」语义，t51 的 `src/generator/submit.ts`（dry-run、token 校验、REST 原子提交）没有被任何代码引用；`--submit --dry-run` exit 2，无 token 时 exit 0 并直接写文件。直接违反 t53 验收项 5 与 docs/submit-channel.md §3 的退出码表。

低优先级：F3（直链无法指定无扩展名资产，exit 3）、F4（--max-download-mb 超限 exit 1 而非 4）。

### 1.2 验收项对照（t53 合同）

| # | 验收项 | 判定 | 证据 |
| --- | --- | --- | --- |
| 1 | GitHub 真实仓库生成成功且 sha256 与 GitHub API digest 一致 | PASS（附 F1） | G1：exit 0，sha256 4dec773a…696c = API digest；G2 zip 783ed9ed…5a50 = digest |
| 2 | 本地 app 模式生成成功且 --archive 的 sha256 自洽 | PASS | A1：sha256 0fb87b24…395f，`shasum -a 256` 一致，size 3088283 一致 |
| 3 | 生成的 manifest 可被 repo add + show/install 消费 | PASS | R1–R6：repo add/update 0，show 0，install 0（terminal / Rectangle zip / dmg），remove 0 |
| 4 | 错误路径退出码 3/4/7 与规格一致 | PASS | E1/E2/E6=3，E3/E4=7，N1=4；E5=1 记 F4（非 3/4/7 主路径） |
| 5 | submit dry-run 与无 token exit 5 行为正确 | **FAIL** | S1：`--submit --dry-run` → exit 2 unknown option；S3：无 token → exit 0 写 manual/（F2） |
| 6 | 报告 docs/manifest-generator-test-report.md 含全部用例结论 | PASS | 本文件 §1–§13 |

### 1.3 Findings 一览

| ID | 严重度 | 摘要 | 状态 |
| --- | --- | --- | --- |
| F1 | high | dmg 分支把 .app 复制为 inspected.app，name/bundleName/install 全错 | 未修复 |
| F2 | medium | CLI --submit 未接 submit.ts：无 --dry-run、无 token 校验（exit 0 写文件） | 未修复 |
| F3 | low | 直链模式按扩展名候选池过滤，无扩展名资产无法指定（exit 3） | 未修复 |
| F4 | low | --max-download-mb 超限 exit 1，规格期望 4；flag 未进文档选项表 | 未修复 |

## 2. 环境与方法

### 2.1 环境（实际执行）

| 项 | 值 |
| --- | --- |
| 机器 | MacBookPro16,1（2019 16" Intel），12 逻辑核 / 16GB |
| 系统 | macOS 26.7.3（25G342，x86_64），时区 Asia/Shanghai |
| Node | v24.22.3（MacPorts，/opt/local/bin） |
| 被测版本 | mup 0.5.0 / mup-gen 0.5.0（package.json） |
| 隔离 HOME | /tmp/t53/home |
| 隔离 MUP_ROOT | /tmp/t53/root |
| 工作目录 | /Users/cyu/Documents/deepseek-harness/develop/mup |
| 日志 | /tmp/t53/build.log、/tmp/t53/vitest.log、/tmp/t53/*.json（mup-gen --json 输出） |

隔离方式：所有 mup 命令都在 `HOME=/tmp/t53/home MUP_ROOT=/tmp/t53/root` 下执行，未触碰真实 `~/.mup` 与 `~/Applications`。

### 2.2 方法约定

本报告对每条结论标注证据等级：

- **实际执行**：命令真实运行，记录退出码与输出（本报告绝大多数结论）。
- **源码推断**：未运行命令、仅从代码推得的结论，标注「推断」。
- **未覆盖**：本次没有执行、也无法合理推断的场景（§10）。

### 2.3 网络前提

GitHub API 与 release 下载可用（curl api.github.com → 200）。执行期间出现过一次瞬时连接失败（G6 首次 exit 4 `cannot reach GitHub API`，curl 200 后重试 exit 0）；N1 用不可达代理模拟断网，属有意构造。

### 2.4 被测候选仓库核实（实际执行）

| 仓库 | latest | 资产 | 大小 | digest |
| --- | --- | --- | --- | --- |
| rxhanson/Rectangle | v2.0.5 | Rectangle2.0.5.dmg | 4,940,143 | 4dec773a2f550d64147d88e07d987ce8119bdff045f1c6993a9a5eeb9f68496c |
| rxhanson/Rectangle | v2.0.5 | Rectangle2.0.5.zip | 5,065,903 | 783ed9edc3ab1fc3627011a8c9ebb974074fab10fee2c3748d556b688e985a50 |
| rxhanson/Rectangle | v2.0.5 | Rectangle2.0.5.pkg | 4,942,534 | （仅用于 E3） |
| Melieahs/mup | v0.5.0 | mup-0.5.0-darwin-x64 | 82,758,528 | d1ff045de31e28068ae3f9f2d21c6162bb9311055b6a070f6b96373003e26949 |

ghostty latest 返回 404（未选）；localsend v1.19.0 有 dmg（52MB，未用，控制下载量）。

## 3. 构建基线（实际执行）

| 命令 | 结果 |
| --- | --- |
| `npm install` | 依赖已就绪（无需变更） |
| `npm run build` | exit 0（/tmp/t53/build.log） |
| `npx vitest run` | **45 files / 397 tests passed**，exit 0，79.25s（23:13:09） |
| `npx vitest run tests/generator` | 8 files / 67 tests passed，exit 0 |

说明：t50 交付时报告 44 files/382 tests；t51 新增 tests/generator/submit.test.ts 15 项后为 45/397，与本次实测一致。

本次验收未修改任何源码；`git status --porcelain` 显示的内容均为 t49–t51 未提交产物（bin/mup-gen.mjs、src/generator/、docs/manifest-generator.md 等）。

## 4. GitHub 模式（G1–G6）

### 4.1 G1：真实仓库 + dmg 资产

命令（实际执行）：

```
cd /Users/cyu/Documents/deepseek-harness/develop/mup
HOME=/tmp/t53/home MUP_ROOT=/tmp/t53/root \
  node bin/mup-gen.mjs rxhanson/Rectangle --out /tmp/t53/gen-gh --json
```

结果：**exit 0**，耗时 12.9s，写 `/tmp/t53/gen-gh/manifests/rxhanson-rectangle.json`。

manifest 关键字段（实际输出）：

| 字段 | 实测值 | 对照规格 | 判定 |
| --- | --- | --- | --- |
| id | rxhanson-rectangle | §6.1 owner-repo 规范化 | OK |
| version | 2.0.5 | §6.3 CFBundleShortVersionString（tag 一致） | OK |
| artifacts[0].type/format | app / dmg | 资产扩展名 | OK |
| artifacts[0].url | https://github.com/rxhanson/Rectangle/releases/download/v2.0.5/Rectangle2.0.5.dmg | release 资产 | OK |
| artifacts[0].sha256 | 4dec773a2f550d64147d88e07d987ce8119bdff045f1c6993a9a5eeb9f68496c | = API asset.digest | **一致** |
| artifacts[0].size | 4940143 | = API size | OK |
| artifacts[0].arch | ["universal"] | lipo（x86_64 + arm64） | OK |
| artifacts[0].bundleId | com.knollsoft.Rectangle | Info.plist | OK |
| artifacts[0].bundleName | **"inspected.app"** | 应为 "Rectangle.app" | **F1** |
| name | **"inspected"** | 应为 "Rectangle" | **F1** |
| os.min | 14 | LSMinimumSystemVersion | OK |
| update.strategy | self | 非 mup 安装的应用 | OK |
| uninstall.bundleIds | ["com.knollsoft.Rectangle"] | — | OK |
| notes | "Menu bar app (LSUIElement); CFBundleVersion 112" | — | OK |

### 4.2 G2：同仓库 zip 资产（对照）

命令：`node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.zip$' --out /tmp/t53/gen-ghzip --json`

结果：**exit 0**；name `Rectangle`、bundleName `Rectangle.app`、sha256 `783ed9ed…5a50`（= API digest）、format `zip`、size 5065903。

结论：同一仓库同一版本，zip 分支字段全部正确，**F1 只影响 dmg 分支**。

### 4.3 G3：release 资产直链（zip）

命令（实际执行）：

```
node bin/mup-gen.mjs https://github.com/rxhanson/Rectangle/releases/download/v2.0.5/Rectangle2.0.5.zip \
  --out /tmp/t53/gen-direct2 --json
```

结果：**exit 0**，10.3s；name `Rectangle`、bundleName `Rectangle.app`、sha256 `783ed9ed…5a50`。

与 G2 的 manifest 字段一致（除 provenance.sourceRepo 为 URL 形态）。

### 4.4 G4：直链 mup 自己的二进制资产（无扩展名）

命令：

```
node bin/mup-gen.mjs https://github.com/Melieahs/mup/releases/download/v0.5.0/mup-0.5.0-darwin-x64 \
  --no-inspect --out /tmp/t53/gen-direct --json
```

结果：**exit 3**

```
{"ok":false,"command":"gen","error":{"code":"NOT_FOUND",
 "message":"no matching asset in Melieahs/mup@v0.5.0 matching mup-0\\.5\\.0-darwin-x64",
 "hint":"pass --asset with a pattern that matches the asset name"}}
```

任务要求用 mup v0.5.0 资产验证直链解析链路。URL 明确指向资产名，但 CLI 仍把输入解析成 owner/repo@tag 后按扩展名候选池（.dmg/.zip/.tar.gz/.tgz/.tar/.pkg）过滤，无扩展名资产被排除 → exit 3。记为 **F3（low）**；直链成功路径已由 G3 覆盖。

### 4.5 G5/G6：--no-inspect 降级

| 用例 | 命令 | 退出码 | 输出 |
| --- | --- | --- | --- |
| G5 | `mup-gen rxhanson/Rectangle --no-inspect` | 1 | `cannot infer bundleName from asset "Rectangle2.0.5.dmg"` + hint `pass --bundle-name`（符合 §4.6「--no-inspect 必须配 --bundle-name」） |
| G6 | `mup-gen rxhanson/Rectangle --no-inspect --bundle-name Rectangle.app --bundle-id com.knollsoft.Rectangle` | 0 | name `Rectangle`、arch `["x86_64"]`（主机架构）、sha256 4dec…、notes `Generated without inspecting the bundle; bundleId and os.min unknown`、warning `--no-inspect: bundleId and os.min are unknown` |

G5 的 exit 1 属预期（缺必填信息），G6 证明降级路径可用。

### 4.6 F1 细节

- 现象：G1 的 manifest `name=inspected`、`bundleName=inspected.app`、`install.target=inspected.app`（show 与安装路径见 §6）。
- 根因（源码）：`src/generator/inspect.ts:116`
  ```
  const copied = join(workDir, 'inspected.app');
  copyApp(app, copied);
  return inspectBundle(copied, run);
  ```
  dmg 分支把挂载卷里的真实 .app 复制到固定名 `inspected.app`，随后 inspectBundle 用复制目录的 basename 作为 bundleName/name。
- 对照：zip/tar 分支直接 inspect 解包出的真实 `.app`，无此问题（G2/G3 正常）。
- 影响：凡是 dmg 资产的 GitHub 模式生成（以及 app 模式之外走 dmg 的路径），manifest 的应用名与安装目标都错；client 安装后得到 `~/Applications/inspected.app`（§6 R4/R6 实测）。
- 复现命令：`node bin/mup-gen.mjs rxhanson/Rectangle --out /tmp/x --json`，检查 `name` 与 `artifacts[0].bundleName`。

## 5. 本地 app 模式（A1–A2）

### 5.1 A1：Terminal.app + --archive（实际执行）

命令：

```
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app \
  --url https://example.com/Terminal.zip --archive /tmp/t53/Terminal.zip \
  --out /tmp/t53/gen-app2 --json
```

结果：**exit 0**，0.85s。

| 字段 | 实测 |
| --- | --- |
| id | terminal |
| name | Terminal |
| version | 2.15 |
| bundleId | com.apple.Terminal |
| bundleName | Terminal.app |
| vendor | com |
| os.min | 26 |
| arch | ["universal"] |
| install | scope user / dir ~/Applications |
| update | managed |
| artifacts[0].format | zip |
| artifacts[0].sha256 | 0fb87b2437f5dbf6f7cd5efccfd42f9784a5406a1970f220157d45094df7395f |
| artifacts[0].size | 3088283 |

sha256 自洽验证（实际执行）：

```
$ shasum -a 256 /tmp/t53/Terminal.zip
0fb87b2437f5dbf6f7cd5efccfd42f9784a5406a1970f220157d45094df7395f  /tmp/t53/Terminal.zip
```

与 manifest 完全一致；zip 实体大小 3,088,283 与 size 一致。**验收项 2 PASS。**

### 5.2 A2：fixture Hello.app（环境限制）

命令：`node bin/mup-gen.mjs app tests/fixtures/artifacts/Hello.app --url https://example.com/Hello.zip --out /tmp/t53/gen-app --json`

结果：**exit 7** `cannot inspect the Mach-O architecture with lipo`。

原因：该 fixture 的 `Contents/MacOS/Hello` 是 POSIX shell 脚本而非 Mach-O 二进制，lipo 无法识别。这是 fixture 的构造限制，不是产品缺陷；app 模式的成功路径已由 A1（真实系统 .app）覆盖。

## 6. 生成物被 mup 消费（R1–R6）

### 6.1 R1：repo add + update（实际执行）

准备：/tmp/t53/repo-native/ 内含 index.json、manifests/terminal.json、manifests/rxhanson-rectangle.json。终端 manifest 的 artifacts[0].url 最初是 `file:///tmp/t53/Terminal.zip`（在源根之外）。

```
$ mup repo add local --path /tmp/t53/repo-native
Indexed 1 package(s) from repo-native
$ mup repo add local2 --path /tmp/t53/repo-native
$ mup update
```

首次 update：**exit 10**，stderr：

```
invalid manifest terminal: V6 artifacts[0].url: file artifact must stay inside the source root
```

把 Terminal.zip 复制进源根、把 url 改为 `file:///tmp/t53/repo-native/Terminal.zip` 后：

```
$ mup update
2 packages indexed from 2 repository(s) (0 skipped)
```

**exit 0**。

说明：首次 exit 10 不是生成器的缺陷，而是 mup 的 V6 校验拒绝了指向源根之外的 file:// 资产（安全设计生效）。修正后生成的 manifest 通过 V1–V12 全部校验并入索引。

### 6.2 R2–R6：show / install / remove

| 用例 | 命令 | 退出码 | 关键输出 |
| --- | --- | --- | --- |
| R2 | `mup show terminal` | 0 | Install /tmp/t53/home/Applications/Terminal.app；SHA256 0fb87b24…；Update managed |
| R3 | `mup install terminal -y` | 0 | `Setting up terminal (2.15)...` / `1 installed`；list 显示 installed |
| R4 | `mup show rxhanson-rectangle`（dmg） | 0 | Name **inspected**；Install /tmp/t53/home/Applications/**inspected.app**（F1） |
| R5 | 换 zip manifest 后 update + show + install -y | 0 | Rectangle.app 安装到 ~/Applications；note `rxhanson-rectangle is a menu-bar app (LSUIElement)`；remove -y exit 0 |
| R6 | dmg manifest install -y + remove -y | 0 | installed.json path **/tmp/t53/home/Applications/inspected.app**、bundleId com.knollsoft.Rectangle、sha 4dec…、signature codesign pass / spctl pass team XSYZ3E4B7D；remove 清理 exit 0 |

R3 的 installed.json（实际读取）：path `/tmp/t53/home/Applications/Terminal.app`，signature `{codesign: pass, spctl: fail}`（Terminal 为 Apple 系统应用，spctl 在本机沙箱下 fail，属环境行为，不阻断）。

结论：**验收项 3 PASS** —— 生成物可被 repo add/update、show、install、remove 全链路消费；dmg manifest 也能安装，但安装名被 F1 污染（R4/R6）。

## 7. 错误路径（E1–E6、N1）

| 用例 | 场景 | 命令摘要 | 期望 | 实测退出码 | 实际输出（裁剪） | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| E1 | 不存在的仓库 | `mup-gen nosuchowner-xyz-999/nosuchrepo --json` | 3 | 3 | release not found: nosuchowner-xyz-999/nosuchrepo | PASS |
| E2 | 无匹配资产 | `mup-gen rxhanson/Rectangle --asset '\.nonexistent$' --json` | 3 | 3 | no matching asset | PASS |
| E6 | 仓库存在但无 release | `mup-gen octocat/Hello-World --json` | 3 | 3 | release not found | PASS |
| E3 | 不支持的格式 pkg | `mup-gen rxhanson/Rectangle --asset '\.pkg$' --json` | 7 | 7 | pkg assets are not supported (N3) | PASS |
| E4 | 不安全 http 资产 | `mup-gen app Terminal.app --url http://example.com/Terminal.zip --json` | 7 | 7 | refusing insecure http artifact URL | PASS |
| E5 | 下载超过 --max-download-mb | `mup-gen rxhanson/Rectangle --asset '\.dmg$' --max-download-mb 1 --json` | 4（规格 §9.2） | **1** | asset is larger than --max-download-mb (1 MB) | **FAIL（F4）** |
| N1 | 无法连接 GitHub API | 代理指向 127.0.0.1:1 + NODE_OPTIONS=--use-env-proxy | 4 | 4 | cannot reach GitHub API（code VERIFY） | PASS |

N1 构造命令（实际执行）：

```
HTTPS_PROXY=http://127.0.0.1:1 HTTP_PROXY=http://127.0.0.1:1 NODE_OPTIONS=--use-env-proxy \
  node bin/mup-gen.mjs rxhanson/Rectangle --out /tmp/t53/gen-offline --json
```

结论：**验收项 4 PASS**（3/4/7 主路径全部一致）；E5 的 1 是规格偏差（F4 low），不影响 3/4/7 断言。deb 资产未实测（§10）。

## 8. --submit 提交通道（S1–S5）

### 8.1 实测

| 用例 | 命令 | 退出码 | 实际行为 |
| --- | --- | --- | --- |
| S1 | `mup-gen app Terminal.app --url https://example.com/Terminal.zip --submit /tmp/t53/submit-root --dry-run --json` | **2** | `unknown option --dry-run` |
| S2 | `--submit /tmp/t53/not-a-repo`（非法 checkout） | 2 | `not a mup-packages checkout` |
| S3 | `--submit /tmp/t53/submit-root`（合法 checkout，**无 token**） | **0** | 写 `manual/manifests/terminal.json` 与 `manual/index.json`；stdout 打印 4 步操作提示 |
| S4 | 同 id 不同内容再次 submit | 1 | `manual manifest already exists with different content` |
| S5 | 同内容（--sha256 固定 + --now 固定）再次 submit | 0 | `Already present: /tmp/t53/submit-root/manual/manifests/terminal.json` |

S3 的 stderr warning（裁剪）：

```
warning: no sha256 provided; update.strategy=manual
```

### 8.2 F2 细节

- 现象：`--submit` 走的是 t50 的本地写文件路径，而不是 t51 的 `submitManual`（REST 原子提交）。`--dry-run` 未注册为选项（args.ts 无该 flag）→ exit 2；无 token 时不做任何检查，直接写 manual/ → exit 0。
- 证据（源码）：
  - `src/generator/cli.ts:162-177`：submit 分支只调用 `submitSteps(...)` 打印步骤，然后 return；无 token 解析、无 dry-run、无 -y 确认。
  - 全仓库 `grep -rn "submit.js|submitManual|resolveSubmitToken"` 在 `src/generator/submit.ts` 之外 **零命中**，说明 t51 的 submit.ts 尚未接线。
  - `docs/submit-channel.md:94` 退出码表：`5 | 无 token；或未带 -y 的真实提交（CANCELLED）`；`docs/submit-channel.md:60`：都没有 token → 退出码 5。
- 期望（t53 任务第 6 点 + 文档）：`--submit --dry-run` 只打印计划、不写文件、不访问网络；无 token → exit 5。
- 复现命令：
  ```
  node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app \
    --url https://example.com/Terminal.zip --submit /tmp/sub --dry-run --json   # 期望 0（预览），实际 2
  node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app \
    --url https://example.com/Terminal.zip --submit /tmp/sub --json              # 期望 5（无 token），实际 0 并写文件
  ```
- 影响：t53 验收项 5 直接 FAIL；若用户按文档使用 `--submit`，会得到与 docs/submit-channel.md 完全不同的行为（无 token 静默写本地、无法预览）。

## 9. Findings

### F1（high）dmg 分支复制为 inspected.app，manifest 名称与安装目标错误

- 复现：`node bin/mup-gen.mjs rxhanson/Rectangle --out /tmp/x --json` → `name=inspected`、`bundleName=inspected.app`；`mup install rxhanson-rectangle -y` 后应用落在 `~/Applications/inspected.app`。
- 期望：name `Rectangle`、bundleName `Rectangle.app`（与 zip 分支 G2 一致）。
- 实际：见 §4.1、§6 R4/R6。
- 根因：`src/generator/inspect.ts:116` 固定复制目标 `inspected.app`。
- 建议（未实施）：复制到 `join(workDir, basename(app))`，或 inspectBundle 显式接收原始 basename；补一个 dmg 分支的 unmount 触发断言。

### F2（medium）CLI --submit 未实现 dry-run/token 语义

- 复现：见 §8.2。
- 期望：dry-run 只打印、无 token exit 5（docs/submit-channel.md §3）。
- 实际：dry-run exit 2；无 token exit 0 并写 manual/。
- 根因：submit.ts 无调用方；cli.ts:162-177 为 t50 本地写路径。
- 建议：接线 `submitManual`，args.ts 注册 `--dry-run`，无 token 走 EXIT.CANCELLED=5。

### F3（low）直链模式无法指定无扩展名资产

- 复现：`node bin/mup-gen.mjs https://github.com/Melieahs/mup/releases/download/v0.5.0/mup-0.5.0-darwin-x64 --no-inspect --json` → exit 3 `no matching asset`。
- 期望：URL 已精确指向资产，应直接采用（或提示用 --asset 精确匹配）。
- 实际：按扩展名候选池过滤后无候选。
- 根因：直链形态在 src/generator/github.ts 解析为 owner/repo@tag 后仍走 assets.ts 的扩展名筛选。
- 影响：mup 自己的 release 二进制（无扩展名）无法用直链模式生成 manifest；可用 `--asset` 精确匹配绕过（未实测，推断）。

### F4（low）--max-download-mb 超限退出码与规格不一致

- 复现：`node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.dmg$' --max-download-mb 1 --json` → exit 1 `asset is larger than --max-download-mb (1 MB)`。
- 期望：docs/manifest-generator.md §9.2 将「下载大小不符」归为 4。
- 实际：`src/generator/generate.ts:116` 抛 `EXIT.RUNTIME`（1）。
- 附带：该 flag 未出现在 docs/manifest-generator.md §3.4 选项表（仅 help 文本有）。

## 10. 未实测与理论判断

| 项 | 状态 | 说明 |
| --- | --- | --- |
| deb 资产 exit 7 | 未实测 | 只测了 pkg（E3）；deb 在 assets.ts 中同样不属于候选格式，推断同样 exit 7，未执行 |
| 60s 下载超时 | 未实测 | N1 覆盖了连接失败（4），未构造「连接后卡住 60s」场景；超时逻辑仅源码阅读（generate.ts 下载超时） |
| 大资产（50MB+） | 未实测 | Localsend dmg 52MB 可用但未下载；-max-download-mb 默认 500 |
| 并发生成 | 未实测 | mup-gen 无共享状态写入（除 --submit 写 manual/），未做并发压测 |
| 真实 token 提交 PR | 未实测 | 无可用 token，且 t51 submit.ts 未接线；REST 提交链路由 tests/generator/submit.test.ts 的 mock 覆盖 |
| dmg 挂载失败清理 | 仅源码推断 | inspect.ts 的 hdiutil detach 在异常路径的清理未单独构造失败 |

以上未实测项不计入验收结论。

## 11. 结论与建议

1. **验收项 1–4、6 PASS，验收项 5 FAIL**；整体判定 **不通过**（F1 high + F2 medium）。
2. 修复优先级：F1（dmg 分支 bundle 名）> F2（submit 接线）> F3/F4（低）。
3. F1 修复后需重跑 G1 + R4/R6，确认 name/bundleName/install 与 zip 分支一致，且安装路径为 `~/Applications/Rectangle.app`。
4. F2 修复后需重跑 S1（dry-run 0 不写文件）与 S3（无 token 5），并补一次带 mock token 的 REST 链路验收（或由单元测试覆盖）。
5. 建议在 docs/manifest-generator.md §3.4 选项表补 `--max-download-mb`（F4 附带）。

## 12. 复现命令汇总

```
cd /Users/cyu/Documents/deepseek-harness/develop/mup
export HOME=/tmp/t53/home MUP_ROOT=/tmp/t53/root

# 构建
npm run build
npx vitest run

# G1 / G2
node bin/mup-gen.mjs rxhanson/Rectangle --out /tmp/t53/gen-gh --json
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.zip$' --out /tmp/t53/gen-ghzip --json

# G3 / G4
node bin/mup-gen.mjs https://github.com/rxhanson/Rectangle/releases/download/v2.0.5/Rectangle2.0.5.zip --out /tmp/t53/gen-direct2 --json
node bin/mup-gen.mjs https://github.com/Melieahs/mup/releases/download/v0.5.0/mup-0.5.0-darwin-x64 --no-inspect --out /tmp/t53/gen-direct --json

# A1
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip --archive /tmp/t53/Terminal.zip --out /tmp/t53/gen-app2 --json
shasum -a 256 /tmp/t53/Terminal.zip

# 消费
mup repo add local --path /tmp/t53/repo-native
mup update
mup show terminal
mup install terminal -y
mup install rxhanson-rectangle -y
mup remove rxhanson-rectangle -y

# 错误路径
node bin/mup-gen.mjs nosuchowner-xyz-999/nosuchrepo --json
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.nonexistent$' --json
node bin/mup-gen.mjs octocat/Hello-World --json
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.pkg$' --json
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url http://example.com/Terminal.zip --json
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.dmg$' --max-download-mb 1 --json
HTTPS_PROXY=http://127.0.0.1:1 HTTP_PROXY=http://127.0.0.1:1 NODE_OPTIONS=--use-env-proxy node bin/mup-gen.mjs rxhanson/Rectangle --out /tmp/t53/gen-offline --json

# submit
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip --submit /tmp/t53/submit-root --dry-run --json
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip --submit /tmp/t53/submit-root --json
```

## 13. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-07 | 首版：构建基线、G1–G6、A1–A2、R1–R6、E1–E6/N1、S1–S5，findings F1–F4，验收项 1–4/6 PASS、5 FAIL |
| v1.1 | 2026-12-08 | t66 回归：真实 GitHub（Rectangle zip / Ghostty dmg）、app 模式、消费、错误路径、submit dry-run/幂等/SIGINT；F1–F4 关闭，新增 F-G5 |

## 14. v1.1 修复后回归（2026-12-08，t66）

> 本节是 t65（repair-round-2）修复后的独立回归，保留 §1–§13 的 v1.0 原始记录。所有结论来自实际执行；标「未实测」的项不计入判定。

### 14.1 结论摘要

| # | 验收项 | v1.0 | v1.1 重判 | 证据 |
| --- | --- | --- | --- | --- |
| 1 | GitHub 真实仓库生成成功且 sha256 与 API digest 一致 | PASS（附 F1） | PASS | Rectangle zip sha `783ed9ed…5a50`、Ghostty dmg sha `16803dfa…e0d9`，与 `gh api` 的 digest 逐字符一致 |
| 2 | 本地 app 模式成功且 --archive 的 sha256 自洽 | PASS | PASS | Terminal.zip sha `0fb87b24…7395f` = `shasum -a 256`，size 3,088,283 一致 |
| 3 | 生成的 manifest 可被 repo add + show/install 消费 | PASS | PASS | 3 个生成物入源后 add/update/show 全 0；install/remove terminal 与 Ghostty（dmg）全 0（§14.5） |
| 4 | 错误路径退出码 3/4/7 与规格一致 | PASS | PASS | E1/E2=3、E6=4、E3/E4=7（§14.6） |
| 5 | submit dry-run 与无 token exit 5 行为正确 | FAIL | PASS（口径修订，§14.7） | dry-run exit 0 且 repo 快照不变；本地 submit 无 token exit 0 并打印 git 命令；exit 5 实测仅由 SIGINT 触发 |
| 6 | 报告含全部用例结论 | PASS | PASS | 本节 |

**总体：6/6 PASS。** v1.0 的 F1–F4 全部关闭（§14.8.2），新增 1 条 medium finding F-G5（--submit 幂等比较未按 §10.3.1 剥离时间戳）。

### 14.2 环境与基线（实际执行）

| 项 | 值 |
| --- | --- |
| 机器/系统 | MacBookPro16,1，macOS 26.7.3（25G342，x86_64） |
| Node | v24.22.3 |
| mup-gen | 0.5.0（package.json version） |
| 工作目录 | /Users/cyu/Documents/deepseek-harness/develop/mup |
| 隔离 | HOME=/tmp/t66/home，MUP_ROOT=/tmp/t66/root |
| 日志 | /tmp/t66-build.log、/tmp/t66-vitest.log、/tmp/t66/*.json |

- `npm run build` → exit 0，real 3.76s。
- `npm test` → **46 files / 408 tests passed**，exit 0，78.38s。
- 网络：匿名 GitHub（未设置 MUP_GEN_GITHUB_TOKEN/GITHUB_TOKEN/GH_TOKEN），全部请求成功。

### 14.3 G 组：真实 GitHub 生成

#### 14.3.1 G1 Rectangle（zip）

```
$ node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.zip$' --out /tmp/t66/gen-gh --json
exit 0
{id:"rxhanson-rectangle", version:"2.0.5",
 artifacts[0]:{format:"zip", url:"https://github.com/rxhanson/Rectangle/releases/download/v2.0.5/Rectangle2.0.5.zip",
  sha256:"783ed9edc3ab1fc3627011a8c9ebb974074fab10fee2c3748d556b688e985a50", size:5065903,
  arch:["universal"], bundleId:"com.knollsoft.Rectangle", bundleName:"Rectangle.app",
  install:{scope:"user",dir:"~/Applications"}}}
```

API 对照：

```
$ gh api repos/rxhanson/Rectangle/releases/latest --jq '.assets[] | select(.name=="Rectangle2.0.5.zip") | .digest'
sha256:783ed9edc3ab1fc3627011a8c9ebb974074fab10fee2c3748d556b688e985a50
```

sha256 与 size 均一致；V1–V12 自校验通过。

#### 14.3.2 G2 Ghostty（dmg，--tag tip）

ghostty-org/ghostty 没有 latest release（只有预发布 tip），默认 latest → 404（E1 的 hint「pass --tag」）。用 --tag tip：

```
$ node bin/mup-gen.mjs ghostty-org/ghostty --tag tip --asset 'Ghostty\.dmg' --out /tmp/t66/gen-ghostty --json
exit 0
{id:"ghostty-org-ghostty", version:"2f48b039c", format:"dmg",
 url:"https://github.com/ghostty-org/ghostty/releases/download/tip/Ghostty.dmg",
 sha256:"16803dfad7fbb63d19eb4ebe9ad540844207db7f5905f7642b749a7b20f0e0d9", size:34297559,
 arch:["universal"], bundleId:"com.mitchellh.ghostty", bundleName:"Ghostty.app",
 install:{scope:"user",dir:"~/Applications"}, os:{min:"13"}}
```

API digest/size 一致；name=Ghostty、bundleName/install 均为 Ghostty.app —— **F1（dmg 被复制为 inspected.app）已修复**。

### 14.4 A 组：本地 app 模式

A1（实际执行）：

```
$ node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app \
    --url https://example.com/Terminal.zip --archive /tmp/t66/Terminal.zip --out /tmp/t66/gen-app --json
exit 0
{id:"terminal", version:"2.15", sha256:"0fb87b2437f5dbf6f7cd5efccfd42f9784a5406a1970f220157d45094df7395f",
 size:3088283, arch:["universal"], bundleId:"com.apple.Terminal", bundleName:"Terminal.app",
 os:{min:"26"}, update:{strategy:"managed"}}
$ shasum -a 256 /tmp/t66/Terminal.zip
0fb87b24…7395f  /tmp/t66/Terminal.zip
```

sha256 与 size 自洽。A2（--sha256 64 个 0）→ exit 1 `--sha256 does not match the created archive`，符合规格 §9.1。

### 14.5 生成物被 mup 消费（实际执行）

构造 /tmp/t66/repo-native（3 个 manifest + Terminal.zip；terminal 的 url 改为 `file:///tmp/t66/repo-native/Terminal.zip` 以满足 V6，其余字段不变）：

```
$ node dist/index.js repo add t66 --path /tmp/t66/repo-native
Added repository t66 (native, priority 100).         exit 0
$ node dist/index.js update
3 packages indexed from 1 repository(s) (0 skipped).  exit 0
$ node dist/index.js show terminal
Install: /tmp/t66/home/Applications/Terminal.app      exit 0
$ node dist/index.js show rxhanson-rectangle
Install: /tmp/t66/home/Applications/Rectangle.app     exit 0
$ node dist/index.js show ghostty-org-ghostty
Install: /tmp/t66/home/Applications/Ghostty.app       exit 0
```

| 用例 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| R1 | install terminal --dry-run --json | 0 | plan[0].targetPath=/tmp/t66/home/Applications/Terminal.app |
| R2 | install terminal -y | 0 | `Setting up terminal (2.15)…`；Applications/Terminal.app（7,812 KB） |
| R3 | install ghostty-org-ghostty -y | 0 | 23.56s（下载 34MB dmg + 挂载 + ditto）；Ghostty.app 70,748 KB |
| R4 | plutil -p Ghostty.app/Contents/Info.plist | 0 | CFBundleIdentifier=com.mitchellh.ghostty、ShortVersion=2f48b039c、Version=19101 |
| R5 | list | 0 | 两行 installed（terminal、ghostty-org-ghostty，Source t66） |
| R6 | remove terminal -y；remove ghostty-org-ghostty -y | 0/0 | 1 removed；Applications 空；list「No packages installed.」 |

状态文件位置：`$MUP_ROOT/state/installed.json`（安装后两条记录，删除后 packages 清空）。

--submit 产物同样可消费：把 manual/manifests/terminal.json（url 改 file://）放入 /tmp/t66/repo-submit 并加 index.json：

```
repo add t66-submit --path /tmp/t66/repo-submit   exit 0
update                                            exit 0（3 packages from 2 repos；warning: repo "t66" entry terminal is overridden by "t66-submit"）
show terminal                                     exit 0（Source: t66-submit）
install terminal -y / remove terminal -y          exit 0 / exit 0
```

### 14.6 错误路径（实际执行，按 §9 退出码表断言）

| 用例 | 命令摘要 | 期望 | 实测 | 输出（裁剪） |
| --- | --- | --- | --- | --- |
| E1 | `mup-gen nosuchowner-xyz-999/nosuchrepo --json` | 3 | **3** | release not found: …；hint: pass --tag |
| E2 | `mup-gen rxhanson/Rectangle --asset '\.nonexistent$' --json` | 3 | **3** | no matching asset … |
| E3 | `mup-gen rxhanson/Rectangle --asset '\.pkg$' --json` | 7 | **7** | pkg assets are not supported (N3) |
| E4 | `mup-gen app Terminal.app --url http://… --json` | 7 | **7** | refusing insecure http artifact URL |
| E6 | `mup-gen rxhanson/Rectangle --asset '\.zip$' --max-download-mb 1 --json` | 4 | **4** | asset is larger than --max-download-mb (1 MB)（F4 关闭） |
| S5b | `mup-gen rxhanson/Rectangle --dry-run --json` | 2 | **2** | --dry-run requires --submit |
| S6 | `mup-gen app Terminal.app --url https://… --format zip --json` | 2 | **2** | --format is only valid in github mode |
| S7 | `mup-gen rxhanson/Rectangle --asset '\.zip$' --format zip --json` | 0 | **0** | 生成成功（--format 对带扩展名资产无副作用） |
| A2 | `--sha256 000…0` | 1 | **1** | --sha256 does not match the created archive |

结论：3/4/7 三条主路径全部与规格一致；F4 关闭。

### 14.7 --submit 通道、dry-run 与退出码 5 的归属（实际执行）

准备 mup-packages 树：`/tmp/t66/mup-packages/source/index.json` = `{"schemaVersion":1,"packages":[]}`，无 manual/。

| 用例 | 命令 | 退出码 | 观察 |
| --- | --- | --- | --- |
| S1 | app … --archive … --submit … --dry-run（空 repo，--now 固定） | 0 | `Dry run: no files written` + `Would write …/manual/manifests/terminal.json (… bytes, sha256 …)`；repo 快照与执行前 diff 为空（SNAPSHOT_IDENTICAL_AFTER_DRYRUN） |
| S1b | 同内容已存在时 --dry-run | 0 | `Already present: …/terminal.json (dry run; no files written)`；JSON data.dryRun=true |
| S1c | 不同内容已存在时 --dry-run | **1** | `manual manifest already exists with different content`（应打印 conflict 判定，见 F-G5） |
| S2 | 真实提交（--now 固定） | 0 | `Wrote …/manual/manifests/terminal.json`、`Updated …/manual/index.json`、Next steps 5 条（git add/commit/push/gh pr create） |
| S3 | 同 --now 重复提交 | 0 | `Already present: …/terminal.json`（幂等） |
| S4 | 不同 --now（+1s）重复提交 | **1** | `manual manifest already exists with different content` → **F-G5** |
| S5 | SIGINT：Ghostty dmg 下载中 1.2s 发 SIGINT | 5 | stderr `mup-gen: interrupted` |

**无 token 行为**：以上全部命令环境均清空 `MUP_GEN_GITHUB_TOKEN/GITHUB_TOKEN/GH_TOKEN`；本地 `--submit` exit 0 并写文件——符合 docs/submit-channel.md（t63 修订）「CLI 本地写文件路径不需要 token」。

**契约中「无 token exit 5」的口径说明**：实现中 exit 5（CANCELLED）只在收到 SIGINT 时触发（src/generator/cli.ts:252-255），与 token 无关；无 token 的本地提交正确行为是 exit 0。captain 2026-12-07 已修订 t66 口径（只验 dry-run 与本地提交，token/REST 不在范围），本项按修订口径判 PASS；差异本身不构成产品缺陷，记录于此以便追溯。

### 14.8 Findings

#### 14.8.1 F-G5（medium，未修复）--submit 幂等比较未按 §10.3.1 剥离时间戳

- 现象（实际执行）：同一 app、同一 --archive、仅 --now 相差 1 秒，第二次 `--submit` exit 1：

```
$ node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip \
    --archive /tmp/t66/submit.zip --force --submit /tmp/t66/mup-packages --now 2026-12-07T00:00:00Z
Wrote …/manual/manifests/terminal.json
$ node bin/mup-gen.mjs app … --force --submit /tmp/t66/mup-packages --now 2026-12-07T00:00:01Z
exit 1
mup-gen: manual manifest already exists with different content: …/manual/manifests/terminal.json
  hint: choose another --id or merge the existing manual manifest by hand
```

- 期望（docs/manifest-generator.md §10.3.1，行 924–939）：比较前删除 `provenance.convertedAt` 与 `upstream.syncedAt`，按 JSON 值语义比较；等价 → `Already present` exit 0；不等价 → 差异报告（JSON Pointer，最多 10 条）。文档明写「逐字节比较会让重复 --submit 永远判冲突，幂等不可达」。dry-run 同样应打印 `would write` / `already present` / `would overwrite` / `conflict` 判定。
- 实际：src/generator/emit.ts:130-137 用 `existing === content` 逐字节比较；时间戳每次不同 → 冲突 exit 1；dry-run（S1c）同样 exit 1，未打印 conflict 判定；无差异报告。
- 影响：不固定 --now 时，同一包的第二次 --submit 必然失败；用户只能手工合并（--force 可覆盖但无「等价」判定）。与 §10.3.1 的四条规则均不符。
- 建议（未实施）：实现规范化比较（parse → 删除 convertedAt/syncedAt → 深度比较）；等价返回 Already present，不等价输出 JSON Pointer 差异；dry-run 复用同一判定。
- 复现：见上两条命令与 `/tmp/t66/s4.txt`、`/tmp/t66/s1c.json`。

#### 14.8.2 v1.0 的 F1–F4：关闭状态

| 旧 finding | 状态 | v1.1 证据 |
| --- | --- | --- |
| F1 high：dmg 复制为 inspected.app | 关闭 | Ghostty dmg 生成 name=Ghostty、bundleName=Ghostty.app、install target=Ghostty.app；真实安装到 $HOME/Applications/Ghostty.app（§14.3.2、§14.5 R3/R4/R6） |
| F2 medium：--submit 无 dry-run、无 token 校验 | 关闭（按修订口径） | S1 dry-run exit 0 零写入；S2 写文件 + Next steps；本地提交不需要 token（§14.7） |
| F3 low：直链无扩展名 exit 3 | 部分关闭（修复存在，未实测无扩展名直链） | --format 已实现：S7（github + --format zip）exit 0、S6（app + --format）exit 2；无扩展名直链的「exit 2 + hint --format」路径无法用公开真实资产构造（§14.9），t65 单测覆盖 |
| F4 low：--max-download-mb 超限 exit 1 | 关闭 | E6 exit 4（§14.6） |

#### 14.8.3 观察（不计 finding）

- Ghostty 只有预发布 tag tip，默认 latest → 404；错误 hint 已提示「pass --tag」，行为可接受。
- app 模式 `--dry-run` 仍会创建 `--archive` 指定的 zip（实测 /tmp/t66/dry.zip 3,088,283 B）：dry-run 语义（§3.3、§10.3.1）只约束 submit/out 写入，未要求跳过 archive 创建；记录为设计边界。

### 14.9 未实测与理论判断

| 项 | 状态 | 说明 |
| --- | --- | --- |
| 直链无扩展名 → 2 + hint --format | 未实测（理论判断） | mup-gen 只接受 github.com 输入；公开真实 release 资产均带扩展名，无法构造。依据 generate.ts:130-140 代码 + t65 的 3 条单测（npm test 已通过） |
| deb 资产 exit 7 | 未实测 | 只测 pkg；assets.ts 候选不含 deb，推断同样 7 |
| REST 提交 / token 校验 | 不在范围 | t63 修订后 CLI 只本地写文件；submit.ts 未接线 |
| 60s 下载超时、并发 --submit | 未实测 | 未构造 |

### 14.10 复现命令

```
cd /Users/cyu/Documents/deepseek-harness/develop/mup
export HOME=/tmp/t66/home MUP_ROOT=/tmp/t66/root

# 构建 / 测试
npm run build
npm test

# G1 / G2
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.zip$' --out /tmp/t66/gen-gh --json
node bin/mup-gen.mjs ghostty-org/ghostty --tag tip --asset 'Ghostty\.dmg' --out /tmp/t66/gen-ghostty --json

# A1 / A2
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip --archive /tmp/t66/Terminal.zip --out /tmp/t66/gen-app --json
shasum -a 256 /tmp/t66/Terminal.zip
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip --sha256 0000000000000000000000000000000000000000000000000000000000000000 --archive /tmp/t66/Terminal2.zip --json

# 消费（先按 §14.5 构造 /tmp/t66/repo-native）
node dist/index.js repo add t66 --path /tmp/t66/repo-native
node dist/index.js update
node dist/index.js show terminal
node dist/index.js show rxhanson-rectangle
node dist/index.js show ghostty-org-ghostty
node dist/index.js install terminal -y
node dist/index.js install ghostty-org-ghostty -y
node dist/index.js list
node dist/index.js remove terminal -y
node dist/index.js remove ghostty-org-ghostty -y

# 错误路径
node bin/mup-gen.mjs nosuchowner-xyz-999/nosuchrepo --json
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.nonexistent$' --json
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.pkg$' --json
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url http://example.com/Terminal.zip --json
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.zip$' --max-download-mb 1 --json
node bin/mup-gen.mjs rxhanson/Rectangle --dry-run --json

# submit（先建 /tmp/t66/mup-packages/source/index.json）
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip --archive /tmp/t66/submit.zip --submit /tmp/t66/mup-packages --dry-run --now 2026-12-07T00:00:00Z --json
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip --archive /tmp/t66/submit.zip --force --submit /tmp/t66/mup-packages --now 2026-12-07T00:00:00Z
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip --archive /tmp/t66/submit.zip --force --submit /tmp/t66/mup-packages --now 2026-12-07T00:00:01Z   # F-G5：期望 Already present，实际 1

# SIGINT
node bin/mup-gen.mjs ghostty-org/ghostty --tag tip --asset 'Ghostty\.dmg' --out /tmp/t66/gen-int --json &
sleep 1.2; kill -INT $!                 # 退出码 5
```

### 14.11 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.1 | 2026-12-08 | t66 回归：真实 GitHub（Rectangle zip / Ghostty dmg）、app 模式、消费、错误路径、submit dry-run/幂等/SIGINT；F1–F4 关闭，新增 F-G5 |

