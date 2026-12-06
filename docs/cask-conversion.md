# mup Cask 转换规格 v1

> 状态：v1 草案（待实现）｜适用阶段：P1 前置（Cask 转换与官方源）｜作者：requirements-analyst

本文档定义「Homebrew Cask JSON -> mup Manifest」的字段映射、artifact 映射、变体选择算法、官方源结构、HTTPS 源同步行为，以及独立转换器 mup-cask-convert 的可执行接口。它是实现任务与测试任务的唯一依据；与 docs/decisions.md D13-D15 配套，不得与之冲突。

---

## 0 文档约定

### 0.1 权威顺序

1. docs/decisions.md（决策记录，含 D1 被 D13 收窄后的版本）
2. 本文档（Cask 转换与官方源规格）
3. docs/p0-requirements.md（Manifest 校验 V1-V12、退出码、native 源结构、原子写与锁）
4. docs/cli-spec.md（命令语法与输出风格）
5. schema/manifest.schema.json（格式约束的机器可读来源）

冲突时以序号小者为准；本文档与 p0-requirements 的冲突需在本文档 §12 记录，不擅自修改 p0 文档。

### 0.2 标记

- 【必须】：实现与测试都必须满足，缺一即不通过。
- 【建议】：实现可先简单处理，但需在报告中记录。
- 【不做】：本轮明确不做，见 §11。
- 「样本」指 2026-12-06 抓取的 7 个真实 cask JSON（见 0.4），样本文件不入库。

### 0.3 数据基准（2026-12-06 实测）

| 项 | 值 |
|---|---|
| 全量端点 | https://formulae.brew.sh/api/cask.json |
| HTTP 状态 | 200 |
| 字节数 | 19,760,479（约 19 MB） |
| ETag | "6b156b09-12d855f" |
| Last-Modified | Sun, 06 Dec 2026 14:02:49 GMT |
| cask 总数 | 7,883 |
| 有 app artifact | 4,276 |
| 无 app 且无 pkg | 2,952 |
| 含 pkg artifact | 657（其中 URL 直接以 .pkg 结尾 377） |
| sha256 为 no_check | 2,780 |
| auto_updates true | 2,152 |
| 含 variations | 1,564 |
| 含 language_variations | 29 |
| token 含 @ | 263 |
| token 不符合 ID_PATTERN（含 @ 或 +） | 274 |
| 顶层 disabled | 846 |
| 顶层 deprecated | 214 |
| 含 depends_on.macos | 1,975（>= 1,971、== 4） |
| 含 depends_on.arch（仅 arm64） | 201 |
| 无扩展名的分发 URL | 2,278（其中含 app artifact 101） |
| URL 后缀分布 | dmg 3,078 / zip 1,858 / noext 2,278 / pkg 382 / tar 283 / script 4 |

这些数字用于 §6.5 的发布范围估算与测试基数，不作为硬编码依据；实现必须在运行时统计并写入 upstream.json。

### 0.4 样本

| token | 体积(字节) | 用途 |
|---|---|---|
| firefox | 27,573 | 语言变体、%20 URL、command_wrapper、zap trash+rmdir |
| vlc | 3,550 | base 为 arm64.dmg + macOS 代号变体为 intel64.dmg |
| 1password | 5,046 | base 为 aarch64.zip + macOS 代号变体为 x86_64.zip、depends_on.macos、uninstall.launchctl |
| visual-studio-code | 4,256 | base 为 darwin-arm64、无扩展名 URL、arm64_big_sur 组合键、变体 version 不同、binary x2 |
| iterm2 | 2,680 | zip、depends_on.macos >= 13 |
| ghostty | 2,816 | dmg、manpage + 三种 completion |
| google-chrome | 3,109 | universal URL、sha256 = no_check、zap.launchctl、bundle_version |

回归测试要求把 7 个样本放入 tests/fixtures/cask-json/ 并对 §9 的期望逐条断言。

---

## 1 背景与目标

### 1.1 为什么不解析 Ruby DSL

