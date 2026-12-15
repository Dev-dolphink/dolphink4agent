---
name: dolphink4agent
slug: dolphink4agent
displayName: dolphink4agent
version: 1.0.0
summary: 让 AI agent 操作 Dolphink 云书架和墨水屏设备：推书、换屏保、调设备设置、查阅读记录与录音纪要、管理待办。
license: MIT
description: 操作 Dolphink 云书架和墨水屏设备——推书/推纯文本、看书架与转换进度、换屏保（模式/图片/广场一键设置）、改设备设置（音量/晃动翻页/自动关机/全刷页数/城市）、查阅读统计、查录音纪要与转写全文、增改待办。当用户提到书架、推书、屏保、设备音量、阅读记录、录音纪要、待办，且涉及 Dolphink / 海豚伴读设备时使用。
---

# dolphink4agent

通过 `dolphink` 命令行操作用户的 Dolphink 云书架和设备。所有请求都带「设备 MAC + 配对令牌」，令牌绑定「账号 + 这台设备」，90 天过期、可在网页端撤销。

## 开始前：先 status

任何操作前先跑一次，确认令牌可用：

```bash
dolphink status
```

- 正常：会打印设备 MAC、服务地址、令牌到期时间、累计上传数。
- 报「尚未初始化」：让用户自己在终端执行（**不要让用户把令牌贴进对话**）：

  ```bash
  dolphink init --mac AA:BB:CC:DD:EE:FF --token dlk_ag_xxx
  ```

  令牌在网页端「设备」页 → 「🤖 智能体接入令牌」里生成，**明文只显示一次**。
- 报 401 / 403：按下面「出错怎么办」处理，不要反复重试。

默认输出是简洁中文文本；需要自己解析结构时加 `--json`（输出服务端原始 JSON）。

## 命令速查

| 目的 | 命令 |
| --- | --- |
| 推书 | `dolphink books push <文件路径> [--title 书名]` |
| 推纯文本 | `dolphink books push-text --title 书名 < 内容` 或 `--file 路径` |
| 看书架 | `dolphink books list [--limit N]` |
| 查转换进度 | `dolphink books status <id>`（默认轮询到完成/失败，`--once` 只查一次） |
| 屏保现状 | `dolphink screensaver info` |
| 换屏保模式 | `dolphink screensaver mode <1-4>` |
| 换屏保图（尺寸须精确） | `dolphink screensaver set <图片路径>` |
| 照片做屏保（自动裁切） | `dolphink screensaver photo <图片路径>` |
| 屏保广场 | `dolphink screensaver gallery` / `dolphink screensaver apply <id>` |
| 清除屏保图 | `dolphink screensaver clear` |
| 设备设置 | `dolphink config get` / `dolphink config set --volume 70 --tilt-turn true --shutdown-sec 600 --refresh-pages 50 --city 北京` |
| 阅读统计 | `dolphink reading stats [--year 2026]` |
| 录音纪要 | `dolphink meetings list` / `dolphink meetings show <id> [--max-chars 2000]` |
| 待办 | `dolphink todos list` / `add <内容>` / `done <id>` / `undone <id>` / `edit <id> <内容>` |

## 硬限制（先判断再动手，别把失败甩给用户）

- **推书 ≤ 20MB**，格式限 `txt md markdown pdf epub docx html htm mobi azw3 azw csv json xml`。
  图片（png/jpg/…）和扫描版 PDF 要走 OCR，**智能体通道不支持**，直接告诉用户到网页端上传并在弹窗里确认 OCR。
- **纯文本 ≤ 512KB**。
- **屏保图 ≤ 10MB**。`set` 要求分辨率与设备完全一致（阅读器 480×800 / 学习机 800×480），`photo` 会自动居中裁切。
- **改配置是部分更新**：只传要改的字段即可，设备下次开机/同步时生效（返回的 `version` 变了才算生效）。
- **没有开放的能力**（会返回 403）：删书、改正文/进度、下载正文与封面、屏保分享到广场、删待办、删会议、字体、会员、番茄登录。遇到这些请求，直接说明「需要在网页端操作」。
- **限流**：常规 120 次/分钟、上传 10 次/分钟、3 个并发上传、200MB/小时。批量推书要串行并留间隔。

## 出错怎么办

| 现象 | 含义 | 该做什么 |
| --- | --- | --- |
| 401 配对令牌无效/已撤销/已过期 | 令牌作废或换了 | 让用户到网页端重新生成令牌，再自己跑 `dolphink init` |
| 403 设备已解绑 | 设备解绑/换绑后令牌失效 | 让用户重新绑定设备并重新生成令牌 |
| 403 智能体通道未开放该操作 | 调了白名单外的能力 | 告诉用户到网页端做，别换路径重试 |
| 413 | 超过体积上限 | 提示上限（书 20MB / 文本 512KB / 图 10MB），让用户走网页端 |
| 422 扫描版 PDF | 需要 OCR | 提示到网页端上传并确认 OCR |
| 429 | 被限流 | 停手等待，别密集重试 |
| 5xx | 服务端问题 | 稍后重试一次，仍失败就如实告知 |

推书后返回的 `status` 通常是 `converting`：用 `dolphink books status <id>` 轮询到 `ready` 再告诉用户「可以读了」；`failed` 时把返回的 `error` 原样转述。

## 安全约定

- 令牌是**全权凭证**（能读录音转写、能往书架塞文件）。不要打印、不要写进文件、不要贴进对话或提交到仓库。
- 配置文件在 `~/.dolphink-shelf/config.json`（权限 600），不要复制到别处。
- 用户要「换设备」时：先 `dolphink logout`，再让用户在网页端撤销旧令牌、用新设备重新 init。

## 典型流程

```bash
dolphink status                                   # 1. 确认可用
dolphink books push ./三体.epub                    # 2. 推书 → 拿到 id
dolphink books status 1234                        # 3. 轮询到 ready
dolphink screensaver gallery                      # 4. 挑一张屏保
dolphink screensaver apply instruction            # 5. 一键设置
dolphink config set --volume 40                   # 6. 顺手调音量
```
