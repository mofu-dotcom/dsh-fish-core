import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FishCore } from '../lib/core.js'

const dir = mkdtempSync(join(tmpdir(), 'fish-core-demo-'))
const core = new FishCore({ dbPath: join(dir, 'fish-core.sqlite') })

try {
  const character = core.createCharacter({
    name: '小满',
    ownerName: '阿泽',
    ownerAddress: '老板',
    mbti: 'INFP',
  })

  core.remember(character.id, {
    content: '主人喝冰美式不加糖，还总熬夜。',
    scope: 'owner_private',
    kind: 'preference',
  })
  core.remember(character.id, {
    content: '在 B 站看到一个做陶艺的视频，觉得很有意思。',
    scope: 'public',
    kind: 'experience',
    channelOrigin: 'bilibili',
  })
  core.remember(character.id, {
    content: '小琳在准备考研，喜欢猫。',
    scope: 'contact_private',
    contactId: 'fan_a',
  })

  core.observe(character.id, {
    channel: 'dsh',
    actorType: 'owner',
    actorId: 'owner',
    content: '今天面试过了，想喝冰美式。',
  })

  const ownerContext = core.buildContext(character.id, {
    channel: 'dsh',
    audience: { type: 'owner' },
    query: '冰美式',
  })
  const publicContext = core.buildContext(character.id, {
    channel: 'bilibili',
    audience: { type: 'public' },
    query: '陶艺',
  })
  const contactContext = core.buildContext(character.id, {
    channel: 'qq',
    audience: { type: 'contact', contactId: 'fan_a' },
    query: '考研',
  })

  const leaks = ['冰美式', '阿泽', '小琳'].filter((term) => publicContext.text.includes(term))

  console.log('Fish Core demo')
  console.log('character_id:', character.id)
  console.log('owner context includes private memory:', ownerContext.text.includes('冰美式'))
  console.log('public context includes public memory:', publicContext.text.includes('陶艺'))
  console.log('public context private leaks:', leaks.length === 0 ? 'none' : leaks.join(', '))
  console.log('contact-only memory visible to fan_a:', contactContext.text.includes('考研'))
  const otherStyle = core.buildContext(character.id, {
    channel: 'dsh', audience: { type: 'owner' }, query: '冰美式', mbti: 'ENTJ',
  })
  console.log('other MBTI uses same memory:', otherStyle.text.includes('冰美式'), '|', otherStyle.mbti)
  console.log('outbound public_comment:', JSON.stringify(core.checkOutbound(character.id, 'public_comment')))
  const bundle = core.exportBundle(character.id)
  console.log('export:', bundle.format, 'memories=', bundle.memories.length, 'events=', bundle.events.length)
} finally {
  core.close()
  rmSync(dir, { recursive: true, force: true })
}