Homebrew Cask 的上游定义是 Ruby DSL（Casks/*.rb），其中包含字符串插值、条件分支、甚至可执行 Ruby 代码。解析它不是「读文本」，而是「安全地解释一门语言」，风险与成本都不成比例：

- 【必须】不执行任何 Ruby 代码，不引入 Ruby 运行时依赖（D6 零依赖承诺）。
- 【必须】不解析 .rb；旧路线（D1 的 Converter Protocol v1 以 .rb 为输入）由 D13 取代。
- 【必须】只消费上游预计算好的 JSON，转换器是纯 JSON -> JSON 变换。

### 1.2 输入端点

| 端点 | 用途 | 实测 |
|---|---|---|
| https://formulae.brew.sh/api/cask.json | 全量 cask 数组（7,883 条） | 200，19.7 MB，ETag 可用 |
| https://formulae.brew.sh/api/cask/<token>.json | 单 cask 对象 | 200（7 个样本全部命中） |

【必须】官方源同步使用全量端点（一次请求覆盖全部 cask）；单包端点仅用于调试与样本回归测试。

### 1.3 目标与成功标准

【必须】官方源可被 P0 客户端直接消费（native 源格式：index.json + manifests/<id>.json），无需客户端再转换。

【必须】以下 7 个样本应用在官方源中可安装（x86_64 目标）：firefox、vlc、1password、visual-studio-code、iterm2、ghostty、google-chrome。

【必须】转换是确定性的：同一输入 + 同一转换器版本 + 同一目标（arch/macos）-> 同一输出字节（时间戳字段除外，见 §8.6）。

【必须】每个包的转换决策可追溯：upstream.json + conversion-report.json 能回答「为什么这个包没进索引」。

### 1.4 全量数据的关键形态（用于设计规则）

- 46% 的 cask 没有 app artifact（2,952 无 app 且无 pkg）：它们只提供 font/binary/driver/plugin 等，P0 不装，见 §6.5。
- 只有 2 个 cask 同时含 app 与 pkg；3 个含 app 与 installer；1 个含 app 与 suite：这意味着「app 优先、其余标 unsupported」的规则只影响极少数包。
- 30% 的 cask URL 无扩展名（2,278），其中 101 个是 app 包（如 VS Code 的 darwin/stable）：format 不能只靠后缀，见 §4.7。
- 35% 的 cask 无校验值（2,780 个 no_check）：必须显式标未校验，见 §3.6。
- variations 的键只有 16 种：big_sur/monterey/ventura/sonoma/sequoia/tahoe/golden_gate 七个代号，arm64_<代号> 组合，x86_64_linux/arm64_linux 两个 Linux 键。见 §5.1。
- variations 的值不只是 URL：还可以覆盖 version（181 个 cask）、artifacts（2,179 处）、depends_on（697 处）、auto_updates（64 处）、language_variations（32 处），以及 disabled/deprecated。见 §5.2。

---

## 2 输入格式

### 2.1 单 cask 对象的顶层字段（实测全集）

| 字段 | 类型 | 说明 |
|---|---|---|
| token | string | 主标识，当前全小写、仅 [a-z0-9-] 与 @、+；用于 id |
| full_token | string | 完整 token，可能与 token 相同（样本中全部相同） |
| name | string[] | 显示名数组，name[0] 是主名，其余是别名 |
| desc | string? | 一句话描述 |
| homepage | string | 官网 |
| version | string | 版本，可能含逗号 build（如 1.2.3,456） |
| url | string | 分发地址（可能含 %20、查询串、无扩展名） |
| sha256 | string | 64 位十六进制，或字面量 no_check |
| artifacts | object[] | artifact 声明，见 §4 |
| variations | object | 变体，键见 §5.1 |
| language_variations | object[] | 语言变体，元素含 languages/default/value/url/sha256 |
| depends_on | object | macos（>=、==）、maximum_macos、arch、cask、formula、linux |
| conflicts_with | object | 冲突声明（388 个 cask） |
| caveats | string? | 安装提示（202 个 cask） |
| auto_updates | boolean | 应用自带更新器 |
| bundle_version | string? | 上游 Bundle 版本（firefox 16126.11.18、chrome 8127.89） |
| bundle_short_version | string? | 上游短版本（chrome 158.0.8127.89） |
| disabled / deprecated | boolean | 上游已禁用/弃用 |
| url_specs | object | 下载选项，实测 86 处全为空对象 {} |
| container | object | 容器类型，如 {"type":"naked"}（8 处） |
| rename | object[] | 安装时文件重命名规则（非空 16 处） |
| languages | string[] | 语言列表（firefox 103 项） |

【必须】未知字段忽略而不是报错（上游会持续加字段）；但已知字段的语义必须按本文档处理，不得静默丢弃。

### 2.2 variations 值对象

variations 的值是「base 对象的局部覆盖」，实测可出现以下键：

```
url / sha256 / version / artifacts / depends_on / auto_updates / desc /
caveats / caveats_rosetta / language_variations / conflicts_with /
container / deprecated / deprecation_date / deprecation_reason / disabled /
disable_args / disable_date / disable_reason / rename / skip_livecheck / url_specs
```

合并规则见 §5.2。

---

## 3 字段映射（Cask JSON -> mup Manifest）

### 3.1 映射总表

【必须】下表覆盖 P0 schema 能表达的每一个字段；未列出的 cask 字段一律忽略（上游扩展字段），但 artifacts/variations/depends_on 的语义必须完整处理。

| # | cask 字段 | manifest 字段 | 规则 | 样本证据 |
|---|---|---|---|---|
| M1 | token | id | 必须匹配 ^[a-z0-9][a-z0-9._-]*$；不匹配见 3.3 | 7 样本全部匹配 |
| M2 | token | upstream.ref | 原样记录，便于回溯 | firefox |
| M3 | name[0] | name | 取第一个；name[1..] 为别名，schema 无别名字段，写入 notes | vscode 有两个名字 |
| M4 | desc | description | 可选，原样 | firefox: Web browser |
| M5 | homepage | homepage | 必须为 http(s) URL；缺失时省略字段 | 全部样本有 |
| M6 | version | version | 规范化见 3.2；变体 version 优先（§5.2） | vscode 变体 1.106.3 |
| M7 | url（选中变体后） | artifacts[0].url | 原样保留：不解码 %20、不改写查询串、不强制 https 升级 | firefox URL 含 %20 |
| M8 | sha256（选中变体后） | artifacts[0].sha256 | no_check 或 null -> 省略字段 + notes 标记；其余必须是 64 位小写十六进制，大写需转小写 | chrome 为 no_check |
| M9 | artifacts（选中变体后） | artifacts[] / uninstall / purge / unsupported[] | 见 §4 | 见 §4 |
| M10 | auto_updates | update.strategy | true -> self；false/缺失 -> 有 sha256 用 managed，无 sha256 用 manual | 7 样本中 5 个 true |
| M11 | depends_on.macos >= | os.min | 值可为字符串或数组（实测均为数组）；数组取版本最小者；只保留 major | 1password 为 ["12"] |
| M12 | depends_on.macos == | os.min | 取该值，notes 标注上游要求精确版本；P0 只按 min 判断 | 4 例 |
| M13 | maximum_macos < | os.max | 只保留 major；变体可覆盖 | 2 例（<=14、<=13） |
| M14 | depends_on.arch | unsupported[] + 排除 | 若只允许 arm64 而目标为 x86_64，该包排除出索引并记 report | 201 例，全为 arm64 |
| M15 | depends_on.cask / formula | unsupported[] | feature 为 depends:cask / depends:formula，reason 记录依赖名 | 少量 |
| M16 | bundle_version | notes | schema 无对应字段，写入 notes 前缀 | firefox 16126.11.18 |
| M17 | bundle_short_version | notes | 同上 | chrome 158.0.8127.89 |
| M18 | conflicts_with | unsupported[] | feature 为 conflicts_with，reason 记录被冲突包 | 388 例 |
| M19 | caveats | notes | 追加到 notes；过长截断到 500 字符并注明 | 202 例 |
| M20 | languages / language_variations | 无字段 | 只用于选 URL（§5.4），选中结果写入 report | firefox 103 语言 |
| M21 | disabled / deprecated | 无（排除） | 不进索引，记 skipped 分类；变体内 disabled 同样排除 | 846 / 214 |
| M22 | container.type = naked | 无（仅记录） | naked 表示直接分发（非磁盘镜像），format 由 URL 推断 | 8 例 |
| M23 | url_specs（非空） | unsupported[] | 实测 86 处全为空对象，非空时记 featureurl_specs 并排除该包 | 86 处全为 {} |
| M24 | rename（非空） | unsupported[] | 影响安装后文件名，P0 不支持，记 unsupported | 16 例 |

【必须】转换器必须输出 provenance：converter.name=mup-cask-convert、converter.version=转换器版本、converter.protocol=2、convertedAt=ISO8601 UTC；upstream.source=homebrew-cask、upstream.ref=token、upstream.url=单包 JSON URL、upstream.syncedAt=抓取时间。

【必须】manifest.schemaVersion 固定为 1；id 与 name 必填；artifacts 至少 1 项（否则该包不进索引）。

### 3.2 版本规范化

cask 的 version 可能包含逗号分隔的 build 号（如 1.2.3,456）或点号尾缀，规则如下：

1. 【必须】若有逗号，取第一个逗号前的主版本作为 manifest.version；逗号后的部分作为 build，写入 notes 的 build 前缀（如 build: 456）。
2. 【必须】不做零填充、不做 semver 补全、不改写 1.0 为 1.0.0；manifest.version 允许任意非空字符串。
3. 【必须】去除首尾空白；若 cleaning 后为空，该包转换失败（记 fail，不写 manifest）。
4. 【必须】变体提供 version 时，用变体的 version 覆盖 base version（vscode big_sur 变体 1.106.3 覆盖 base 1.149.0）；这是唯一允许「版本回退」的场景。
5. 【建议】若 version 内含 / 或空格等不适合索引的字符，保留但不做 URL 编码（索引是 JSON）。

示例：1.2.3,456 -> 1.2.3（notes: build: 456）；161.0.1 -> 161.0.1； 8.12.48 -> 8.12.48。

### 3.3 id 与非法 token

【必须】id = token 原样（全小写），不做分词、不做别名。

token 可分为三类：

| 类别 | 形态 | 数量 | 处理 |
|---|---|---|---|
| 合规 | ^[a-z0-9][a-z0-9._-]*$ | 约 7609 | 直接使用 |
| 含 @ | 如 1password@7、firefox@nightly、node@22 | 263 | 视为「版本化 token」：id 取 @ 前的部分；若 @ 前部分已被同源另一条 cask 占用（非 @ 版本），保留基础 id 给无 @ 的那条，@ 版本记 skipped 并写 report 原因 duplicate-base-id；若只有 @ 版本存在，则用基础 id 并在 notes 记录原 token |
| 含 + 或其他非法字符 | 11 个（iina+、qlc+、xournal++、nextpad++ 等） | 11 | 【必须】按确定性改写法转 id：+ 替换为 -plus，连续 + 折叠为一个 -plus，其余非法字符替换为 -，压缩连续 -，去掉首尾 -，得到候选 id；候选未被占用则直接用（iina+ -> iina-plus，xournal++ -> xournal-plus）；被占用则追加 -<短哈希>（sha256(token) 前 8 位）。upstream.ref 保留原 token |

【必须】id 冲突时（不同 token 规范化后相撞），保留字典序小者的裸 id，另一条加短哈希后缀，并在 report 记录。

【必须】官方源不得包含 id 冲突的两条 manifest（索引 id 唯一）。

### 3.4 os 与 arch

【必须】os.min / os.max 只写 major 数字字符串（如 12、13、14、15、26、27）；不写补丁号。

【必须】arch 声明写在 artifacts[].arch（数组，取值 x86_64 / arm64 / universal）：

- URL 明确含 arm64 或 aarch64：arch=[arm64]
- URL 明确含 intel64 或 x86_64 或 i386：arch=[x86_64]
- URL 含 universal 或无法判定：arch=[universal]
- 变体选择决定架构时，以变体键为准（arm64_ 前缀 -> arm64；无前缀的 macOS 代号键 -> x86_64）

【必须】官方源为单一架构目标生成（默认 x86_64），因此产物中每个包的 arch 应与源目标一致或含 universal；这与「一个源服务多架构」是不同策略，见 §6.7。

### 3.5 update.strategy

| cask 输入 | manifest update | 理由 |
|---|---|---|
| auto_updates = true | {"strategy": "self"} | 应用自带更新器，mup 不应覆盖（如 firefox、chrome） |
| auto_updates = false/缺失 且 有 sha256 | {"strategy": "managed"} | mup 可在 P1 检测新版本 |
| auto_updates = false/缺失 且 无 sha256 | {"strategy": "manual"} | 无法可靠检测，只能手动 |

【必须】P0 客户端不因 strategy 改变安装行为；该字段只影响 P1 upgrade 与 list 的 upgradable 判定。

### 3.6 校验值

1. 【必须】sha256 为 no_check 或 null 或缺失 -> 不写 artifacts[].sha256，并在 notes 追加 未校验（上游 no_check）。
2. 【必须】其余必须是 /^[a-f0-9]{64}$/；大写转为小写；不匹配则该包转换失败（记 fail，原因 invalid-sha256），不写 manifest。
3. 【必须】官方源不得为无校验包伪造校验值。

### 3.7 bundle 版本与别名

- bundle_version / bundle_short_version 不以独立字段存在（schema 无扩展位）：写入 notes，格式为 bundle_version: <v>; bundle_short_version: <v>。
- name[1..] 别名写入 notes，格式为 aliases: a, b。
- 【必须】notes 多段用分号+空格连接；总长度不超过 1000 字符（超出截断并加 ...）。

### 3.8 确定性输出

【必须】对同一输入、同一 --arch/--macos、同一转换器版本，两次转换的 manifests 目录逐字节相同，唯一例外是 provenance.convertedAt 与 upstream.syncedAt（由 --now 参数注入；不给 --now 时用当前时间，此时两次结果只允许这两个字段不同）。

【必须】JSON 序列化固定 2 空格缩进、键顺序按本规格出现顺序、文件末尾单个换行、UTF-8 无 BOM。

【必须】数组顺序确定性：artifacts 保留上游顺序；unsupported 按 feature 字典序排序；notes 段按上文顺序。

---

## 4 artifact 映射

### 4.1 总表（P0 决策：app 装，其余登记）

cask 的 artifacts 是对象数组，每项只有一个「类型键」（可能与 target 并列）。P0 只安装 .app，其他一律登记为 unsupported（禁止静默忽略）。

| artifact 键 | 含义 | P0 决策 | 落点 |
|---|---|---|---|
| app | 安装 .app 到 Applications | 【支持】-> artifact type=app | artifacts[] + install{scope:user,dir:~/Applications,target}；见 4.2 |
| pkg | 安装 .pkg 安装包 | 【不支持】 | unsupported feature=artifact:pkg；含 pkg 且无 app 的包不进索引，app+pkg 并存时保留 app（见 4.3、6.6） |
| binary | 链接可执行文件 | 不支持 | unsupported feature=artifact:binary |
| command_wrapper | 生成包装脚本（如 firefox） | 不支持 | unsupported feature=artifact:command_wrapper |
| manpage | 安装 man 手册 | 不支持 | unsupported feature=artifact:manpage |
| bash_completion / zsh_completion / fish_completion | shell 补全 | 不支持 | unsupported feature=artifact:<键名> |
| generate_completions_from_executable | 运行程序生成补全 | 不支持 | unsupported feature=artifact:generate_completions_from_executable |
| font | 字体 | 不支持 | unsupported feature=artifact:font |
| colorpicker | 颜色选择器插件 | 不支持 | unsupported feature=artifact:colorpicker |
| qlplugin | Quick Look 插件 | 不支持 | unsupported feature=artifact:qlplugin |
| mdimporter | Spotlight 导入器 | 不支持 | unsupported feature=artifact:mdimporter |
| prefpane | 系统偏好设置面板 | 不支持 | unsupported feature=artifact:prefpane |
| screen_saver | 屏幕保护 | 不支持 | unsupported feature=artifact:screen_saver |
| input_method | 输入法 | 不支持 | unsupported feature=artifact:input_method |
| keyboard_layout | 键盘布局 | 不支持 | unsupported feature=artifact:keyboard_layout |
| service | 服务菜单项 | 不支持 | unsupported feature=artifact:service |
| audio_unit_plugin | AU 插件 | 不支持 | unsupported feature=artifact:audio_unit_plugin |
| vst_plugin / vst3_plugin | VST 插件 | 不支持 | unsupported feature=artifact:VST 键名 |
| dictionary | 词典 | 不支持 | unsupported feature=artifact:dictionary |
| suite | 多 app 套件（AMPPS） | 不支持 | unsupported feature=artifact:suite |
| installer | 自定义安装脚本 | 不支持 | unsupported feature=artifact:installer |
| app_image | 挂载/分发 AppImage | 不支持 | unsupported feature=artifact:app_image |
| preflight_steps / postflight_steps | 安装前后步骤 | 不支持 | unsupported feature=artifact:<键名> |
| uninstall_preflight_steps / uninstall_postflight_steps | 卸载前后步骤 | 不支持 | unsupported feature=artifact:<键名> |
| uninstall | 卸载声明 | 【部分支持】 | uninstall.bundleIds；见 4.4 |
| zap | 深度清理声明 | 【部分支持】 | purge.paths；见 4.5 |
| target | 与 app/binary 等并列的目标路径 | 不单独成项 | 参与 app 目标推导，见 4.2 |

【必须】每个未安装的 artifact 都产生一条 unsupported[]，feature 名固定为 artifact:<key>（如 artifact:binary），reason 说明为何不装。

### 4.2 app artifact

输入形态：

```json
{"app": ["Firefox.app"], "target": "/Applications/Firefox.app"}
{"app": ["Visual Studio Code.app"], "target": "/Applications/Visual Studio Code.app"}
{"app": ["Airfoil/Airfoil Satellite.app"], "target": "/Applications/Airfoil Satellite.app"}
{"app": ["Install Box Tools.app/Contents/Resources/Box Edit.app", {"target": "~/Library/Application Support/Box/Box Edit.app"}]}
```

规则：

1. 【必须】bundleName = app 数组第 1 个元素的 basename（若元素是对象，取 path/target 的 basename），必须以 .app 结尾；多个 app 见 4.6。
2. 【必须】artifact.type = app；artifact.format = app（format 描述安装物类型，app 表示已解压的应用包；分发物 format 由 4.7 单独推断并在 index.json 的 download 字段表达，二者不是同一字段含义）。
3. 【必须】install.scope = user；install.dir = ~/Applications（【必须】不用 /Applications，P0 免提权）。
4. 【必须】install.target = <bundleName>（相对 install.dir 的 bundle 名，不带 ~ 前缀）；install.dir 固定 ~/Applications。客户端要求 target 为相对路径，绝对路径（含 ~/Applications/... 形式）会被拒绝；无论 cask 的 target 写 /Applications 还是 ~/Library/...，一律装到用户目录。
5. 【必须】cask target 不在 /Applications 或 ~/Applications 下时，额外写 unsupported feature=artifact:app，reason 为「上游目标 <target>，mup 安装到 ~/Applications」。
6. 【必须】bundleId：cask 无显式 bundleId 字段，从 artifacts 的 uninstall.quit 取第一个（见 4.4）；没有则省略字段并在 report 标记 bundleId 未知（影响 remove 的进程退出，不影响删除）。
7. 【必须】artifact.arch 按 3.4 推断。
8. 【必须】app 数组长度大于 1 时按 4.6 处理。

### 4.3 pkg artifact

【必须】含 pkg artifact 的 cask 在 P0 一律不安装：

- artifacts[] 中不产生 pkg 项（P0 客户端不实现 pkg 安装，D2）；
- 写 unsupported feature=artifact:pkg，reason 含 pkg 文件名；
- 【必须】该包默认不进入官方源索引（installable=false 的包对客户端无意义，只会让 search 出来却装不了）；是否进索引由 §6.6 的排除矩阵决定：含 pkg 且无 app 的排除；同时含 app 与 pkg 的保留（装 app，pkg 记 unsupported）。

【必须】转换器不得把 pkg 伪装成 dmg/zip。

### 4.4 uninstall

输入形态（实测两种）：

```json
{"uninstall": [{"quit": "org.mozilla.firefox"}]}
{"uninstall": [{"launchctl": "com.microsoft.VSCode.ShipIt"}, {"quit": "com.microsoft.VSCode"}]}
{"uninstall": [{"launchctl": ["2BUA8C4S2C.com.1password.browser-helper", "com.1password.1password-launcher"]}, {"quit": "com.1password.1password"}]}
{"uninstall": [{"pkgutil": "com.google.pkg.Keystone"}]}
```

规则：

1. 【必须】quit（字符串或数组，元素可能是 bundleId 或 app 名）-> uninstall.bundleIds[]（去重，保持顺序）。若元素不含点（不是 bundleId 形态）则跳过并记 unsupported feature=uninstall:quit，reason 记录原值。
2. 【必须】launchctl（字符串或数组）-> P0 不执行 launchctl 操作，记 unsupported feature=uninstall:launchctl，reason 记录 label 列表（1password 2 个、vscode 1 个）。
3. 【必须】pkgutil（字符串或数组）-> uninstall.pkgReceipts[]（schema 支持）；P0 remove 不执行 pkgutil forget，记 unsupported feature=uninstall:pkgutil。
4. 【必须】uninstall 中的其他键（signal、delete、script 等）-> unsupported feature=uninstall:<键名>。
5. 【必须】uninstall 可出现在 artifacts 数组中多个位置；按出现顺序合并。

### 4.5 zap

输入形态：

```json
{"zap": [{"trash": ["~/Library/Caches/org.mozilla.firefox", "~/Library/Preferences/org.mozilla.firefox.plist"]}, {"rmdir": ["~/Library/Application Support/Mozilla"]}]}
{"zap": [{"launchctl": ["com.google.keystone.agent"]}, {"trash": ["/Library/Caches/com.google.SoftwareUpdate.*"]}]}
```

规则：

1. 【必须】trash -> purge.paths[]（字符串或数组均摊平），purge.trash = true；
2. 【必须】rmdir -> purge.paths[]；两者都有时 trash=true（trash 优先）；只有 rmdir 时 purge.trash = false。
3. 【必须】launchctl -> unsupported feature=zap:launchctl；其他键（script、delete 等）-> unsupported feature=zap:<键名>。
4. 【必须】路径安全过滤（最终以 P0 的 isUnsafePath 为准，见 p0-requirements §3.6 V11）：
   - 允许 ~/Library/... 与 ~/.config/... 等用户目录路径；
   - 允许 /Applications/<bundleName>（应用本体，remove 已处理，可从 purge 中去重）；
   - /Library/ 下只保留 /Library/Caches、/Library/Application Support、/Library/Preferences 前缀；其他 /Library 路径（如 /Library/Logs/DiagnosticReports/firefox_*、/Library/Google/...）丢弃并记 unsupported feature=zap:unsafe-path；
   - 含通配符 * 的路径：仅当通配符前的前缀在允许列表内时保留，且 remove/purge 必须自行展开；P0 purge 未实现，仅存记录；
   - 绝对路径 / 根、/System、/usr、/bin、/etc 一律丢弃并记 unsupported。
5. 【必须】purge.paths 去重后保持上游出现顺序；数量超过 200 条时截断并记 unsupported feature=zap:truncated。

### 4.6 多 app artifact

实测分布：2 个 app 13 例、3 个 5 例、4 个 2 例（共 20 例）。

规则：

1. 【必须】只取第一个 app 作为主 artifact（type=app），其余每个 app 写一条 unsupported feature=artifact:app，reason 为「附加应用 <bundleName>，P0 只安装主应用」。
2. 【必须】若第一个 app 的目标路径不在 /Applications 或 ~/Applications 下（box-tools 在 ~/Library/Application Support/Box），主应用仍装到 ~/Applications/<bundleName>，并额外记 unsupported 说明原目标。
3. 【必须】app 数 ≥ 3 的套件（boxy-suite 等）整体排除（reason multi-app-suite），不装一半；这与 §6.6 排除矩阵第 5 条一致。app 数为 2 时按规则 1 安装主应用。

### 4.7 format 推断（不能只看后缀）

manifest 有两个不同的 format 概念，【必须】分清：

- artifact.format：安装物类型，枚举 app/dmg/zip/tar/pkg。P0 只安装 .app，因此 artifact.type 恒为 app、artifact.format 恒为 app。
- 分发物是 dmg 还是 zip 决定客户端下载后走哪条解包路径，manifest 无字段表达，【必须】在 conversion-report.json 的 format 字段记录，并在 index.json 的包条目 download 对象中给出（见 §6.3），供客户端预检与报错文案使用。

推断算法（转换器实现，客户端只读结果）：

```js
function inferFormat(url, head) {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (path.endsWith(".dmg")) return "dmg";
  if (path.endsWith(".zip")) return "zip";
  if (path.endsWith(".pkg")) return "pkg";
  if (path.endsWith(".appimage")) return null;
  if (/\.(tar\.gz|tgz|tar\.bz2|tar\.xz|tar)$/.test(path)) return "tar";
  const cd = head.contentDisposition || "";
  const m = /\.(dmg|zip|pkg|tar\.gz|tgz)([";]|$)/i.exec(cd);
  if (m) return m[1] === "tgz" ? "tar" : m[1];
  const ct = (head.contentType || "").toLowerCase();
  if (ct.includes("x-apple-diskimage")) return "dmg";
  if (ct.includes("zip")) return "zip";
  if (ct.includes("x-newton-compatible-pkg")) return "pkg";
  if (ct.includes("octet-stream") && path.endsWith(".pkg")) return "pkg";
  return null;
}
```

【必须】探测使用 HEAD（超时 30s、跟随重定向 ≤5、仅 https）；不允许 GET 下载完整文件。

【必须】推断失败（null）的包记 fail（reason format-unknown）并不进索引，禁止猜测。7 样本中 vscode 的 darwin/stable 无扩展名，必须靠 Content-Type 或 Content-Disposition 判定为 zip。

【建议】Actions 环境可对 101 个 noext+app 的样本做一次性人工核对，结果缓存到 tests/fixtures/cask-format-overrides.json，避免每次全量 HEAD 请求（约 2,278 次）。

### 4.8 转换后自校验

【必须】每个生成的 manifest 在写入前必须通过：

1. JSON Schema 校验（schema/manifest.schema.json，ajv 或等价零依赖实现）；
2. P0 的 V1-V12 业务校验（见 docs/p0-requirements.md §3.6）：id 与文件名一致、artifacts 非空、type=app 必须有 bundleName、sha256 格式、install.scope/dir 合法、路径无 ..、URL 协议为 https（file:// 仅用于本地 fixture 测试，官方源必须 https）、os.min 可解析；
3. 唯一性：索引内 id 唯一、manifests 目录内文件名唯一。

【必须】校验失败的包记 fail 并写 report，绝不写入索引；全量转换中单个包失败不中断（除非 --strict）。

### 4.9 完整示例：firefox（x86_64，macOS 26）

```json
{
  "schemaVersion": 1,
  "id": "firefox",
  "name": "Mozilla Firefox",
  "description": "Web browser",
  "homepage": "https://www.mozilla.org/firefox/",
  "version": "161.0.1",
  "notes": "bundle_version: 16126.11.18; bundle_short_version: 161.0; language: en-US",
  "artifacts": [
    {
      "type": "app",
      "format": "app",
      "url": "https://download-installer.cdn.mozilla.net/pub/firefox/releases/161.0.1/mac/en-US/Firefox%20161.0.1.dmg",
      "sha256": "ca0d765e5c4bbf95015aafedafcbfb3a5dfd610cbf3287d84f84e82812e48956",
      "arch": ["x86_64"],
      "bundleId": "org.mozilla.firefox",
      "bundleName": "Firefox.app",
      "install": { "scope": "user", "dir": "~/Applications", "target": "Firefox.app" }
    }
  ],
  "update": { "strategy": "self" },
  "uninstall": { "bundleIds": ["org.mozilla.firefox"] },
  "purge": {
    "trash": true,
    "paths": [
      "~/Library/Caches/org.mozilla.firefox",
      "~/Library/Preferences/org.mozilla.firefox.plist",
      "~/Library/Application Support/Mozilla"
    ]
  },
  "unsupported": [
    { "feature": "artifact:command_wrapper", "reason": "Homebrew 命令包装 firefox，mup 不安装 CLI 包装" },
    { "feature": "artifact:manpage", "reason": "P0 不安装 man 手册" },
    { "feature": "zap:unsafe-path", "reason": "丢弃 /Library/Logs/DiagnosticReports/firefox_*" }
  ],
  "upstream": {
    "source": "homebrew-cask",
    "ref": "firefox",
    "url": "https://formulae.brew.sh/api/cask/firefox.json",
    "syncedAt": "2026-12-06T15:00:00Z"
  },
  "provenance": {
    "converter": { "name": "mup-cask-convert", "version": "1.0.0", "protocol": 2 },
    "convertedAt": "2026-12-06T15:00:00Z"
  }
}
```

注意：示例中的 purge.paths 只保留了 ~/Library 路径；/Library/Logs/DiagnosticReports/firefox_* 被丢弃并记 unsupported（feature zap:unsafe-path），因为本版只保守保留 /Library/Caches、/Library/Application Support、/Library/Preferences 三个前缀。

---

## 5 变体选择算法

### 5.1 键语法

variations 的键只有 16 种合法形态（2026-12-06 全量实测），分三类：

| 类别 | 形态 | 实测键 | 处理 |
|---|---|---|---|
| macOS 代号（隐含 x86_64） | <代号> | big_sur, monterey, ventura, sonoma, sequoia, tahoe, golden_gate | 参与选择，架构视为 x86_64 |
| 架构+代号 | arm64_<代号> | arm64_big_sur, arm64_golden_gate, arm64_monterey, arm64_sequoia, arm64_sonoma, arm64_tahoe, arm64_ventura | 参与选择，架构视为 arm64 |
| Linux | x86_64_linux, arm64_linux | 同上 | 【必须】忽略（值可能是 null 或 Linux 版 URL） |

代号到 major 的映射（【必须】内置，不可由上游覆盖）：

| 代号 | major | 备注 |
|---|---|---|
| big_sur | 11 | |
| monterey | 12 | |
| ventura | 13 | |
| sonoma | 14 | |
| sequoia | 15 | |
| tahoe | 26 | 2025 年苹果改用年份式版本号 |
| golden_gate | 27 | |

【必须】遇到未知键（未来新增代号如 <代号> 未在上表）时：忽略该键并在 report 记 unknown-variation-key；不得报错中断。

### 5.2 合并语义

variations[k] 不是完整对象，而是对 base 的局部覆盖：

1. 【必须】选择出键 k 后，把 variations[k] 的所有字段覆盖到 base 对象上（浅合并，数组整体替换而不是拼接）。
2. 【必须】覆盖后的对象才是后续 §3/§4 映射的输入；因此 version、url、sha256、artifacts、depends_on、auto_updates、disabled/deprecated 都可能来自变体。
3. 【必须】只应用一个变体键，不叠加多个（不做 arm64 变体 + macos 变体的组合）。
4. 【必须】变体的 disabled/deprecated 为 true 时该包整体排除（记 skipped，reason 同顶层 disabled）。
5. 【必须】变体的 artifacts 若存在，完整替换 base 的 artifacts（不是增补）。

### 5.3 选择顺序

输入：--arch（x86_64 或 arm64，默认取当前机器 uname -m）、--macos（major 数字或代号，默认取当前系统 sw_vers -productVersion 的 major）。

选择目标：得到「(架构, macOS 版本) 组合下最合适的一个变体键，或 base」。

```
function selectVariant(cask, arch, macos) {
  const V = cask.variations || {};
  // 1. 先剔除 Linux 键与未知键
  const keys = Object.keys(V).filter(k => !k.endsWith("_linux") && KNOWN.has(k));

  // 2. 完全匹配 (arch, macos)
  const exact = arch === "arm64" ? `arm64_${codeName(macos)}` : codeName(macos);
  if (V[exact]) return { key: exact, reason: "exact" };

  // 3. 同架构下 macos <= 目标的最高代号
  //    x86_64 架构对应「无前缀键」；arm64 架构对应 arm64_<代号> 键
  const candidates = keys
    .map(k => ({ k, a: k.startsWith("arm64_") ? "arm64" : "x86_64", m: majorOf(k.replace(/^arm64_/, "")) }))
    .filter(x => x.a === arch && x.m !== null && x.m <= macos)
    .sort((x, y) => y.m - x.m);
  if (candidates.length > 0) return { key: candidates[0].k, reason: "highest-le" };

  // 4. 回落 base
  return { key: null, reason: "base" };
}
```

【必须】第 3 步只在同架构内比较：x86_64 目标绝不选 arm64_<代号> 键，反之亦然。

【必须】若 base 的 URL 明显属于另一架构（见 5.6），且没有同架构候选变体，则该包在目标架构下标记 unsupported（reason arch-mismatch）而不是安装 base。

【必须】macOS 目标低于所有变体代号且 base 没有 os.min 限制时，允许用 base（base 是通用最低要求），但需在 report 记 base-fallback。

### 5.4 语言变体

language_variations 只在一个 cask 上出现 29 次（firefox 是其中之一，103 项）。元素形态：

```json
{"languages": ["en"], "default": true, "value": "en-US"}
{"languages": ["ach"], "default": false, "value": "ach", "url": "https://...", "sha256": "..."}
```

规则：

1. 【必须】选择一个元素：优先 default === true 的那一项（实测恒有且唯一）；没有 default=true 时取数组第一个。
2. 【必须】若选中项没有 url/sha256（如 firefox 的 en-US），表示使用 base（或已选变体）的 url/sha256，不覆盖。
3. 【必须】若选中项有 url/sha256，视为对当前对象的覆盖（同 5.2 的浅合并）。
4. 【必须】语言选择不影响 version（语言变体的 version 与 base 相同）。
5. 【必须】不提供 --language 参数时总是 default；P0 不支持切换语言（记 unsupported feature=language，reason 只生成默认语言）。

### 5.5 走查

#### 5.5.1 vlc（base 是 arm64，变体是 intel64）

- --arch x86_64 --macos 26：变体键 exact = tahoe，V.tahoe 存在 -> 选 tahoe，url 变为 vlc-3.0.24-intel64.dmg，sha256 变为 1ef6c903...；version 仍 3.0.24。
- --arch arm64 --macos 26：exact = arm64_tahoe，V 中不存在（vlc 没有 arm64_<代号> 键）-> 第 3 步无 arm64 候选 -> 回落 base，base url 是 arm64.dmg -> 合法，装 base。
- --arch x86_64 --macos 10：无 <= 10 的 x86_64 候选 -> 回落 base，但 base 是 arm64 -> 必须标 unsupported（arch-mismatch），不装。

#### 5.5.2 1password（base 是 aarch64）

- --arch x86_64 --macos 26：exact = tahoe 存在 -> 选 tahoe，url 变 x86_64.zip，sha256 变 7f20b2ac...；
- --arch arm64 --macos 26：无 arm64_<代号> 键 -> 回落 base（aarch64.zip），合法；
- --arch x86_64 --macos 11：无 x86_64 候选（键从 monterey 起）-> 回落 base 但架构不符 -> unsupported。

#### 5.5.3 visual-studio-code（组合键与变体版本）

- --arch arm64 --macos 11：exact = arm64_big_sur 存在 -> 选之，url 为 1.106.3/darwin-arm64/stable，version 变为 1.106.3；
- --arch x86_64 --macos 11：exact = big_sur 存在 -> 选之，version 1.106.3；
- --arch x86_64 --macos 26：exact = tahoe 存在 -> url 1.149.0/darwin/stable，version 1.149.0；
- --arch arm64 --macos 26：无 arm64_tahoe 键 -> 第 3 步 arm64 候选只有 arm64_big_sur（11 <= 26）-> 选 arm64_big_sur，结果为 1.106.3 arm64 版。这是上游给出的最新 arm64 变体，允许。

【必须】5.5.3 最后一条要写进回归测试：arm64 + macOS 26 的 vscode 期望 version 1.106.3、url 含 darwin-arm64。

### 5.6 架构不匹配判定

【必须】判定 base 的架构（在选择后仍无法确定时）：

1. URL 含 arm64 或 aarch64 -> arm64；
2. URL 含 intel64 或 x86_64 或 i386 -> x86_64；
3. URL 含 universal 或无架构标记 -> universal（视为兼容任何目标）；
4. 无法判定 -> unknown（视为兼容，但 report 记 arch-unknown）。

【必须】若判定为 arm64 而目标为 x86_64（或反之），且没有同架构候选，则该包在词目标下 unsupported（reason arch-mismatch），不写入该架构的索引。

【必须】report 必须列出所有 arch-mismatch 的包（实测 vlc 与 1password 的 base 都会命中，但它们在 macOS 代号变体中提供了同架构版本，因此只有低版本 macOS 目标才会真正失配）。

### 5.7 边界

1. 【必须】variations 为空对象或缺失 -> 直接用 base。
2. 【必须】--macos 接受代号（如 sequoia）或 major（如 15）；不接受补丁号（如 15.3 报用法错误，退出码 2）。
3. 【必须】--macos 低于代号映射表最小值（11）时视为 11 处理并在 report 警告。
4. 【必须】--arch 只接受 x86_64 与 arm64；其他值报用法错误（退出码 2）。
5. 【必须】同一 cask 同时存在 macOS 代号键与 base 时，代号键优先（这是 5.3 第 2 步的直接结果）。

---

## 6 官方源结构

### 6.1 仓库与地址（用户已确认）

| 项 | 值 |
|---|---|
| 源仓库 | https://github.com/Melieahs/mup-packages （公开） |
| 主仓库 | https://github.com/Melieahs/mup （公开，含 mup-cask-convert） |
| 客户端 repo add 地址 | https://raw.githubusercontent.com/Melieahs/mup-packages/main/source |
| 分支 | main |
| 生成者 | mup-packages 仓库的 GitHub Actions（不是主仓库 CI） |

【必须】客户端只依赖 raw.githubusercontent.com 上的静态文件，不调用 GitHub API（避免限流与 token）。

### 6.2 目录布局

```
mup-packages/
├── .github/workflows/sync-casks.yml   # 定时抓取、转换、校验、提交
├── scripts/                           # 工作流用的薄封装（clone 主仓库、跑转换器、校验）
├── source/                            # 客户端 repo add 的目标目录
│   ├── index.json                     # 索引（客户端 update 首先 GET 它）
│   ├── upstream.json                  # 上游与转换器追溯信息（非客户端必需）
│   ├── conversion-report.json         # 本次全量转换的逐包结果（不进索引的包也在这里）
│   └── manifests/
│       ├── firefox.json
│       ├── vlc.json
│       └── ...                        # 每个可安装包一个文件，文件名 = <id>.json
└── README.md
```

【必须】source/ 是唯一对外契约目录；仓库其他内容不得被客户端读取。

【必须】manifests/<id>.json 的内容必须逐字节等于转换器输出（不做发布端二次改写），只有 id 合法化与排序由转换器负责。

### 6.3 index.json

沿用 native 源格式（见 docs/p0-requirements.md §3.3），并新增一个可选扩展字段 download：

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-06T15:00:00Z",
  "packages": [
    {
      "id": "firefox",
      "name": "Mozilla Firefox",
      "version": "161.0.1",
      "manifest": "manifests/firefox.json",
      "download": { "format": "dmg" }
    },
    {
      "id": "visual-studio-code",
      "name": "Microsoft Visual Studio Code",
      "version": "1.149.0",
      "manifest": "manifests/visual-studio-code.json",
      "download": { "format": "zip" }
    }
  ]
}
```

字段规则：

| 字段 | 必填 | 说明 |
|---|---|---|
| schemaVersion | 是 | 固定 1 |
| generatedAt | 是 | 本次生成时间（ISO8601 UTC）；内容变化判定不看它（见 6.5） |
| packages[] | 是 | 按 id 字典序排序，保证确定性 |
| packages[].id | 是 | 与 manifest 的 id 一致 |
| packages[].name | 是 | 与 manifest 的 name 一致 |
| packages[].version | 是 | 与 manifest 的 version 一致（变体版本已应用） |
| packages[].manifest | 是 | 相对 index.json 的 POSIX 路径，固定 manifests/<id>.json |
| packages[].download | 否 | {format: dmg|zip|tar}，来自 4.7 的 HEAD 推断；缺失表示未知，客户端下载后按内容嗅探 |
| packages[].arch | 否 | 该源构建的目标架构（x86_64 或 arm64），便于客户端提示架构不匹配 |

【必须】P0 客户端读 index.json 时必须容忍未知字段（forward compatible）；因此 download/arch 属于允许的扩展。

【必须】index.json 的 packages 只包含「可安装」的包（见 6.6 排除矩阵）；不可安装的包不出现在索引里，但必须出现在 conversion-report.json 与 upstream.json 的统计中。

### 6.4 upstream.json

```json
{
  "fetchedAt": "2026-12-06T15:00:00Z",
  "sourceUrl": "https://formulae.brew.sh/api/cask.json",
  "etag": "\"6b156b09-12d855f\"",
  "lastModified": "Sun, 06 Dec 2026 14:02:49 GMT",
  "tapGitHead": "homebrew-cask 仓库对应 commit（若能从 API 或 brew 元数据取得，否则 null）",
  "converter": { "name": "mup-cask-convert", "version": "1.0.0", "protocol": 2 },
  "converterCommit": "主仓库 commit sha",
  "target": { "arch": "x86_64", "macos": "26", "language": "default" },
  "caskCount": 7883,
  "okCount": 4276,
  "skippedCount": 3200,
  "failedCount": 12,
  "unsupportedTotal": 31717,
  "byReason": {
    "no-app-artifact": 2900,
    "pkg-only": 655,
    "disabled": 846,
    "deprecated": 214,
    "arch-mismatch": 3,
    "invalid-sha256": 0,
    "format-unknown": 0,
    "multi-app-suite": 1,
    "url-specs": 0,
    "id-conflict": 0
  },
  "generatedAt": "2026-12-06T15:00:00Z"
}
```

【必须】upstream.json 字段要求：

1. fetchedAt / sourceUrl / etag / lastModified：记录本次抓取的上游状态（etag 与 lastModified 用于下次条件请求）。
2. converter.name/version/protocol + converterCommit：转换器身份，用于「转换器版本变化必须重转」的判定。
3. target.arch/macos/language：本源的构建目标；一个源只服务一个 arch。
4. caskCount / okCount / skippedCount / failedCount：总和必须等于 caskCount（【必须】校验）。
5. byReason：按排除原因计数，键固定为上表 10 个（缺省为 0）。
6. tapGitHead：拿不到就写 null，不得伪造。

【必须】upstream.json 不参与「内容是否变化」的判定（它每次都变，见 6.5）。

### 6.5 只提交变化判定

Actions 每次运行后，【必须】只在以下任一条成立时提交：

| # | 条件 | 判据 |
|---|---|---|
| 1 | 新增包 | source/manifests/ 下出现了原本不存在的 <id>.json |
| 2 | 删除包 | 原本存在、本次不再可安装（上游移除/disabled/pkg-only） |
| 3 | 包内容变化 | manifests/<id>.json 去掉 convertedAt/syncedAt 后逐字节不同（即 version/url/sha256/artifacts 变化） |
| 4 | 转换器版本变化 | converter.version 与上次 upstream.json 不同 -> 【必须】全量重转全部包 |
| 5 | 转换器行为变化 | converterCommit 变化但 version 未变 -> 【必须】全量重转（版本号是人工的，commit 是客观的） |
| 6 | 目标变化 | target.arch 或 target.macos 变化 -> 全量重转 |

【必须】generatedAt、fetchedAt、convertedAt、syncedAt 的变化不构成提交理由：写入前先把这些时间戳归一化，比较归一化后的内容。

【必须】比较逻辑独立实现为一个脚本（scripts/diff-and-commit.mjs），便于本地复现与测试；不允许依赖 git diff 之外的语义判断散落在 workflow YAML 里。

【必须】提交信息格式：

```
sync: <n> changed (<added> added, <updated> updated, <removed> removed)

converter: mup-cask-convert 1.0.0 (<commit-sha>)
upstream: formulae.brew.sh etag=<etag>
target: x86_64 / macos 26
```

【必须】无变化时不提交、不创建空 commit，workflow 输出 no-op 并保留上次 upstream.json 的 fetchedAt 不更新（避免噪音）。

### 6.6 排除矩阵（哪些 cask 不进索引）

按优先级从上到下匹配，命中即停：

| # | 条件 | 结果 | byReason 键 |
|---|---|---|---|
| 1 | 选中变体后 disabled 或 deprecated 为 true | 排除 | disabled / deprecated |
| 2 | depends_on.arch 与目标架构不符（只允许 arm64 而目标 x86_64） | 排除 | arch-mismatch |
| 3 | 无 app artifact 且无 pkg artifact（2952 例，典型 font/binary/plugin） | 排除 | no-app-artifact |
| 4 | 只有 pkg artifact，没有 app artifact | 排除 | pkg-only |
| 5 | app 数量 ≥ 3（套件） | 排除 | multi-app-suite |
| 6 | 选中变体后 url 为 null 或空 | 排除 | no-url |
| 7 | sha256 非法（非 64 hex 且不是 no_check） | 排除 | invalid-sha256 |
| 8 | format 推断失败 | 排除 | format-unknown |
| 9 | id 规范化后与其他包冲突 | 排除（保留字典序小者） | id-conflict |
| 10 | depends_on.cask 或 formula（需要其他包） | 排除（P0 无法满足依赖） | depends |

【必须】app + pkg 同时存在（2 例）与 app + installer 同时存在（3 例）不排除：装 app，pkg/installer 记 unsupported。

【必须】每个被排除的包必须在 conversion-report.json 中有条目，reason 为上述键之一，且不得同时出现在 index.json。

### 6.7 arch 策略

【必须】官方源为单一架构构建：默认 x86_64（本机 macOS 26.7.3 Intel），可在 workflow 里用 matrix 追加 arm64 构建到独立目录（source-arm64/），但 P0 只发布 x86_64 一个源的 index.json。

【必须】universal 应用在任何 arch 目标下都保留（arch=[universal]）。

【必须】如果某个包在目标 arch 下没有可用产物（5.6 的 arch-mismatch），它不进该 arch 的索引，而不是进索引后在客户端安装失败。

【建议】已有 arm64 用户时，用同一 workflow 的 matrix 生成 source-arm64，客户端 repo add 对应地址即可；P0 不实现「一个源多架构自动选择」。

### 6.8 GitHub Actions 工作流

文件：.github/workflows/sync-casks.yml，【必须】满足：

1. 触发：schedule（每日 03:30 UTC，cron `30 3 * * *`）+ workflow_dispatch（可选 --force-reconvert 输入）。工作流实际维护在 mup-packages 数据仓库的 `.github/workflows/sync-casks.yml`（不在 mup 主仓库）。
2. 步骤：checkout -> setup-node 24 -> clone 主仓库（git clone --depth 1 https://github.com/Melieahs/mup）-> npm ci（或直接 node）-> 运行 node mup/bin/mup-cask-convert --all --arch x86_64 --macos 26 --out source --head-concurrency 4 -> 运行校验（schema + V1-V12）-> node scripts/diff-and-commit.mjs -> git commit && git push。
3. 【必须】权限最小化：contents: write 仅用于提交；不使用 PAT。
4. 【必须】失败策略：转换器非 0 退出则不提交，保留上次 source/ 不变（客户端不会读到半成品）；workflow 失败要能被告警（至少 GitHub 通知）。
5. 【必须】抓取失败（HTTP 非 200、JSON 解析失败、caskCount 骤降超过 5%）不提交，避免上游故障导致源被清空。
6. 【建议】把全量 cask.json 缓存到 Actions cache（key 用 ETag），未变化时跳过转换，节省 19MB 下载与数分钟 CPU。

### 6.9 客户端用法

```bash
mup repo add https://raw.githubusercontent.com/Melieahs/mup-packages/main/source
# Added repository official-cask (native) with priority 50
mup update
# Get:1 official-cask https://raw.githubusercontent.com/Melieahs/mup-packages/main/source (index)
# Get:1 official-cask manifests... (4276 packages)
# Reading package lists... Done
mup search firefox
# firefox  161.0.1  Mozilla Firefox  Web browser
mup show firefox
mup install firefox -y
```

【必须】repo add 的默认名称：从 URL 末段取（此处为 source），若已存在则取 source-2，或由 --name 覆盖。

【必须】官方源地址以 https 开头；http 明文拒绝（退出码 7，见 §7.2）。

### 6.10 发布纪律

1. 【必须】source/ 的内容只由 Actions 写入，人工 PR 不允许直接改（可在 README 声明；实现上用 CODEOWNERS 或 workflow 校验）。
2. 【必须】每次提交后 source/ 必须自洽：index.json 里每个 manifest 都存在且通过校验；manifests 下每个文件都在 index.json 中出现（无孤儿）。
3. 【必须】仓库公开，不得包含任何私有 token、证书或用户数据。

### 6.11 第三方 GitHub Cask tap（客户端静态解析，2026-12-07 新增）

官方全量源走「发布端转换 JSON」（§6），第三方 tap 则由客户端在本地转换（决策见 docs/decisions.md D16）：

1. 【必须】`mup repo add <owner>/<tap>` 解析为 `https://github.com/<owner>/homebrew-<tap>`；`mup repo add https://github.com/<owner>/<repo>` 同样视为 tap。显式 `--path`/第二个位置参数仍按本地路径。
2. 【必须】从 `https://codeload.github.com/<owner>/<repo>/tar.gz/refs/heads/<main|master>` 下载 tarball（先 `main` 后 `master`，不调用 GitHub API、不依赖 git）。解包后依次查找 `Casks/`、`casks/`、顶层子目录下的 `Casks/`。
3. 【必须】对 `Casks/**/*.rb` 做静态解析（`src/converter/ruby.ts`）：支持 cask 头、`arch arm:/intel:`、`version`、多行 `sha256 arm:/intel:`、`url` 的 `#{version}`/`#{arch}` 插值、`name/desc/homepage`、`app`（含 `target:`）、`pkg`/`binary`/`manpage`/`*_completion` 等 artifact、`uninstall`、多行 `zap` 数组、`depends_on macos:`、`auto_updates`、`conflicts_with`/`caveats`/`preflight`/`postflight`/`livecheck`（记为 unsupported）、`on_arm`/`on_intel` 块按目标架构激活。**不执行 Ruby**，无法静态确定的值进入 `unsupported`。
4. 【必须】解析产物复用 JSON 转换器（`mapCask`）的映射与变体规则（§3–§5），写入 `$MUP_ROOT/repos/<name>/` 的 native 布局（`index.json` + `manifests/<id>.json` + `repo.json`，`kind=tap`），此后安装路径与 native 源完全一致。
5. 【必须】下载/解包/转换失败时保留上次成功的 `index.json` 与 `manifests/`，`repo.json` 标记 `state=error` 并记录原因；单个 cask 失败只记 `skipped`，不中断其他包。
6. 【必须】`mup update` 与 `repo add` 都会重新拉取并转换 tap（无增量）；`repo list` 的 Type 列显示 `tap`。
7. 【已知限制】只支持 GitHub（含 GitHub Enterprise 以外主机时按普通 https 源处理并失败）；`sha256 :no_check` 的包记为无校验值，安装时警告且禁止自动升级（P1）；带 SLA 的 dmg 由 `hdiutil` 自动回答 `Y`。

