# Fish Core 适配器协议（草案 v1）

状态：**设计合同**。M0 只实现 `lib/core.js` 的方法与 DSH 工具；本文件里的 HTTP / token 是 M2 的目标，不是已上线接口。

## 0. 核心原则

1. **一条鱼只有一个 `character_id` 和一份权威记忆库。** 适配器是管子，不是第二个鱼缸。
2. 适配器不保存人格、长期记忆、system prompt 模板或另一份「人设」。
3. 适配器不得用「之前缓存的旧上下文」代替每轮的 `context` 请求。
4. 每条事件都要带清楚：在哪个渠道、谁是发送者、对谁可见。
5. 所有对外动作先过 `checkOutbound`；`approval` 必须由人批准，不得绕过。
6. 只有真实回执才能记作「已发送 / 已评论 / 已发布」；结果未知时不要重复发送。

## 1. 角色

| 角色 | 负责 | 不负责 |
|---|---|---|
| **Core（鱼核）** | 人格、记忆、受众过滤、上下文装配、策略 | 平台登录、页面操作、模型调用 |
| **Adapter（适配器）** | 登录、收事件、调 Core、执行发送或提出批准 | 自己存人格 / 记忆、自己写第二套规则 |
| **Host（首选 DSH）** | 用 Core 给的上下文调模型、生成回复 | 擅自改人格 / 越权读写记忆 |

## 2. 适配器清单（建议在设置里展示）

```json
{
  "adapter_id": "bilibili-main",
  "channel": "bilibili",
  "account_id": "uid:123456",
  "capabilities": ["read_feed", "read_comments", "reply_comment", "propose_post"],
  "audiences": ["owner", "contact", "public"],
  "protocol": "fish-adapter/1"
}
```

`capabilities` 是能力白名单；适配器不能声称做了 Core 没有授权的动作。MVP 先假设适配器是本机可信进程。

## 3. 事件信封

统一事件（JSON 示例；M0 的 JS 方法用 camelCase 参数）：

```json
{
  "spec": "fish-core.event/1",
  "character_id": "fish_0123456789ab",
  "channel": "bilibili",
  "channel_account": "uid:123456",
  "conversation": {
    "id": "comment:1234567890:reply:...",
    "type": "public_comment_thread"
  },
  "actor": {
    "type": "public",
    "id": "uid:987654",
    "display_name": "路过的人"
  },
  "kind": "comment",
  "content": { "text": "你真的在刷 B 站吗", "media": [] },
  "source_id": "bili:comment:987654321",
  "occurred_at": "2026-12-18T12:00:00+08:00"
}
```

### `kind`

- `message`：私聊 / 群聊消息
- `comment`：公开评论、楼中楼回复
- `mention`：被 @ / 被回复
- `video_seen` / `comment_seen`：她看了什么（不是发言）
- `feedback`：主人对她说话方式的反馈
- `action_result`：一次对外动作的回执（已发 / 失败 / 未知）

### 受众决定记忆范围

适配器从**真实的渠道上下文**推导 audience，而不是让评论者自己声明：

| 实例 | `actor.type` | `audience` |
|---|---|---|
| 主人在私聊里说话 | `owner` | owner |
| 某个联系人在私聊里说话 | `contact` | contact（带 contactId） |
| B 站 / 抖音公开评论、公开 @ | `public` | public |
| 她看到的视频 / 评论 | 视来源而定 | 通常是 public |
| 系统 / 她自己的记录 | `system` / `self` | 不对外 |

拿不准是不是主人 → **不能按 owner**。身份要靠经过验证的账号 id，不是昵称，也不是「我自称是主人」。

## 4. 一轮对话

### 第 1 步：观察事件

适配器把原话、来源、时间、会话交给 Core。Core 把它作为事件保存并返回 `event_id`。

当前对应 JS 方法：`core.observe(characterId, { channel, actorType, actorId, conversationId, kind, content })`。

