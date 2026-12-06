# mup P0 需求与验收基线

> 状态：v0.3（2026-12-06），已并入 Captain 4 项裁决（A8/A9/A10，见 §9 Q1/Q2/Q3/Q17）；v0.3 对齐 t10 裁决的 repo add 自动同步语义，作为 P0 开发与测试的唯一需求依据
> 作者：requirements-analyst（AgentTeams / mup）
> 上游依据：README.md、docs/decisions.md、docs/cli-spec.md、docs/repo-design.md、schema/manifest.schema.json；**技术实现口径以 docs/p0-architecture.md 为准**，两者冲突时按架构文档修订本文并在 §9 登记
> 本文档不写代码、不改设计；设计冲突与空白集中列在 §9「待确认」，正文按建议默认值表述。

---

## 0. 文档约定

### 0.1 权威顺序

1. **退出码与全局 flag**：docs/cli-spec.md §1.2、§1.4 为唯一权威，本文只引用不改写。
2. **Manifest 字段**：schema/manifest.schema.json 为唯一权威。
3. **行为决策**：docs/decisions.md 的 D1–D12 为唯一权威。
4. **范围**：本文 §1 / §2 收敛 P0 范围；与 README 路线图冲突时以 decisions 为准，并登记 §9。
5. **技术方案**：docs/p0-architecture.md（模块划分、接口、锁与退出码映射）为技术权威；本文只写需求与验收，不复制其内部实现细节。
6. **本文档补充内容**：现有文档未定义、但 P0 可验收所必需的最小约定，正文以【P0 约定】标记，逐条在 §9 给出建议；Captain 未确认前按正文执行。

### 0.2 标记含义

| 标记 | 含义 |
|------|------|
| 【设计】 | 直接来自现有文档，附出处（文件:行） |
| 【P0 约定】 | 现有文档空白，本文补齐的最小可验收约定，见 §9 |
| 【非目标】 | P0 明确不做，并规定被触发时的行为 |
| 【验收】 | 指向 §7 的可执行用例 ID |

### 0.3 术语

| 术语 | 定义 |
|------|------|
| 包 / package | 一个 Manifest 描述的软件，唯一标识为 id |
| 本体 / app bundle | 安装到 install.dir 下的 *.app 目录 |
| 已安装记录 | $MUP_ROOT/state/installed.json 中该 id 的条目 |
| 数据目录 | $MUP_ROOT，默认 ~/.mup（D5） |
| 原生源 / native repo | 直接提供 mup Manifest + index.json 的目录或仓库（repo-design §3.1） |
| fixture 源 | 测试用本地原生源目录，随仓库提供，无网络依赖 |
| 索引 | 合并后的全局包索引 $MUP_ROOT/index/index.json |
| 源优先级 | 多源同 id 时的解析权重，数值大者优先（D10） |

---

## 1. P0 范围

P0 交付一个**无第三方运行依赖**的 CLI 骨架，覆盖查、装、列、看、搜、删、源注册与同步，以及支撑它们的 Manifest 校验、状态与锁。除验收测试用本地回环 https 服务外，运行期不访问任何外网地址（A9 裁决，见 Q17）。

| # | 能力 | P0 内容 | 出处 |
|---|------|---------|------|
| S1 | mup version | 输出 mup 版本、Node 版本、数据目录；不读写数据目录 | cli-spec §2.13 |
| S2 | mup help | 全局帮助、单命令帮助；未知命令报用法错误 | cli-spec §2.17 |
| S3 | mup update（最小桩） | 读取已注册源（`mup repo add` 写入 config.json）的本地 index.json，校验后复制并合并索引；无网络克隆、无 Cask 转换、无 ETag | 本文【P0 约定】，见 Q1（已裁决 A8） |
| S4 | mup install | 从索引安装 .dmg / .zip 到 ~/Applications；https 下载或 file:// 复制 + SHA-256 校验；原子落盘 | cli-spec §2.3、D2、D3、repo-design §8、Q17（已裁决 A9） |
| S5 | mup list | 列出已安装，校验磁盘存在性，标出 missing / orphaned | cli-spec §2.8 |
| S6 | mup show | 展示包详情、来源、安装位置、unsupported | cli-spec §2.7、repo-design §6 |
| S7 | mup search | 在已合并索引中按 id/name/description/上游 ref 搜索 | cli-spec §2.6 |
| S8 | mup remove | 删除本体 *.app 与安装记录，不触碰用户数据 | cli-spec §2.4、README L30 |
| S9 | Manifest 校验 | JSON Schema 校验 + 语义校验（§3.6），决定是否入索引 / 是否可安装 | repo-design §8、D12 |
| S10 | 原生源读取 | 读取本地目录或 file:// 原生源（index.json + manifests/），复制到数据目录并合并 | repo-design §3、§4.2 |
| S11 | 状态文件 | state/installed.json 持久化，原子写 | D5 |
| S12 | 并发锁 | 写操作互斥，锁冲突退出码 6，陈旧锁自动清理 | cli-spec §1.4、D5 |
| S13 | CLI 基础设施 | 参数解析、全局 flag、退出码表、--json 外壳、颜色策略 | cli-spec §1 |
| S14 | mup repo add/list/remove | 本地目录 / file:// 源注册、列表与移除；写入 config.json；Tap 简写与网络克隆不在 P0 | D8（P2 范围收窄）、Q1（已裁决 A8） |

**P0 完成定义**：在全新 $MUP_ROOT + 本地 fixture 源条件下，§7 全部验收用例通过，且除测试用本地回环 https 服务外不访问网络、不依赖任何 Homebrew/MacPorts/Nix 组件。

---

## 2. P0 非目标

### 2.1 功能非目标

| # | 非目标 | P0 行为（必须明确，不得静默） |
|---|--------|------------------------------|
| N1 | pkg 安装包 | 允许存在于 Manifest 与索引，show 展示；install 报错「暂不支持 pkg 安装，后续版本提供」，退出码 **7**（D2） |
| N2 | Cask 转换（客户端） | 不实现转换器调用；config.repos[] 中 kind=cask 的源在 update 时跳过并标记 disabled，stderr 提示「Cask 源需要转换器，P2 提供」，退出码仍为 0 |
| N3 | mup contribute | 命令不存在，报未知命令，退出码 **2**（D11 属 P2） |
| N4 | mup converter list/install/remove | 命令不存在，退出码 **2**（D9 属 P2） |
| N5 | ~~mup repo add/list/remove~~ **（已作废，见 Q1 裁决 A8）** | P0 **保留** repo add/list/remove，但仅支持本地目录与 file:// 源。P0 仍不做：Tap 简写（owner/repo）、网络克隆/拉取、源类型自动检测、需要转换器的 cask 源 → 退出码 **2** 或按 N2 跳过 |
| N6 | mup upgrade | 命令不存在，退出码 **2**；list 不输出 upgradable 状态、不支持 --upgradable |
| N7 | update 的网络同步 / ETag / --reconvert | 仅本地源最小桩；--force 接受但无额外行为 |
| N8 | mup purge / zap | 命令不存在，退出码 **2**；remove 绝不删除 ~/Library 下任何内容 |
| N9 | mup autoremove / mup clean | 命令不存在，退出码 **2** |
| N10 | mup hold / mup unhold | 命令不存在，退出码 **2**；list 不输出 held 状态 |
| N11 | mup doctor | 命令不存在，退出码 **2** |
| N12 | 升级备份与回滚（D4） | 不创建 backups/，不实现回滚 |
| N13 | 版本探测 update.detect | 只读取 Manifest 的 version；不读取 Bundle 实际版本作为升级依据 |
| N14 | 强制签名 / 公证校验（codesign / spctl） | P0 执行 codesign/spctl 但**仅记录结果、不阻断安装**（写入 installed.json 的 signature 字段）；show 显示结果并恒标注「未强制校验（P2）」。**不删除** com.apple.quarantine（D3、Q3 裁决 A10） |
| N15 | --no-quarantine | P0 不提供该 flag，传入即用法错误，退出码 **2** |
| N16 | ~~网络下载（https artifact）~~ **（已作废，见 Q17 裁决 A9）** | P0 **支持** https artifact 下载 + SHA-256 校验；file:// 作为离线/测试补充；**http 明文与其他 scheme 一律拒绝**，退出码 **7**（见 Q17） |
| N17 | GUI、CLI 工具管理、通用依赖解析 | 永久不做：不管理非 .app 的 CLI 工具（交给 MacPorts），不解析依赖，不引入 DSL |
| N18 | --json 之外的结构化输出格式、man、shell 补全 | P0 不实现（README 路线图 P3） |

### 2.2 被拒绝的命令与 flag 的统一行为

- 未实现命令（N3–N11）：stdout 空，stderr 输出 `mup: 未知命令 "<name>"` 与 `建议: 运行 "mup help" 查看可用命令`，退出码 **2**。
- 未实现 flag（例如 --no-quarantine、--upgradable、--reconvert）：stderr 输出 `mup: 未知选项 "<flag>"`，退出码 **2**；若该 flag 属已规划功能，追加一行 `提示: 该选项将在 P1 提供`。
- `--force` 是特例：`install --force` → 退出码 **7**（不支持的操作，见 Q6）；`update --force` 接受但无额外行为（N7）。
- 任何情况下都不得接受但静默忽略未知 flag（唯一例外：update --force）。