---

## 7 HTTPS 源客户端规格

本章定义 P0 客户端为消费官方源所需的最小增量。P0 基线（docs/p0-requirements.md）只支持本地与 file:// 源；本章的 https 支持是「P0 + 官方源」的必备项，实现上不引入新依赖（Node 内置 fetch/https）。

### 7.1 repo add 接受 https

```
mup repo add <url> [--name <name>] [--priority <n>] [--force]
```

规则：

1. 【必须】接受 https:// 开头的 URL；结尾可有或没有斜杠，统一去掉尾部斜杠后存储。
2. 【必须】http:// 开头拒绝：stderr 报错 `error: insecure repository URL rejected (http); use https`，退出码 7（不支持的操作），不写 config。
3. 【必须】URL 非法（非 http/https/file）、缺 host、含 userinfo（user:pass@）时退出码 2。
4. 【必须】注册后立即同步一次（与本地源的 repo add 语义一致，见 cli-spec §2.14）：GET <url>/index.json，成功则写 repos/<name>/index.json、下载各 manifest 到 repos/<name>/manifests/、repo 状态 ok、lastSyncedAt=now，向 stderr 输出 `Indexed <n> package(s) from this repository.`；
5. 【必须】同步失败时【不撤销注册】：写 repo 记录、状态 error、错误信息写入 lastError，向 stderr 输出 warning，**命令仍退出 0**（与 A54 语义一致：注册成功、同步失败不是注册失败）。
6. 【必须】--force 用于同名已存在时覆盖 URL 与优先级；不加 --force 且同名存在时退出码 1。
7. 【必须】与现状的差异：当前实现（src/repo/manage.ts:38-58 `repoAdd`）只接受 `repo add <name> --path <dir>`（本地目录或 file://）。本规格以 docs/cli-spec.md §2.14 的 `repo add <name-or-url>` 为准，实现需同时保留 `--path` 形式以兼容 P0 测试（A53/A54）与既有文档。

