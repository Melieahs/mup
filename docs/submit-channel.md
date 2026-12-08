# 官方源提交通道（mup-packages manual/）

> 状态：v1.1（t51 初稿、t63 修订）。本文定义 mup 人工提交 manifest 到官方源的通道：仓库约定、
> 合并优先级、CI 合并步骤、mup-gen 的 GitHub REST 提交路径与 PR 流程。
> **REST 提交路径（`src/generator/submit.ts`）当前挂起、未接线**，见 §3.5。
> 上游仓库文档：https://github.com/Melieahs/mup-packages/blob/main/manual/README.md

## 0. 背景

官方源 `Melieahs/mup-packages` 的 `source/` 由 `sync-casks` 工作流每日从 Homebrew
Cask JSON 全量重建（见 docs/official-source.md）。直接改 `source/` 里的任何文件都会
在下一次构建时被覆盖。人工维护的包因此走独立的 `manual/` 目录：它在构建时叠加到
转换产物之上，不会被 CI 清理或覆盖。

## 1. manual/ 通道约定（mup-packages 仓库）

```
manual/
  README.md            # 通道说明（上游仓库已建）
  manifests/<id>.json  # 手写或 mup-gen 生成的 manifest，必须通过 mup schema 校验（V1-V11 阻断，V12 warning）
  index.json           # 可选；存在时其条目在构建时与自动转换结果合并
```

- 文件名必须等于包 id：`manual/manifests/<id>.json`（校验规则 V3）。
- manifest 必须通过 `core.checkManifest`（JSON schema + V1-V11 阻断；V12 `os.min` 为 warning 不阻断，见 §5.1）。
- `manual/index.json` 是可选元数据；`mup-gen --submit` 在其**已存在**时更新对应
  条目（id/name/version/manifest 路径），不存在时不创建——目录扫描即可工作。

## 2. 合并优先级与 CI 构建步骤

**优先级：manual 同 id 覆盖自动转换结果；manual 独有的 id 直接进入官方源。**
被 manual 覆盖的包在 `source/conversion-report.json` 中标注来源为 `manual`。

`sync-casks` 工作流的构建顺序（设计态；workflow 变更由维护者手工推送）：

```
1. node scripts/build-source.mjs --casks --output source ...   # 转换产物（每日重建）
2. node scripts/merge-manual.mjs --source source --manual manual [--arch x86_64] [--macos 26]   # 叠加 manual/
3. git diff 检查（source/ 与 manual/ 变化）→ 单次提交或跳过
```

注意：`scripts/build-source.mjs` 本身不读 manual/ ——合并是独立步骤
（`scripts/merge-manual.mjs`，见 §5），便于失败隔离与单独回滚（git revert）。
`merge-manual.mjs` 是 mup 仓库内的参考实现，不在 mup-packages 仓库执行改动；
CI 侧按 §2 顺序调用它。

## 3. mup-gen 的提交路径（GitHub REST）

`src/generator/submit.ts` 提供 `submitManual(manifest, options, deps)`：把一个已生成的
manifest 以**单 commit** 推送到 `manual/`，并创建 Pull Request。不依赖 git 客户端，
全部走 REST API（`https://api.github.com`）。

【状态】该模块当前**挂起、未接线**：CLI 与 GUI 都没有调用它，接线前有两项必修
（§3.5）。本节其余内容描述的是设计与库级行为，不是已交付的用户入口。

### 3.1 token 三级来源

1. 环境变量 `MUP_GITHUB_TOKEN`；
2. `~/.mup/credentials.json` 的 `{"github": {"token": "..."}}`；
3. 都没有 → `MupError` 退出码 **5**，提示设置 token（不产生任何网络写入）。

### 3.2 流程与原子性

```
1. 本地校验 V1-V9（validateForEmit；传入 osVersion 时 V12 降级为 warning）——
   非法 manifest 永不上传（覆盖范围见 §5.1）；
2. --dry-run：只打印将提交的文件与目标分支，不发任何网络请求；
3. 真实提交必须显式 -y（缺省拒绝，退出码 5）；
4. 单次 commit：blobs → tree（base_tree=父提交树）→ commit → ref
   （新分支 POST /git/refs；已有分支 PATCH /git/refs/heads/<branch>）；
   manifest 与（存在时的）manual/index.json 条目在同一个 commit 中；
5. 一个 PR：POST /pulls；422 时查找既有 open PR 并复用其链接。
```

