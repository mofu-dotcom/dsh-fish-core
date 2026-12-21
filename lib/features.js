// Feature choices are persisted in FishCore settings, so they are shared by
// all conversations and survive plugin reloads.
export const FEATURE_IDS = ['mobile', 'bilibili', 'douyin']

export const FEATURE_OPTIONS = [
  { id: 'mobile', label: '接入移动端', detail: 'QQ / 微信 / 飞书等手机聊天渠道' },
  { id: 'bilibili', label: 'B站', detail: '浏览、字幕/转写、收件箱、评论和投稿' },
  { id: 'douyin', label: '抖音', detail: '浏览、按需私信/评论、发布作品（不自动刷）' },
]

const KEY = 'features_v1'

function readRaw(core) {
  const raw = core._getSetting(KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.version !== 1 || !Array.isArray(parsed.enabled)) return null
    return parsed
  } catch { return null }
}

export function getFeatureState(core) {
  const parsed = readRaw(core)
  const enabled = parsed ? parsed.enabled.filter((id) => FEATURE_IDS.includes(id)) : []
  return { configured: parsed !== null, enabled }
}

export function setFeatureState(core, ids) {
  if (!Array.isArray(ids)) throw new TypeError('enabled 必须是功能 id 数组。')
  const enabled = [...new Set(ids)]
  for (const id of enabled) if (!FEATURE_IDS.includes(id)) throw new TypeError(`未知功能：${id}`)
  core._setSetting(KEY, JSON.stringify({ version: 1, enabled, updatedAt: new Date().toISOString() }))
  return getFeatureState(core)
}

export function isFeatureEnabled(core, id) {
  return getFeatureState(core).enabled.includes(id)
}

export function featureGuide(core) {
  const { configured, enabled } = getFeatureState(core)
  const labels = FEATURE_OPTIONS.filter(item => enabled.includes(item.id)).map(item => item.label)
  if (!configured) return '【功能选择】还没有选功能。先让用户填写《初始功能选择表》，用 fish_features({action:"set", enabled:[...]}) 保存后再使用对应功能。'
  return `【已开启功能】${labels.length ? labels.join('、') : '无'}。未开启的渠道不要主动使用；用户要改时调用 fish_features。`
}

export function createFeaturesTool(core) {
  return {
    name: 'fish_features',
    description: '读取或设置这只鱼启用的功能。三个可选模块：接入移动端（mobile）、B站（bilibili）、抖音（douyin）。没有选择前，B站和抖音相关工具默认不可用；随时可以改。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set'] },
        enabled: { type: 'array', items: { type: 'string', enum: FEATURE_IDS }, description: 'action=set 时要开启的功能 id 数组；可空数组。' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args = {}) {
      if (args.action === 'get') return { ok: true, ...getFeatureState(core), options: FEATURE_OPTIONS }
      if (args.action !== 'set') return { ok: false, error: 'action 只能是 get 或 set。' }
      if (!Array.isArray(args.enabled)) return { ok: false, error: 'action=set 必须提供 enabled 数组。' }
      try {
        const state = setFeatureState(core, args.enabled)
        return { ok: true, ...state, options: FEATURE_OPTIONS }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  }
}

export function featureGate(core, id, tools) {
  return tools.map(tool => ({
    ...tool,
    async execute(args, exec) {
      if (!isFeatureEnabled(core, id)) {
        return { ok: false, code: 'FEATURE_DISABLED', error: `功能「${id}」还没有开启；先让用户用《初始功能选择表》选择，或调用 fish_features 开启。` }
      }
      return tool.execute(args, exec)
    },
  }))
}
