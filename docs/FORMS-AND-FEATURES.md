# 固定发布表单、确认流程与初始功能选择（v1.0）

## 1. 初始功能选择

### 新鱼缸会话（还没鱼）

`session/created` 自动开场：发「领养 + 功能选择」表单
（名字、MBTI、称呼、强度，以及可多选的功能：`接入移动端 / B站 / 抖音`）。
同时，若当前会话尚无标题，会从 11 个标题组成的 `NEW_USER_SESSION_TITLES` 中随机取一个
（和鱼的日常、鱼缸里的日常、和鱼一起的日子、我的专属小鱼、小鱼在吗、小鱼成长记、
见字如鱼、鱼缸里的小日子、小鱼冒泡中、鱼缸营业中、鱼你在一起）。

用户回复后：`fish_create` → `fish_features(action=set)` → 用所选 MBTI 打招呼。

### 已有鱼但还没选功能

新会话也会直接发《初始功能选择表》；用户回复后调用
`fish_features({ action: "set", enabled: [...] })`。

- 存储：FishCore `settings` 的 `features_v1`
  `{ version:1, enabled:["mobile","bilibili","douyin"], updatedAt }`
- 未配置 = 全部未开启（fail closed）
- `bilibili` 开启：全部 9 个 B站工具（7 个 API + 2 个网页发布）
- `douyin` 开启：`fish_douyin_upload`、`fish_douyin_confirm_publish`、`fish_douyin_verify_sms`
- `mobile` 只记录选择；QQ/微信/飞书是外部渠道插件，不由鱼核自动开关
- 原 `dsh-douyin-browser-local` 的插件工具不在 `featureGate` 作用域里；
  其自动开关仍全关，是否使用由系统上下文的「已开启功能」约束

## 2. 固定 A 版发布表单

`fish_publish_form` 直接返回固定的 A 版「逐项填空卡」；不再由模型临时生成。
两张表都放在 Markdown `text` 代码块中，一行一个字段，保留换行。

字段顺序（两张表一致）：

1. 视频文件名（必填）
2. 视频文件路径（必填）
3. 标题
4. 标签 / 话题
5. 简介
6. 其它渠道字段（可见性、封面、音乐、声明、分区、发布时间等）
7. 发布确认：`先上传好停下审核`（默认）/ `直接发布`
8. 备注

- 抖音表单已删除「添加标签」；话题是描述框的一部分。
- 抖音的两字段「简介」和「话题」在提交前由 `mergeDouyinDescription()` 合并成一段；
  不再逐个 `fill` 覆盖同一个 contenteditable。
- 抖音标签输入用 `type`（末尾插入）而不是整框 `fill`。
- B站真实网页字段不同于旧 API：现在用「创作声明」选项（默认含AI生成内容）、
  「可见性（公开可见/仅自己可见）」等；小写 deepseek 标签页面不接受，用 `DeepSeek`。
- 文件名校验：若提供 `videoFileName`，必须等于 `videoPath` 的最后一段。

## 3. 先准备、后确认（防误判）

`PUBLISH_GUIDE` 与工具说明都规定：

- 用户说“发个视频 / 发抖音 / 发B站 / 投稿” → **不是直接发布**，走 `mode=draft`：
  上传视频、填好信息、停在发布前；
  然后回复“已完成，是否要我自动发布？”
- 用户回「现在发 / 帮我点发布 / 确认发布」→ 才调用
  `fish_douyin_confirm_publish` / `fish_bilibili_web_confirm_publish` 点发布。
- 用户回「待机 / 我自己看」→ 不动页面。
- 只有用户本次明确说「直接发布 / 不用停下审核 / 跳过确认直接发」，
  才可使用 `mode=publish` 直接点发布。
- 没有待审稿时，两个 confirm 工具都会拒绝；confirm 会检查标题是否一致。

### 抖音

`fish_douyin_upload` → 可见 Edge 的创作者中心，上传→填表→停在编辑页；
`fish_douyin_confirm_publish` 点「发布」；`fish_douyin_verify_sms` 接短信验证码并回读。
`fish_douyin_upload` 还接受 `topics`（会被合并进描述，不再覆盖）。

### B站网页

`fish_bilibili_web_upload` 在可见 Edge 的 B站创作中心上传（CDP 大文件）→
填标题/简介/标签/创作声明/可见范围 → 停在「立即投稿」前；不自动选封面。
`fish_bilibili_web_confirm_publish` 在用户确认后点「立即投稿」。
旧 `bili_publish upload` API 通道保留，但不属于网页审核流。

## 4. 测试

- `test/features.test.mjs`：功能开关与门禁、固定表单字段顺序、文件名校验、
  两个 confirm 无待审稿拒绝、简介+三话题合并。
- `test/tools.test.mjs`：注册工具总数为 23。
- 5 套测试全通过（core 13 / tools 2 / onboarding 3 / bilibili 14 / features 5 = 37）。