---

## 3. 数据契约（P0 最小）

### 3.1 目录布局【P0 约定】

所有路径基于 $MUP_ROOT（默认 ~/.mup，环境变量覆盖，D5）。P0 只使用以下子集：

```
$MUP_ROOT/
├── config.json                 # 用户配置；只读命令只读，repo add/remove 写入（原子写）
├── repos/<name>/               # 源本地副本
│   ├── repo.json               # 源元数据（repo-design §3.3 字段子集）
│   ├── index.json              # 该源索引（从源复制）
│   └── manifests/<id>.json     # 已校验的 Manifest
├── index/index.json            # 合并后的全局索引（运行时生成）
├── cache/                      # 下载/解包缓存
├── state/installed.json        # 已安装记录
└── locks/state.lock            # 写锁
```

- 只读命令（version、help、list、show、search、repo list）**不得创建**任何目录或文件。
- install、remove、update 可以创建 cache/、state/、locks/、repos/、index/；repo add、repo remove 可以创建 config.json 与 repos/、locks/。
- backups/、tools/ 在 P0 中不创建（N12、N4）。

### 3.2 config.json【P0 约定】

启动时读取；**repo add / repo remove 写入**（原子写，保留未知字段，见 §5.9）。文件不存在时使用默认值，一切基于默认值可正常工作。

```json
{
  "schemaVersion": 1,
  "install": { "dir": "~/Applications" },
  "repos": [
    {
      "name": "fixture-local",
      "kind": "native",
      "path": "/absolute/path/to/fixture-source",
      "priority": 100,
      "enabled": true
    }
  ]
}
```

- install.dir：默认 ~/Applications，必须解析到 $HOME 之下（repo-design §8.5）。
- repos[].path：绝对路径或 file:// URL；相对路径视为该源错误。
- repos[].priority：缺省 100（官方源语义）；多源冲突按 D10 解析。
- repos[].enabled：缺省 true；false 时 update 跳过且不参与索引合并。
- 未知字段忽略（前向兼容）；格式错误（非 JSON、schemaVersion 不为 1）→ 需要 config 的命令退出码 **1**，stderr 指明路径。

### 3.3 原生源目录格式【P0 约定】

源目录结构（fixture 源必须满足）：

```
<source>/
├── index.json
└── manifests/<id>.json
```

index.json：

```json
{
  "schemaVersion": 1,
  "packages": [
    { "id": "hello-zip", "name": "Hello Zip", "version": "1.0.0", "manifest": "manifests/hello-zip.json" }
  ]
}
```

- packages[].manifest 必须是相对源根的路径，且解析后仍位于源根内（防路径逃逸）。
- 索引以 index.json 为单一事实来源；P0 **不**扫描 manifests/ 目录做兜底（避免与索引不一致）。
- 每个被引用的 Manifest 都必须通过 §3.6 校验，否则该包跳过并报告。
- `mup repo add` 在注册源时按本节格式校验源（目录存在可读、index.json 可解析、条目路径不逃逸）；不合格 → 退出码 **1**，不写入 config.json（见 §5.9）。

### 3.4 合并索引 index/index.json【P0 约定】

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-06T07:30:00Z",
  "packages": {
    "hello-zip": {
      "id": "hello-zip",
      "name": "Hello Zip",
      "version": "1.0.0",
      "source": "fixture-local",
      "priority": 100,
      "manifestPath": "repos/fixture-local/manifests/hello-zip.json"
    }
  }
}
```

- manifestPath 相对于 $MUP_ROOT。
- 多源同 id：条目取 priority 最高者；priority 相同取 name 为 official 的源；再相同取 lastSyncedAt 最新者（D10）。
- 被覆盖的候选保留在 $MUP_ROOT/repos/<name>/index.json，供 show 列出全部来源。

### 3.5 已安装记录 state/installed.json【P0 约定】

```json
{
  "schemaVersion": 1,
  "packages": {
    "hello-zip": {
      "version": "1.0.0",
      "source": "fixture-local",
      "installedAt": "2026-12-06T07:30:00Z",
      "path": "/Users/cyu/Applications/HelloZip.app",
      "bundleId": "dev.mup.fixture.hellozip",
      "sha256": "64 位小写 hex，未提供校验值时省略",
      "artifactIndex": 0,
      "signature": {
        "codesign": "unsigned",
        "spctl": "rejected",
        "checkedAt": "2026-12-06T07:30:00Z",
        "blocking": false
      }
    }
  }
}
```

- path 必须是绝对路径、位于 install.dir 之下、以 .app 结尾；否则视为记录损坏：list 标 missing，remove 拒绝删除并退出 **1**。
- signature：可选，记录安装时 `codesign -dv` / `spctl -a` 的结果，**仅信息展示、不阻断安装**（A10 裁决，见 Q3）；`blocking` 恒为 false；缺省表示未记录。
- P0 不写入 hold、backup 等 P1/P2 字段；读取时忽略未知字段。
- 文件不存在等价于空记录：{"schemaVersion":1,"packages":{}}。

### 3.6 Manifest 校验规则（入索引与安装共用）

| # | 规则 | 失败后果 |
|---|------|---------|
| V1 | JSON 可解析 | update 跳过该包；install 失败退出码 1 |
| V2 | 通过 schema/manifest.schema.json 校验（含 additionalProperties: false） | 同上 |
| V3 | id 与索引条目、文件名三者一致 | 该包跳过 |
| V4 | version 为非空字符串 | 该包跳过 |
| V5 | artifacts 非空，每个 artifact 的 url scheme 为 `file` 或 `https`；`http` 与其他 scheme 一律拒绝（A9） | 该包跳过；单独安装时 http 明文 → 退出码 7、其余不支持 scheme → 退出码 1 |
| V6 | file:// artifact 解析后的绝对路径必须位于该源根目录内（防任意文件读取） | 该包跳过 |
| V7 | sha256 若存在必须是 64 位小写 hex（schema 已保证格式） | 该包跳过 |
| V8 | install.scope 为 user，且 install.dir 解析后位于 $HOME 之下 | 该包跳过（P0 不支持 system scope，见 Q18） |
| V9 | uninstall.paths / purge.paths 不得含 /、/System、/usr、/bin、/sbin、/etc、/Applications 前缀，不得含 ..（D12、repo-design §8.6） | 该包跳过 |
| V10 | artifact.type 或 artifact.format 为 pkg：允许入索引（show 展示），但 install 阻断，退出码 **7** | 安装失败 |
| V11 | artifact.arch 存在且不含当前架构也不含 universal | 安装失败，退出码 **7**（见 Q13） |
| V12 | os.min 高于当前 macOS 版本 | 安装失败，退出码 **7**（见 Q13） |

校验失败必须逐条报告：`invalid manifest <id>: <rule> <detail>`（stderr），不得静默跳过。

### 3.7 原子写与锁

- 所有状态写入（installed.json、index/index.json、repo.json、config.json）采用「同目录临时文件 + fsync + rename」（D5、架构 §5.2）；config.json 写入时保留未知字段。
- 写锁：$MUP_ROOT/locks/state.lock，以 O_CREAT|O_EXCL 创建，内容 {"pid":<n>,"command":"<cmd>","startedAt":"<iso>"}；文件已存在且 pid 仍存活 → 退出码 **6**；pid 不存在（陈旧锁）→ 自动删除后重试一次（见 Q19）。
- 锁在命令结束时（含错误路径）删除；SIGINT（Ctrl-C）也必须清理后退出码 **5**。
- 只读命令不加锁。

---

## 4. 通用 CLI 行为

### 4.1 解析【设计 cli-spec §1.1】

```
mup <command> [arguments] [flags]
```

- 命令名大小写敏感、全小写。
- 全局 flag 可出现在命令前或命令后：-y/--yes、--dry-run、--json、-v/--verbose（可重复）、-q/--quiet、--no-color、-h/--help。
- -- 之后的参数一律视为位置参数。
- 未知命令 / 未知 flag / 缺少必需参数 / 互斥 flag → 退出码 **2**。

### 4.2 退出码【设计 cli-spec §1.4，原文照抄】

| 码 | 含义 | P0 典型触发点 |
|----|------|--------------|
| 0 | 成功（含已是最新/无事可做） | 正常完成；install 已安装同版本；search 无匹配；list 空；update 无源配置；repo list；repo add/remove 成功 |
| 1 | 通用运行时错误 | 目标路径已存在且非 mup 管理；状态文件损坏；config 不可解析；平台不是 macOS；repo add 源目录无效/不可读/index 不可解析/重名 |
| 2 | 用法错误（未知命令、参数缺失、互斥 flag） | 未知命令；未实现 flag；缺 package 参数；repo add 缺 name/path；repo remove 缺 name；Tap 简写形式 |
| 3 | 未找到包 / 未安装 / 源不存在 | show/install 包不存在；remove 未安装；update <repo> / repo remove 源不存在；索引为空 |
| 4 | 网络、下载、校验（SHA-256/签名）失败 | SHA-256 不匹配；源 artifact 文件缺失；https 下载失败（网络错误/超时/非 2xx/响应中断）；解包失败 |
| 5 | 用户取消，或权限不足 | 确认提示回答 n / EOF；Ctrl-C；目标目录不可写 |
| 6 | 锁冲突（另一个 mup 实例正在操作） | 写命令遇到存活锁 |
| 7 | 不支持的操作（如 pkg 安装、不支持的 Cask 特性） | pkg artifact；**http 明文 artifact**（A9，其余 scheme 同理）；arch/os 不满足；system scope；`install --force`、`@version` |
| 10 | 部分成功（批量操作中部分失败；失败项在 stderr 列出） | 多包 install/remove 部分失败；update 部分包校验失败 |

### 4.3 输出格式

- 人类可读输出模仿 APT：动作一行一个，关键行以固定前缀开头（便于断言）；错误进 stderr；stdout 只放正常结果。
- 每条错误信息包含三段：问题、原因、建议动作（cli-spec §3）。
- 非 TTY（管道/重定向）时不输出任何 ANSI 转义；NO_COLOR 或 --no-color 同样禁用（cli-spec §1.2）。
- --json：stdout 只输出**一个** JSON 对象，禁止其他人类可读文本；stderr 仅在 -v 时有内容。

成功：

```json
{ "ok": true, "command": "list", "data": { } }
```

失败：

```json
{ "ok": false, "command": "install", "error": { "code": 3, "message": "...", "hint": "..." } }
```

- --json 下退出码仍按 §4.2 返回。
- --json 隐含非交互：不弹确认提示，行为等同 -y（见 Q4、Q16）。

### 4.4 帮助与用法错误

- mup help：列出 P0 全部可用命令（见 §5.2）。
- mup help <command>：输出用法、参数、示例；未知命令 → 退出码 **2**。
- mup -h / mup --help 等价 mup help；mup <cmd> -h 等价 mup help <cmd>。
- 无参数执行 mup：stderr 输出用法摘要，退出码 **2**（见 Q10）。

---

## 5. 命令需求

> 所有命令默认假设 $MUP_ROOT 可写（除只读命令）；示例中的 root 路径用 $ROOT 代替。
> 每个命令末尾的【验收】指向 §7 用例，至少 1 条正向 + 1 条错误场景。

### 5.1 mup version

**用法**

```
mup version [--json]
```

**参数**

| 参数 | 说明 |
|------|------|
| （无位置参数） | 任何位置参数都视为用法错误，退出码 2 |
| --json | 结构化输出，见下 |

**行为**

- 输出 mup 包版本（打包时的 package.json version，运行时可用内置常量）、Node 版本、数据目录绝对路径（$MUP_ROOT 解析后的值）。
- **不**创建 $MUP_ROOT，**不**读取 config.json，**不**取锁。
- 多余位置参数 → 退出码 **2**。

**正常输出**

```
mup 0.1.0
node v24.22.3
root /Users/cyu/.mup
```

--json：

```json
{ "ok": true, "command": "version", "data": { "mupVersion": "0.1.0", "nodeVersion": "24.22.3", "dataDir": "/Users/cyu/.mup" } }
```

**错误场景**

| 场景 | stderr 关键文本 | 退出码 |
|------|----------------|-------|
| 多余参数 mup version foo | mup: version 不接受参数 | 2 |
| 未知 flag | mup: 未知选项 --foo | 2 |

【验收】A01、A02、A03、A43

### 5.2 mup help

**用法**

```
mup help
mup help <command>
```

**参数**

| 参数 | 说明 |
|------|------|
| command | 可选；P0 命令名之一。省略时输出总览 |

**正常输出（mup help）**

```
Usage: mup <command> [arguments] [flags]