### 7.2 update 同步 https 源

```
mup update [repo...] [--force] [--reconvert]
```

流程（【必须】按序）：

1. 读 config.json 中所有启用的源，按 priority 降序（官方源 100 优先）。
2. 对每个源：GET <base>/index.json，请求头带 `If-None-Match: <上次 etag>` 与 `If-Modified-Since: <上次 lastModified>`（若存在）。
3. 304 -> 输出 `Hit:<n> <name> <url>`，跳过该源，不再请求 manifest。
4. 200 -> 校验响应：JSON 可解析、schemaVersion=1、packages 数组存在、每个条目 id/name/version/manifest 均存在且类型正确、manifest 路径不得以 / 开头、不得含 ..（路径穿越防护）。任一不满足 -> 该源失败。
5. 下载 manifest：按 index 顺序，并发 ≤4（【必须】，避免 raw.githubusercontent 限流），每个请求超时 60s（连接 10s、整体 60s），失败重试 2 次（指数退避 1s/2s，仅对 5xx 与网络错误；4xx 不重试）。
6. 逐个 manifest 执行 P0 的 V1-V12 校验（docs/p0-requirements.md §3.6）与 schema 校验；校验失败的 manifest 视为该源部分失败。
7. 全部通过 -> 原子替换 repos/<name>/：先把新内容写到 repos/<name>.tmp/，再 mv 替换；同时写 sync-state.json（etag、lastModified、syncedAt、packageCount、manifestDigest）。
8. 有失败 -> 【必须】保留旧的可用副本（不替换目录），repo 状态置 error，lastError 记录首个失败项，未失败的包不单独替换（整源原子性）。