失败语义：任何一步失败即抛 `MupError`；因为 ref 更新是最后一步写操作，失败不会
留下半成品 commit/PR（最坏情况：blob/tree 是无引用对象，会被 GitHub GC）。
ref 更新成功而 PR 创建失败时，分支已存在、commit 完整——重跑幂等：
同内容 manifest 会命中 `alreadyPresent` / 422 复用既有 PR。

### 3.3 幂等与冲突

- base 分支上已存在同 id 且**字节相同**的 manual manifest → `alreadyPresent`，不再提交
  （注意：当前按字节比较且未剥离时间戳，重跑必判冲突；接线前须按 §3.5 必修项 1 改为规范化比较）；
- 同 id 但内容不同 → 退出码 1（`RUNTIME`），提示手工合并或换 `--id`；
- 目标分支已存在 → 在其上追加 commit（不 force）。

### 3.4 退出码（submitManual / MupError.code）

| 退出码 | 含义 |
| --- | --- |
| 0 | 提交成功、PR 已创建（或 alreadyPresent、dry-run） |
| 1 | GitHub API 网络错误 / HTTP 非 2xx / manual manifest 冲突 |
| 3 | base 分支不存在（NOT_FOUND） |
| 5 | 无 token；或未带 -y 的真实提交（CANCELLED） |
| 1（V12 除外） | 本地校验失败（非法 manifest，从未上传） |

### 3.5 接线状态

**GUI 直接导入：已接线（mup-gen.app 0.2.0，2026-12-08）。** `DirectImporter`（Swift，GUI 用）走同一套 Git Data API 直推：blob → tree（`base_tree`）→ commit → PATCH ref（`force:false`）；目标 `owner/repo`、分支、目录均可在界面配置，默认 `Melieahs/mup-personal` / `main` / `manifests`；索引路径按目录推导；等价 manifest 零写入；不建分支、不开 PR。详见 `docs/gui-generator.md` §4.8。

**`pushSource`：已接线（`mup-gen --push`，2026-12-08）。** 逐项对应原必修项：

| 原必修项 | 落地 |
| --- | --- |
| 幂等比较前剥离时间戳 | `pushSource` 用 `compareManifestText`（`src/generator/emit.ts`，内部 `stripVolatileTimestamps`）比较远端文件与本次序列化结果；等价且未 `--force` → `alreadyPresent`，退出 0 且不写远端 |
| 序列化字节对齐 | manifest 与 index 的 blob 都经 `serializeManifest`/固定字段拼装后 base64；与本地 `--submit` 写出的字节一致 |

行为差异（相对 `submitManual`）：不建分支、不开 PR，直接 PATCH 目标分支 ref（`force:false`）；
manifest 默认落 `manifests/`，索引是其上级 `index.json`（`--no-index` 可跳过）；
测试 `tests/generator/push.test.ts`（9 项）。

**`submitManual`（PR 到 `manual/`）：仍挂起，未接线。** `src/generator/submit.ts` 中它没有调用方：

- `mup-gen --submit <repo-root>`（t50）走**本地写文件 + 打印 git 命令**（§3.6），
  覆盖了主用例——官方源就是仓库内的 `manual/` 目录，本地写 + 一次 `git push` 即可；
- GUI 客户端是 Swift 实现，不能复用这份 TypeScript 模块，走自己的 GitHub API 提交；
- 因此 PR 路径没有使用者，模块保留（不删除）但不接线，避免维护两套等价实现。

证据（2026-12-08）：`grep -rn "submitManual" src scripts tests` 只命中
`src/generator/submit.ts` 的定义与 `tests/generator/submit.test.ts` 的库级单测；
`src/generator/cli.ts` 的 `--submit` 分支只调用本地写的 `submitManifest`，
`--push` 分支调用 `pushSource`。

未接线前的库用法（仅供单测与设计验证，不是受支持的用户入口）：