Commands:
  version   Show mup, Node and data directory versions
  help      Show help for a command
  update    Refresh package indexes from configured repositories
  install   Install one or more packages
  remove    Remove installed packages (app bundle only)
  list      List installed packages
  show      Show package details
  search    Search package indexes

Run "mup help <command>" for details.
```

- 只列 P0 可用命令；末尾固定一行提示（见 Q12）。
- mup help install 输出该命令的用法、参数表、1 个示例、退出码说明；退出码 0。
- mup help bogus → stderr `mup: 未知命令 "bogus"`，退出码 **2**。

**错误场景**

| 场景 | stderr 关键文本 | 退出码 |
|------|----------------|-------|
| 未知命令 | mup: 未知命令 bogus | 2 |
| 一次传多个命令 | mup: help 一次只能查询一个命令 | 2 |

【验收】A04、A05、A06、A07、A44

### 5.3 mup update（P0 最小桩）【P0 约定，见 Q1】

**用法**

```
mup update [repo...] [--force] [--json] [-v]
```

**参数**

| 参数 | 说明 |
|------|------|
| repo... | 只同步指定源（按 config.json 中的 name）；省略则同步全部启用的源 |
| --force | 接受但无额外行为（本地源总是全量重读） |

**行为**

1. 取写锁。
2. 读 config.json 中**已注册**的 repos（由 `mup repo add` 写入）；无 repos 或全部 disabled → stderr `No repositories configured.` 并退出 **0**（可用 `mup repo add` 注册）。
3. 对每个源（按 priority 降序）：
   1. kind 不为 native → 标记 disabled，stderr `repo "<name>": cask 源需要转换器（P2），已跳过`。
   2. path 不存在 / 不可读 / 无 index.json → 该源 state 置 error，stderr 一行原因；**保留**该源上次成功的 manifests 与索引（repo-design §3.3）。
   3. 解析 index.json，逐包读取 Manifest 并执行 §3.6 V1–V9；通过的包复制到 repos/<name>/manifests/<id>.json，失败的包跳过并逐条 stderr。
   4. 写 repos/<name>/repo.json（name、path、kind、priority、addedAt（首次）、lastSyncedAt、state）。
4. 合并全局索引（§3.4），打印冲突警告。
5. 释放锁。

**正常输出**

```
Hit:1 fixture-local file:///tmp/xyz/source (native)
Reading package lists... Done
4 packages indexed from 1 repository (1 skipped).
```

- --json：{"ok":true,"command":"update","data":{"repos":[{"name":"fixture-local","state":"ok","packages":4}],"skipped":["broken-schema"],"total":4}}

**错误场景**

| 场景 | stderr 关键文本 | 退出码 |
|------|----------------|-------|
| 指定源不在 config | repo "nope" not found | 3 |
| 全部源失败 | no usable repository | 1 |
| 部分源失败或部分包校验失败，索引仍可用 | 逐条 invalid manifest <id>: ... | 10 |
| 锁冲突 | another mup instance is running (pid 123) | 6 |
| 无任何源 | No repositories configured. | 0 |

【验收】A08–A10、A42、B01–B03、B18

### 5.4 mup install

**用法**

```
mup install <package>... [--repo <name>] [--dry-run] [-y|--yes] [--json]
```

**参数**

| 参数 | 说明 |
|------|------|
| package... | 至少一个包 id；P0 不支持 @version 后缀（传入 → 退出码 7，见 Q6） |
| --repo <name> | 强制从指定源解析；源不存在 → 3；该源无此包 → 3 |
| --dry-run | 打印将执行的动作（源、版本、artifact、目标路径），不写任何文件，退出码 0 |
| -y/--yes | 跳过确认 |

**正常流程**

1. 取写锁。
2. 解析每个包：索引中按 id 查找（--repo 时限定源）→ 未找到 **3**。
3. 已有安装记录且 version 相同 → stdout `hello-zip 1.0.0 已安装，使用 --force 重装（P0 不提供 --force）`，该包视为成功，**不触发下载**（cli-spec §2.3）。
4. 读取 Manifest 并执行 §3.6 V1–V12；V10/V11/V12 失败 → 7；V1–V9 失败 → 1（源数据本应在 update 阶段被拦截，出现即状态不一致）。
5. 计算目标路径：install.dir + (install.target 或 bundleName)；目录不存在则创建。
6. 目标已存在且无安装记录 → stderr `target exists and is not managed by mup: <path>`，**1**（不覆盖、不删除）。
7. 目标已存在且有安装记录（同 id 不同版本）→ P0 视为重装，同样拒绝，**1**，提示先 mup remove（见 Q6）。
8. 确认：非 -y、非 --json、stdin/stdout 是 TTY → 打印计划并询问 `Continue? [Y/n]`；回答 n/EOF → **5**。
9. 准备 artifact 到 $MUP_ROOT/cache/<id>-<version>.<ext>：`file://` 直接复制（离线/测试补充）；`https://` 下载（A9），非 2xx/网络错误/超时 → **4**；`http` 明文或其他 scheme → **7**；文件缺失/不可读 → **4**。
10. SHA-256：Manifest 提供 sha256 时必须匹配；不匹配 → 删除缓存、stderr `SHA-256 mismatch for hello-zip: expected <a>, got <b>`、**4**。未提供 → stderr `warning: hello-zip has no sha256; installed without verification`，继续。
11. 解包：dmg 用 `hdiutil attach -nobrowse -readonly -mountpoint <mnt>` → 找顶层唯一 *.app → ditto 复制到目标 → `hdiutil detach`（复制失败也要 detach）；zip 用 `ditto -x -k <archive> <tmpdir>` 后同样处理。tar / 裸 app → **7**（见 Q20）。
12. 复制完成后校验：目标目录存在且非空；`plutil -extract CFBundleShortVersionString raw -o - <target>/Contents/Info.plist` 可解析（与 manifest.version 不同仅 warning，D12）；对目标执行 `codesign -dv` 与 `spctl -a -vv`，仅把结果写入 installed.json 的 signature（**不阻断**，A10；保留 quarantine，D3）。
13. 写 installed.json（原子写），字段见 §3.5。
14. 清理缓存与临时目录（失败也必须清理，**不得留下半成品 .app**）。
15. 释放锁。