输出与退出码：

| 场景 | stdout/stderr | 退出码 |
|---|---|---|
| 全部源成功或 304 | `Hit:...` / `Get:...` / `Reading package lists... Done` | 0 |
| 至少一个源失败、至少一个成功 | 成功源正常输出；stderr 每个失败源一行 `E: Failed to fetch <name> <url>: <reason>` | 10（部分成功） |
| 全部源失败 | stderr 列出每个失败源 | 4（网络/校验失败） |
| 无源 | stderr `error: no repositories configured` | 1 |
| 用户中断（Ctrl-C） | `Aborted.` | 5 |
| 锁冲突 | `error: another mup process is running (lock: <path>)` | 6 |

【必须】--force 忽略 ETag/Last-Modified 强制全量刷新；--reconvert 对 Cask 类型源无意义（官方源已是 Manifest），保留为兼容参数，遇 native 源忽略并提示。

### 7.3 网络与安全约束

1. 【必须】只允许 https（与 file:// 供本地测试）；不允许 http、ftp、git+ssh。
2. 【必须】不跟随跨域重定向：重定向目标 host 必须与初始 host 相同（或为其子域），否则失败；最多 5 跳。
3. 【必须】响应大小限制：index.json ≤ 8 MB、单个 manifest ≤ 1 MB；超限即失败，防内存打爆。
4. 【必须】不执行任何来自源的可执行内容；manifest 只被解析，不被 eval、不被 require。
5. 【必须】TLS 校验默认开启；不提供 --insecure 开关（P0）。测试用本地回环 https 时，仅测试进程设置 NODE_TLS_REJECT_UNAUTHORIZED=0（见 p0-requirements §7.2 的 https-server fixture）。
6. 【必须】下载不使用系统 curl/wget；用 Node 内置 fetch（零依赖）。
7. 【必须】不记录、不回显任何凭据；URL 中若含 token 需在日志里脱敏（P0 不支持带凭据的源，遇到 userinfo 直接拒绝，见 7.1 第 3 条）。

