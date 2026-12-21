# 发布前表单与初始功能选择（v1.0）

## 进入方式

### 新鱼缸会话（还没鱼）

`session/created` 触发自动开场，直接发「领养 + 功能选择」表单：
名字、MBTI、称呼、强度，以及三块功能选择（可多选，也可以都不选）：
`接入移动端`、`B站`、`抖音`。

同一时刻若当前会话尚无标题，还会从 11 个标题组成的标题库（`NEW_USER_SESSION_TITLES`）中
随机取一个：和鱼的日常、鱼缸里的日常、和鱼一起的日子、我的专属小鱼、小鱼在吗、小鱼成长记、
见字如鱼、鱼缸里的小日子、小鱼冒泡中、鱼缸营业中、鱼你在一起（新用户默认；之后用户可自己改）。
不再使用旧的“鱼核 · 领养”作为默认对话名。

用户回复后：`fish_create` 建鱼 → `fish_features(action=set)` 保存功能 → 用所选 MBTI 打第一句招呼。

### 已有鱼但还没选功能

`session/created` 会直接发《初始功能选择表》，不需要用户先开口。当前会话如果早于
这个版本创建，也可以在对话里直接收到同样的文字表单。回复后调
`fish_features({action:"set", enabled:[...]})`。

已保存的选择存在 FishCore 的 settings 表 `features_v1`：
`{version:1, enabled:["mobile","bilibili","douyin"], updatedAt:...}`。
没配置时 = 未选任何功能（fail closed）。

## 功能门禁

- `bilibili` → `bili_login/browse/video/asr/inbox/comment/publish` 全部被 `featureGate` 阻挡。
- `douyin` → `fish_douyin_upload`、`fish_douyin_verify_sms` 被 `featureGate` 阻挡。
- 原 `dsh-douyin-browser-local` 的 39 个工具由第三方插件注册，不在这个门禁的作用域里；
  它们的全部自动开关仍是关闭状态，是否使用由系统上下文的「已开启功能」说明约束。
- `mobile` 是用户选择/记录（QQ、微信、飞书渠道本身是外部插件，不由鱼核自动开关）。
- 用 `fish_features action=get` 看状态，`action=set` 三块随便勾，随时可改。

## 发布前表单

`fish_publish_form` 工具（`lib/publish-forms.js`）返回结构化表单文本。
`fish_context` 的常态提示和 `PUBLISH_GUIDE` 会要求：用户说“发视频/投稿”时先发对应表，
不能跳过表单直接上传。

### 抖音表

按创作者中心「作品发布」页面拆：视频文件、30 字标题、谁可以看、简介/话题、添加标签、
位置、关联热点、合集、自主声明、视频章节、官方活动、音乐、封面、发布方式、保存权限。
标出本版自动已接（视频、标题、简介、话题、可见性、封面秒数/默认、draft/publish）与
暂未自动（需到页面手动）的字段。

### B站表

按 B站投稿界面拆：视频、标题（80）、标签（必填）、分区（默认 21）、简介（2000）、封面、
自制/转载及来源、活动话题、定时发布、公开/仅自己可见。标出已接入（全部核心字段）
和需手动项（字幕、水印、三连、合集、联合投稿等）。

## 1.0 新增测试

- `test/features.test.mjs`：未配置=未开启 → 设置后门禁放行 → 未知 id 被拒 → 空数组可关全部 →
  `fish_publish_form` 两渠道都包含关键字段。
- `test/tools.test.mjs`：注册工具总数为 20。
- 0.8.1 起的 4 套既有测试继续通过（核心、工具、自动开场、B站）。