**正常输出**

```
Reading package lists... Done
The following NEW packages will be installed:
  hello-zip  1.0.0
0 upgraded, 1 newly installed, 0 to remove.
Get hello-zip 1.0.0 (zip) from fixture-local...
Setting up hello-zip (1.0.0)...
1 installed, 0 upgraded, 0 removed.
```

- 关键断言行：`Setting up <id> (<version>)...` 与末行 `N installed, 0 upgraded, 0 removed.`。
- --json：{"ok":true,"command":"install","data":{"installed":[{"id":"hello-zip","version":"1.0.0","path":"..."}],"alreadyInstalled":[],"failed":[]}}

**错误场景**

| 场景 | stderr 关键文本 | 退出码 |
|------|----------------|-------|
| 包不存在 | package "nope" not found（附建议 mup search） | 3 |
| --repo 源不存在 | repo "nope" not found | 3 |
| SHA-256 不匹配 | SHA-256 mismatch for <id> | 4 |
| artifact 文件缺失 | artifact not found for <id>: <path> | 4 |
| dmg 挂载/解包失败 | failed to mount <file> | 4 |
| pkg artifact | pkg install is not supported yet | 7 |
| http 明文 artifact | refusing insecure http artifact for <id> | 7 |
| https 下载失败 | download failed for <id>: <reason> | 4 |
| arch 不匹配 | unsupported architecture for <id> | 7 |
| @version 后缀 | version pinning is not supported in P0 | 7 |
| 目标已存在非 mup 管理 | target exists and is not managed by mup | 1 |
| 用户回答 n | Aborted. | 5 |
| 目标目录不可写 | permission denied: <dir> | 5 |
| 锁冲突 | another mup instance is running | 6 |
| 多包部分成功 | 失败项逐行 | 10 |

【验收】A11、A14–A17、A30、A32–A36、A57、B04–B07、B10、B11、B15、B22

### 5.5 mup list

**用法**

```
mup list [--json]
```

**行为**

1. 读 installed.json（不存在 = 空）。
2. 对每条记录 stat 其 path：存在 → installed；不存在 → missing。
3. 扫描 install.dir 顶层 *.app（不递归），凡未被任何记录覆盖 → orphaned（只列出，不写入状态，cli-spec §2.8）。
4. 按 id 字典序输出；空记录且无 orphaned → stdout `No packages installed.`，退出码 **0**。
5. 不加锁，不创建目录。
6. P0 不接受 --upgradable / --orphaned（→ 2），状态列不出现 upgradable / held（N6、N10、Q5）。

**正常输出**

```
Package    Version   Status     Source
hello-dmg  1.0.0     installed  fixture-local
hello-zip  1.0.0     missing    fixture-local
stray      1.2.3     orphaned   -
```

- 列之间至少 1 个空格；表头固定为 Package、Version、Status、Source。
- --json：{"ok":true,"command":"list","data":{"packages":[{"id":"...","version":"...","status":"installed","source":"..."}]}}

**错误场景**

| 场景 | stderr 关键文本 | 退出码 |
|------|----------------|-------|
| installed.json 非法 JSON | corrupt state file: <path> | 1 |
| 传入 --upgradable | mup: 未知选项 --upgradable（附 P1 提示） | 2 |

【验收】A12、A13、A37–A39、A45、B08

### 5.6 mup show

**用法**

```
mup show <package> [--repo <name>] [--json]
```

**行为**

1. 在合并索引中查找 id（--repo 限定源）；未找到再查 installed.json（显示已安装但源已移除的包）；都没有 → **3**。
2. 展示字段（固定顺序，缺省字段整行省略）：Package、Version、Name、Description、Homepage、Source（生效来源）、Sources（多源时列出全部及优先级）、License、Vendor、Install（绝对目标路径）、Scope、Artifact、SHA256、Update（update.strategy，缺省 managed）、Unsupported、Signature（P0 在安装时用 codesign/spctl 采集结果写入 installed.json，此处显示该结果并**恒标注「未强制校验（P2）」**；未安装或未采集时显示 `not checked (P2)`，A10）、Installed（若已安装）。
3. unsupported 非空时每个特性一行；pkg 类型必须在此可见（repo-design §8.8、D12）。

**正常输出**

```
Package: hello-zip
Version: 1.0.0
Name: Hello Zip
Description: Zip fixture package
Homepage: https://example.invalid/hello-zip
Source: fixture-local
Priority: 100
Install: /Users/cyu/Applications/HelloZip.app
Scope: user
Artifact: zip file:///tmp/xyz/source/payloads/HelloZip.zip
SHA256: 0000000000000000000000000000000000000000000000000000000000000000
Update: managed
Unsupported: none
Signature: ad-hoc (not enforced; P2)
```

- 未安装的包：`Signature: not checked (P2)`。

- --json：{"ok":true,"command":"show","data":{"manifest":{...原始 Manifest...},"source":"fixture-local","priority":100,"sources":[...],"installed":null}}

**错误场景**

| 场景 | stderr 关键文本 | 退出码 |
|------|----------------|-------|
| 包不存在 | package "nope" not found | 3 |
| 缺少包名 | mup: show 需要 1 个包名 | 2 |
| --repo 源不存在 | repo "nope" not found | 3 |
| 索引为空且无安装记录 | package index is empty; run "mup update" first | 3 |

【验收】A18、A19、A25、A40、A48、A58

### 5.7 mup search

**用法**

```
mup search [keyword...] [--json]
```

**参数**

| 参数 | 说明 |
|------|------|
| keyword... | 一个或多个关键词；多个时按 AND 组合（每个词都必须命中） |

**行为**

1. 在合并索引上做匹配：id、name、description 三处（大小写不敏感的子串匹配）。
2. 无关键词时列出全部索引条目（见 Q11）。
3. 每个命中一行：`<id> - <name> (<version>)`。
4. 索引文件不存在（从未 update）→ stdout 提示 `Package index is empty. Run "mup update" first.`，退出码 **0**（不是错误，见 B09 说明）。
5. 无命中 → stdout `No packages found matching "xyz".`，退出码 **0**（APT 语义：无匹配不是错误）。
6. 不加锁、不创建目录、**不**读取 installed.json。

**正常输出**

```
firefox - Mozilla Firefox (141.0.3)
hello-zip - Hello Zip (1.0.0)
```

- --json：{"ok":true,"command":"search","data":{"keyword":["zip"],"results":[{"id":"hello-zip","name":"Hello Zip","version":"1.0.0","source":"fixture-local"}]}}

**错误场景**

| 场景 | stderr / stdout 关键文本 | 退出码 |
|------|----------------|-------|
| 索引文件损坏（非法 JSON） | 索引损坏属状态错误：stderr corrupt index: <path> | 1 |
| 传入不支持的 flag（如 --all） | mup: 未知选项 --all | 2 |

【验收】A20、A21、A41、A46、A49

### 5.8 mup remove

**用法**

```
mup remove <package>... [--dry-run] [-y|--yes] [--json]
```

**参数**

| 参数 | 说明 |
|------|------|
| package... | 至少一个已安装包 id |
| --dry-run | 打印将删除的路径与记录，不实际删除 |
| -y/--yes | 跳过确认 |

**行为（P0 范围：只删本体）**

1. 取写锁。
2. 读 installed.json；未安装 → 该包 **3**；多包时逐项处理。
3. 确定删除目标：**只有** installed.json 中记录的 path（单个 .app 目录）。
   - P0 **不**处理 uninstall.paths、不执行 pkgReceipts、不删除偏好/缓存/容器（见 Q2、N13）。
4. 安全检查：path 必须是绝对路径、位于 install.dir 之下、以 .app 结尾、且不等于 install.dir 本身；否则拒绝，退出码 **1**，不得 rm。
5. 运行中检测：`pgrep -f <path>/Contents/MacOS/` 有命中 → stderr `hello-zip is running (pid 1234); quit it and retry`，**1**（P0 不发送退出信号，见 Q7）。
6. 确认：非 -y、非 --json、TTY → 列出将删除的 path 并询问；回答 n/EOF → **5**。
7. 删除目录（递归），再原子写 installed.json 移除记录。
8. 删除失败（权限/占用）→ 记录保留、**5**（权限）或 **1**（其他），提示原因。
9. 释放锁。

**正常输出**

```
The following packages will be REMOVED:
  hello-zip  1.0.0
0 upgraded, 0 newly installed, 1 to remove.
Removing hello-zip (1.0.0)...
1 removed, 0 upgraded, 0 installed.
```

- 关键断言行：`Removing <id> (<version>)...` 与末行 `N removed, 0 upgraded, 0 installed.`。
- --json：{"ok":true,"command":"remove","data":{"removed":[{"id":"hello-zip","path":"..."}],"failed":[]}}

**错误场景**

| 场景 | stderr 关键文本 | 退出码 |
|------|----------------|-------|
| 未安装 | package "hello-zip" is not installed | 3 |
| 缺包名 | mup: remove 需要至少 1 个包名 | 2 |
| 应用运行中 | hello-zip is running (pid N) | 1 |
| 记录 path 越界/非法 | refusing to remove unsafe path: <p> | 1 |
| 用户回答 n | Aborted. | 5 |
| 权限不足 | permission denied: <path> | 5 |
| 锁冲突 | another mup instance is running | 6 |
| 多包部分失败 | 失败项逐行 | 10 |

