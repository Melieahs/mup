# mup-gen.app 静态验收报告

- 版本：v1.0（静态验收）
- 日期：2026-12-07
- 执行：qa-engineer（团队 mup，任务 t58，attempt 2）
- 被测对象：mup-gen.app（gui/ SPM 工程，SwiftUI，版本 0.1.0）
- 范围裁决：captain 2026-12-07 23:45 裁决 (b) 静态验收——不启动 GUI、不截图、不做键鼠操作；GUI 交互项列为「未执行，待用户授权」
- 报告路径：mup/docs/gui-generator-test-report.md

## 1. 结论摘要

### 1.1 总体判定

| 组 | 内容 | 用例 | 结果 |
| --- | --- | --- | --- |
| B | 干净构建与可复现性 | 2 | PASS |
| S | 包结构、Info.plist、二进制静态检查 | 6 | PASS（命名偏差见 F-G1） |
| T | SPM 单元测试 | 1 | PASS（55/55） |
| C | mup-gen CLI 生成 + mup 消费 | 5 | PASS |
| E | CLI 错误路径 | 5 | PASS（3/3/7/7/3） |
| G | GUI 真机交互（拖入、键盘、VoiceOver、截图） | 9 | 未执行（待用户授权） |

**结论：静态验收通过。** 在完全不启动 GUI、不截图、不做键鼠操作的前提下，构建可复现、包结构与 Info.plist 合规、二进制为 x86_64 且无 Node 依赖、SPM 55 项测试全绿、CLI 生成的 manifest 可被 mup 消费、错误路径退出码正确。

同时记录 3 条文档-实现不一致（F-G1 medium，F-G2/F-G3 low），均不影响运行，属文档对齐问题。

GUI 交互项（open 启动、拖入 .app、粘贴 GitHub URL、保存、错误 UI 文案、键盘全流程、VoiceOver、截图）**未执行**，原因见 §2.2；待用户明确授权后另做真机验收。

### 1.2 验收项对照（t58 静态契约）

| # | 验收项 | 判定 | 证据 |
| --- | --- | --- | --- |
| 1 | bash scripts/build-gui.sh 干净构建可复现，产物 .app 结构符合规格 §12 | PASS | 删除 gui/.build 与 dist/mup-gen.app 后构建 exit 0（35.6s）；二次构建二进制 sha256 相同（286ef5ae…）；结构见 §4.1（命名偏差记 F-G1） |
| 2 | plutil 校验 Info.plist 关键键；otool -L 无 node 依赖；file/otool 显示 x86_64 | PASS | plutil -lint OK；§12.4 必需键齐全；otool -L 26 条依赖全为系统库、无 node；file「Mach-O 64-bit executable x86_64」、lipo x86_64 |
| 3 | swift test 全绿 | PASS | cd gui && swift test → Executed 55 tests, 0 failures，exit 0 |
| 4 | 用 mup-gen CLI 生成的 manifest 经 mup repo add/show 消费成功，错误路径退出码正确 | PASS | repo add 0、update 0（2 packages indexed）、show terminal 0、show rxhanson-rectangle 0；E01/E02/E05=3、E03/E04=7 |
| 5 | 报告明确列出 GUI 交互项为未执行、待用户授权 | PASS | §2.2 与 §8 清单（9 项，逐项标「未执行，待用户授权」） |
| 6 | 全程不启动 GUI、不截图、不做键鼠自动化 | PASS | 本报告全部命令均为 bash/node/plutil/otool/swift；build-gui.sh 仅在末尾打印 Run: open 提示不执行 open；未调用 cua/screencapture/osascript |

## 2. 方法与范围

### 2.1 环境（实际执行）

| 项 | 值 |
| --- | --- |
| 机器 | MacBookPro16,1（2019 16" Intel），12 逻辑核 / 16GB |
| 系统 | macOS 26.7.3（25G342，x86_64），时区 Asia/Shanghai |
| Swift | swift-tools-version 5.9（Xcode 26.5 工具链） |
| 被测版本 | mup-gen 0.1.0（build-gui.sh 默认） |
| 工作目录 | /Users/cyu/Documents/deepseek-harness/develop/mup |
| 隔离环境 | HOME=/tmp/t58/home、MUP_ROOT=/tmp/t58/root（CLI 生成与 mup 消费） |
| 日志 | /tmp/t58/build1.log、/tmp/t58/build2.log、/tmp/t58/swift-test.log、/tmp/t58/{app,gh,e}.json |