### 7.4 索引缓存与离线

1. 【必须】每个源在本地保留最近一次成功的 index.json + manifests（repos/<name>/），离线时 list/show/search 仍可用（来源标记为该源的缓存数据）。
2. 【必须】离线且从未成功同步过的源：repo list 状态 error，search 不查它。
3. 【必须】update 失败不清空缓存（等同于 7.2 第 8 条）。

### 7.5 与本地/file:// 源的差异

| 项 | file:// 或本地路径 | https:// |
|---|---|---|
| repo add | 立即读取并索引 | 立即 GET 并索引，失败不撤销注册 |
| update | 重新读文件，按 mtime/内容判断变化 | 条件请求 ETag/Last-Modified |
| 并发 | 串行 | manifest 并发 ≤4 |
| 失败处理 | 报错，保留旧索引 | 同左，且状态置 error |
| 校验 | V1-V12 | V1-V12 + 响应结构与大小限制 |

---

## 8 mup-cask-convert 可执行规格

### 8.1 定位

【必须】mup-cask-convert 是主仓库内的独立零依赖 Node 可执行（bin/mup-cask-convert.mjs），不随 mup 主程序一起被普通用户使用（D14）；它是发布端工具，供 Actions 与贡献者使用。

【必须】不引入 npm 依赖；只用 Node 内置模块（fs、path、url、crypto、https）。JSON Schema 校验用主仓库自带的轻量校验器（与 P0 共用，见 p0-requirements §3.6 的 validator）。