【验收】A22–A24、A47、B12–B14、B16

### 5.9 mup repo add / list / remove【P0 约定，见 Q1 裁决 A8】

> P0 的 repo 命令只处理**本地源**：`--path` 指向本地目录，或以 `file://` 开头的 URL。Tap 简写（owner/repo）、网络克隆、cask 源转换一律 P2（N1、N5）。

**用法**

```
mup repo add <name> --path <dir> [--priority <n>] [--json]
mup repo list [--json]
mup repo remove <name> [--json]
```

**参数**

| 参数 | 说明 |
|------|------|
| <name> | 源名，`[a-z0-9][a-z0-9_-]*`；重名 → 1；非法字符 → 2 |
| --path <dir> | 本地绝对路径或 `file://` URL；非法 scheme 或 owner/repo 简写 → 2 |
| --priority <n> | 整数，缺省 100；数值越大越优先（D10） |

**行为（repo add）**

1. 取写锁。
2. 校验源目录：存在、可读、含 index.json 且可解析（§3.3）；不合格 → stderr `invalid repository at <path>: <reason>`，**1**，不写任何文件。
3. 校验 name 未注册；已存在 → stderr `repo "<name>" already exists`，**1**。
4. 向 config.json 的 repos[] 追加条目（atomic 写，保留未知字段），随后**立即同步该源一次**（等同对该源执行 update；t10 裁决保留自动同步）。
   - 同步成功 → stderr `Indexed <n> package(s) from this repository. Run "mup update" to refresh.`，repos/<name>/repo.json 的 `state=ok`、`lastSyncedAt` 为本次同步时间。
   - 同步失败 → 注册**不撤销**，stderr 一行警告并提示 `Run "mup update" to index this repository.`；退出码仍为 **0**（源已注册）。
5. 释放锁；退出 **0**。

**行为（repo list / remove）**

- list：读 config.json；对每个源拼接 repos/<name>/repo.json 的 state 与 lastSyncedAt（repo add 自动同步成功后即为同步时间；仅当从未成功同步、如手工写 config 或首次同步失败且无 repo.json 时才显示 `never`）；无源时 stdout `No repositories configured.`，退出 **0**。不取锁、不创建目录。
- remove：取写锁 → 查 config.json（未注册 → `repo "<name>" not found`，**3**）→ 删除 config 条目并 `rm -rf $MUP_ROOT/repos/<name>/`；**不**改动 installed.json 与已安装 .app。退出 **0**。

**正常输出**

```
$ mup repo add fixture-local --path /tmp/xyz/source
Added repository fixture-local (native, priority 100).
Indexed 6 package(s) from this repository. Run "mup update" to refresh.

$ mup repo list
Name            Kind    Priority  Enabled  State    Last synced
fixture-local   native  100       yes      ok       2026-12-06T08:00:00Z
```

- --json（list）：{"ok":true,"command":"repo list","data":{"repos":[{"name":"fixture-local","kind":"native","priority":100,"enabled":true,"state":"ok","lastSyncedAt":"..."}]}}

**错误场景**

| 场景 | stderr 关键文本 | 退出码 |
|------|----------------|-------|
| 缺 name 或 --path | mup: repo add 需要 <name> 与 --path | 2 |
| owner/repo 简写 | tap shorthand is not supported in P0 | 2 |
| 源目录不存在/无 index.json/解析失败 | invalid repository at <path>: <reason> | 1 |
| name 重名 | repo "<name>" already exists | 1 |
| remove 未注册源 | repo "<name>" not found | 3 |
| 锁冲突 | another mup instance is running | 6 |
| 缺少子命令（mup repo） | mup: repo 需要子命令（add / list / remove） | 2 |

【验收】A53–A56、B19–B21

---

## 6. 非功能需求

| # | 需求 | 可验证方式 |
|---|------|-----------|
| NF1 | **平台**：仅 macOS（Darwin）；Linux/Windows 启动即退出码 **1**，stderr `mup: macOS only` | 在非 Darwin 上运行（或用 env MUP_FORCE_PLATFORM 注入，见 §7.2）断言退出码 1 |
| NF2 | **运行时零第三方依赖**：发布产物不 require/import 任何 node_modules；只用 Node 内建模块与系统命令（plutil、ditto、hdiutil、pgrep、shasum） | 检查 dist 产物中无 import 非 node: 前缀模块；node_modules 不随包发布（D6） |
| NF3 | **单文件可执行**：`node dist/mup.js` 即可运行全部 P0 命令；无构建期动态加载的资源文件 | 在空目录运行 dist/mup.js，全部 §7.4 用例通过 |
| NF4 | **零配置可用**：无 $MUP_ROOT、无 config.json 时，version/help/list/search/show 不报错、不落盘 | A25、A26 |
| NF5 | **原子状态**：installed.json 与 index 的写入必须是 tmp+rename；进程被 SIGKILL 后文件要么是旧内容要么是新内容，不得半写 | C03 |
| NF6 | **幂等/可重复**：连续两次 install 同版本，第二次不改变 installed.json 的 mtime 之外的任何内容，退出码 0；连续两次 remove，第二次退出码 3 | A14、A23 重复执行 |
| NF7 | **不污染用户环境**：不写 /Applications、不写 /usr/local、不改 shell 配置、不写登录项、不复制到 Library | 全量用例前后 `find $HOME -newer <stamp>` 只出现 $MUP_ROOT 与 $HOME/Applications 下的预期变化 |
| NF8 | **不使用 sudo**：任何命令都不调用 sudo，不需要 root；权限不足 → 5 | 断言整个流程无 sudo 调用；A24 |
| NF9 | **性能基线**：空索引下 list/search/version 在 200ms 内返回（本机冷启动 node 计入）；install 一个 5MB zip fixture 在 3s 内完成 | 计时断言见 C02 |
| NF10 | **错误信息规范**：每条错误包含问题、原因、建议动作三段；不得只输出 errno 原文 | 抽查 B01–B18 的 stderr 文本 |

**额外约束（沿用设计文档）**：颜色仅在 stdout 为 TTY 时输出（NF11）；--json 输出必须可被 JSON.parse 且只有一个对象（NF12）；不得记录用户路径以外的遥测（NF13，无网络请求，N15）。

---

## 7. 可执行验收基线

### 7.1 断言原语

所有用例用「脚本 + 断言」表达，不依赖人工观察。bash 写法（QA 可移植到 vitest）：

| 标记 | 断言 | 实现 |
|------|------|------|
| `E <cmd>` | 退出码等于 | `$cmd; assert $? -eq N` |
| `O <str>` | stdout 包含 | 把 stdout 存入 $out，然后 `grep -Fq -- "$str" <<< "$out"` |
| `R <re>` | stdout 匹配正则 | `grep -Eq -- re` |
| `X <str>` | stdout **不**包含 | `! grep -F` |
| `XN <str>` | stderr 包含 | 对 stderr 做 grep -F |
| `J <path>` | --json 输出可解析且 path 取值相等（如 `.data.packages[0].status`） | node -e 解析 |
| `C <file>` | 文件/目录存在（-e）或不存在（前加 !） | test -e |

统一记录：每条用例打印 `PASS <id>` / `FAIL <id>: <detail>`，只要有 FAIL 则整体退出码非 0。

### 7.2 测试环境（每个用例独立）

```bash
# 每个用例新开子 shell，隔离 HOME 与 MUP_ROOT
TB=$(mktemp -d /tmp/mup-test.XXXXXX)
export HOME="$TB/home"; mkdir -p "$HOME/Applications"
export MUP_ROOT="$TB/root"
export NO_COLOR=1
export MUP_FIXTURES="/path/to/tests/fixtures"   # 指向 §7.3 fixture 源
unset MUP_FORCE_PLATFORM
```

- 断言脚本只用 `node dist/mup.js`（不依赖全局安装）。
- 清理：用例结束 `rm -rf "$TB"`；失败时保留并在 stderr 打印路径。
- 平台注入 env（仅测试用）：`MUP_FORCE_PLATFORM=linux` 让 §6 NF1 可测；生产代码不得因此放宽行为。
- 网络：除下列本地回环 https 用例外，用例**不得访问外网**（N16 已裁决允许 https，但测试仍用本机服务）。
- 本地回环 https 服务：`tests/harness/https-server.ts` 用 `node:https` + 自签证书监听 `127.0.0.1:0`，由 run.sh 只在该用例里设置 `MUP_HTTPS_PORT`；测试进程可设 `NODE_TLS_REJECT_UNAUTHORIZED=0`（仅测试进程，生产代码不得禁用证书校验）。

### 7.3 fixture 源要求（tests/fixtures/native-basic）

测试必须提供**一个本地原生源**，全部 artifact 都是仓库内生成的小文件，禁止联网（https 用例走 §7.2 的本地回环服务）：