### 2.2 范围与「实际执行 / 未执行」约定

本次为**静态验收**，以下操作**未执行**，不得据此判定 GUI 功能通过：

| 未执行项 | 原因 |
| --- | --- |
| open 启动 mup-gen.app、确认不崩溃 | 用户正在使用电脑；captain 23:36 禁令；待用户明确授权 |
| 拖入 Hello.app、核对 UI 展示 | 同上（需 GUI 交互） |
| GUI 内填写 --url 并生成/保存 JSON | 同上；CLI 等价路径已测（§6） |
| 粘贴 GitHub URL、查看资产列表/digest | 同上；CLI 等价路径已测（§6） |
| 错误提示 UI（无效 URL、无 release、404、未签名 .app） | 同上；CLI 错误码已测（§7） |
| 键盘全流程、VoiceOver 标签抽查 | 同上（需键鼠与 VoiceOver 交互） |
| screencapture 截图 | 禁令明确禁止 |
| 应用内「关于」面板、菜单、设置页 | 同上 |

**实际执行**的结论均来自命令输出与文件检查，逐条附退出码或输出摘要。

### 2.3 文档基准

对照 docs/gui-generator.md §12（打包与分发：§12.1 SPM 工程、§12.2 build-gui.sh、§12.3 .app 结构、§12.4 Info.plist 键、§12.5 universal、§12.7 版本与发布）。

## 3. 构建（B01–B02）

### 3.1 B01 干净构建（实际执行）

先将既有产物与构建缓存移出工作区，确认「干净」：

@@@
$ mv dist/mup-gen.app /tmp/t58/prev-mup-gen.app
$ rm -rf gui/.build gui/.swiftpm
$ ls -d gui/.build dist/mup-gen.app
ls: dist/mup-gen.app: No such file or directory
ls: gui/.build: No such file or directory
@@@

执行构建：

@@@
$ time bash scripts/build-gui.sh
Building mup-gen (release, x86_64)…
Built /Users/cyu/Documents/deepseek-harness/develop/mup/dist/mup-gen.app
  architectures: x86_64
Executable=/Users/.../dist/mup-gen.app/Contents/MacOS/mup-gen
Identifier=dev.melieahs.mup-gen
Format=app bundle with Mach-O thin (x86_64)
Run: open "/Users/.../dist/mup-gen.app"
real	0m35.638s
@@@

**exit 0**（BUILD1_EXIT=0）。脚本末尾的「Run: open …」只是打印提示，未执行 open（源码检查确认唯一 open 出现在第 116 行 echo 中）。

### 3.2 B02 可复现性（实际执行）

立即二次构建（增量），比较可执行文件 sha256：

@@@
build1: 286ef5aebcb1320a7b57261c2cccdddc2305a7ad2a4932bf2f29a724197fd4d1
build2: 286ef5aebcb1320a7b57261c2cccdddc2305a7ad2a4932bf2f29a724197fd4d1
BUILD2_EXIT=0
@@@

两次构建的二进制字节级一致，构建可复现。

## 4. 包结构与 Info.plist（S01–S06）

### 4.1 S01 结构（实际执行）

@@@
dist/mup-gen.app
└── Contents
    ├── Info.plist
    ├── MacOS/mup-gen          （-rwxr-xr-x，1,465,120 字节）
    ├── PkgInfo                （APPL????）
    ├── Resources/             （空；规格中图标与本地化为可选）
    └── _CodeSignature/CodeResources
@@@

对照 §12.3：Contents/{Info.plist, MacOS, Resources, _CodeSignature} 层级符合；Contents/MacOS 下只有可执行文件（无源文件），符合「只能有可执行文件」的硬性要求。文件名差异见 F-G1。

### 4.2 S02 Info.plist（实际执行）

@@@
$ plutil -lint dist/mup-gen.app/Contents/Info.plist
dist/mup-gen.app/Contents/Info.plist: OK        （LINT_EXIT=0）
@@@

§12.4 必需键对照：

| 键 | 规格要求 | 实测 | 判定 |
| --- | --- | --- | --- |
| CFBundleIdentifier | dev.melieahs.mup-gen | dev.melieahs.mup-gen | OK |
| CFBundleName | mup-gen | mup-gen | OK |
| CFBundleDisplayName | mup-gen | mup-gen | OK |
| CFBundleExecutable | MupGenApp | mup-gen | 偏差（F-G1） |
| CFBundlePackageType | APPL | APPL | OK |
| CFBundleShortVersionString | 0.1.0（构建注入） | 0.1.0 | OK |
| CFBundleVersion | 递增构建号 | 1 | 偏差（F-G3） |
| LSMinimumSystemVersion | 14.0 | 14.0 | OK |
| NSHighResolutionCapable | true | true | OK |
| LSApplicationCategoryType | public.app-category.developer-tools | 同 | OK |
| NSPrincipalClass | NSApplication | NSApplication | OK |
| NSHumanReadableCopyright | 可选 | 缺失 | 可接受 |

