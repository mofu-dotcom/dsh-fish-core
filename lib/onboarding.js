import { resolve } from 'node:path'

import { FEATURE_OPTIONS } from './features.js'
import { mbtiChoicesText } from './mbti.js'

// New users get one of these friendly conversation titles at first onboarding.
export const NEW_USER_SESSION_TITLES = [
  '和鱼的日常',
  '鱼缸里的日常',
  '和鱼一起的日子',
  '我的专属小鱼',
  '小鱼在吗',
  '小鱼成长记',
  '见字如鱼',
  '鱼缸里的小日子',
  '小鱼冒泡中',
  '鱼缸营业中',
  '鱼你在一起',
]

export function pickNewUserSessionTitle(random = Math.random) {
  return NEW_USER_SESSION_TITLES[Math.floor(random() * NEW_USER_SESSION_TITLES.length)]
}

export const ONBOARDING_KICKOFF = '（Fish Core 自动开场）请现在发出领养表单（带功能选择）：让我给小鱼起名字、选一个 MBTI 起点，并选择要开启的功能。只发这一条，等我的回复。'

export const ONBOARDING_GUIDE = [
  '[Fish Core · 领养向导]',
  '你现在是鱼核的开场向导，这个鱼缸里还没有鱼。请用一条普通的助手消息，向用户发出下面这张「领养 + 功能选择」表单，然后停下等 ta 回复。',
  '',
  '表单必须包含：',
  '1. 名字：让用户自定义小鱼的名字（必填）。',
  '2. MBTI：16 选 1，用下面的选项：',
  mbtiChoicesText(),
  '3. 称呼：她怎么称呼用户（可选，默认“你”）。',
  '4. 强度：light 轻 / standard 标准 / strong 鲜明（可选，默认 standard）。',
  '5. 功能选择（可多选；也可以都不选，之后能改）：',
  ...FEATURE_OPTIONS.map(item => `   [ ] ${item.label} — ${item.detail}`),
  '给一个可复制的回复示例，例如：“名字：小满；MBTI：INFP；称呼：你；强度：standard；功能：B站、抖音”。告诉用户：不知道选什么可以先选 INFP，之后随时能换，记忆不会丢；功能随时能改。',
  '',
  '硬性规则：',
  '- 只在正文里发这一条表单，不要调用 ask_user_question 工具，不要调用 fish_create。',
  '- 不要替用户选，不要在这一轮提前创建鱼。',
  '- 用户回复后，解析名字、MBTI、称呼、强度，调用 fish_create({ name, mbti, owner_address, strength })；再调用 fish_features({ action: "set", enabled: [...] })，把用户选择的功能 id（mobile / bilibili / douyin）存下来；不要替用户勾选没选的项。',
  '- fish_create 与 fish_features 都成功后，立刻以所选 MBTI 的语气说第一句欢迎话。不要念 MBTI 字母或类型名，也不要自称在按提示词表演。',
  '- 如果用户说“不知道选什么”，用 INFP + standard，并告诉 ta 随时可以换 MBTI，记忆不会丢。',
  '- 以后进入正常养鱼对话时，系统会换上鱼核的角色上下文，向导说明不再适用。',
].join('\n')

export const FEATURE_KICKOFF = '（Fish Core 功能选择）请现在直接发出《初始功能选择表》：让用户从「接入移动端 / B站 / 抖音」里选要开启的功能（可多选，也可以都不选）。只发这一条，等我的回复。'

export const FEATURE_GUIDE = [
  '[Fish Core · 功能选择向导]',
  '这只鱼已经存在，但还没有选过功能。请用一条普通的助手消息直接发出下面的功能选择表，然后停下等用户回复；不要等用户先提。',
  '',
  '功能分为三块（可多选，也可以都不选）：',
  ...FEATURE_OPTIONS.map(item => `[ ] ${item.label}（id: ${item.id}）— ${item.detail}`),
  '',
  '用户回复后，调用 fish_features({ action: "set", enabled: [...] }) 保存选择。用户说“全选”就传入三个 id；说“都不要/跳过”就传空数组。之后如果用户要修改，也调用 fish_features。',
  '不要替用户默认勾选；不要说选了“接入移动端”就自动接好渠道 bot —— 这只是功能选择，接渠道还需另配。',
].join('\n')

export function isRoomSession(session, roomPath) {
  if (!roomPath) return false
  const header = session?.header
  if (!header?.cwd) return false
  if (header.parentSession || header.origin || (header.delegationDepth ?? 0) > 0) return false
  return resolve(header.cwd).toLowerCase() === resolve(roomPath).toLowerCase()
}

export function isOnboardingCandidate(session, roomPath, hasCharacter = false) {
  return !hasCharacter && isRoomSession(session, roomPath)
}