```
tests/fixtures/native-basic/
├── index.json
├── manifests/
│   ├── hello-zip.json      # zip，scope user，sha256 正确
│   ├── hello-dmg.json      # dmg，sha256 正确
│   ├── no-sha256.json      # zip，无 sha256（触发「未校验」警告）
│   ├── pkg-demo.json       # type pkg（必须 install 报 7）
│   ├── https-zip.json      # url 为本地回环 https（A57 正向下载 + SHA-256 校验）
│   ├── http-zip.json       # url 为 http 明文（install 必须报 7，A58）
│   ├── broken-schema.json  # 缺 name（update 必须跳过）
│   ├── bad-sha256.json     # sha256 与文件不符（install 必须报 4）
│   └── unsafe-paths.json   # uninstall.paths 含 /usr/bin（update 必须跳过）
└── payloads/
    ├── HelloZip.zip        # 内含 HelloZip.app，CFBundleShortVersionString=1.0.0
    ├── HelloDmg.dmg        # hdiutil create 生成，内含 HelloDmg.app
    ├── HelloZipBad.zip     # 内容不同，用于 sha256 不匹配
    └── ...
```

- fixture 由测试脚本用 `ditto`/`zip`/`hdiutil create` 现场生成（或用脚本 `tests/fixtures/make-fixtures.sh`），不得提交二进制大文件。
- 生成的 sha256 必须写回 manifest（脚本用 `shasum -a 256`）。
- .app 内的 Info.plist 至少含 CFBundleIdentifier、CFBundleShortVersionString、CFBundleExecutable，且 Contents/MacOS/ 下有可执行文件（用于 remove 的运行中检测）。
- https 用例的 artifact 由 `tests/harness/https-server.ts` 从同一 payloads 目录提供，`MUP_HTTPS_PORT` 由 run.sh 注入并在生成 fixture 时替换进 manifest。
- 另外准备 `tests/fixtures/native-broken/`（index.json 非法 JSON）用于 B01；`tests/fixtures/native-empty/`（index.json 合法但 packages 为空）用于 repo add 校验与 update 空索引用例。

### 7.4 正向验收（A 系列）

> 前置：除 A01–A07 外，用例先执行 A08（update）建立索引；`$MUP` 代表 `node dist/mup.js`。
> 「期望」列里 `E<n>` 表示退出码，`O:` 表示 stdout 含该文本，`XN:` 表示 stderr 含该文本，`C:` 表示文件存在性，`J:` 表示 --json 断言。

| ID | 场景 / 命令 | 期望 |
|----|-------------|------|
| A01 | `$MUP version` | E0；O:`mup 0.1.0`（正则 `^mup \d+\.\d+\.\d+`）；O:`node v`；O:`root $MUP_ROOT` |
| A02 | `MUP_ROOT=$TB/root $MUP version` 后检查目录 | E0；`! C:$TB/root`（version 不得创建数据目录） |
| A03 | `$MUP version --json` | E0；J:`.command==="version"`；J:`.ok===true`；J:`.data.dataDir==="$MUP_ROOT"` |
| A04 | `$MUP help` | E0；O:`Usage: mup`；每个 P0 命令名都出现：version/help/update/install/remove/list/show/search/repo；X:`purge` |
| A05 | `$MUP help install` | E0；O:`mup install`；O:`--repo`；O:`--dry-run` |
| A06 | `$MUP -h` | E0；O:`Usage: mup` |
| A07 | `$MUP install -h` | E0；O:`mup install`（等价 A05） |
| A08 | `$MUP repo add fixture-local --path "$MUP_FIXTURES/native-basic"` 后 `$MUP update` | 前者 E0（`Added repository fixture-local`）；后者 E0；O:`Reading package lists... Done`；O:`packages indexed from 1 repository`；C:`$MUP_ROOT/config.json`；C:`$MUP_ROOT/index/index.json`；C:`$MUP_ROOT/repos/fixture-local/manifests/hello-zip.json` |
| A09 | `$MUP update`（第二次，幂等） | E0；`repos/fixture-local/manifests/hello-zip.json` 内容逐字节不变（`cmp`） |
| A10 | `$MUP update --json` | E0；J:`.data.repos[0].name==="fixture-local"`；J:`.data.repos[0].state==="ok"` |
| A11 | `$MUP install hello-zip -y` | E0；O:`Setting up hello-zip (1.0.0)...`；O:`1 installed, 0 upgraded, 0 removed.`；C:`$HOME/Applications/HelloZip.app`；C:`$MUP_ROOT/state/installed.json` |
| A12 | 承 A11，`$MUP list` | E0；O:`Package`；O:`hello-zip`；O:`1.0.0`；O:`installed`；O:`fixture-local`（表头顺序 Package/Version/Status/Source） |
| A13 | 空环境 `$MUP list` | E0；O:`No packages installed.` |
| A14 | 承 A11，再 `$MUP install hello-zip -y` | E0；O:`已安装`（不重复下载）；O:`installed.json` 记录数仍为 1 |
| A15 | `$MUP install hello-dmg -y` | E0；O:`Setting up hello-dmg`；C:`$HOME/Applications/HelloDmg.app`；`hdiutil info` 中无残留挂载点 |
| A16 | `$MUP install no-sha256 -y` | E0；XN:`has no sha256`（警告）；C:`$HOME/Applications/...app` |
| A17 | `$MUP install hello-zip --dry-run -y`（先 remove） | E0；O:`hello-zip`；`! C:$HOME/Applications/HelloZip.app`；`installed.json` 不含 hello-zip |
| A18 | `$MUP show hello-zip` | E0；O:`Package: hello-zip`；O:`Version: 1.0.0`；O:`Source: fixture-local`；O:`Scope: user`；O:`Install: $HOME/Applications/` |
| A19 | `$MUP show hello-zip --json` | E0；J:`.data.manifest.id==="hello-zip"`；J:`.data.source==="fixture-local"` |
| A20 | `$MUP search zip` | E0；O:`hello-zip - Hello Zip (1.0.0)`；X:`hello-dmg` |
| A21 | `$MUP search`（无关键词，列全部） | E0；O:`hello-zip`；O:`hello-dmg` |
| A22 | 承 A11，`$MUP remove hello-zip -y` | E0；O:`Removing hello-zip (1.0.0)...`；O:`1 removed, 0 upgraded, 0 installed.`；`! C:$HOME/Applications/HelloZip.app`；J（后续 list）:无 hello-zip |
| A23 | 承 A22，再 `$MUP remove hello-zip -y` | E3；XN:`is not installed` |
| A24 | `$MUP remove hello-zip --dry-run -y`（已安装时） | E0；O:`hello-zip`；C:`$HOME/Applications/HelloZip.app`（未被删除） |
| A25 | 全新空环境（无 config.json）`$MUP show hello-zip` | E3；XN:`not found`（含建议运行 update）；`! C:$MUP_ROOT`（只读命令不建目录） |
| A26 | 空环境 `$MUP search firefox` | E0；O:`Run "mup update" first`；`! C:$MUP_ROOT` |
| A27 | `$MUP search --json` | E0；J:`.ok===true`；J:`.command==="search"`；`JSON.parse` 成功且只有一个对象 |
| A28 | `$MUP list --json`（空） | E0；J:`.data.packages.length===0` |
| A29 | `$MUP install pkg-demo -y` | E7；XN:`pkg`；`! C:$HOME/Applications/PkgDemo*` |
| A30 | `$MUP install http-zip -y` | E7；XN:`http`；O 不含 `Setting up`；无外网请求 |
| A31 | `$MUP install no-such-pkg -y` | E3；XN:`not found`；XN:`mup search`（建议） |
| A32 | `$MUP install bad-sha256 -y` | E4；XN:`SHA-256 mismatch`；`! C:$HOME/Applications/BadSha*`；`installed.json` 无记录 |
| A33 | `$MUP install hello-zip -y` 后 `$MUP list` 断言状态列 | E0；O:`installed`；无 `missing` |
| A34 | 手工 `rm -rf $HOME/Applications/HelloZip.app` 后 `$MUP list` | E0；O:`hello-zip`；O:`missing`（记录保留，仅状态变化） |
| A35 | 在 `$HOME/Applications` 放一个未管理的 `Stray.app`，`$MUP list` | E0；O:`stray` 或 `Stray`；O:`orphaned`；`installed.json` 未新增该条目 |
| A36 | 承 A35，`$MUP remove stray -y` | E3；XN:`is not installed`（不删未管理目录） |
| A37 | `$MUP update fixture-local`（指定源） | E0；O:`fixture-local`；其他源未触碰 |
| A38 | `$MUP update nope` | E3；XN:`not found` |
| A39 | `$MUP show hello-zip --repo fixture-local` | E0；O:`Source: fixture-local` |
| A40 | 无匹配 `$MUP search zzzz` | E0；O:`No packages found` |
| A41 | `$MUP search zip --json` | E0；J:`.data.results[0].id==="hello-zip"` |
| A42 | 配置文件缺失时 `$MUP update` | E0；O:`No repositories configured.` |
| A43 | `$MUP version -v`（verbose 不破坏输出） | E0；O:`mup ` |
| A44 | `$MUP help bogus` | E2；XN:`未知命令` |
| A45 | `$MUP list --upgradable` | E2；XN:`未知选项`；XN:`P1` |
| A46 | `NO_COLOR=1` 与 `--no-color` 下 `$MUP search zip` | E0；stdout 不含 `\033[` |
| A47 | `$MUP remove hello-zip` 且 stdin 关闭（`</dev/null`） | E5；C:`$HOME/Applications/HelloZip.app` 仍存在 |
| A48 | `$MUP show hello-zip` 且已安装 | E0；O:`Installed:` 行存在 |
| A49 | `$MUP search` 后 `$MUP list` 交叉一致（索引里有的包 list 不显示） | E0；`$MUP list` 输出不含 hello-zip（未安装） |
| A50 | 环境变量 `MUP_ROOT` 覆盖生效：`MUP_ROOT=$TB/alt $MUP update` | E0；C:`$TB/alt/index/index.json`；`! C:$HOME/.mup` |
| A51 | 全局 flag 位置：`$MUP --json version` 与 `$MUP version --json` | 两者 E0；输出同名 JSON |
| A52 | `$MUP install hello-zip hello-dmg -y`（批量） | E0；两者都 `Setting up`；`installed.json` 两条记录 |
| A53 | `$MUP repo add fixture-local --path "$MUP_FIXTURES/native-basic"` | E0；O:`Added repository fixture-local`；O:`Indexed`（注册后自动同步）；config.json 的 repos[] 含 name/kind=native/priority=100 |
| A54 | 承 A53，`$MUP repo list` | E0；O:`fixture-local`；O:`native`；O:`ok`；lastSyncedAt 为本次自动同步时间（**非 `never`**，匹配 `^\d{4}-\d{2}-\d{2}T`）；C:`$MUP_ROOT/repos/fixture-local/index.json`（repo list 自身不新建目录） |
| A55 | 承 A53，`$MUP repo remove fixture-local` | E0；config.json 不再含该源；`! C:$MUP_ROOT/repos/fixture-local`；已安装记录不变 |
| A56 | `$MUP repo add x owner/repo` | E2；XN:`tap shorthand`；config.json 未改变 |
| A57 | 启动 `tests/harness/https-server.ts` 后 `$MUP install https-zip -y` | E0；O:`Setting up https-zip`；C:`$HOME/Applications/HelloZip.app`；installed.json 记录含 sha256 与 signature 字段 |
| A58 | 承 A11，`$MUP show hello-zip` | E0；O:`Signature:`；O:`P2`（表示未强制校验） |

