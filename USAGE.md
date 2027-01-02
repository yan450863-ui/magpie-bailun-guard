# 百轮守护增强版使用说明

Windows Codex 桌面端默认开启 Pirten、2Pirten 自动交接，可在「P 站设置」关闭。插件读取本机 Magpie 用量及对应的 Codex 对话记录，确认会话达到上限或缺少起始记录且本轮失败后，沿用原目录和模型新建对话，引用原对话并发送内置接手提示词。新对话可继续交接。已归档、安全阻断或没有进展时跳过。历史整理轮数与交接触发条件独立。

[开关速查](安装前必读.md) · [首页](README.md) · [安装与自检](AI-INSTALL.md) · [作者配置](MY-CONFIG.md) · [完整默认值](options.example.json)

先在 Magpie 的「插件 → 已安装」打开百轮守护增强版。开关立即保存，文字和数字停输 0.6 秒或离开输入框时保存。看到「✓ 已保存」后即可离开。失败时点「重试」。不要用示例选项覆盖 `plugins.json`。本页所说的数据目录是目标程序执行 `magpie data` 时 `files` 指向的位置。

## 历史折叠

| 选项 | 默认值 | 适用范围 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关。关闭会同时停用图片压缩、重连、分组摘要和 Pirten 外发检查 |
| `providers` | `xingchiapi,o,key-rou,pirten,2pirten` | 设置页填写小写供应商 ID，以逗号分隔。清空只关历史整理，不影响其他站点功能 |
| `maxTurns` | 95 | 通用整理轮数，可选 20 至 98。达到设定值时处理 |
| `pirtenTurns` | 75 | Pirten 和 2Pirten 共用，可选 40 至 79 |
| `keepRecentTurns` | 30 | 至少 4，且比阈值小 5 或更多。每次折叠的步长为阈值减去保留基准 |
| `maxDigestChars` | 18000 | 本地摘要字符上限，可选 2000 至 60000 |
| `logCompactions` | `true` | 记录折叠或分组摘要阶段，独立于 KEY ROU 流式诊断 |
| `tokenProviders` | `[]` | 指定的 ID 须同时列入 `providers`。只处理 Responses，优先于按轮数折叠和分组摘要 |
| `openMindsTokenBudget` | 260000 | 估算预算，可选 100000 至 300000。为工具和输出留余量 |
| `openMindsFoldStep` | 50000 | 按 token 折叠的步长，可选 10000 至 80000 |

普通折叠在路由选定供应商后处理 Responses、Chat Completions 和 Anthropic Messages。连续模型消息和工具记录会组合，轮数可能与用户消息数或站方调用数不同。首次本地整理时，P 站满 75 轮整理前 45 轮，其他站点满 95 轮整理前 65 轮。保留轮数最多为对应站点的整理轮数减 5。原生 `/compact`、`previous_response_id` 或已有 `compaction` 的请求跳过普通折叠。保留原客户端对话，转发时摘要会丢失细节。

按轮数整理时，插件从即将归档的用户消息中由近及远选取纯文本，按原顺序放在摘要前。30,000 字符的原话额度独立于本地摘要长度，优先保留整条。若最新一条就超限，仅保留末尾。近期仍完整保留的消息不重复摘录。额外原话会占用输入 token。

## O 站和 KEY ROU

### O 站图片

`oImageCompressionEnabled=true` 只处理本机直连 `o/` 的内嵌图。按每张解码后的大小判断，达到 900 KiB 才尝试压缩。PNG 优先无损，必要时转 JPEG 并缩小尺寸，透明背景可能变白。小字和颜色请从原图复核。链接、动图、缺少 sharp 或处理失败时保留原图，整个请求仍有可能超限。O 站没有工具卡顿重连。

### KEY ROU 工具卡顿

`keyRouAutoRecover=true` 只适用于本机 Codex 直连 `key-rou/` 流式 Responses，需能取得会话标识和 `client_metadata.turn_id`。分组、转发、非流式和 `/compact` 不参与。内部标记 `_bailunLocal` 在路由前移除。

工具参数已有内容但尚未完成、连续至少 120 秒没有有效进展且期间收到至少 6 个 `response.in_progress` 时，中间件返回 `response.failed`，丢弃旧流后续事件。是否重试由 Codex 决定。重试可能产生费用。守护不另发「继续」、不换密钥、不另开对话。已完成工具、普通文字、单纯思考或手动停止不触发。完全静默或只有 SSE 注释时没有触发事件。去重使用进程内的会话与轮次散列，最多保留 1024 项，重载时清空。

### 可选的分组摘要

