import { afterEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { applyTeachingCatalog } from '@/composables/teaching'
import WritingMethod from '@/components/WritingMethod.vue'
import WritingUpgradeStation from '@/components/WritingUpgradeStation.vue'
import WritingView from '@/views/WritingView.vue'
import TranslationView from '@/views/TranslationView.vue'
import { translationMethod } from '@/views/translation/translationMethod'
import type { Skill } from '@/views/skillMarketData'

enableAutoUnmount(afterEach)

function activate(category: Skill['category'], id: string) {
  const skill: Skill = {
    category, id, title: id, summary: '核对原意', installed: true, visibility: 'private', mine: true,
    steps: [], source: '', author: '', version: '1', installs: 1,
    profile: {
      principle: '限定范围', when: '范围不清', checks: ['主体是否一致'], pitfall: '扩大范围',
      before: '留意限制条件', after: '回看原文的限制条件',
      example: { source: '另一个例子', contrast: '错误示例', revision: '示范译文', why: '对照' },
    },
  }
  applyTeachingCatalog({ active_by_category: { [category]: id }, active_id: id, skills: [skill], jobs: [] })
}

afterEach(() => {
  applyTeachingCatalog({ active_id: null, active_by_category: {}, skills: [], jobs: [] })
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

it('作文按体裁、句子用途和原文证据切换，忽略不在正文里的引文', async () => {
  activate('写作', 'writing-argument')
  const page = mount(WritingMethod, { props: {
    topic: 'Write an essay on library hours.',
    text: 'I think that everyone needs longer hours. For example, interns work until six.',
    checked: true,
    evidence: [
      { quote: 'Invalid quote', category: 'content', polarity: 'limits' },
      { quote: 'everyone needs longer hours', category: 'content', polarity: 'limits' },
    ],
  } })
  expect(page.text()).toContain('everyone needs longer hours')
  expect(page.text()).toContain('证据')
  expect(page.text()).not.toContain('Invalid quote')
  activate('写作', 'bili-shi-functions')
  await nextTick()
  expect(page.text()).toContain('I think that')
  await page.setProps({ topic: 'Write a notice about a concert.', text: '', checked: false })
  expect(page.text()).toContain('报名')
  expect(page.text()).not.toContain('interns')
  activate('翻译', 'translation-core')
  await nextTick()
  expect(page.find('.writing-method').exists()).toBe(false)
})

it('本地语料升级直接解释实际改动，编辑后撤掉上次对照', async () => {
  const fetcher = vi.fn()
  vi.stubGlobal('fetch', fetcher)
  activate('写作', 'bili-shi-functions')
  const page = mount(WritingUpgradeStation, { props: { level: 'CET-4', mode: 'local', model: '', modelName: '' } })
  await page.get('#upgrade-original').setValue('Students get useful skills.')
  await page.get('.submit').trigger('click')
  expect(page.get('.writing-method').text()).toContain('acquire')
  expect(page.get('.writing-method').text()).toContain('宾语')
  await page.get('#upgrade-original').setValue('I have another idea.')
  expect(page.get('.writing-method').text()).not.toContain('acquire')
  expect(fetcher).not.toHaveBeenCalled()
})

it('作文评审只提交原始输入，切换方法不改变总分，改稿后不挪用旧证据', async () => {
  activate('写作', 'writing-argument')
  localStorage.setItem('cet-agent-writing-page', 'review')
  const topic = 'Write an essay on campus cycling.'
  const essay = 'Everyone should cycle.'
  const submitted: object[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!url.endsWith('/review-stream')) return Response.json({ themes: [], genres: [], models: [] })
    submitted.push(JSON.parse(String(init?.body)))
    const final_result = {
      score: 11, band: 4, route: 'stable_fusion', summary: '原评语', priorities: [], strengths: [],
      evidence: [{ quote: essay, category: 'content', polarity: 'limits', explanation: '限定主张的范围' }],
    }
    return new Response(`event: node\ndata: ${JSON.stringify({ node: 'fuse', data: { final_result } })}\n\nevent: done\ndata: {}\n\n`)
  })
  const page = mount(WritingView, { global: { stubs: { TopNav: true, WritingWorkflow: true } } })
  await flushPromises()
  await page.get('#writing-topic').setValue(topic)
  await page.get('#writing-essay').setValue(essay)
  await page.get('.form-foot button').trigger('click')
  await flushPromises()
  expect(page.get('.result-body .writing-method').text()).toContain(essay)
  activate('写作', 'bili-shi-functions')
  await nextTick()
  expect(page.get('.score strong').text()).toBe('11')
  expect(submitted).toEqual([{ topic, essay, level: 'CET-4' }])
  await page.get('#writing-essay').setValue('Only a few students cycle.')
  expect(page.get('.writing-method').text()).not.toContain(essay)
})

it('翻译先给盲提示，换方法后按同一份译文复核，不使用方法示范作证', async () => {
  const zh = '随着低空经济的发展，无人机进入了日常生活。'
  const answer = 'Because of the economy, drones are everywhere.'
  activate('翻译', 'custom')
  expect(translationMethod({ zh })?.text).toContain('留意限制条件')
  expect(translationMethod({ zh })?.text).not.toContain('示范译文')
  expect(translationMethod({ zh, answer })?.text).toContain('回看原文的限制条件')
  activate('翻译', 'bili-fangyi-reorder')
  expect(translationMethod({ zh, answer })?.text).toContain('因果')
  activate('翻译', 'bili-liu-paraphrase')
  expect(translationMethod({ zh, answer, focus: ['低空经济'] })?.text).toContain('把「低空经济」')
  activate('翻译', 'bili-laowai-translation')
  expect(translationMethod({ zh: '客人坐下后，主人询问客人是否需要茶水。' })?.text).toContain('陈述语序')
})

it('翻译仅引用本次答案，区分可选优化、漏译和数字核对', () => {
  activate('翻译', 'translation-core')
  const data = { zh: '图书馆有12名志愿者。', answer: 'There are twelve volunteers in the library.' }
  const invalid = { kind: '误译', quote: 'twenty', reason: '数值', suggestion: 'bad suggestion' }
  const note = translationMethod({ ...data, changes: [invalid] })!.text
  expect(note).toContain('12')
  expect(note).toContain('英文拼写')
  expect(note).not.toContain('bad suggestion')
  expect(note).not.toContain('漏译')
  const optional = { kind: '优化', quote: 'in the library', suggestion: 'at the library', reason: '介词' }
  expect(translationMethod({ ...data, changes: [optional] })?.text).toContain('可选润色')
  const omission = { kind: '漏译', quote: '', suggestion: 'twelve', reason: '人数' }
  const omitted = translationMethod({ ...data, answer: 'There are volunteers.', changes: [omission] })!.text
  expect(omitted).toContain('建议补入')
  expect(omitted).not.toContain('批改引文')
})

it('限时中隐藏提示，交卷后应用方法，重译时清除旧译文提示', async () => {
  activate('翻译', 'translation-core')
  vi.stubGlobal('fetch', async () => Response.json({}))
  const page = mount(TranslationView, { global: { stubs: { TopNav: true, TranslationTree: true } } })
  const click = (name: string) => page.findAll('button').find(button => button.text().includes(name))!.trigger('click')
  await click('段落实战')
  await click('开始限时')
  expect(page.find('.tr-method').exists()).toBe(false)
  await page.get('#tr-answer').setValue('City walks are popular.')
  await page.get('.tr-compose').trigger('submit')
  expect(page.get('.tr-method').text()).toContain('City walks')
  expect(page.get('.tr-solution').text()).toContain('独立作答')
  await click('重新翻译')
  expect(page.find('.tr-method').exists()).toBe(false)
  await click('提示')
  expect(page.get('.tr-method').text()).not.toContain('City walks')
})

it('调序提示不预填英语连接词，查问句和时间时只用本题信息', () => {
  activate('翻译', 'bili-fangyi-reorder')
  const source = '随着城市的发展，公共交通更加便利。'
  expect(translationMethod({ zh: source })?.text).not.toMatch(/\b(as|with|because)\b/i)
  activate('翻译', 'bili-laowai-translation')
  const indirect = translationMethod({ zh: '主人问客人是否需要茶水。', answer: 'He asked whether do they need tea.' })
  expect(indirect?.text).toContain('whether do they')
  expect(indirect?.text).toContain('倒装')
  activate('翻译', 'translation-core')
  const dates = translationMethod({ zh: '这座桥去年完工，今年五月才开放。', answer: 'The bridge opened in May.' })
  expect(dates?.text).toContain('“去年”和“今年五月”')
  expect(translationMethod({ zh: '有1,200名读者。', answer: 'There are 1200 readers.' })?.text).not.toContain('没找到')
})

it('同一份作答只显示一条方法反馈，切换方法不重新送审', async () => {
  activate('翻译', 'bili-liu-paraphrase')
  const reviews: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!url.endsWith('/review')) return Response.json({})
    reviews.push(JSON.parse(String(init.body)))
    return Response.json({
      summary: '核对搭配', improved: 'the low-altitude economy', meaning: 4, vocabulary: 2, grammar: 2, flow: 3,
      changes: [{ quote: 'economics', kind: '用词', suggestion: 'economy', reason: '指经济活动' }],
    })
  })
  const page = mount(TranslationView, { global: { stubs: { TopNav: true, TranslationTree: true } } })
  await page.get('#tr-answer').setValue('low-altitude economics')
  await page.get('.tr-compose').trigger('submit')
  await page.findAll('button').find(b => b.text().includes('AI 判断'))!.trigger('click')
  await flushPromises()
  expect(page.findAll('.tr-method')).toHaveLength(1)
  expect(page.get('.tr-feedback .tr-method').text()).toContain('economics')
  activate('翻译', 'translation-core')
  await nextTick()
  expect(page.get('.tr-method').text()).toContain('translation-core')
  expect(reviews).toHaveLength(1)
  expect(Object.keys(reviews[0]).sort()).toEqual(['answer', 'event_id', 'level', 'mode', 'reference', 'zh'])
})
