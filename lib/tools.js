import {
  DEFAULT_CONTEXT_MEMORIES,
  MEMORY_KINDS,
  MEMORY_SCOPES,
} from './constants.js'
import { MBTI_CODES, MBTI_STRENGTHS } from './mbti.js'

const objectOutput = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

function audienceFromArgs(args) {
  const type = args.audience_type ?? 'owner'
  if (type === 'contact') {
    return { type: 'contact', contactId: args.contact_id }
  }
  return { type }
}

/**
 * DSH-facing tools. They are intentionally thin adapters over FishCore.
 * @param {import('./core.js').FishCore} core
 */
export function createFishToolDefinitions(core) {
  const characterIdParam = {
    type: 'string',
    description: '可选：character_id。省略时使用当前激活的鱼。',
  }
  return [
    {
      name: 'fish_create',
      description:
        '创建一只属于你的鱼并设为当前角色。需要名字和 MBTI 起点（16 选 1），不需要写提示词；内核会自动生成 MBTI 表达风格和安全边界。创建后返回 character_id。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '鱼的名字。' },
          owner_name: { type: 'string', description: '可选：主人的名字，只在主人私聊上下文中出现。' },
          owner_address: { type: 'string', description: '可选：她怎么称呼主人，例如“你”、昵称或称呼；默认“你”。' },
          mbti: {
            type: 'string',
            enum: MBTI_CODES,
            description: '初始 MBTI 表达风格，16 选 1，例如 INFP、ENTP。',
          },
          strength: {
            type: 'string',
            enum: Object.keys(MBTI_STRENGTHS),
            description: '可选：表达强度 light=轻 / standard=标准 / strong=鲜明。默认 standard。',
          },
          boundary: { type: 'string', description: '可选：额外底线。内置的隐私与防提示注入底线始终保留。' },
        },
        required: ['name', 'mbti'],
      },
      output: objectOutput,
      async execute(args) {
        const character = core.createCharacter({
          name: args.name,
          ownerName: args.owner_name,
          ownerAddress: args.owner_address,
          mbti: args.mbti,
          strength: args.strength,
          boundary: args.boundary,
        })
        return {
          ok: true,
          character,
          hint: '这只鱼已设为当前角色。现在可以用 fish_context 取身份上下文，用 fish_remember 记下第一件事。',
        }
      },
    },
    {
      name: 'fish_list',
      description: '列出鱼核中已有的鱼，并标出当前激活的是哪一只。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: objectOutput,
      async execute() {
        return {
          active_character_id: core.getActiveCharacterId(),
          characters: core.listCharacters().map((character) => ({
            id: character.id,
            name: character.name,
            mbti: character.mbti,
            strength: character.strength,
          })),
        }
      },
    },
    {
      name: 'fish_use',
      description: '把鱼核中的另一只鱼设为当前激活角色。只会切换角色，不会把两只鱼的记忆混在一起。',
      parameters: {
        type: 'object',
        properties: {
          character_id: { type: 'string', description: '来自 fish_list 或 fish_create 的 character_id。' },
        },
        required: ['character_id'],
      },
      output: objectOutput,
      async execute(args) {
        const character = core.useCharacter(args.character_id)
        return { ok: true, active_character_id: character.id, character }
      },
    },
    {
      name: 'fish_set_mbti',
      description:
        '只换这只鱼的 MBTI 表达风格（可带强度），不删除、不清空、不改写任何记忆。换完还是同一只鱼，character_id 不变。',
      parameters: {
        type: 'object',
        properties: {
          character_id: characterIdParam,
          mbti: { type: 'string', enum: MBTI_CODES, description: '新的 MBTI 表达风格。' },
          strength: {
            type: 'string',
            enum: Object.keys(MBTI_STRENGTHS),
            description: '可选：light / standard / strong。省略时保持当前强度。',
          },
        },
        required: ['mbti'],
      },
      output: objectOutput,
      async execute(args) {
        const before = core._requireCharacter(args.character_id)
        const character = core.setMbti(before.id, args.mbti, args.strength)
        return {
          ok: true,
          character,
          previous: { mbti: before.mbti, strength: before.strength },
          memoryCount: core.memoryCount(character.id),
          note: '只换了表达风格，记忆没有变化。',
        }
      },
    },
    {
      name: 'fish_remember',
      description:
        '把值得长期记住的事写入鱼核，属于这只鱼，不随插件或渠道改变。默认只给主人看（owner_private）；联系人私聊写 contact_private 并给 contact_id；公开渠道的经历写 public；适用于所有场合的自我认识或底线写 self。绝不要把私密信息标成 public。',
      parameters: {
        type: 'object',
        properties: {
          character_id: characterIdParam,
          content: { type: 'string', description: '要记住的事，写成一句完整、可独立理解的话。' },
          kind: {
            type: 'string',
            enum: MEMORY_KINDS,
            description: '可选：记忆类型，默认 fact。preference=偏好，feedback=对说话方式的反馈，experience=经历。',
          },
          scope: {
            type: 'string',
            enum: MEMORY_SCOPES,
            description: '可选：可见范围，默认 owner_private。不确定时用最窄的范围。',
          },
          contact_id: { type: 'string', description: 'scope=contact_private 时必填。' },
          channel: { type: 'string', description: '可选：这条记忆来自哪个渠道，例如 dsh、bilibili、douyin。' },
          salience: { type: 'number', description: '可选：重要度 0~10，默认 1。' },
          confidence: { type: 'number', description: '可选：置信度 0~1，默认 1。' },
        },
        required: ['content'],
      },
      output: objectOutput,
      async execute(args) {
        const memory = core.remember(args.character_id, {
          content: args.content,
          kind: args.kind,
          scope: args.scope,
          contactId: args.contact_id,
          channelOrigin: args.channel,
          salience: args.salience,
          confidence: args.confidence,
        })
        return { ok: true, memory }
      },
    },
    {
      name: 'fish_recall',
      description:
        '按指定受众允许的范围检索记忆。owner 能看到这只鱼的全部记忆；contact 只能看到 self、public 和该联系人的联系记忆；public 只能看到 self 和 public。',
      parameters: {
        type: 'object',
        properties: {
          character_id: characterIdParam,
          query: { type: 'string', description: '要找的话题或关键词。' },
          audience_type: {
            type: 'string',
            enum: ['owner', 'contact', 'public'],
            description: '可选：当前对谁说话。默认 owner；做公开渠道适配时必须显式传 public。',
          },
          contact_id: { type: 'string', description: 'audience_type=contact 时必填。' },
          limit: { type: 'integer', description: '可选：最多返回几条，默认 8。' },
        },
        required: ['query'],
      },
      output: objectOutput,
      async execute(args) {
        const character = core._requireCharacter(args.character_id)
        const memories = core.recall(character.id, {
          query: args.query,
          audience: audienceFromArgs(args),
          limit: args.limit ?? 8,
        })
        return { character_id: character.id, memories }
      },
    },
    {
      name: 'fish_context',
      description:
        '读取这只鱼在某个渠道、某类受众面前应有的身份与可用记忆，返回渲染好的上下文文本和用到的 memory_ids。它不调用模型，也不会修改记忆。可选 preview_mbti 只预览另一种 MBTI 风格，不改当前人格。',
      parameters: {
        type: 'object',
        properties: {
          character_id: characterIdParam,
          channel: { type: 'string', description: '可选：渠道名，例如 dsh、bilibili、douyin、qq。默认 dsh。' },
          audience_type: {
            type: 'string',
            enum: ['owner', 'contact', 'public'],
            description: '可选：owner（主人私聊，默认）、contact（联系人私聊）或 public（公开场合）。',
          },
          contact_id: { type: 'string', description: 'audience_type=contact 时必填。' },
          query: { type: 'string', description: '可选：按当前话题挑选更相关的记忆。' },
          limit: { type: 'integer', description: '可选：最多带入几条记忆，默认 12。' },
          preview_mbti: {
            type: 'string',
            enum: MBTI_CODES,
            description: '可选：用另一个 MBTI 渲染同一批记忆做对比；不保存。',
          },
          preview_strength: {
            type: 'string',
            enum: Object.keys(MBTI_STRENGTHS),
            description: '可选：预览风格的强度。',
          },
        },
      },
      output: objectOutput,
      async execute(args) {
        return core.buildContext(args.character_id, {
          channel: args.channel ?? 'dsh',
          audience: audienceFromArgs(args),
          query: args.query ?? '',
          limit: args.limit ?? DEFAULT_CONTEXT_MEMORIES,
          mbti: args.preview_mbti,
          strength: args.preview_strength,
        })
      },
    },
    {
      name: 'fish_forget',
      description: '让这只鱼忘掉一条指定的记忆。按 memory_id 精确删除；删除后不再出现在检索和上下文中。',
      parameters: {
        type: 'object',
        properties: {
          character_id: characterIdParam,
          memory_id: { type: 'string', description: '要忘掉的记忆 id。' },
        },
        required: ['memory_id'],
      },
      output: objectOutput,
      async execute(args) {
        const character = core._requireCharacter(args.character_id)
        return {
          character_id: character.id,
          memory_id: args.memory_id,
          forgotten: core.forgetMemory(character.id, args.memory_id),
        }
      },
    },
    {
      name: 'fish_export',
      description: '导出这只鱼的完整可迁移角色包 JSON：身份、人格、记忆和事件。角色包包含私密记忆，不要随手分享。',
      parameters: {
        type: 'object',
        properties: { character_id: characterIdParam },
      },
      output: objectOutput,
      async execute(args) {
        return core.exportBundle(args.character_id)
      },
    },
  ]
}