1. 默认 `ogRoute90=false`，不会为此额外请求模型。需要时先在 Magpie 中选择已存在且可信的 Codex 记忆整理模型，确认 `settings.json` 的 `codexCompactModel` 为 `group/分组ID`。请先核实分组成员有权接收旧文字、工具结果与代码，并了解费用。
2. 把 `o` 或 `key-rou` 加入历史列表，移出 token 列表，开启「使用 Magpie 记忆整理分组生成摘要」。仅本机直连完整 Responses 生效，跳过 `/compact`、增量引用和压缩触发请求。触发轮数跟随 `maxTurns`，默认 95。
3. 从最近一次原生压缩后计数，模型消息、推理、工具调用和条目引用计入，工具结果不计。达到设定值后尽量保留最近 5 次真实用户请求、关联答复及工具配对。旧附件省略，文字先做凭据和项目限制检查，代码仍可能进入摘要分组。插件读取 `gateway.json` 中的本机端口，通过回环地址向 Magpie 请求摘要。
4. 通常最多等待约 25 秒，后台请求仍可能完成及计费。超时或失败优先复用匹配的旧摘要，否则尝试最多 64,000 字符的脱敏文本。日志出现 `missing-group` 时核对分组。不能安全缩短且仍有至少 100 条时返回 HTTP 409，请使用原生 `/compact` 或核对配置后重试。
5. 发给摘要模型的脱敏历史最多 64,000 个 UTF-8 字节。超长时优先保留此前摘要、最近五条归档的用户要求及近期进度。保留的历史问答放在进度摘要前，归档结束标记之后是新消息和近期工具结果。

## Pirten 与 2Pirten

直接请求 `pirten/`、`2pirten/` 时检查本地用量记录中明确的站方安全中止，再检查当前请求的目录、保密声明、私有仓库标记、认证头、令牌、密码、SSH 目标和带登录信息的连接地址。可识别的凭据会被替换或移除。工具返回的依赖源码、大段源码可能被省略，后者同时判断代码或文件特征以及 8,192 字符或 120 行的长度条件。

| 选项 | 默认值 | 使用方法 |
| --- | --- | --- |
| `pirtenAllowedRoots` | `[]` | 允许的个人项目目录，每行一个绝对路径。非空时没有声明匹配工作目录也会被拦截 |
| `pirtenBlockedRoots` | `[]` | 禁止外发的绝对目录，每行一个，禁止优先。空列表表示不配置该条规则 |
| `pirtenVisionModel` | `off` | 默认用文字提示替代用户附图。工具截图仍可能随主请求发送 |
| `pirtenAudioModel` | `local-wav` | 只在本地测量支持的 WAV 时长、声道和音量，不转写 |
| `gatewayPort` | 3425 | 仅用于附件辅助请求，填写本机 Magpie 监听端口，范围 1 至 65535 |

确认授权后才将附件模型填为 `供应商/模型`。经 127.0.0.1 转交 Magpie 后，相应内嵌图片或录音会发送给所选模型，可能计费。不要使用回到 Pirten 的分组，像素与录音内容无法预先脱敏。辅助模型需支持 Responses 和对应模态，失败时保留占位或本地测量。文件和视频使用文字提示。

明确受限、站方已中止或无法安全处理时，直连请求可返回 HTTP 400。先检查内容授权和站方提示，勿反复重试。分组间接选到 Pirten 时在 `onProvider` 复查，受限内容改为提示，不能保证直连阶段的中止记录检查、附件处理和统计。文本检查可能漏检，不能验证实际文件权限或符号链接。

## 日志、隐私和排错

插件从安装目录向上寻找含 `plugins.json` 以及 `settings.json`、`usage.jsonl`、`plugins.yml` 之一的目录。特殊布局可在启动 Magpie 前设置绝对路径环境变量 `BAILUN_DATA_DIR`。找不到时当前请求仍会检查，但历史中止识别、磁盘统计和分组配置读取可能不可用。

| 到哪里看 | 如何判断 |
| --- | --- |
| Magpie 日志中搜索 `[bailun-guard]` | 查折叠前后轮数。没有记录时核对日志开关、供应商 ID、阈值和原生压缩状态 |
| `[og-route90]` | `request` 发起摘要，`reuse` 复用，`ready` 已取得结果，`previous` 旧摘要，`text` 文字回退，`unsafe` 未通过检查 |
| `[key-rou-stream]` | `armed` 表示本次可介入，`gap` 表示停顿，`auto-recover` 表示已发出失败事件。只记录临时编号、固定事件分类、状态和计数，不记录对话与工具内容 |
| `cache/bailun/images.jsonl` | `compress` 新压缩，`reuse` 缓存复用，`failed` 保留原图。出现 `sharp unavailable` 时检查可选依赖 |
| `cache/bailun/pirten-safety.json` | 两个 Pirten 入口的分类计数。站方中止检查读取本地 `usage.jsonl`，会话标识以散列保存在内存中 |
| `cache/bailun/og-route90/` | 分组摘要明文缓存，复用期 6 小时，过期文件可能留到再次读取。勿外传或放入共享同步目录 |

**未收到更新提醒**　确认来源是 `github:yan450863-ui/magpie-bailun-guard` 且插件已启用，再检查 GitHub 网络和访问频率限制。在 Magpie 插件列表手动检查更新。运行 `magpie plugin autoupdate magpie-bailun-guard` 查看更新偏好。需要启用自动安装时在命令末尾加 `on`，只提醒用 `off`。

**停用与卸载**　关闭设置页「启用守护」会关掉全部保护。要停用整个插件，用 `magpie plugin off magpie-bailun-guard`，恢复用 `magpie plugin on magpie-bailun-guard`。确认无需插件后运行 `magpie plugin rm magpie-bailun-guard`。卸载后可保留统计，或核对没有其他版本共用后单独清理上述缓存。配置备份位于 `backups/bailun-时间戳/`。保留网关的 `usage.jsonl`、`plugins.json` 和其他插件数据。