```ts
import { submitManual } from "./generator/submit.js";
const result = await submitManual(manifest, { dryRun: false, yes: true }, deps);
console.log(result.prUrl);
```

### 3.6 本地 checkout 流程（备用路径）

不使用 REST 时，可沿用 t50 的本地写文件 + 手工 git 流程（manual/README.md）：

```
mup-gen --submit <mup-packages-checkout>   # 写 manual/manifests/<id>.json + manual/index.json
cd <mup-packages-checkout>
git checkout -b <branch>                    # 见下方分支名口径
git add manual/
git commit -m "<commit message>"
git push origin HEAD:<branch>
gh pr create --title "<commit message>" --body "Generated by mup-gen"
```

分支名与提交信息按新建/覆盖两种场景取模板：

| 场景 | 分支名 | 提交信息与 PR 标题 |
| --- | --- | --- |
| 首次提交（`manual/manifests/<id>.json` 不存在） | `manual/<id>` | `manual: add <id> <version>` |
| 覆盖更新（已存在且内容不同，需带 `--force`） | `manual/<id>-<yyyyMMddHHmm>` | `manual: update <id> <version>` |

【必须】覆盖已有 manifest 一律走 PR（不做直推 `main`），由人工复核；带时间戳的分支名
避免与上次提交的同名分支冲突（同名分支历史不同会导致 `git push` 非快进而失败）。

两条路径（本地写文件与 §3.5 的 REST）产出等价：都只包含 manual/ 下文件，都走 PR 到 main。

## 4. PR 审查与合并规则

- PR 标题约定 `manual: add <id> <version>`（新建）或 `manual: update <id> <version>`（覆盖更新）；
  覆盖一律走 PR，不做直推 `main`。
- CI 对 PR 运行 `merge-manual.mjs --source <fresh build> --manual manual`，
  退出码 0（全部 manifest 过 V1-V11；V12 仅 warning，见 §5.1）方可合并。
- 合并到 main 后，下一次每日构建把 manual 内容叠加进 source/ 并发布到官方源。

## 5. scripts/merge-manual.mjs（CI 参考实现）

```
node scripts/merge-manual.mjs --source <buildDir> --manual <manualDir> [--report <file>] [--arch <arch>] [--macos <major>]
```

- 读取 `<manualDir>/manifests/*.json`（按文件名排序；`.gitkeep` 等非 .json 忽略）；
- 每个 manifest 过 `dist/core` 的 `checkManifest`，**安装期**
  （`phase: 'install'`，`--arch` 默认 `x86_64`，`--macos` 默认 `26`；含 V3 文件名/id 匹配）：
  schema + V1-V11 阻断，V12（`os.min` 高于宿主）降级为 warning 不阻断（见 §5.1）；
- 校验通过：覆盖 `<buildDir>/manifests/<id>.json`，并同步 `index.json` 中该 id 条目的
  `name`/`version`/`manifest` 路径与 `download`（主 artifact format 非 app/pkg 时），
  独有 id 追加条目并按 id 排序；index 中无关条目保持不动；
- 校验失败（V1-V11 任一）：跳过并记入 report；**任一跳过 → 退出码 2**，CI 不得发布
  部分合并的 source；
- `manual/index.json` 不参与合并（可选元数据，见 §1）；
- `--report <file>` 写 JSON：`{ merged: [{id, replaced, file}], skipped: [{id, file, reason}],
  warnings: [{id, file, reason}], sourceIndex }`；
- 汇总行：`merge-manual: merged=N skipped=N warnings=N source=... manual=...`。

退出码：0 成功（含无事可做）；1 用法错误或 dist 缺失（先 `npm run build`）；
2 有 manifest 校验失败（V1-V11）。

### 5.1 校验覆盖范围（V1-V11 阻断 + V12 warning）

`merge-manual.mjs` 以**安装期**参数调用 `core.checkManifest`（`scripts/merge-manual.mjs`：
`phase: 'install'`，`hostArch: --arch`（默认 `x86_64`），`osVersion: --macos`（默认 `26`））。
`checkManifest` 只在 `phase === "install"` 时执行 V10/V11/V12
（`src/core/manifest.ts:217`），CI 合并对它们的处理：

