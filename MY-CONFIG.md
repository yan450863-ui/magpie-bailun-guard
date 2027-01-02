# 作者配置与公开版推荐值

[首页](README.md) · [设置说明](USAGE.md) · [公开版默认选项](options.example.json)

本文对应分享版 1.3.2。只启用一份守护。

| 目标 | 公开版起步设置 | 调整理由 |
| --- | --- | --- |
| 长对话 | `maxTurns=95`、`pirtenTurns=75`、`keepRecentTurns=30`、`maxDigestChars=18000` | P 站满 75 轮、其他站点满 95 轮首次本地整理，优先保留近期原话 |
| 站点 | `xingchiapi,o,key-rou,pirten,2pirten` | 仅保留自己网关实际使用的 ID。已完全交给原生压缩时可清空折叠列表 |
| 按 token 整理 | `tokenProviders=[]` | 先按轮数使用，确有预算需求时再指定 Responses 站点 |
| O 站 | `oImageCompressionEnabled=true` | 控制大图体积。小字和细线需从原图核对 |
| KEY ROU | `keyRouAutoRecover=true` | 仅为本机 Codex 直连且工具参数卡顿的情况提供一次重连机会 |
| 分组摘要 | `ogRoute90=false` | 我本机有记忆整理分组。公开版不创建分组。需要时自行选择可信 `group/…` 并确认费用和明文缓存 |
| Pirten 视觉与音频 | `pirtenVisionModel=off`、`pirtenAudioModel=local-wav` | 不依赖作者的私有路由，默认不将附件交给其他模型 |
| 目录规则 | 允许和禁止列表均为空 | 根据个人授权范围设置绝对路径。留空不能提供目录隔离 |
| 更新与日志 | 使用 Magpie 默认提醒，`logCompactions=true` | 可先检查版本变化和折叠记录，再决定是否开启自动更新 |

分享版支持 Windows Codex 桌面端连续交接。请在插件页保存设置，勿覆盖整个插件清单。
