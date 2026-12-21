// Channel-specific pre-publish questionnaires. These mirror the fields on the
// real creator pages, but clearly mark which ones the current local tools fill.
export const PUBLISH_FORM_VERSION = 'publish-form-v1'

export const PUBLISH_GUIDE =
  '用户说“发视频 / 投稿 / 发作品”时，先调用 fish_publish_form，把对应渠道的表单发给用户填写；收齐字段并得到确认后才调用投稿工具。不要直接开始上传。'

const douyin = `【抖音发布前填写表 · v1】
按抖音创作者中心「作品发布」页面拆分。带 * 必填；标「已接入」的可由本机自动功能填，其余要页面手动补。

A. 必填
1. 视频文件*：<本地绝对路径>
2. 标题*：____（最多 30 个字符，超出会被抖音截断）
3. 谁可以看*：公开 / 好友可见 / 仅自己可见

B. 内容（作品描述）
4. 作品描述/简介：____（最多 1000 字；可换行）
5. 话题：____（例：#deepseek #dsh #vibe；也可直接写进简介）
6. 添加标签：____
7. 位置：____（不填 / 填地点）
8. 关联热点：____（不关联 / 热点词）
9. 添加合集：____（不加入 / 已有合集名）
10. 自主声明：____（默认不声明 / 你的声明）
11. 视频章节：____（不添加 / 章节与内容）
12. 官方活动：____（不参加 / 活动名）
13. 添加音乐：默认不加 / 平台曲库选（写歌名或搜索词）
14. 封面：系统默认推荐 / 从视频第 __ 秒取帧 / 自己上传图片

C. 发布设置
15. 发布方式*：立即发布 / 定时发布（填日期时间）/ 只停在发布前（draft）
16. 保存权限：允许（默认）/ 不允许
17. 其他要求：____

本版自动已接：视频文件、标题、简介、话题、可见性（公开/好友/仅自己可见）、封面取第 N 秒或 coverTime=0 保持系统默认、立即发布或停在发布前。
暂未自动（要在页面手动）：定时发布、合集、自主声明、位置、关联热点、视频章节、平台曲库、添加标签、官方活动、保存权限。`

const bilibili = `【B站发布前填写表 · v1】
按 B站投稿界面字段拆分。带 * 必填；标「已接入」的可由本机自动填。

A. 必填
1. 视频文件*：<本地绝对路径>
2. 标题*：____（最多 80 字符）
3. 标签*：____（英文或中文逗号分隔，例：deepseek,dsh,vibe）
4. 分区*：____（默认 21 生活·日常；可填分区名/id）

B. 内容
5. 简介：____（最多 2000 字）
6. 封面：不指定（平台默认）/ <本地图片绝对路径>
7. 创作类型*：自制（默认）/ 转载（如转载：填来源链接）
8. 活动话题：不参加 / 活动话题 id

C. 发布设置
9. 发布方式*：立即发布 / 定时发布（填日期时间；B站要求离现在至少 4 小时）
10. 可见性*：公开（only_self=false）/ 仅自己可见（only_self=true）
11. 其他要求：____

本版自动已接：视频文件、标题、简介、标签、分区、封面图片、自制/转载及来源、活动话题 id、定时发布参数、公开/仅自己可见、本地预览和投稿后回读。
暂未自动（要到页面手动）：字幕、水印、三连/互动设置、合集、联合投稿等页面其它选项。`

const forms = {
  douyin: { channel: 'douyin', label: '抖音', form: douyin },
  bilibili: { channel: 'bilibili', label: 'B站', form: bilibili },
}

export function getPublishForm(channel = 'both') {
  if (channel === 'both') {
    return { ok: true, version: PUBLISH_FORM_VERSION, forms: [forms.douyin, forms.bilibili] }
  }
  const selected = forms[channel]
  if (!selected) return { ok: false, error: '渠道只能是 douyin、bilibili 或 both。' }
  return { ok: true, version: PUBLISH_FORM_VERSION, forms: [selected] }
}

export function createPublishFormTool() {
  return {
    name: 'fish_publish_form',
    description: '在发布视频之前先调用：按渠道获取详细发布前填写表（B站 / 抖音 / 两个都要），发给用户填写。不要跳过表单直接开始上传。',
    parameters: {
      type: 'object',
      properties: {
        channel: { type: 'string', enum: ['douyin', 'bilibili', 'both'], description: '要哪个渠道的表单；不确定时用 both。' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args = {}) {
      return getPublishForm(args.channel ?? 'both')
    },
  }
}