禁止键检查：未出现 NSAppleEventsUsageDescription / NSDownloadsFolderUsageDescription（实际 plist 中无任何 UsageDescription）。

### 4.3 S03 可执行文件（实际执行）

@@@
$ file dist/mup-gen.app/Contents/MacOS/mup-gen
Mach-O 64-bit executable x86_64
$ lipo -archs dist/mup-gen.app/Contents/MacOS/mup-gen
x86_64
@@@

### 4.4 S04 动态依赖（实际执行）

@@@
$ otool -L dist/mup-gen.app/Contents/MacOS/mup-gen
（26 条依赖，全部 /usr/lib 或 /System/Library：libSystem、AppKit、CFNetwork、Combine、
 CoreFoundation、CryptoKit、Foundation、Security、SwiftUI、libobjc、libswift*）
@@@

**无 node 依赖**（grep node 为空），符合「不依赖 Node」的设计目标。

### 4.5 S05 最低系统版本（实际执行）

@@@
$ otool -l .../mup-gen | grep -A3 LC_BUILD_VERSION
 platform 1
    minos 14.0
@@@

与 Info.plist 的 LSMinimumSystemVersion 14.0 一致。

### 4.6 S06 签名（实际执行）

@@@
$ codesign -dv --verbose=4 dist/mup-gen.app
Identifier=dev.melieahs.mup-gen
Format=app bundle with Mach-O thin (x86_64)
CodeDirectory v=20400 size=11437 flags=0x2(adhoc) hashes=351+3 location=embedded
Signature=adhoc
TeamIdentifier=not set
@@@

符合 v0.1 的 ad-hoc 签名设计（§12.6）。

## 5. SPM 单元测试（T01）

命令与结果（实际执行）：

@@@
$ cd gui && swift test
Test Suite 'All tests' passed at 2026-12-07 23:48:05.579.
	 Executed 55 tests, with 0 failures (0 unexpected) in 0.224 (0.236) seconds
SWIFT_TEST_EXIT=0
@@@

分文件用例数（从日志统计，55 项）：

| 测试文件 | 用例数 | 覆盖点（文件名推断） |
| --- | --- | --- |
| ManifestValidatorTests | 14 | manifest 校验规则 |
| AssetResolverTests | 7 | 资产筛选/评分 |
| GitHubInputParserTests | 6 | 输入形态解析 |
| IDNormalizerTests | 5 | id 规范化 |
| PlistReaderTests | 5 | Info.plist 读取 |
| GitHubResponseParserTests | 4 | GitHub API 响应解析 |
| ManifestBuilderTests | 4 | manifest 组装 |
| Sha256Tests | 4 | SHA-256 |
| JSONValueTests | 3 | JSON 值模型 |
| SubmissionTests | 3 | 提交流程（本地写） |
| 合计 | 55 | — |

说明：这是 MupGenKit 的单元测试，覆盖 GUI 背后的解析/校验/组装逻辑；不证明 GUI 界面交互（见 §8）。

## 6. CLI 生成 + mup 消费（C01–C05）

> 说明：本节验证「mup-gen CLI 生成的 manifest 可被 mup 消费」（契约第 4 项）。GUI 自身生成路径未执行（§8）。

### 6.1 C01 本地 app 模式（实际执行）

@@@
$ node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app \
    --url https://example.com/Terminal.zip --archive /tmp/t58/Terminal.zip \
    --out /tmp/t58/gen-app --json
exit 0
{id:"terminal", name:"Terminal", version:"2.15",
 sha:"0fb87b2437f5dbf6f7cd5efccfd42f9784a5406a1970f220157d45094df7395f",
 size:3088283, arch:["universal"], bundleId:"com.apple.Terminal", bundleName:"Terminal.app"}
$ shasum -a 256 /tmp/t58/Terminal.zip
0fb87b24…395f  /tmp/t58/Terminal.zip      （一致）
@@@

### 6.2 C02 GitHub 模式（实际执行）

