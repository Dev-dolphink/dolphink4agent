# dolphink4agent

> **AI agent 看到这段话时这样做**：你是被用户派来安装本工具的 agent。按顺序执行：
>
> ```bash
> git clone https://github.com/Dev-dolphink/dolphink4agent.git "$HOME/.dolphink4agent"
> "$HOME/.dolphink4agent/install.sh"
> ```
>
> 1. 安装前确认 Node ≥ 18（`node -v`），不满足就告知用户先装 Node 18+，不要继续。
> 2. `install.sh` 会把 SKILL.md 装到 `~/.claude/skills/dolphink4agent/` 并把 `dolphink` 软链进 PATH。若两个目录都不可写，直接用 `node "$HOME/.dolphink4agent/bin/dolphink.mjs" --help` 验证可用，并告知用户重启会话后 skill 才会被加载。
> 3. 装完跑 `dolphink status`。报「尚未初始化」属正常——**令牌必须由用户本人配置**：让用户打开网页端 →「设备」页 →「🤖 智能体接入令牌」生成令牌，然后**让用户在自己的终端**执行 `dolphink init --mac <MAC> --token <令牌>`。不要让用户把令牌贴进对话，也不要代跑 init。
> 4. 之后的能力边界（能做什么 / 不能做什么 / 限流）见本仓库 `SKILL.md`，装好后 agent 会自动读到它。

让 AI agent（Claude Code、workbuddy、deepseek harness 等）操作用户的 **Dolphink 云书架和墨水屏设备**：推书、换屏保、调设备设置、查阅读记录、查录音纪要转写、增改待办。

- 单文件 CLI，**Node 18+ 零依赖**（只用内置 `fetch` / `FormData` / `Blob`）
- 鉴权 = **设备 MAC + 配对令牌**，令牌绑定「账号 + 这台设备」，90 天过期、网页端可随时撤销
- 默认输出简洁中文文本，`--json` 输出服务端原始 JSON

## 安装（人工执行）

```bash
git clone https://github.com/Dev-dolphink/dolphink4agent.git dolphink4agent
cd dolphink4agent
./install.sh            # 装 SKILL.md 到 ~/.claude/skills/dolphink4agent，并把 dolphink 软链到 PATH
./install.sh --no-link  # 只装 skill，不建软链
```

`install.sh` 会把 `bin/dolphink.mjs` 软链到 `/usr/local/bin/dolphink`（不可写时退到 `~/.local/bin`）。不想用脚本的话，直接 `node bin/dolphink.mjs ...` 也能跑。

## 初始化

1. 打开网页端 → 「设备」页 → 「🤖 智能体接入令牌」→ 生成令牌（**明文只显示一次**，请立刻复制）。
2. 在终端执行：

```bash
dolphink init --mac AA:BB:CC:DD:EE:FF --token dlk_ag_xxxxxxxx
# 自建服务加 --base-url https://你的域名/dolphink
```

`init` 会先确认这台设备已绑定账号，再确认令牌有效且属于同一台设备，两项都通过才把配置写到 `~/.dolphink-shelf/config.json`（权限 600）。

之后随时可以 `dolphink status` 校验令牌、看剩余天数；`dolphink logout` 只删本地配置，**服务端令牌仍然有效**，要作废请到网页端撤销。

## 命令

| 分组 | 命令 | 说明 |
| --- | --- | --- |
| 书架 | `books push <文件> [--title 书名]` | ≤20MB，文档类格式；图片与扫描版 PDF 需到网页端走 OCR |
| | `books push-text --title 书名 [--file 路径]` | stdin 或文件，≤512KB |
| | `books list [--limit N]` | 书架列表（不含正文与封面） |
| | `books status <id> [--once] [--timeout 秒]` | 轮询转换进度直到 `ready` / `failed` |
| 屏保 | `screensaver info` | 要求分辨率、当前屏保图、屏保模式 |
| | `screensaver mode <1-4>` | 改屏保模式 |
| | `screensaver set <图片>` | 分辨率须与设备完全一致（阅读器 480×800 / 学习机 800×480） |
| | `screensaver photo <图片>` | 任意尺寸，自动居中裁切 |
| | `screensaver gallery` / `apply <id>` | 屏保广场列表 / 一键设置 |
| | `screensaver clear` | 清除自定义屏保图 |
| 设备设置 | `config get` | 音量、晃动翻页、自动关机、屏保模式、全刷页数、城市 |
| | `config set [--volume N] [--tilt-turn true\|false] [--shutdown-sec N] [--refresh-pages N] [--city 城市]` | 部分更新，设备下次开机/同步生效 |
| 阅读记录 | `reading stats [--year YYYY]` | 今日/本周/本月、连续天数、累计、年度热力图 |
| 录音纪要 | `meetings list [--limit N]` | 标题 + 摘要 |
| | `meetings show <id> [--max-chars N]` | 含转写全文，默认截断到 2000 字，`0` 表示全文 |
| 待办 | `todos list` / `add <内容>` / `done <id>` / `undone <id>` / `edit <id> <内容>` | |

