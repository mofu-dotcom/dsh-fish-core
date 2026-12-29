# 鱼核 Fish Core（1.0.0）

> 多平台同一记忆的大肥鱼

> 一只鱼，走遍各个渠道。**MBTI 是表达风格，记忆是经历；换风格，不换鱼，也不丢记忆。**

Fish Core 是一个 DSH 插件包（`dsh-fish-core`），也是可以独立使用的核心库：本地 SQLite 保存一只鱼的身份、分层记忆和事件，按渠道和受众生成该看得到的上下文。它是「鱼核」——身份与记忆的唯一权威来源；渠道、DSH 会话、模型都只是入口或发动机。

当前版本面向**本机、单用户**，不提供 HTTP 服务、token 或多租户隔离。

---

## 1.0 已实现

- **鱼的身份**：`character_id`、名字、主人称呼、边界、对外动作策略。
- **MBTI 风格层**：16 种 × 3 档强度；切换/预览只换风格，不改记忆。
- **分层记忆**：`self` / `public` / `owner_private` / `contact_private`，检索和上下文按受众过滤。
- **可检查的表达规则**：每轮加入可自检的风格规则（先具体反应再说理、允许明确态度、少用总—分—总、普通聊天 1–4 句等）；强度只调风格浓度，不控字数。
- **自动领养**：鱼缸 workspace 的新顶层会话、还没有鱼时，自动发「领养 + 功能选择」表单。
- **初始功能选择**：`接入移动端 / B站 / 抖音` 可多选，也可以都不选。`fish_features` 保存到 FishCore settings；未选前 B站/抖音的工具会被 `featureGate` 拦住（原第三方 `dsh-douyin-browser-local` 的其它工具不在这层门禁里）。
- **固定 A 版发布表单**：`fish_publish_form` 原样返回固定的「逐项填空」发布单，一行一个字段，放在 Markdown 代码块里；不再由模型临时生成。
- **先准备、后确认**：`fish_douyin_upload` / `fish_bilibili_web_upload` 默认 `mode=draft`，上传并填好后停在发布前；再问“是否要自动发布”，用户回“现在发/帮我点发布”才调用对应 confirm 工具，回“待机”不动。只有用户明确说“直接发布/不用停下审核”才直接发。
- **B 站适配器**：只读浏览、扫码登录、评论（审批）、字幕/本地转写、只读收件箱、视频投稿。
- **自建抖音发布**：`fish_douyin_upload`（可见 Edge CDP 上传；默认 draft/private）、`fish_douyin_confirm_publish`、`fish_douyin_verify_sms`（接收本人验证码，自动提交并回读）。
- **B站网页发布**：`fish_bilibili_web_upload` → 标题/简介/标签/创作声明/可见范围 → 停在「立即投稿」前；`fish_bilibili_web_confirm_publish` 等确认后再点。旧 `bili_publish upload` API 通道保留。
- **新用户会话默认标题**：从 11 个日常/陪伴感标题中随机一个：和鱼的日常、鱼缸里的日常、和鱼一起的日子、我的专属小鱼、小鱼在吗、小鱼成长记、见字如鱼、鱼缸里的小日子、小鱼冒泡中、鱼缸营业中、鱼你在一起。
- **可迁移**：`fish_export` 导出完整角色包，`FishCore.importBundle()` 恢复同一只鱼。
- **不锁模型**：不调用模型、不存 API key；模型路由由 DSH 决定。

### 能力边界

- **本地单用户**：SQLite + 本机文件；不提供 HTTP API、token、多租户隔离或云同步。
- **MBTI 是表达风格**：16 种可选、3 档强度，可切换或预览，不改写记忆；不是人格测评，也不改变模型能力。
- **记忆显式持久化**：通过 `fish_remember` 写入；不做自动记忆提炼或向量检索；不读不写其它养鱼插件的私有记忆库。
- **B 站视频解读不解析画面**：读取简介、字幕或本地 SenseVoice 转写；没有逐帧视觉分析。
- **不自动刷**：没有后台轮询、自动点赞、自动评论或自动私信；投稿要用户明确触发和确认（以表单/API 的显式定时参数为准，不会自己在后台到点醒来）。
- **依赖用户本机环境**：B站/抖音发布需要用户自己的账号登录态和可见 Edge；凭据仅在本机，不进 git。

---

## 2. 安装

### 前提

- DSH Desktop **0.3.x**（已在 0.3.0-rc.4 验证）
- Node.js ≥ 22.19
- Node 自带 `node:sqlite`（`DatabaseSync`）

### 从源码安装

```powershell
dsh plugin --profile desktop add "link:C:\path\to\fish-core"
```

重启/重载 DSH 后，在 profile 配置中给 `fish-core` 设置 `dataDir`：

```yaml
- id: fish-core
  config:
    dataDir: 'C:/path/to/fish-core-room/.fish-core'
```

> `dataDir` 的父目录会被当作「鱼缸」的 workspace（即 `fish-core-room`）。
> 不设置 `dataDir` 时数据库会落到默认位置，但「鱼核上下文 / 自动开场」不会激活。这里故意不在包内写绝对路径，避免把本机目录带进公共仓库。

### 从发布包安装

```powershell
dsh plugin --profile desktop add "C:\path\to\dsh-fish-core-1.0.0.tgz"
```

### 可选依赖