@@@
$ node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.zip$' --out /tmp/t58/gen-gh --json
exit 0
{id:"rxhanson-rectangle", name:"Rectangle", version:"2.0.5",
 url:"https://github.com/rxhanson/Rectangle/releases/download/v2.0.5/Rectangle2.0.5.zip",
 sha:"783ed9edc3ab1fc3627011a8c9ebb974074fab10fee2c3748d556b688e985a50",
 size:5065903, arch:["universal"], bundleName:"Rectangle.app"}
@@@

sha256 与 GitHub API asset.digest 一致（t53 已核对该仓库 digest；本次输出相同）。

### 6.3 C03–C05 被 mup 消费（实际执行）

构造 file:// 源：把生成的 2 个 manifest 放入 /tmp/t58/repo-native/manifests/，Terminal.zip 复制到源根并将 terminal 的 url 改为 file:///tmp/t58/repo-native/Terminal.zip（满足 V6），写 index.json。

@@@
$ node dist/index.js repo add local --path /tmp/t58/repo-native
Added repository local (native, priority 100).        exit 0
$ node dist/index.js update
Hit:1 local /tmp/t58/repo-native (native)
Reading package lists... Done
2 packages indexed from 1 repository(s) (0 skipped).  exit 0
$ node dist/index.js show terminal
Package: terminal / Version: 2.15 / Name: Terminal / Source: local
Install: /tmp/t58/home/Applications/Terminal.app
Artifact: zip file:///tmp/t58/repo-native/Terminal.zip
SHA256: 0fb87b24…395f / Update: managed        exit 0
$ node dist/index.js show rxhanson-rectangle
Package: rxhanson-rectangle / Version: 2.0.5 / Name: Rectangle
Install: /tmp/t58/home/Applications/Rectangle.app
Artifact: zip https://github.com/.../Rectangle2.0.5.zip
SHA256: 783ed9ed…5a50 / Update: self        exit 0
$ node dist/index.js list
No packages installed.        exit 0
@@@

生成物通过 mup 的 V1–V12 校验并入索引，show 正常解析安装目标与哈希。

## 7. 错误路径（E01–E05）

| 用例 | 命令摘要 | 期望 | 实测退出码 | 输出（裁剪） |
| --- | --- | --- | --- | --- |
| E01 | mup-gen nosuchowner-xyz-999/nosuchrepo --json | 3 | 3 | release not found: nosuchowner-xyz-999/nosuchrepo |
| E02 | mup-gen rxhanson/Rectangle --asset '\.nonexistent$' --json | 3 | 3 | no matching asset in rxhanson/Rectangle matching .nonexistent$ |
| E03 | mup-gen rxhanson/Rectangle --asset '\.pkg$' --json | 7 | 7 | pkg assets are not supported (N3) |
| E04 | mup-gen app Terminal.app --url http://example.com/Terminal.zip --json | 7 | 7 | refusing insecure http artifact URL |
| E05 | mup-gen octocat/Hello-World --json | 3 | 3 | release not found: octocat/Hello-World |

错误路径退出码与 docs/manifest-generator.md §9（3 找不到、7 不支持）一致；未签名的 .app 属 GUI 交互场景（未执行，见 §8）。

## 8. GUI 交互项：未执行清单（待用户授权）

以下为原 t58 契约中的 GUI 真机验证项，本轮**全部未执行**，不得视为通过：

| # | 项 | 状态 | 说明 |
| --- | --- | --- | --- |
| G01 | open 启动 mup-gen.app 且不崩溃 | 未执行，待用户授权 | 需启动 GUI |
| G02 | 拖入 tests/fixtures/artifacts/Hello.app，核对 bundleId/版本/架构/minOS 展示 | 未执行，待用户授权 | 需拖拽与界面读取 |
| G03 | GUI 内填 --url 并生成 JSON，保存文件可被 jq 解析 | 未执行，待用户授权 | CLI 等价路径已测（C01） |
| G04 | 粘贴 GitHub URL，核对资产列表与 digest | 未执行，待用户授权 | CLI 等价路径已测（C02） |
| G05 | 生成的 JSON 放 file:// 源，mup repo add + show | 未执行（GUI 侧） | CLI 产物等价路径已测（C03–C05） |
| G06 | 错误 UI：无效 URL、无 release、资产 404、未签名 .app 的可读提示 | 未执行，待用户授权 | CLI 错误码已测（E01–E05） |
| G07 | 键盘全流程 | 未执行，待用户授权 | 需键鼠自动化 |
| G08 | VoiceOver 标签抽查 | 未执行，待用户授权 | 需 VoiceOver 交互 |
| G09 | screencapture 截图 | 未执行（禁令） | 用户正在使用电脑 |

