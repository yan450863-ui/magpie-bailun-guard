# 让 AI 安装和检查百轮守护增强版

[首页](README.md) · [各站点和排错](USAGE.md) · [配置示例](options.example.json)

目标是把 `github:yan450863-ui/magpie-bailun-guard` 安装到用户正在使用的 Magpie。只操作该插件，保留用户选项、启停和自动更新偏好。默认不调用模型。下面的命令在终端执行，脚本要求 Node.js 22 或更高版本。仅用 Magpie 安装插件无需 Node.js。

## 1. 找对目标

1. 查看桌面程序的版本与数据目录，核对 `magpie --version` 和 `magpie data` 的 `files` 路径。便携版优先使用带 `.portable` 的实际程序目录。Windows 上独立 CLI 可能比桌面程序旧，用 `--magpie-home` 指向桌面程序目录，或用 `--cli` 指定同版本可执行文件。也可设置 `MAGPIE_CLI`。不要新建另一份空配置来代替目标。
2. 查看 Magpie 的「插件 → 已安装」。同仓库的旧分享版原地升级。启用的 `xingchi-turn-guard`、`magpie-turn-guard`、本地百轮守护或其他相同中间件会造成重复处理。发现冲突先请用户决定保留哪份。脚本仅识别常见名称与文件名，不会自动卸载或停用其他插件。
3. 保留 Magpie 自带的 Bun。若找不到 Bun，先在 Magpie 插件页完成运行环境准备。不要把别人的网关配置复制过来，也不要把插件清单、供应商配置、私密路径或日志全文发到聊天里。

## 2. 安装并自检

在新的工作目录取主分支。已下载当前源码时只需执行第二行，路径按实际目录调整。

~~~sh
git clone --depth 1 https://github.com/yan450863-ui/magpie-bailun-guard.git
node magpie-bailun-guard/setup.mjs --install
~~~

Windows 多版本共存时，可在仓库目录显式指定目标。以下为路径示例，`--data-dir` 只核对目录，不会改变 Magpie 的存储位置。

~~~powershell
node ./setup.mjs --install --magpie-home 'C:/Apps/Magpie' --data-dir 'C:/Apps/Magpie/data'
~~~

脚本在更改前把已有的 `plugins.json` 和 `plugins.yml` 复制到数据目录下 `backups/bailun-时间戳/`。备份可能包含敏感配置，只留本机。通过 Magpie 原生命令安装 GitHub 来源，核验包名、版本和原选项。已有当前版本会跳过安装。不会执行全量更新、覆盖供应商配置、启动真实对话或重启网关。

| 用户意图 | 在最新版仓库根目录执行 |
| --- | --- |
| 只检查，保持设置 | `node setup.mjs --check` |
| 新装或升级未固定的旧分享版 | `node setup.mjs --install` |
| 已确认从旧标签或固定提交转到主分支 | `node setup.mjs --install --follow-main` |
| 明确要求安装后自动更新 | `node setup.mjs --install --auto-update=on` |
| 只保留更新提醒 | `node setup.mjs --auto-update=off` |
| 恢复 Magpie 默认更新策略 | `node setup.mjs --auto-update=default` |

若无 Node.js，先在本机备份上述文件，再使用 `magpie plugin add github:yan450863-ui/magpie-bailun-guard`。已跟踪主分支的旧版用 Magpie 插件卡片的「更新」。用 `magpie plugin list` 只在本机核对该插件。不要把源码目录作为安装来源，文件夹安装无法接收 GitHub 更新。

## 3. 判断是否成功

- 插件列表中只有一个同仓库条目，来源不含固定标签或提交。包名 `magpie-bailun-guard`，中文名「百轮守护增强版」，版本与下载的清单一致或更新。原来停用的仍停用，此时只能确认安装，不能宣称已加载。
- 启用时应有异步请求钩子 `onRequest`，中间件应包含 `onRequest`、`onProvider`、`onEvent`。出现加载错误先核对程序和 Bun 版本，检查是否指向同一份数据，再运行 `--check`。检查报告只列常见站点 ID 和开关，不列模型地址和密钥。
- `sharp` 在安装目录通过小图编码测试才报告成功。失败时 O 站可能发送原图。核对平台的可选二进制依赖、Bun 下载环境及 Magpie 日志中的 `sharp unavailable`。其他功能可独立使用。
- 对照[站点表](README.md)核实实际 ID。仅在用户要求下修改历史列表。`o/`、`key-rou/` 和两个 Pirten 入口的专用逻辑靠固定 ID 匹配，不能只靠添加别名开启。保持分组摘要、视觉代处理等可选功能原有状态。不要擅自创建分组或改动系统压缩模型。
- 安装失败先核对 `magpie data`、GitHub 访问和启停状态。老版本仍显示时点单个插件的「检查更新」和「更新」。如果保留设置检查失败，对照备份仅恢复本插件相应字段，避免覆盖其他插件后续更改。不得在真实对话中故意制造卡死。

## 4. 报告给使用者

说明 Magpie 和插件版本、安装来源、是否实际启用、更新偏好、钩子与 sharp 检查结果、当前能匹配的站点、未通过项及处理办法。区分本地安装自检与真实模型验证。默认只做前者。不要输出真实密钥、设置文件原文或会话内容。
