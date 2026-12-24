// Fixed, copy-and-fill pre-publish questionnaire (chosen by the user: version A).
// No model generation is needed: this text is returned verbatim every time.
export const PUBLISH_FORM_VERSION = 'publish-form-v1'

export const PUBLISH_GUIDE =
  '用户说“发视频 / 发作品 / 投稿”时，一律先调用 fish_publish_form 发固定的 A 版填写表，等用户填好回传再上传。' +
  '发送表单时保留逐字段换行，整个表单用 Markdown 代码块原样发；不要挤成一段。' +
  '“发个视频 / 发抖音 / 发B站 / 投稿”都**不算**直接发布：默认只上传并填表，停在发布前，然后问“已完成，是否要我自动发布？”。' +
  '只有用户在这条消息里明确说“直接发布 / 不用停下审核 / 跳过确认直接发”时，才可以用 mode=publish 直接点击发布。' +
  '用户回复“待机 / 我自己看”就不动页面；回复“现在发 / 帮我点发布”才进入确认发布。' +
  '抖音默认走 fish_douyin_upload(mode=draft)，确认用 fish_douyin_confirm_publish；B站网页默认走 fish_bilibili_web_upload(mode=draft)，确认用 fish_bilibili_web_confirm_publish。旧的 bili_publish upload（API 通道）不属于这个网页审核流。'

const codeBlock = lines => ['```text', ...lines, '```'].join('\n')

export const DOUYIN_FORM = codeBlock([
  '【抖音发布单】',
  '视频文件名（必填）：',
  '视频文件路径（必填）：',
  '标题（≤30字，必填）：',
  '话题（标签，例 #deepseek #dsh）：',
  '简介（≤1000字）：',
  '可见性（公开 / 好友可见 / 仅自己可见）：公开',
  '封面（系统默认 / 视频第N秒）：系统默认',
  '音乐（不加 / 平台曲库搜：歌名或歌手）：不加',
  '合集（不加入 / 合集名）：不加入',
  '自主声明（不声明 / 具体声明）：不声明',
  '位置（不填 / 地点）：不填',
  '关联热点（不关联 / 热点词）：不关联',
  '视频章节（不添加 / 章节内容）：不添加',
  '官方活动（不参加 / 活动名）：不参加',
  '保存权限（允许 / 不允许）：允许',
  '发布时间（立即 / 定时，填日期时间）：立即',
  '发布确认（先上传好停下审核 / 直接发布）：先上传好停下审核',
  '备注：',
])

export const BILIBILI_FORM = codeBlock([
  '【B站发布单】',
  '视频文件名（必填）：',
  '视频文件路径（必填）：',
  '标题（≤80字，必填）：',
  '标签（必填，例 DeepSeek,dsh,vibe）：',
  '简介（≤2000字）：',
  '创作声明（必填：内容无需标注 / 含AI生成内容 / 含虚构演绎内容 / 内容含营销信息 / 个人观点，仅供参考 / 内容为转载）：含AI生成内容',
  '分区（留空沿用平台自动选择；例 vlog）：',
  '封面（默认 / 本地图片路径）：',
  '发布时间（立即 / 定时，至少提前4小时）：立即',
  '可见性（公开 / 仅自己可见）：公开',
  '发布确认（先上传好停下审核 / 直接发布）：先上传好停下审核',
  '备注：',
])

const forms = {
  douyin: { channel: 'douyin', label: '抖音', form: DOUYIN_FORM },
  bilibili: { channel: 'bilibili', label: 'B站', form: BILIBILI_FORM },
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
    description: '返回固定的 A 版发布填写表（B站 / 抖音 / 两个都要）。每次原样返回，不需要模型现生成。用户说发视频/投稿时先调用，等用户填好回传再上传。',
    parameters: {
      type: 'object',
      properties: {
        channel: { type: 'string', enum: ['douyin', 'bilibili', 'both'], description: '要哪个渠道的表单；不确定时用 both。' },
      },
      required: ['channel'],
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