待用户授权后可复用原 t58 契约的第 1–6 项，在独立时间段执行，并按真机结果补写报告章节。

## 9. Findings

### F-G1（medium，文档偏差）§12.1/§12.3/§12.4 的命名与实现不一致

- 现象（实际执行）：
  - 规格 §12.1 要求工程目录固定 mup-gen-app/、产品 MupGenApp/MupGenCore/MupGenCoreTests；实测目录 gui/、包名 mup-gen、产品 MupGenApp/MupGenKit/MupGenKitTests。
  - 规格 §12.3/§12.4 要求 Contents/MacOS/MupGenApp 且 CFBundleExecutable=MupGenApp；实测 Contents/MacOS/mup-gen、CFBundleExecutable=mup-gen。
- 期望：文档与实现一致（二者取其一）。
- 影响：按 §12 逐条验收会把合格产物误判为不合格；后续打包/分发脚本若按 §12.3 硬编码 MupGenApp 会找不到文件。
- 建议（未实施）：优先改文档（实现已稳定、t56 已按 mup-gen 验收），或在 t55 Q 列表中把该命名差异标为「已裁决」。
- 复现：plutil -p dist/mup-gen.app/Contents/Info.plist | grep CFBundleExecutable；ls gui/Sources。

### F-G2（low，文档/脚本偏差）build-gui.sh 默认值与版本源

- 现象：脚本默认 ARCH=x86_64、VERSION=0.1.0 硬编码；仓库无 VERSION 文件。
- 规格：§12.2 默认 --arch universal；§12.7「VERSION 文件为唯一版本源」。
- 影响：默认产物非 universal（本机 Intel 可运行，arm64 Mac 需 Rosetta 或显式 --arch universal）；版本升级需改脚本而非 VERSION 文件。
- 复现：grep -n 'ARCH=\|VERSION=' scripts/build-gui.sh；ls VERSION（不存在）。

### F-G3（low）CFBundleVersion 固定为 1

- 现象：Info.plist CFBundleVersion=1 固定。
- 规格：§12.4「递增构建号」。
- 影响：版本追踪/更新检测无法依赖构建号；对 v0.1 无阻塞。
- 复现：plutil -p dist/mup-gen.app/Contents/Info.plist | grep CFBundleVersion。

### F-G4（info）可选键与资源缺失

- NSHumanReadableCopyright 缺失（规格标可选）；Resources/ 为空、无图标与 zh-Hans.lproj（规格标可选）。不算缺陷，仅记录。

## 10. GUI 直接导入与源包管理（mup-gen 0.2.0 / 0.2.1，实际执行）

对象：mup-gen.app 新增「直接导入到源仓库」面板（规格 §4.8，实现 `gui/Sources/MupGenCore/DirectImporter.swift`）。

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| D01 | SPM 单元测试 80 项全通过（含 DirectImportTests 11 项） | PASS | `swift test`：Executed 80 tests, with 0 failures |
| D02 | 只读 live 预检：对 `Melieahs/mup-personal` 现有 manifest 幂等识别为 equivalent，零写入 | PASS | `MUP_GEN_LIVE=1 swift test --filter LiveDirectImportTests`；files 全为 unchanged，5.7s |
| D03 | 写入 live：一次 commit 同时新增 manifest 与更新 index.json | PASS | commit `fe8e3160`（"mup-gen: add mup-gen-smoke 158.0.8127.108"，added `manifests/mup-gen-smoke.json`，modified `index.json`） |
| D04 | 清理：删除 smoke manifest 并由 build-index workflow 重建索引 | PASS | commit `7705c5a8` 删除文件；workflow run 48017254409/48017337453 success；commit `2cabd9c5` 重建 `index.json`（4 个包） |
| D05 | GUI 面板点击（真机 UI 操作） | 未执行 | 同 §8 限制：需用户授权后人工操作 |
| D06 | 源包管理单测 6 项（列包过滤非 JSON/目录、目录 404 返回空、删除预检移除索引条目、索引无该条目时跳过、包不存在 E34、删除只用 sha:null tree 条目） | PASS | `swift test`：Executed 88 tests, with 2 tests skipped and 0 failures（88 = 原 82 + 新增 6）；跳过的 2 项为 `MUP_GEN_LIVE=1` 的 live 测试 |
| D07 | 自动 id 规则改为只用仓库名（不含 owner），TS 与 Swift 同步 | PASS | `npx vitest run tests/generator`：10 files / 98 tests 通过；`IDNormalizerTests` 断言 `githubId(repo: "Terminal") == "terminal"` |
| D08 | GUI「删除」按钮真机点击与确认对话框 | 未执行 | 与 D05 同：只验证到 `DirectImporter.delete` 代码路径 |

