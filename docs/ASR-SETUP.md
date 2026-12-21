# 本地 ASR 安装指令（不随包携带软件）

从 **v0.6.0** 开始，`bili_video` 在没有字幕时可以回退到本地 **SenseVoiceSmall** 转文字。
`dsh-fish-core` 包内**没有** ffmpeg、模型权重或任何 ASR 二进制；只有下面的检查和授权流程。

## 给新手的一句话

安装鱼核后，在对话里说：

> 帮我配置本地 ASR。

鱼会先检查环境，再走 DSH 主人审批；**只有得到 `allowed-once` 才下载**。

## 流程（模型调用顺序）

1. 先在 DSH 的「设置 → 插件」里启用官方可选插件 **Voice input**
   （包名 `@deepseek-ai/dsh-experimental-voice-input-bundle`），然后**重启 DSH**。
   重启前 `speechToText` 服务未加载；`bili_asr action=status` 会显示 `voice_input_service` 缺失。
2. 在鱼缸对话里说「配置本地 ASR」，鱼调用 `bili_asr action=status`。
3. 若 `ready:false`，调用 `bili_asr action=setup`。它会用 DSH 的原生 `approval/request`
   发一张一次性的授权请求，原因里写明要下载的东西与体积。
   **拒绝 / 取消 / 无审批器 → 不下载任何文件。**
4. 得到 `allowed-once` 后只下载缺失的项：
   - 没有 ffmpeg：从 npm 取 `@ffmpeg-installer/win32-x64` 的最新静态包（当前约 65 MB）；
     解压出 `ffmpeg.exe` 到 `<dataDir>/asr/ffmpeg.exe`。目前自动安装仅支持 Windows x64。
   - 模型未就绪：调用 DSH Voice input 自带的 SenseVoice 准备流程，
     下载 `SenseVoiceSmall int8` 模型（239,233,841 B）、tokens（315,894 B）和
     Silero VAD（1,807,522 B），**共约 241 MB**，落在 DSH 的
     `<DSH_HOME>/speech-to-text/sensevoice/models/`；源优先使用 `hf-mirror.com`。
5. 模型准备完再调一次 `bili_asr action=status`，看到 `ready:true` 就可以了。

## 在 `bili_video` 里怎么发生

- `bili_video action=overview` 会在 `asr` 字段报告 `ready / missing / sensevoice_phase`。
- `bili_video action=transcript` 默认 `asr_mode=auto`：
  先试 B 站 CC / AI 字幕；字幕不存在时才走本地 ASR。
- `asr_mode=off` 只读字幕；`asr_mode=force` 跳过字幕直接用本地 ASR。
- 本地路径只取最低码率的 DASH 音频流，用 ffmpeg 转成 16k 单声道 PCM 后，
  按 90 秒一段送给 DSH 的 `speechToText`（SenseVoice local），片段耗时 > 4MB 会被 provider 拒绝。
  临时音频在转写结束后删除；音频**不会上传到 DeepSeek 云端**，CDN 下载请求**不带 cookie**。
- 转写结果进同一个字幕缓存 `bilibili-cache/transcripts/<bvid>.json`，
  `transcriptSummary.source` 为 `local-asr`，`track.lanDoc` 为「本地 SenseVoice 转写」。
  之后的搜索、时间分段、`max_chars` 上限和普通字幕完全一样。

## 注意

- `bili_asr action=setup` **没有**绕过批准的参数；不会在未授权时下载。
- 后续安装/升级若模型路径已存在且 SHA-256 通过，不会重复下载。
- 长视频需要较久 CPU 推理；先用 `query` 缩小问题通常更省 token，但会先转写音频供缓存。
- 只做口播转写，不看画面；无字幕时偶尔可能识别错专有名词。
- 本指令属于文档/工具 description，不会把模型塞进 npm 包。