- `qrcode`：仅 `bili_login start` 生成登录二维码时需要，已在 `dependencies` 中。
- DSH 可选 **Voice input** bundle：`bili_asr` / `bili_video` 的本地 SenseVoice 转写需要（先启用并重启）。
- `dsh-douyin-browser-local@1.5.2`：抖音基础 39 个工具来自它；本仓库不含它的源码。鱼核的 `fish_douyin_upload` 复用其中的 `playwright-core` 驱动可见 Edge。第三方插件的升级可能覆盖本机补丁。
- B站/抖音账号登录态保存在本机对应插件的 auth state，不在本仓库。

---

## 3. 用一次

在「鱼核 · 鱼缸」workspace 新建会话。还没有鱼时她会直接发：

1. 名字（自定义）
2. MBTI（16 选 1）
3. 她怎么称呼你（默认「你」）
4. 强度（light / standard / strong）
5. 功能选择：`接入移动端`、`B站`、`抖音`（可多选，也可都不选）

回复例：`名字：小满；MBTI：INFP；称呼：你；强度：standard；功能：B站、抖音`

之后：

- 记东西：`记住：……`；查东西：`回忆一下……`
- 换风格：`换成 ENTP，强度 strong 一点`（记忆不会丢）
- 查 B 站：`登录 B站` → 扫码；`看看 B 站热门`；`看看 BVxxx 讲了什么`
- 看收件箱：`看下 B 站收件箱`
- 想发布：先收到 `fish_publish_form` 的详细表，填完再上传
- 发抖音：把视频路径、标题、简介、范围说清楚并说“发”。
  平台若要求短信验证，把本人收到的验证码发到聊天里，`fish_douyin_verify_sms` 会自动提交。

---

## 4. 工具目录（23 个，都是鱼核自己写的）

### fish（11）

`fish_create`、`fish_list`、`fish_use`、`fish_set_mbti`、`fish_remember`、
`fish_recall`、`fish_context`、`fish_forget`、`fish_export`、`fish_features`、`fish_publish_form`

### B站（9）

`bili_login`、`bili_browse`、`bili_video`、`bili_asr`、`bili_inbox`、
`bili_comment`、`bili_publish`、`fish_bilibili_web_upload`、`fish_bilibili_web_confirm_publish`

### 抖音发布（3）

`fish_douyin_upload`、`fish_douyin_confirm_publish`、`fish_douyin_verify_sms`

---

## 5. 数据与记忆边界

```
characters    身份：id、name、owner、mbti、strength、boundaries、policy
memories      只有事实/经历，不含 MBTI；每条带 scope
events        发生过什么（≠ 已记住）
settings      active_character_id、onboarding 状态、features_v1
```

- 公开受众：只拿 `self + public`。
- 联系人受众：再加该联系人 `contact_private`。
- `owner_private` 不外出。
- 对外记忆桥（`lib/external-memory.js`）只读打开数据库，不写 recall_count、不复制记忆。
- 当前默认对外动作：私聊允许；公开评论、投稿、私信需审批或用户明确一次授权。

## 6. 发布与审批

- **B 站评论**：走 DSH `approval/request` 一次性审批，只有 `allowed-once` 才发送。
- **B站/抖音网页投稿**：默认 `mode:draft` 上传并停在发布前；用户回“现在发”才由 confirm 工具点提交；明确说“直接发布/不用停下审核”才可 `mode=publish`。旧的 `bili_publish upload` API 通道仍走 DSH 一次性审批，或用户明确 `userConfirmed:true`。
- **默认安全值**：旧 API 的 B站 `only_self:true`、抖音 `visibility:private`；网页表单的可见性以用户填写为准。要公开必须明确说“公开”，要发布必须明确说“发”。
- 不自动后台刷：`bili_inbox` 只读，无定时轮询；抖音原插件的自动观看/自动回复等由它自己的设置控制，本包默认不打开。

## 7. 目录

```
index.js                   DSH 入口、工具注册、session/created、systemPrompt
lib/core.js                FishCore SQLite / 身份 / 记忆
lib/mbti.js                MBTI 风格与可检查规则
lib/onboarding.js          初始表单、欢迎话术、随机标题库
lib/features.js            三项功能选择与门禁
lib/publish-forms.js       渠道发布前表单
lib/tools.js               11 个 fish_* 工具
lib/bilibili*.js           B站 API、上传、字幕、收件箱
lib/bilibili-web-publish.js B站网页版上传/确认发布
lib/local-asr.js           本地 SenseVoice
lib/external-memory.js     对外记忆桥
lib/douyin-publish.js      自建抖音发布 + 短信验证
lib/vendor/douyin-publish  MIT 许可的投稿编排管线（vendored）
test/                       5 套自动化测试
docs/                       生成表单、适配器协议、ASR 等
```

更多文档：[发布表单与功能选择](docs/FORMS-AND-FEATURES.md)、
[适配器协议](docs/adapter-protocol.md)、[本地 ASR](docs/ASR-SETUP.md)。

## 8. 测试

```powershell
node test/core.test.mjs
node test/tools.test.mjs
node test/onboarding.test.mjs
node test/bilibili.test.mjs
node test/features.test.mjs
```

当前 5 套、37 项通过。受限制的沙箱里请直接运行测试文件；`node --test file...` 可能因 spawn 子进程被拒。

## 9. 许可与致谢

MIT。B 站协议细节参考 MIT 许可的 dsh-fish 与 dsh-bilibili-upload；
`lib/vendor/douyin-publish` 来自 MIT 许可的 dsh-douyin-publish 并保留其 LICENSE。
`dsh-douyin-browser-local` 的原插件版权归其作者所有；本仓库不打包其源码。