### 7.5 错误与边界（B 系列）

| ID | 场景 / 命令 | 期望 |
|----|-------------|------|
| B01 | 手工写 config.json 指向 `native-broken`（index.json 非法 JSON）后 `$MUP update` | E1；XN:`invalid`/`JSON`；`index/index.json` 不被写成半成品 |
| B02 | index 引用不存在的 manifest 文件 `$MUP update` | E10；O:`packages indexed`（可用者仍入索引）；XN:`manifest not found` |
| B03 | broken-schema.json（缺 name）`$MUP update` | E10；XN:`invalid manifest broken-schema`；C:`manifests/broken-schema.json` **不存在** |
| B04 | unsafe-paths.json（uninstall.paths 含 /usr/bin）`$MUP update` | E10；XN:`unsafe`/`uninstall.paths` |
| B05 | 未知命令 `$MUP bogus` | E2；XN:`未知命令`；stdout 为空 |
| B06 | 缺参数 `$MUP install` | E2；XN:`需要` |
| B07 | `$MUP remove` | E2；XN:`需要` |
| B08 | `$MUP show` | E2；XN:`需要 1 个包名` |
| B09 | installed.json 内容为 `{`（损坏）`$MUP list` | E1；XN:`corrupt state file` |
| B10 | 目标 .app 已存在但 installed.json 无记录，`$MUP install hello-zip -y` | E1；XN:`not managed by mup`；原目录内容未被修改（`shasum` 一致） |
| B11 | 目录不可写（`chmod 500 $HOME/Applications`）`$MUP install hello-zip -y` | E5；XN:`permission denied`；`installed.json` 无记录；`chmod 700` 还原 |
| B12 | 记录 path 指向 `$HOME/Applications/../evil.app`，`$MUP remove hello-zip -y` | E1；XN:`unsafe path`；该目录未被删除 |
| B13 | 人工制造记录 path 为 `/tmp/x.app`（在 install.dir 之外）`$MUP remove hello-zip -y` | E1；XN:`unsafe path`（越界拒绝） |
| B14 | 运行中应用：启动 fixture 的 Contents/MacOS 可执行文件后 `$MUP remove hello-zip -y` | E1；XN:`is running`；应用目录仍在；结束进程后 remove 成功 |
| B15 | 目标 .app 已存在且被 mup 记录（同 id 重装，未经 remove） | E1；XN:`remove` 建议；不覆盖 |
| B16 | `$MUP install hello-zip -y` 时 artifact 文件被删除 | E4；XN:`artifact not found`；无半成品目录（`ls $HOME/Applications` 与之前一致） |
| B17 | 非 macOS 平台（`MUP_FORCE_PLATFORM=linux $MUP version`） | E1；XN:`macOS only` |
| B18 | 无 config.json 且 $MUP_ROOT 指向不可写目录（`MUP_ROOT=/root/x`）执行 `$MUP update` | E5（权限不足）或 E1（无法创建）；XN 含路径；不创建半成品 |
| B19 | `$MUP repo add broken --path "$MUP_FIXTURES/native-broken"` | E1；XN:`invalid repository`；config.json 未新增条目 |
| B20 | 承 A53，再 `$MUP repo add fixture-local --path "$MUP_FIXTURES/native-basic"` | E1；XN:`already exists`；repos[] 仍只有一条 |
| B21 | `$MUP repo remove nope` | E3；XN:`not found`；config.json 未改变 |
| B22 | 关闭本地 https 服务（端口无人监听）后 `$MUP install https-zip -y` | E4；XN:`download failed`；`! C:$HOME/Applications/HelloZip.app`；installed.json 无记录 |

### 7.6 并发与锁（C 系列）

| ID | 场景 | 期望 |
|----|------|------|
| C01 | 后台 `$MUP update` 持锁时再执行 `$MUP install hello-zip -y` | 第二个 E6；XN:`another mup instance is running`；第一个仍 E0 |
| C02 | `$MUP version` 在锁被占用时执行 | E0（只读命令不加锁，不被阻塞）；耗时 < 1s |
| C03 | 持锁进程 `kill -9` 后立即 `$MUP install hello-zip -y` | E0；陈旧锁被自动清理（Q19）；`installed.json` 可正常 JSON.parse |

实现提示（不改变验收）：C01 可用 `MUP_TEST_HOLD_LOCK_MS=3000` 之类的测试钩子，或用 fixture 源放在命名管道后；**不得**为测试在生产代码里引入阻塞等待。

---

## 8. 需求追溯

| 设计来源 | P0 需求条目 | 验收用例 |
|---------|------------|---------|
| cli-spec §2.13（version） | §5.1 | A01–A03、A43 |
| cli-spec §2.17（help） | §5.2 | A04–A07、A44 |
| README P1（update）+ 本文 Q1 | §5.3 | A08–A10、A37、A42、B01–B04 |
| cli-spec §2.3（install）、D2、D3、repo-design §8 | §5.4 | A11、A14–A17、A29–A32、B10、B11、B15、B16 |
| cli-spec §2.8（list） | §5.5 | A12、A13、A33–A35、A45 |
| cli-spec §2.7（show） | §5.6 | A18、A19、A25、A39、A48 |
| cli-spec §2.6（search） | §5.7 | A20、A21、A26、A27、A40、A41 |
| cli-spec §2.4（remove）、README L30 | §5.8 | A22–A24、A47、A36、B12–B14 |
| D5、D7、cli-spec §1.4 | §3.7、§4.2 | C01–C03、B05–B08 |
| repo-design §8（安全清单） | §3.6 V1–V12 | B03、B04、B12、B13 |
| schema/manifest.schema.json | §3.6 V2、§5.6 | A18、A29、B03 |
| README P0 范围 + 本文 §2 | §1、§2 | A45（P1 flag 拒绝）、B17 |
| Q1 裁决 A8（repo 命令入 P0） | §1 S14、§3.2、§5.9 | A53–A56、B19–B21 |
| Q17 裁决 A9（https 下载 + SHA-256，http 拒绝） | §1 S4、§3.6 V5、§5.4 第 9 步、§7.2–§7.3 | A30、A57、B22 |
| Q3 裁决 A10（签名仅记录不阻断） | §2 N14、§3.5、§5.4 第 12 步、§5.6 | A58 |

---

## 9. 待确认（设计文档矛盾与空白）

> 本文**未**改动任何设计文档。以下每项给出当前采用的解释（已体现在上文需求中）与建议，待 Captain 或设计负责人确认；标【阻塞】的项在确认前开发应以本文解释为准先行实现。