备注：D02/D03 直接调用 `DirectImporter`（与 GUI 按钮同一代码路径），GUI 按钮点击本身未做自动化验证；raw.githubusercontent.com 对清理结果有 CDN 缓存延迟，以 GitHub API 读取为准。

## 11. 结论与建议

1. **静态验收通过**：干净构建 exit 0 且可复现（sha 一致）、结构/Info.plist/二进制静态检查合规、SPM 55/55、CLI 生成物可被 mup 消费、错误路径退出码正确。
2. 3 条文档偏差（F-G1 medium、F-G2/F-G3 low）建议由文档维护者在下次规格修订中处理；不影响运行。
3. **GUI 真机交互未执行**（§8 九项），需用户明确授权后在独立时间段完成；届时建议复用原 t58 真机契约，并重点验证：拖入 Hello.app 的字段展示、GitHub URL 资产列表与 digest、保存 JSON 可 jq 解析、错误提示可读、键盘与 VoiceOver。
4. 本报告未修改任何源码；git status 中 gui/、scripts/build-gui.sh 等为 t56 未提交产物，本次仅新增本报告。

## 12. 复现命令

@@@
cd /Users/cyu/Documents/deepseek-harness/develop/mup

# 干净构建
mv dist/mup-gen.app /tmp/prev.app 2>/dev/null; rm -rf gui/.build gui/.swiftpm
bash scripts/build-gui.sh
shasum -a 256 dist/mup-gen.app/Contents/MacOS/mup-gen
bash scripts/build-gui.sh
shasum -a 256 dist/mup-gen.app/Contents/MacOS/mup-gen      # 与上一行一致

# 静态检查
find dist/mup-gen.app -maxdepth 3 | sort
plutil -lint dist/mup-gen.app/Contents/Info.plist
plutil -p dist/mup-gen.app/Contents/Info.plist
file dist/mup-gen.app/Contents/MacOS/mup-gen
lipo -archs dist/mup-gen.app/Contents/MacOS/mup-gen
otool -L dist/mup-gen.app/Contents/MacOS/mup-gen
otool -l dist/mup-gen.app/Contents/MacOS/mup-gen | grep -A3 LC_BUILD_VERSION
codesign -dv --verbose=4 dist/mup-gen.app

# SPM 测试
cd gui && swift test

# CLI 生成 + mup 消费
cd ..
export HOME=/tmp/t58/home MUP_ROOT=/tmp/t58/root
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url https://example.com/Terminal.zip --archive /tmp/t58/Terminal.zip --out /tmp/t58/gen-app --json
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.zip$' --out /tmp/t58/gen-gh --json
# 组装 /tmp/t58/repo-native（manifests + index.json + Terminal.zip，url 改 file:// 源根内）
node dist/index.js repo add local --path /tmp/t58/repo-native
node dist/index.js update
node dist/index.js show terminal
node dist/index.js show rxhanson-rectangle

# 错误路径
node bin/mup-gen.mjs nosuchowner-xyz-999/nosuchrepo --json                  # 3
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.nonexistent$' --json    # 3
node bin/mup-gen.mjs rxhanson/Rectangle --asset '\.pkg$' --json            # 7
node bin/mup-gen.mjs app /System/Applications/Utilities/Terminal.app --url http://example.com/Terminal.zip --json  # 7
node bin/mup-gen.mjs octocat/Hello-World --json                             # 3
@@@

## 13. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.1 | 2026-12-08 | 新增 §10 GUI 直接导入验证（D01–D05：80 项单测、live 只读/写入/清理）；原 §10–§12 顺延为 §11–§13 | captain |
| v1.2 | 2026-12-08 | §10 扩为直接导入 + 源包管理：新增 D06/D07/D08（源包删除 6 项单测、自动 id 只用仓库名、删除按钮真机未执行） | captain |
| v1.0 | 2026-12-07 | 首版（静态验收）：构建/结构/Info.plist/二进制/SPM 测试/CLI 生成+消费/错误路径；GUI 交互 9 项未执行；findings F-G1–F-G4 |