### 8.2 CLI

```
mup-cask-convert [options]

  --all                 抓取 https://formulae.brew.sh/api/cask.json 全量转换（默认模式）
  --cask <token>        只转换单个 cask（从单包端点抓取），可重复
  --input <path>        使用本地 cask JSON 文件或目录（离线/样本镜像模式）
  --out <dir>           输出目录，必填
  --arch <x86_64|arm64> 目标架构，默认 x86_64
  --macos <major|代号>  目标 macOS，默认当前系统
  --language <value>    语言变体，默认 default
  --now <ISO8601>       注入时间戳（确定性输出与测试用），默认当前时间
  --head-concurrency <n> HEAD 探测并发，默认 4，上限 8
  --strict             任何包失败则非 0 退出
  --dry-run            只报告，不写文件
  --report <path>      conversion-report.json 路径，默认 <out>/conversion-report.json
  --help / --version
```

【必须】退出码：

| 码 | 含义 |
|---|---|
| 0 | 成功（允许存在 skipped 的包） |
| 1 | 用法错误或参数非法 |
| 2 | 输入不可读/JSON 解析失败 |
| 3 | 上游抓取失败（非 200、网络错误） |
| 4 | 输出写入失败 |
| 10 | --strict 下有包失败 |

### 8.3 输出

1. <out>/manifests/<id>.json：每个可安装包一个（见 4.9 示例）。
2. <out>/index.json：见 6.3。
3. <out>/upstream.json：见 6.4。
4. <out>/conversion-report.json：

```json
{
  "generatedAt": "2026-12-06T15:00:00Z",
  "target": { "arch": "x86_64", "macos": "26" },
  "summary": { "total": 7883, "ok": 4276, "skipped": 3595, "failed": 12 },
  "packages": [
    { "token": "firefox", "id": "firefox", "status": "ok", "version": "161.0.1", "format": "dmg",
      "variant": "base", "unsupported": ["artifact:command_wrapper", "artifact:manpage"] },
    { "token": "some-font", "id": "some-font", "status": "skipped", "reason": "no-app-artifact" },
    { "token": "broken", "id": "broken", "status": "failed", "reason": "invalid-sha256" }
  ]
}
```

【必须】report 覆盖全部 cask（不是只有成功的），便于回答「为什么没进索引」。

### 8.4 幂等与缓存

1. 【必须】全量模式下先 HEAD 或 GET 全量端点的 ETag；与 --out/upstream.json 的 etag 相同且 converter 版本相同且 target 相同 -> 输出 `No upstream change`，不写文件，退出 0。
2. 【必须】HEAD 探测结果缓存在 --out/.format-cache.json（url -> {format, contentType, at}），有效期 7 天，减少 Actions 请求量。
3. 【必须】转换过程不修改 --out 之外的文件。

### 8.5 并发与限流

1. 【必须】全量抓取 1 次（19MB），不按包循环请求。
2. 【必须】HEAD 探测并发 ≤ --head-concurrency（默认 4），对同一 host 不超过 2 个并发。
3. 【必须】遇到 429/503 时整体退避 30s 后重试一次；再失败则该包 format-unknown。

### 8.6 确定性

- 【必须】--now 给定时，所有时间戳字段使用该值，输出逐字节可复现。
- 【必须】不给 --now 时，只有 convertedAt/syncedAt/generatedAt/fetchedAt/generatedAt 允许不同。
- 【必须】manifest 内容不包含绝对路径、不包含主机名、不包含随机值。

---

## 9 七样本覆盖矩阵

【必须】回归测试逐条断言下表（x86_64 + macOS 26 目标）：