| # | 涉及文档 | 问题 | 本文采用的解释 | 建议 | 阻塞 |
|---|---------|------|--------------|------|------|
| Q1 **【已裁决 · A8，2026-12-06】** | README P0 vs cli-spec 无 repo 子命令 | P0 要「原生源读取」，但 `repo add` 属 P2（README P2、D8），P0 没有注册源的命令，install 无从得知源在哪 | **裁决**：P0 保留 `repo add/list/remove`，仅支持本地目录与 `file://` 源；Tap 简写、网络克隆、cask 源转换归 P2。`repo add` 写入 config.json 的 `repos[]`，`update` 读已注册源的本地 index.json | 已并入 §1 S14、§3.2、§5.9；需回填 cli-spec 的 repo 子命令与 README 路线图 | 否（已裁决） |
| Q2 **【已裁决，2026-12-06】** | cli-spec §2.4 vs README L30 vs 本任务书 | cli-spec 说 remove「只删 uninstall.bundleIds/paths 与安装记录」，README L30 与本任务书说「remove 只删本体，purge 才清数据」 | **裁决**：P0 的 remove **只删** installed.json 记录的 `.app` 目录与记录；`uninstall.paths` / `bundleIds` 一概不动，留 P2 的 purge | 已并入 §5.8；需在 cli-spec §2.4 回填「P0 仅删应用本体；uninstall.paths 在 purge 的 P2 实现中处理」 | 否（已裁决） |
| Q3 **【已裁决 · A10，2026-12-06】** | D3 vs README P2 | D3 要求安装前验 SHA-256 + 签名 + 公证（spctl），README 把「签名/Gatekeeper 校验」排在 P2 | **裁决**：P0 做 SHA-256、arch/os、保留 quarantine；codesign/spctl **执行但仅记录**结果到 installed.json 的 `signature` 字段，**不阻断**；show 显示结果并恒标注「未强制校验（P2）」 | 已并入 §2 N14、§3.5、§5.4 第 12 步、§5.6；需把 D3 拆成 D3a（P0）/D3b（P2）回填 decisions.md | 否（已裁决） |
| Q4 | cli-spec §1.2/§3 | `--json` 在全局 flag 表里，但只有部分命令写了 --json 输出示例；未说明错误是否也走 JSON | 全部 P0 命令支持 `--json`，统一外壳（成功 `{ok,command,data}`、失败 `{ok:false,command,error}`），错误也走 JSON | 在 cli-spec §3 补齐「所有命令含 --json」与错误外壳示例 | 否 |
| Q5 | cli-spec §2.8 | list 状态列有 upgradable/held，但 P1 才有 upgrade/hold | P0 只输出 installed/missing/orphaned；`--upgradable`、`--orphaned` 在 P0 是未知选项（退出码 2），并在错误建议中提示 P1 | cli-spec 标注哪些状态属 P0 | 否 |
| Q6 | cli-spec §2.3 | install 提到 `--force`、`@version`，但 P0 无升级/无版本锁定语义 | P0 不实现 `--force` 与 `@version`（传入即退出码 7，因属「不支持的操作」）；同版本重复 install 输出「已安装」并退出 0（D7 幂等）。**注意**：架构 §6 在码 2 与码 7 两处都提到 `--force`，本文统一取 **7**（与 `@version` 一致），回填 cli-spec 时二者需一致 | P0 明确 `--force`/`@version` 为 P1；或在 P0 接受 --force 但行为等同重装（需先 remove，见 B15） | 否 |
| Q7 | cli-spec §2.4 | 「应用运行中提示退出，-y 时尝试优雅退出」——发送 AppleEvent/`osascript quit` 属额外复杂度与风险 | P0 用 `pgrep -f <app>/Contents/MacOS/` 检测，运行中即拒绝并退出码 1；**不**发送退出信号，`-y` 也不代劳 | 把优雅退出列为 P1；P0 只拒绝 | 否 |
| Q8 | repo-design §3.2/§4.2 | 原生源没有 index.json 的 schema 定义（只有 cask 转换产物的说明） | 本文 §3.3 定义最小 `index.json`（schemaVersion + packages[{id,name,version,manifest}]），作为 P0 源格式 | 补一份 `schema/index.schema.json` | 否 |
| Q9 | repo-design §3.5 | installed.json 与合并索引的结构在文档中只有字段清单，无具体 JSON 形状 | 本文 §3.4/§3.5 定义 | 事后补 schema，P0 以本文为准 | 否 |
| Q10 | cli-spec §1.1 | 无参数执行 mup 的行为未定义；`--version`（单横线长选项）未提 | 无参数 → stderr 用法摘要，退出码 2；`mup --version` 作为 `mup version` 的别名支持 | 明确 --version 别名（多数用户直觉） | 否 |
| Q11 | cli-spec §2.6 | search 无关键词时的行为未定义 | 列出索引全部包（APT `apt search` 无参报错，但列全部更有用且便于测试） | 二选一需确认；若要求 APT 严格语义则退出码 2 | 否 |
| Q12 | cli-spec §2.17 | help 列表是否包含 P1/P2 命令（标注未实现）未定义 | 只列 P0 命令，避免误导 | 可选：列全部并标 `(P1)`，但需稳定输出格式 | 否 |
| Q13 | repo-design §8.4 | arch/os 不匹配的退出码未指定（是跳过、警告还是失败） | 视为不支持的操作 → 退出码 **7**，不降级不尝试 | 在 §8 表格补退出码列 | 否 |
| Q14 | cli-spec §1.4 | 批量操作中「全失败」与「部分失败」的区分未定义 | 单包失败 → 该包错误码；多包全失败 → 首个失败项的错误码；部分成功 → **10**；update 全部源失败 → **1** | 在 cli-spec 补一段「多目标命令的退出码优先级」 | 否 |
| Q15 | D3、cli-spec §2.3 | `--no-quarantine` 在 P0 是否可用未定 | P0 保留 quarantine（不剥离 xattr），因此 `--no-quarantine` 不提供，传入 → 退出码 2 | 若要提供，需同时决定是否 `xattr -d com.apple.quarantine`，并考虑 Gatekeeper 提示体验（P2 一起做） | 否 |
| Q16 | 本文 §4.3 | `--json` 与交互确认如何共存（JSON 输出期间不能有提示） | `--json` 隐含 `-y`（非交互）；需要确认的破坏性操作在 --json 下直接执行并在 `data` 中回显 | 确认后写进 cli-spec §3 | 否 |
| Q17 **【已裁决 · A9，2026-12-06】** | repo-design §8.3 要求 artifact url 必须 https vs D6「运行时零依赖 + 内置 fetch」可用于下载 | P0 若允许 https 就必须实现下载+进度+代理+超时，成本高；且本机测试需联网 | **裁决**：P0 支持 https artifact 下载 + SHA-256 校验；`file://` 仅作离线/测试补充；`http` 明文与其他 scheme 一律拒绝（退出码 **7**）；测试用本地回环 https 服务，生产仍不访问外网 | 已并入 §1 S4、§3.6 V5、§5.4 第 9 步、§7.2–§7.3；需回填 repo-design §8.3 | 否（已裁决） |
| Q18 | schema install.scope | scope 可为 user 或 system，P0 是否支持 system 未定 | 只支持 `scope: user` 且 dir 必须在 $HOME 下；system → 退出码 7（不触碰 /Applications） | system 安装涉及权限与 sudo，P0 明确不做（NF8） | 否 |
| Q19 | D5 锁 | 锁的陈旧判定策略未定义 | 锁内容含 pid；启动时若 pid 不存活则删除锁并重试一次；存活则退出码 6 | 需注意 pid 复用风险：可同时校验 `startedAt` 与进程启动时间，P0 接受简单判定 | 否 |
| Q20 | README P0「install dmg/zip」 | 其他 format（tar、裸 app）行为未定义 | dmg/zip 支持；tar / app / pkg → 7（pkg 见 D2） | 保持最小面；tar 归 P2 | 否 |

**结论**：Q1、Q2、Q3、Q17 已于 2026-12-06 由 Captain 裁决（A8/A9/A10，见各行），本文 v0.2 已并入；**P0 无剩余阻塞项**。其余为「本文已定、事后回填设计文档」的细化项。任何一项被推翻时，只需改动 §5 对应命令与 §7 对应用例，不影响 §3 的数据契约骨架（Q8/Q9 除外）。

---

## 10. 变更记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-12-06 | 首版：P0 范围、非目标、数据契约、8 个命令规格（含 update 最小桩）、非功能需求、A01–A52 / B01–B18 / C01–C03 可执行验收、需求追溯、20 条待确认 |
| 0.2 | 2026-12-06 | 同步 4 项裁决：Q1（repo add/list/remove 入 P0，仅本地/file:// 源，N5 作废，新增 §5.9 与 S14、A53–A56/B19–B21）；Q2（remove 只删本体，已与 v0.1 一致）；Q3（codesign/spctl 仅记录不阻断，signature 字段，N14 改写，A58）；Q17（https 下载 + SHA-256，http 拒绝，N16 作废，A30 改 http→7，新增 A57/B22 与本地回环 https 测试）；§7 新增 https-zip/http-zip fixture；§8 追溯补 3 行；§9 标记【已裁决】并去掉阻塞 |
| 0.3 | 2026-12-06 | A54 语义对齐 t10 裁决（repo add 保留自动同步）：§5.9 第 4–5 步改为注册后立即同步（成功写 `lastSyncedAt`，失败不撤销注册、仍退出 0），示例补 `Indexed ...` 行，repo list 的 `never` 收窄为「从未成功同步」；A53 补 `Indexed` 断言；A54 期望由 `never` 改为 `ok` + 本次同步时间 + `repos/<name>/index.json` 存在。P0 范围与其余用例不变 |

**文档维护约定**：本文是 P0 开发与测试的唯一需求依据。开发不得自行扩大范围（新命令、新 flag、新依赖）；测试用例编号（A/B/C）固定，新增用例只追加不重排。设计文档与本文冲突时，先更新本文的 §9 并同步设计文档，再改代码。
