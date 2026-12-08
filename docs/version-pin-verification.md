# 版本指定（pkg@version）与 pin 验收

- 结论：8 项场景全部 PASS；`npm test` 443 项全绿。发现 1 项文档不一致（非阻塞，见文末）。
- 环境：macOS 26.7.3；CLI 为 `npm test` pretest 重建产物，下文以 `MUP="node mup/dist/index.js"` 调用。
- 本地 fixture：`/tmp/mup-e2e/run2/source`（file://，demo 当前 2.0.0；artifacts 为带版本 Info.plist 的 Demo.app zip）与 `/tmp/mup-e2e/run2/archive`（归档 1.0.0、1.5.0）；`HOME`/`MUP_ROOT` 指向临时目录，按依赖顺序执行，场景 3 在安装前跑。
- 官方源：`https://raw.githubusercontent.com/Melieahs/mup-packages/main/source`（3259 包）。

## 结果

| # | 场景 | 结论 | 命令 / 证据 |
|---|---|---|---|
| 1 | install demo@1.0.0 | PASS | `$MUP repo add local …/source && $MUP update && $MUP install demo@1.0.0 -y` → exit 0；installed.json `hold:true, requestedVersion:"1.0.0"` |
| 2 | list 显示 pinned | PASS | `$MUP list` → `demo 1.0.0 pinned` + note；`$MUP list --upgradable` → `demo 1.0.0 2.0.0 pinned`（列出但 Status 非 upgradable） |
| 3 | 不可用版本 | PASS | 干净 root `$MUP install demo@9.9.9 -y` → exit 3，`package "demo" version 9.9.9 is not available; source "local" has 2.0.0, 1.5.0, 1.0.0` |
| 4 | 错误语法 | PASS | `$MUP install demo@ -y` exit 2（empty）；`$MUP install demo@1.2@3 -y` exit 2（only one "@"） |
| 5 | @latest | PASS | `$MUP remove demo -y && $MUP install demo@latest -y` → exit 0，装 2.0.0，记录无 hold/requestedVersion |
| 6 | upgrade 当前版本 | PASS | `$MUP upgrade demo@1.0.0 -y`（已 pin 1.0.0）→ exit 0，stderr `note: demo: pinned at 1.0.0`，0 upgraded |
| 7 | unhold 恢复判断 | PASS | `$MUP unhold demo` exit 0；`$MUP list --upgradable` 由 `pinned` 变为 `upgradable`（1.0.0→2.0.0） |
| 8 | 官方 https 源 | PASS | `$MUP show firefox` → Version 161.0.1；`$MUP install firefox@161.0.1 --dry-run -y` exit 0（另实装成功：hold/requestedVersion=161.0.1，show 输出 `Pinned: at 161.0.1`）；`$MUP install firefox@160.0.0 --dry-run -y` exit 3，`has 161.0.1` |

## 文档一致性

- FAIL（非阻塞）cli-spec §2.8 状态列未含 pinned：`grep -n "状态列显示" mup/docs/cli-spec.md` → `installed / upgradable / held / missing`；`$MUP list` 实测输出 `demo 1.0.0 pinned`。期望：补 `pinned` 状态并说明 note 文案（README:249 已含）。
- 建议：cli-spec §2.3「版本不可用」未注明“未安装”前置条件——已装 demo@1.0.0 时 `install demo@9.9.9` 得 exit 1 `"demo" is already installed with version 1.0.0; run "mup remove demo" first`（版本可用性校验前短路，与 p0-test-report B15 既有语义一致，非本次回归），干净 root 才 exit 3。期望补前置条件或前移可用性检查。

## 基线

- `cd mup && npm test` → 49 文件 / 443 测试通过（93.17s，exit 0）。