| token | 期望 id | 期望 version | 期望 format | 期望 url 指向 | 期望 sha256 前缀 | 期望变体 | unsupported 至少包含 |
|---|---|---|---|---|---|---|---|
| firefox | firefox | 161.0.1 | dmg | Firefox%20161.0.1.dmg | ca0d765e | base（en-US 默认语言无 URL） | artifact:command_wrapper, artifact:manpage |
| vlc | vlc | 3.0.24 | dmg | vlc-3.0.24-intel64.dmg | 1ef6c903 | tahoe | artifact:command_wrapper |
| 1password | 1password | 8.12.48 | zip | 1Password-8.12.48-x86_64.zip | 7f20b2ac | tahoe | uninstall:launchctl |
| visual-studio-code | visual-studio-code | 1.149.0 | zip（无扩展名，靠 Content-Type） | 1.149.0/darwin/stable | 5e93e551 | tahoe | artifact:binary |
| iterm2 | iterm2 | 3.7.9 | zip | iTerm2-3_7_9.zip | beb96a10 | base | （无，zap 全为安全路径） |
| ghostty | ghostty | 1.4.0 | dmg | Ghostty.dmg | 3a02075d | base | artifact:manpage, artifact:zsh_completion |
| google-chrome | google-chrome | 158.0.8127.108 | dmg | googlechrome.dmg（universal） | 无（no_check） | base | zap:launchctl |

【必须】补充断言：

1. vlc 与 1password 在 --arch x86_64 下必须选到 macOS 代号变体，URL 不含 arm64/aarch64。
2. vlc 在 --arch arm64 下选 base，URL 含 arm64.dmg。
3. 1password 在 --arch arm64 下选 base，URL 含 aarch64.zip。
4. visual-studio-code 在 --arch arm64 --macos 11 下 version=1.106.3 且 URL 含 darwin-arm64。
5. google-chrome 的 manifest 不含 sha256 字段且 notes 含 no_check。
6. firefox 的 manifest.notes 含 bundle_version: 16126.11.18。
7. 七个 manifest 全部通过 schema 与 V1-V12。

---

## 10 P0 客户端最小改动清单

本章基于主仓库现状（src/ 已实现 P0 骨架：src/repo/{manage,sync,source-index}.ts、src/cli/commands/{repo,update}.ts、src/platform/download.ts、src/core/{config,errors}.ts）。目标是让客户端能消费 §6 的官方源，同时不改变 P0 已定义的命令语义。

### 10.1 必须改

| # | 文件 | 改动 | 验收 |
|---|---|---|---|
| C1 | src/repo/manage.ts | validateRepoPathInput 增加 https 分支：https:// 合法；http:// 抛 MupError(EXIT.UNSUPPORTED=7)；其他 scheme 仍 2 | repo add https://raw.../source 成功；repo add http://... 退出 7 |
| C2 | src/repo/manage.ts | repoAdd 的同步分叉：path 为 https 时调用 http 同步（C4），失败只写 state=error、命令仍 0 | 断网时 repo add 仍 0，repo list 显示 error |
| C3 | src/types.ts | RepoConfig 增加可选字段：url?: string（https 源）、path 改为可选；state?: ok|error、lastSyncedAt?: string、lastError?: string、etag?: string、lastModified?: string | 类型编译通过，config.json 往返 |
| C4 | 新增 src/repo/http-source.ts | fetchIndex(url) / fetchManifests(baseUrl, entries, {concurrency:4, timeoutMs:60000, maxIndexBytes:8MB, maxManifestBytes:1MB})：条件请求、重定向同 host、304 处理、大小限制、超时、重试 2 次（5xx/网络） | 单测覆盖 304、超时、超限、跨域重定向、4xx 不重试 |
| C5 | src/repo/sync.ts | syncRepo 按 repo.url 是否存在选择 file 或 http 路径；http 路径先写 repos/<name>.tmp 再原子替换；失败不替换 | 失败后旧索引仍可 list；成功时 index+manifests 一致 |
| C6 | src/cli/commands/update.ts | 输出 `Hit:<n> <name> <url>`（304）/`Get:<n> <name> <url> (index)`（200）；多源部分失败退出 EXIT.PARTIAL(10)，全部失败 4；锁 6 | 与 §7.2 退出码表逐行对齐 |
| C7 | src/repo/source-index.ts | 解析 index.json 时允许未知字段，读取可选 download.format 与 arch；download.format 非 dmg/zip/tar 时忽略 | 官方源 index 通过解析；缺 download 也通过 |
| C8 | src/cli/commands/install.ts | 若 index 的 download.format 为 pkg 或缺失且下载后嗅探失败 -> 报 EXIT.VERIFY(4) 且文案说明「该包分发格式不受支持」 | 含 pkg 的包不会出现在官方源索引，但手工源可复现 |
| C9 | docs/cli-spec.md | repo add 语法从 --path <dir> 扩展为 <url|path>，增加 https 与 http 拒绝的退出码说明；update 输出补 Hit/Get | 文档与实现一致 |

### 10.2 不需要改

- Manifest 校验（V1-V12）：官方源产物已通过同一套校验，客户端不需放宽。
- install/list/show/search/remove：语义不变；search 走合并索引，天然覆盖官方源。
- 锁与原子写：update 已持锁，http 路径复用同一锁。
- pkg 支持：不引入（D2）。

### 10.3 可选（建议）

- C10：repo add 成功后打印 `Indexed <n> package(s) from this repository. Run "mup update" to refresh.`（与 A54 一致）。
- C11：update 的 etag 缓存写入 repos/<name>/sync-state.json，便于故障排查。
- C12：给 `mup search` 的 --json 输出增加 source 字段（已有则确认）。

---

## 11 本轮不做

| # | 不做的事 | 原因 | 归属 |
|---|---|---|---|
| N1 | 解析 Ruby DSL（Casks/*.rb） | D13：成本与风险不成比例 | 永不（除非上游取消 JSON API） |
| N2 | Tap 简写（owner/repo 自动映射 GitHub） | 需要 GitHub API 与转换器分发，P0 无此能力 | P2 |
| N3 | 客户端侧转换（用户 repo add 一个 cask 源后本地转换） | D1 的 Converter Protocol v1 被 D13 收窄：官方源已预转换 | P2 |
| N4 | 自动升级（upgrade） | Cask 转换只负责元数据；升级涉及替换运行中应用 | P1 |
| N5 | pkg 安装 | D2 | P2（需签名与 sudo 策略） |
| N6 | binary/manpage/completion 安装 | 会改动 PATH 与 /usr/local，超出应用包管理器范围 | P2 |
| N7 | launchctl 操作（uninstall/zap） | 需 root 与进程管理 | P2 |
| N8 | purge（深度清理）实现 | 只记录 purge.paths，不执行 | P1/P2 |
| N9 | 语言切换（--language） | 只生成默认语言产物 | P2 |
| N10 | arm64 官方源发布 | 只发布 x86_64；matrix 预留 | 视需求 |
| N11 | Homebrew API 的 cursor/分页增量抓取 | 全量端点 19MB/小时成本可接受，增量端点未提供 | 观察 |
| N12 | 上游 tapGitHead 的精确获取 | API 不提供，写 null | 观察 |

---

## 12 待确认

| # | 问题 | 现状 | 建议 |
|---|---|---|---|
| Q1 | 客户端 repo add 的 URL 末段是 source，仓库名倒推为 source 不够语义化 | §7.1 | 建议 repo add 增加 --name 参数由用户显式命名（如 official），README 命令里用 --name official；不加时用 URL 末段 |
| Q2 | 官方源 index.json 的 download 字段属于对 native 源格式的扩展 | §6.3 | 建议作为可选字段正式写入 docs/repo-design.md，并在 P0 客户端容忍未知字段（已实现） |
| Q3 | no_check 包（2,780 个，含 chrome）进索引后无法校验完整性 | §3.6 | 建议保留（chrome 是核心应用），manifest.notes 明确标「未校验」，install 时 stderr 警告一次；是否默认拒绝需产品决定 |
| Q4 | 多 app 套件（app 数≥3，6 例）整体排除还是装主应用 | §4.6 | 建议整体排除（装一半会让用户以为装全） |
| Q5 | depends_on.macos == 的语义（4 例）在 P0 只按 min 判断 | §3.1 M12 | 建议写 notes 并在 P1 精确处理，P0 不阻塞 |
| Q6 | 官方源更新频率（每小时全量 19MB + 2,278 次 HEAD） | §6.8 | 建议首版每小时跑一次但启用 format-cache（7 天），若 Actions 配额紧张降为每 6 小时 |
| Q7 | token 含 @ 的 263 个包处理方式（id 取 @ 前部分）是否会让 1password@7 覆盖 1password | §3.3 | 建议：只有 @ 版本存在时才用基础 id；同时存在时 @ 版本记 skipped（已写入）。需确认是否有用户需要旧版本 |
| Q8 | 是否发布 conversion-report.json 到 source/（体积可能有数 MB） | §6.2 | 建议发布（可追溯），但超过 5MB 时改为仅保留 summary + skipped 列表 |
| Q9 | 主仓库 mup 公开后，Actions clone 主仓库是否需要 PAT | §6.8 | 主仓库公开则无需 PAT；若私有需 deploy key（与「公开」决定冲突，需确认） |
| Q10 | 是否需要为 cask 源保留 kind=cask 的配置值 | §7 | P0 只新增 https+native；kind=cask 保留字段但无行为，避免以后迁移 |

---

## 13 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-06 | 首版：字段映射、artifact 映射、变体选择、官方源结构、HTTPS 客户端、转换器 CLI、7 样本覆盖矩阵、P0 最小改动、不做清单、待确认 |
| v1.1 | 2026-12-07 | 新增 §6.11 第三方 GitHub Cask tap 的客户端静态解析（D16）：codeload tarball、`Casks/**/*.rb` 静态转换、native 布局缓存、失败保留旧副本 |