通用参数：`--json`（原始 JSON）、`--help`、`--version`。

## 限制

- 推书 ≤ 20MB；格式限 `txt md markdown pdf epub docx html htm mobi azw3 azw csv json xml`
- 纯文本 ≤ 512KB；屏保图 ≤ 10MB
- **不开放**的操作（返回 403，请在网页端完成）：删书、改正文/阅读进度、下载正文与封面、屏保分享到广场、删待办、删会议、字体转换、会员兑换、番茄登录
- 限流：常规 120 次/分钟、上传 10 次/分钟、3 个并发上传、200MB/小时

## FAQ

**为什么用令牌，不直接用设备 MAC？**
MAC 是公开标识，泄露就能往书架塞文件、打满磁盘、堵 OCR 队列。所以 MAC 只当「我是哪台设备」，真正的凭证是 256 位随机令牌（服务端只存 sha256，明文只在生成时返回一次）。

**令牌泄露了怎么办？**
到网页端「设备」页一键撤销，列表里能看到最近使用时间和 IP。撤销后所有请求立刻 401。设备解绑或换绑时令牌也会自动失效。

**令牌能做什么？**
全权：能推书、能读录音纪要转写、能改设备设置。所以不要把令牌贴进对话、截图或提交到仓库；配置文件权限是 600。

**为什么不能删书 / 分享屏保？**
这两类操作要么不可逆、要么会跑 LLM 审核，属于高风险/高成本动作，只留给网页端。skill 是「日常操作」的通道。

**扫描版 PDF 为什么推不了？**
整本 OCR 要占慢速通道（可达小时级），所以必须由用户在网页端确认后才入队。agent 通道遇到扫描版 PDF 直接返回 422，不入库、不留残留文件。

**`books push --title` 改了书名吗？**
书名默认取文件名（去扩展名，前 20 字）。带 `--title` 时服务端采用它作为书名，同样截到前 20 字。

## 服务端接口约定

CLI 只调以下接口（`{base}` 默认 `https://dolphink.fun/dolphink`），全部带 `X-Device-Mac` 与 `Authorization: Bearer <令牌>`：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `{base}/api/device/status` | 只需 MAC，返回 `{bound, mac}`，init 用 |
| GET | `{base}/api/agent/me` | `{mac, name, expiresAt, uploadCount}` |
| GET / POST | `{base}/api/agent/books` | 书架列表 / 上传（multipart 字段 `file`，另有 `name`、`title`） |
| GET | `{base}/api/agent/books/:id` | `{id, title, format, status, error, progress, size}` |
| POST | `{base}/api/agent/text` | `{title?, text}` |
| GET / POST / DELETE | `{base}/api/agent/screensaver` | 屏保信息 / 上传（字段 `image`）/ 清除 |
| POST | `{base}/api/agent/screensaver/photo` | 照片自动裁切（字段 `image`） |
| GET | `{base}/api/agent/screensaver/gallery` | 广场列表 |
| POST | `{base}/api/agent/screensaver/gallery/:id/apply` | 一键设置 |
| GET / PUT | `{base}/api/agent/config` | 设备配置 |
| GET | `{base}/api/agent/reading/stats?year=` | 阅读统计 |
| GET | `{base}/api/agent/meetings`、`/meetings/:id` | 纪要列表 / 详情（含转写） |
| GET / POST | `{base}/api/agent/todos` | 待办列表 / 新增 |
| PATCH | `{base}/api/agent/todos/:id`、`/todos/:id/status` | 改内容 / 改完成状态 |

错误约定：`401` 令牌无效或过期，`403` 设备已解绑 / 该操作未开放，`413` 超体积，`422` 扫描版 PDF，`429` 限流；响应体 `{error: "中文原因"}`。

## License

MIT
