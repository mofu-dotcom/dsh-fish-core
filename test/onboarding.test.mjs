import assert from 'node:assert/strict'
import test from 'node:test'

import { MBTI_CODES } from '../lib/mbti.js'
import { NEW_USER_SESSION_TITLES, ONBOARDING_GUIDE, ONBOARDING_KICKOFF, isOnboardingCandidate, isRoomSession, pickNewUserSessionTitle } from '../lib/onboarding.js'

test('领养表单包含名字、16 种 MBTI、称呼和强度', () => {
  for (const code of MBTI_CODES) assert.match(ONBOARDING_GUIDE, new RegExp(code))
  assert.match(ONBOARDING_GUIDE, /名字/)
  assert.match(ONBOARDING_GUIDE, /称呼/)
  assert.match(ONBOARDING_GUIDE, /强度/)
  assert.match(ONBOARDING_GUIDE, /fish_create/)
  assert.match(ONBOARDING_KICKOFF, /领养表单/)
})

test('自动开场只针对鱼缸的顶层会话且还没有鱼', () => {
  const room = 'C:\\fish-core-room'
  const top = { header: { cwd: room } }
  assert.equal(isRoomSession(top, room), true)
  assert.equal(isOnboardingCandidate(top, room, false), true)
  assert.equal(isOnboardingCandidate(top, room, true), false)
  assert.equal(isOnboardingCandidate({ header: { cwd: room, parentSession: 'x' } }, room, false), false)
  assert.equal(isOnboardingCandidate({ header: { cwd: room, origin: 'subagent' } }, room, false), false)
  assert.equal(isOnboardingCandidate({ header: { cwd: 'C:\\another-directory' } }, room, false), false)
  assert.equal(isOnboardingCandidate(top, null, false), false)
})

test('新用户会话标题从 11 个亲切的默认名随机选一个', () => {
  assert.deepEqual(NEW_USER_SESSION_TITLES, [
    '和鱼的日常', '鱼缸里的日常', '和鱼一起的日子', '我的专属小鱼', '小鱼在吗',
    '小鱼成长记', '见字如鱼', '鱼缸里的小日子', '小鱼冒泡中', '鱼缸营业中', '鱼你在一起',
  ])
  assert.equal(new Set(NEW_USER_SESSION_TITLES).size, 11)
  assert.equal(pickNewUserSessionTitle(() => 0), '和鱼的日常')
  assert.equal(pickNewUserSessionTitle(() => 0.9999), '鱼你在一起')
})