| 规则 | CI 合并是否执行 | 结果 |
| --- | --- | --- |
| V1-V9 | 是（含 V2 JSON schema、V3 文件名与 id 一致、V9 路径安全） | 失败 → skipped，退出码 2 |
| V10（pkg 不支持） | 是 | 失败 → skipped，退出码 2 |
| V11（架构 / `hostArch`） | 是 | 失败 → skipped，退出码 2 |
| V12（`os.min` 高于宿主） | 是 | **warning**：记入 `report.warnings`，manifest 仍合并，退出码不变 |

V12 之所以降级为 warning：目标机器版本高于 CI 构建机的 `os.min` 只是兼容性提示，
不应阻断发布；与客户端安装期语义一致（install 期 V12 也是可继续的提示）。
CLI 侧仍可用 `--arch` / `--macos` 调整判定基线（如 `--arch arm64 --macos 27`）。

## 6. 测试覆盖

`tests/generator/submit.test.ts`：dry-run 无网络调用；无 token → 退出 5；
缺 -y → 退出 5；mock GitHub API 成功路径（blob→tree→commit→ref→PR 顺序与 payload）；
alreadyPresent 幂等；同 id 不同内容 → 退出 1；非法 manifest 从不发起网络请求；
manual/index.json 存在时同 commit 更新；分支已存在时 PATCH refs；
merge-manual.mjs 覆盖/独有 id/校验失败退出 2/空 manual 目录；
`tests/scripts/merge-manual-install.test.ts`：V11 架构不匹配退出 2 且不落盘、
`--arch` 匹配后合并且 V12 记入 warnings 不阻断、默认 `--arch x86_64`/`--macos 26`
与 `--macos 27` 关闭 warning。

## 7. 边界（out of scope）

- `scripts/merge-manual.mjs` 不修改 mup-packages 仓库本体；sync-casks workflow 的
  合并步骤接线由维护者手工推送（docs/official-source.md §5）。
- `mup-gen --submit` 的 REST 路径接线已判为**挂起**（无调用方，§3.5），不在当前范围。
- manual 通道不做签名（P2：签名/Gatekeeper 强制校验）。

## 8. 待确认

| 编号 | 问题 | 现状 | 建议 |
| --- | --- | --- | --- |
| Q1 | ~~`merge-manual.mjs` 只执行 V1-V9~~（已裁决并实施，t64） | 已传 `phase: "install"` + `--arch`/`--macos`；V1-V11 阻断、V12 转 warning（§5.1） | 已完成，无待办 |
| Q2 | REST 路径若将来接线，分支名与覆盖策略是否沿用 §3.6 的双模板 | 未实现 | 沿用：新建 `manual/<id>`、覆盖 `manual/<id>-<yyyyMMddHHmm>`，覆盖一律走 PR |

## 9. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.3 | 2026-12-08 | GUI 直接导入接线（mup-gen.app 0.2.0，`DirectImporter`）：§3.5 增补直接导入通道（可配置仓库/分支/目录、索引路径推导、等价零写入、不开 PR） | captain |
| v1.2 | 2026-12-07 | t64：merge-manual 增加 `--arch`（默认 x86_64）/`--macos`（默认 26）并以 `phase: 'install'` 调 `checkManifest`——V10/V11 生效阻断（退出码 2），V12 `os.min` 降级为 warning 记入 `report.warnings` 不阻断；§1/§2/§4/§5 措辞从 V1-V9（实际）改为 V1-V11+V12 warning（实际）；§6 补 tests/scripts/merge-manual-install.test.ts；§8 Q1 关闭 |
| v1.1 | 2026-12-07 | t63：§3.5 声明 `submit.ts` 挂起未接线并列出两项必修（剥离 `provenance.convertedAt`/`upstream.syncedAt` 后深比较；改用 `MANIFEST_KEYS` 定序的 `serializeManifest`）；新增 §5.1 说明 merge-manual 实际只执行 V1-V9；§3.6/§4 采用新建/覆盖双模板分支名与提交信息；新增 §8 待确认 |
| v1.0 | 2026-12-07 | t51 初稿：manual/ 通道约定、合并优先级、REST 提交路径、PR 规则、merge-manual 参考实现 |