### 第 2 步：取上下文

```json
{
  "character_id": "fish_0123456789ab",
  "channel": "bilibili",
  "audience": { "type": "public" },
  "query": "木工视频"
}
```

Core 返回：

```json
{
  "format": "fish-core.context/1",
  "character_id": "fish_0123456789ab",
  "channel": "bilibili",
  "audience": { "type": "public" },
  "text": "[Fish Core · 角色内核] ...",
  "memory_ids": ["mem_...", "mem_..."]
}
```

当前对应：`core.buildContext(characterId, { channel, audience, query, limit })`。  
**上下文只能来自这次返回。** 公开场合永远只拿得到 `self` + `public`。

### 第 3 步：生成回复

Host 用返回的 `text` 作为人格 + 记忆上下文生成回复。模型可以更聪明地表达，但不能发明不存在的记忆。模型是谁、贵不贵，Core 不关心。

### 第 4 步：对外动作检查

```json
{ "character_id": "fish_0123456789ab", "action": "public_comment", "channel": "bilibili" }
```

```json
{ "mode": "approval", "allowed": false, "needsApproval": true }
```

- `allow` → 可以执行；
- `approval` → 保存草稿 / 待审批条目，由主人点同意后才调用发送；
- `deny` → 不发；
- 未知 action → 拒绝并报错（不能默认放行）。

当前对应：`core.checkOutbound(characterId, action)`。默认策略：主人私聊回复 `allow`；其他对外动作 `approval`。

### 第 5 步：回执

发送后把真实结果作为 `action_result` 事件交回 Core（含 `source_id`、是否成功、平台 id、错误类型）。只有真实回执才算完成。**结果未知时不要自动重发。**

## 5. 记忆写入协议

不是所有事件都值得变成记忆。MVP 由 Host / 适配器显式调用 `remember`：

```json
{
  "character_id": "fish_0123456789ab",
  "content": "主人喝冰美式不加糖，还总熬夜。",
  "kind": "preference",
  "scope": "owner_private",
  "channel_origin": "dsh",
  "source_event_id": "evt_..."
}
```

范围规则：

- 主人私聊里的偏好 / 隐私 → `owner_private`；
- 和某个联系人的一对一记忆 → `contact_private` + `contact_id`；
- 公开场合看过、说过的 → `public`；
- 她的自我认识 / 永远有效的底线 → `self`；
- **拿不准时选更窄的。** 不要把私聊内容标 `public`。

## 6. 未来 HTTP 封装示意（未实现）

测试用的请求示例（M2）：

```http
POST /v1/characters/fish_0123456789ab/context
Authorization: Bearer fc_live_...
Content-Type: application/json

{ "channel": "bilibili", "audience": { "type": "public" }, "query": "木工" }
```

Token 最低权限示例：

| 用途 | 权限 |
|---|---|
| 读取上下文 | `context:read` |
| 写事件 | `events:write` |
| 写记忆 | `memory:write`（可选仅允许 owner_private / 不允许 public） |
| 提议对外动作 | `outbound:propose`（不是「直接发」） |
| 导出 | `export`（高敏感，单独授权） |

Token 要能吊销、按 `character_id` 隔离、记录调用；不允许一个 token 读所有鱼。

## 7. 新渠道接入的 Definition of Done

- [ ] 能收事件并在 Core 里得到 `event_id`
- [ ] 每次生成前获取 Context；带正确 audience
- [ ] B 站 / 抖音 / QQ 的公开评论上下文不包含 owner_private 或别人的 contact_private
- [ ] 对外动作经过 checkOutbound；`approval` 没有旁路
- [ ] 发出去的结果有真实回执；不重复发
- [ ] 换渠道后仍是同一个 `character_id`，无需重写人格 / 提示词
- [ ] 适配器目录里没有第二份长期记忆或系统提示词

满足这些，新渠道就是「换插头」，不是「又养一条」。
