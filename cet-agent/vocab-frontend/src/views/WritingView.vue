<script setup lang="ts">
import WritingMethod from '@/components/WritingMethod.vue'
import TeachingExplanation from '@/components/TeachingExplanation.vue'
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, watch } from 'vue'
import { routerKey } from 'vue-router'
import { importWritingFile, WRITING_FILE_TYPES, type WritingImportTarget } from '@/api/writingImport'
import { takeSubmission } from '@/composables/examTransfer'
import { eventFrames } from '@/utils/eventFrames'
import { useLevelSessions } from '@/composables/useLevelSessions'
import TopNav from '@/components/TopNav.vue'
import WritingWorkflow from '@/components/WritingWorkflow.vue'
import WritingRewritePractice from '@/components/WritingRewritePractice.vue'
import WritingUpgradeStation from '@/components/WritingUpgradeStation.vue'
import type { WritingLevel as Level } from '@/content/writingRewrites'
import { advanceWritingFlow, isWritingScore, newWritingFlow } from '@/utils/writingFlow'

type ModelOption = { id: string; name: string }
type TopicMode = 'manual' | 'ai'
type Theme = { id: string; label: string; hint: string }
type Evidence = {
  quote: string
  category: string
  polarity: 'supports' | 'limits'
  explanation: string
}
type Dimensions = {
  content_relevance: number
  structure_logic: number
  vocabulary_richness: number
  grammar_accuracy: number
  coherence: number
}
type FinalResult = {
  score: number
  band: number
  route: 'stable_fusion' | 'chief_examiner' | 'invalid'
  summary: string
  model: string
  strengths: string[]
  priorities: string[]
  evidence: Evidence[]
  dimensions: Dimensions | null
}

const EssayStudio = defineAsyncComponent(() => import('@/components/essayBlocks/EssayStudio.vue'))
type ImportedFile = {
  name: string
  usedOcr: boolean
  unreadablePages: number[]
}

function newImportState() {
  return { pending: false, pendingName: '', error: '', files: [] as ImportedFile[] }
}

const router = inject(routerKey, null)
const tabs = [
  { id: 'rewrite', title: '句子升级练习' },
  { id: 'practice', title: '语料升级站' },
  { id: 'blocks', title: '模板练习' },
  { id: 'review', title: '实战评审' },
] as const
type PageMode = typeof tabs[number]['id']
function initialPage(): PageMode {
  const requested = router ? router.currentRoute.value.query.mode : new URLSearchParams(location.hash.split('?')[1]).get('mode')
  const saved = localStorage.getItem('cet-agent-writing-page')
  return tabs.find(t => t.id === requested)?.id ?? tabs.find(t => t.id === saved)?.id ?? 'practice'
}
const pageMode = ref<PageMode>(initialPage())
const wrap = ref<HTMLElement>()
const models = ref<ModelOption[]>([])
const model = ref('')
const checkMode = ref<'local'|'model'|null>(null)
const themes = ref<Theme[]>([])
const genres = ref<Theme[]>([])
const topicKey = (level: Level) => 'cet-writing-topics-v1:' + level
function topicHistory(level: Level): string[] {
  try {
    const rows = JSON.parse(localStorage.getItem(topicKey(level)) || '[]')
    if (Array.isArray(rows)) return rows.filter(x => typeof x === 'string' && x.trim())
  } catch {}
  return []
}
function chooseSavedTopic(text: string) {
  const session = draft.value
  session.topic = text
  session.imports.topic = newImportState()
  session.topicError = ''
  try { localStorage.setItem(topicKey(session.level) + ':chosen', text) } catch {}
}
function newDraft(level: Level) {
  const recent = topicHistory(level)
  let chosen = ''
  try { chosen = localStorage.getItem(topicKey(level) + ':chosen') || '' } catch {}
  return {
    level, recent, topic: recent.includes(chosen) ? chosen : recent[0] || '', essay: '', running: false, error: '',
    reviewed: { topic: '', essay: '' },
    result: null as FinalResult | null, progress: [] as { label: string; warning: boolean }[],
    flow: newWritingFlow(), streamDone: false, topicMode: 'manual' as TopicMode,
    selectedThemeIds: [] as string[], selectedGenreIds: [] as string[],
    customRequirement: '', generatingTopic: false, topicError: '', pickError: '',
    hasGeneratedTopic: recent.length > 0, picksExpanded: !recent.length,
    imports: { topic: newImportState(), essay: newImportState() },
  }
}
const { level, current: draft } = useLevelSessions(newDraft)
const currentReview = computed(() => {
  const { result, reviewed, topic, essay } = draft.value
  return result && reviewed.topic === topic.trim() && reviewed.essay === essay.trim()
})
const previousDrafts = shallowReactive(new Map<Level, ReturnType<typeof newDraft>>())
const MAX_THEMES = 3
const MAX_GENRES = 1
const wordCount = computed(() => draft.value.essay.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g)?.length ?? 0)
const resultModelName = computed(() => {
  const id = draft.value.result?.model
  return models.value.find((item) => item.id === id)?.name || id || ''
})

const RADAR_DIMS: Array<{ key: keyof Dimensions; label: string }> = [
  { key: 'content_relevance', label: '内容切题' },
  { key: 'structure_logic', label: '结构逻辑' },
  { key: 'vocabulary_richness', label: '词汇丰富' },
  { key: 'grammar_accuracy', label: '语法准确' },
  { key: 'coherence', label: '连贯性' },
]
const RADAR_CX = 160
const RADAR_CY = 160
const RADAR_R = 105
function radarAngle(i: number) {
  return -Math.PI / 2 + (i * 2 * Math.PI) / RADAR_DIMS.length
}
function radarPoint(i: number, r: number) {
  return `${(RADAR_CX + r * Math.cos(radarAngle(i))).toFixed(1)},${(
    RADAR_CY + r * Math.sin(radarAngle(i))
  ).toFixed(1)}`
}
function gridPolygon(fraction: number): string {
  return RADAR_DIMS.map((_, i) => radarPoint(i, RADAR_R * fraction)).join(' ')
}
const radarGrid = [0.2, 0.4, 0.6, 0.8, 1.0].map((f) => gridPolygon(f))
const radarAxes = computed(() =>
  RADAR_DIMS.map((_, i) => ({
    x2: (RADAR_CX + RADAR_R * Math.cos(radarAngle(i))).toFixed(1),
    y2: (RADAR_CY + RADAR_R * Math.sin(radarAngle(i))).toFixed(1),
  })),
)
const radarLabels = computed(() =>
  RADAR_DIMS.map((dim, i) => {
    const pad = 22
    const x = RADAR_CX + (RADAR_R + pad) * Math.cos(radarAngle(i))
    const y = RADAR_CY + (RADAR_R + pad) * Math.sin(radarAngle(i))
    const score = draft.value.result?.dimensions?.[dim.key] ?? 0
    return { x: x.toFixed(1), y: y.toFixed(1), label: dim.label, score }
  }),
)
const radarPolygon = computed(() => {
  const dims = draft.value.result?.dimensions
  if (!dims) return ''
  return RADAR_DIMS.map((dim, i) =>
    radarPoint(i, (RADAR_R * dims[dim.key]) / 15),
  ).join(' ')
})

const NODE_LABELS: Record<string, string> = {
  precheck: '检查题目与字数',
  calibrate: '加载 CET 评分标准',
  strict_rater: '严格评审完成',
  lenient_rater: '宽松评审完成',
  reliability_gate: '一致性检查完成',
  additional_scoring: '追加评审完成',
  dispatch_review: '进入争议复核',
  language_evidence: '语言专家完成',
  task_content_evidence: '任务与内容专家完成',
  coherence_evidence: '连贯性专家完成',
  critic: '批评者复核完成',
  chief_examiner: '主考官裁决完成',
  fuse: '评分融合完成',
  score_dimensions: '五维评分完成',
  invalid: '作文不满足评分条件',
}

function setPageMode(next: PageMode) {
  pageMode.value = next
  try { localStorage.setItem('cet-agent-writing-page', next) } catch {}
  if (router && router.currentRoute.value.query.mode !== next) {
    void router.replace({ query: { ...router.currentRoute.value.query, mode: next } })
  }
  if (wrap.value) wrap.value.scrollTop = 0
  if (next === 'review') nextTick(() => {
    autoresize(topicRef.value)
    autoresize(essayRef.value)
  })
}

watch(() => router?.currentRoute.value.query.mode, value => {
  const next = tabs.find(t => t.id === value)?.id
  if (next && next !== pageMode.value) setPageMode(next)
})

function restorePrevious() {
  const session = draft.value
  const prior = previousDrafts.get(session.level)
  if (!prior || essayImportBusy.value || topicImportBusy.value) return
  previousDrafts.set(session.level, { ...session })
  Object.assign(session, prior)
  setPageMode('review')
}

async function importDraft(prompt: string, body: string, submit: boolean) {
  const session = draft.value
  if (essayImportBusy.value || topicImportBusy.value) return
  if ((session.essay.trim() || session.topic.trim()) && (session.essay !== body || session.topic !== prompt)) {
    previousDrafts.set(session.level, { ...session })
  }
  session.topicMode = 'manual'
  session.topic = prompt
  session.essay = body
  session.result = null
  session.error = session.topicError = ''
  session.progress = []
  session.streamDone = false
  session.flow = newWritingFlow()
  session.imports = { topic: newImportState(), essay: newImportState() }
  setPageMode('review')
  await nextTick()
  if (session !== draft.value) return
  if (submit) {
    if (checkMode.value === 'local') session.error = '全文已带入。连接评分模型后，点「开始评审」。'
    else await review()
    return
  }
  essayRef.value?.focus({ preventScroll: true })
  essayRef.value?.scrollIntoView({ block: 'center' })
}

let catalogRevision = 0
async function refreshModels() {
  const revision = ++catalogRevision
  // While refreshing, omit model overrides so the server uses the newly saved route.
  model.value = ''
  models.value = []
  checkMode.value = null
  try {
    const response = await fetch('/api/writing/models', { cache: 'no-store' })
    if (!response.ok) return
    const catalog = await response.json()
    if (revision !== catalogRevision) return
    models.value = Array.isArray(catalog.models) ? catalog.models : []
    model.value = models.value.find(item => item.id === catalog.default)?.id ?? models.value[0]?.id ?? ''
    if (catalog.transition_check === 'local' || (catalog.transition_check === 'model' && model.value)) {
      checkMode.value = catalog.transition_check
    }
  } catch { /* Leave selection to the server if the catalog is unavailable. */ }
}

onBeforeUnmount(() => {
  catalogRevision++
  window.removeEventListener('cet-models-updated', refreshModels)
})

onMounted(async () => {
  const transfer = takeSubmission('writing', level.value === 'CET-4' ? 'cet4' : 'cet6')
  if (transfer) void importDraft(transfer.prompt, transfer.answer, false)
  autoresize(topicRef.value)
  autoresize(essayRef.value)
  autoresize(customReqRef.value)
  window.addEventListener('cet-models-updated', refreshModels)
  void refreshModels()
  try {
    const [themeRes, genreRes] = await Promise.all([
      fetch('/api/writing/topic-themes'),
      fetch('/api/writing/topic-genres'),
    ])
    if (themeRes.ok) themes.value = (await themeRes.json()).themes || []
    if (genreRes.ok) genres.value = (await genreRes.json()).genres || []
  } catch { /* Keep the local choices when the catalog is unavailable. */ }
})

function toggleThemeId(id: string) {
  const list = draft.value.selectedThemeIds
  const idx = list.indexOf(id)
  if (idx >= 0) list.splice(idx, 1)
  else if (list.length < MAX_THEMES) list.push(id)
  else draft.value.pickError = `主题最多选择 ${MAX_THEMES} 个`
}
function toggleGenreId(id: string) {
  const list = draft.value.selectedGenreIds
  const idx = list.indexOf(id)
  if (idx >= 0) list.splice(idx, 1)
  else if (list.length < MAX_GENRES) list.push(id)
  else draft.value.pickError = `题材最多选择 ${MAX_GENRES} 个`
}
function selectedLabel(list: string[], catalog: Theme[]): string {
  if (!list.length) return '随机'
  const labels = list
    .map((id) => catalog.find((item) => item.id === id)?.label)
    .filter(Boolean) as string[]
  if (labels.length <= 2) return labels.join('、')
  return `${labels.slice(0, 2).join('、')} 等 ${labels.length} 项`
}
const themesSummary = computed(() => selectedLabel(draft.value.selectedThemeIds, themes.value))
const genresSummary = computed(() => selectedLabel(draft.value.selectedGenreIds, genres.value))

const topicRef = ref<HTMLTextAreaElement | null>(null)
const essayRef = ref<HTMLTextAreaElement | null>(null)
const essayFileInput = ref<HTMLInputElement | null>(null)
const topicFileInput = ref<HTMLInputElement | null>(null)
const customReqRef = ref<HTMLTextAreaElement | null>(null)
const draggingEssay = ref(false)
const essayImportBusy = computed(() => draft.value.running || draft.value.imports.essay.pending)
const topicImportBusy = computed(() => draft.value.running || draft.value.generatingTopic || draft.value.imports.topic.pending)
const canReview = computed(() => Boolean(
  !essayImportBusy.value && !topicImportBusy.value && draft.value.topic.trim() && draft.value.essay.trim(),
))

function uploadLabel(target: WritingImportTarget) {
  const hasFiles = draft.value.imports[target].files.length > 0
  if (target === 'topic') return hasFiles ? '更换题目文件' : '导入题目文件'
  return hasFiles ? '更换作文文件' : '上传图片或文档'
}

function importMessage(item: ImportedFile) {
  if (item.unreadablePages.length) return `第 ${item.unreadablePages.join('、')} 页未提取到文字，请核对。`
  return item.usedOcr ? '已识别，请对照原件核对文字。' : '已提取，请核对内容。'
}

async function uploadFile(file: File, target: WritingImportTarget, append = false) {
  const session = draft.value
  const state = session.imports[target]
  if (target === 'essay' ? essayImportBusy.value : topicImportBusy.value) return
  state.pending = true
  state.pendingName = file.name
  state.error = ''
  let importedSuccessfully = false
  try {
    const imported = await importWritingFile(file, target)
    const entry = { name: file.name, usedOcr: imported.used_ocr, unreadablePages: imported.unreadable_pages }
    if (append && session.essay.trim()) {
      const combined = `${session.essay.trimEnd()}\n\n${imported.text}`
      if (combined.length > 20_000) throw new Error('合并后的正文超过 20000 个字符，请先精简正文。')
      session.essay = combined
      state.files.push(entry)
    } else {
      session[target] = imported.text
      state.files = [entry]
    }
    if (target === 'topic') session.topicMode = 'manual'
    importedSuccessfully = true
  } catch (error) {
    state.error = error instanceof Error ? error.message : '提取失败，请重新上传。'
  } finally {
    state.pending = false
    state.pendingName = ''
  }
  if (importedSuccessfully) {
    await nextTick()
    if (session === draft.value && pageMode.value === 'review') {
      const editor = target === 'essay' ? essayRef.value : topicRef.value
      editor?.focus({ preventScroll: true })
    }
  }
}

const appendEssay = ref(false)
function chooseEssayFile(append: boolean) {
  appendEssay.value = append
  essayFileInput.value?.click()
}

function fileSelected(event: Event, target: WritingImportTarget) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void uploadFile(file, target, target === 'essay' && appendEssay.value)
}

function fileDropped(event: DragEvent) {
  draggingEssay.value = false
  if (essayImportBusy.value) return
  const files = event.dataTransfer?.files
  if (!files?.length) return
  if (files.length > 1) {
    draft.value.imports.essay.error = '请一次上传一个文件，第二页可用「追加一页」。'
    return
  }
  void uploadFile(files[0], 'essay')
}

function autoresize(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = el.scrollHeight + 'px'
}

watch(() => draft.value.topic, () => nextTick(() => autoresize(topicRef.value)))
watch(() => draft.value.essay, () => nextTick(() => autoresize(essayRef.value)))
watch(() => draft.value.customRequirement, () => nextTick(() => autoresize(customReqRef.value)))

async function generateTopic() {
  const session = draft.value
  if (topicImportBusy.value) return
  if (session.selectedThemeIds.length > MAX_THEMES) {
    session.pickError = `主题最多选择 ${MAX_THEMES} 个`
    return
  }
  if (session.selectedGenreIds.length > MAX_GENRES) {
    session.pickError = `题材最多选择 ${MAX_GENRES} 个`
    return
  }
  session.generatingTopic = true
  session.topicError = ''
  session.pickError = ''
  try {
    const response = await fetch('/api/writing/generate-topic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        level: session.level,
        theme_ids: session.selectedThemeIds,
        genre_ids: session.selectedGenreIds,
        custom_requirement: session.customRequirement.trim(),
        model: model.value || undefined,
      }),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const data = await response.json()
    if (typeof data.topic !== 'string' || !data.topic.trim()) throw new Error('生成结果没有题目')
    session.topic = data.topic
    session.recent = Array.from(new Set([data.topic, ...session.recent, ...topicHistory(session.level)]))
    try {
      localStorage.setItem(topicKey(session.level), JSON.stringify(session.recent))
      localStorage.removeItem(topicKey(session.level) + ':chosen')
    } catch { session.topicError = '本机空间不足，新题仅保留在本次会话。' }
    session.imports.topic.files = []
    session.imports.topic.error = ''
    if (Array.isArray(data.theme_ids)) session.selectedThemeIds = data.theme_ids
    if (Array.isArray(data.genre_ids)) session.selectedGenreIds = data.genre_ids
    session.hasGeneratedTopic = true
    session.picksExpanded = false
  } catch (reason: any) {
    session.topicError = reason?.message || String(reason)
  } finally {
    session.generatingTopic = false
  }
}

function onLevelChange(value: Level) {
  draggingEssay.value = false
  appendEssay.value = false
  level.value = value
}

async function review() {
  const session = draft.value
  if (!canReview.value) return
  session.reviewed = { topic: session.topic.trim(), essay: session.essay.trim() }
  session.running = true
  session.error = ''
  session.result = null
  session.progress = []
  session.flow = { ...newWritingFlow(), waiting: ['precheck'] }
  session.streamDone = false
  try {
    const response = await fetch('/api/writing/review-stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...session.reviewed,
        level: session.level,
        model: model.value || undefined,
      }),
    })
    if (!response.ok) {
      const payload = await response.json().catch(() => null)
      throw new Error(typeof payload?.detail === 'string' ? payload.detail : `评分服务请求失败（${response.status}）`)
    }
    if (!response.body) throw new Error('评分服务没有返回内容，请重试。')
    for await (const frame of eventFrames(response.body)) handleFrame(session, frame)
    if (!session.streamDone && !session.error) throw new Error('评审连接已中断，已完成的节点已保留，请重试。')
  } catch (reason: any) {
    session.error = reason?.message || String(reason)
  } finally {
    session.running = false
  }
}

function handleFrame(session: ReturnType<typeof newDraft>, frame: string) {
  let event = 'message'
  let raw = ''
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    if (line.startsWith('data:')) raw += line.slice(5).trim()
  }
  if (!raw) return
  const payload = JSON.parse(raw)
  if (event === 'done') session.streamDone = true
  if (event === 'error') session.error = payload.message || '评分失败'
  if (event !== 'node') return
  session.flow = advanceWritingFlow(session.flow, payload.node, payload.data)
  const result = payload.data?.final_result
  if (result && (result.route === 'invalid' || isWritingScore(result.score))) session.result = result
  const missingMain = ['fuse', 'chief_examiner'].includes(payload.node) && !session.flow.metrics?.[payload.node]?.length
  const missingParts = payload.node === 'score_dimensions' && session.flow.metrics?.score_dimensions?.length !== 5
  const warning = missingMain ? '总分暂缺' : missingParts ? '分项暂缺' : ''
  session.progress.push({
    label: warning || NODE_LABELS[payload.node] || payload.node,
    warning: !!warning || payload.node === 'invalid',
  })
}
</script>

<template>
  <TopNav active="writing" @level-change="onLevelChange" />
  <div ref="wrap" class="writing-wrap">
    <main class="writing-page" :class="{ wide: pageMode === 'blocks' || (pageMode === 'review' && !!draft.result), 'block-page': pageMode === 'blocks' }">
      <nav class="sub-tabs" role="tablist" aria-label="作文模块">
        <button v-for="tab in tabs" :key="tab.id" type="button" role="tab"
          :aria-selected="pageMode === tab.id" :class="{ active: pageMode === tab.id }"
          @click="setPageMode(tab.id)">{{ tab.title }}</button>
      </nav>

      <template v-if="pageMode === 'review'">
      <header>
        <h1>实战评审</h1>
        <button v-if="previousDrafts.has(level)" class="restore-draft" :disabled="essayImportBusy || topicImportBusy" @click="restorePrevious">切换到上一份草稿</button>
      </header>

      <p v-if="draft.error" class="error" role="alert">{{ draft.error }}</p>

      <div class="writing-layout" :class="{ 'has-result': !!draft.result }">
      <div class="col-form">
      <section class="panel form-panel">
        <label>
          <span>评审模型</span>
          <select v-model="model" aria-label="评审模型" :disabled="draft.running || !models.length">
            <option v-if="!models.length" value="">跟随系统设置</option>
            <option v-for="item in models" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select>
        </label>
        <div class="topic-block">
          <div class="topic-head">
            <label class="topic-label" for="writing-topic">作文题目</label>
            <div class="mode-tabs" role="tablist">
              <button
                type="button"
                :class="{ active: draft.topicMode === 'manual' }"
                :disabled="topicImportBusy"
                @click="draft.topicMode = 'manual'"
              >自己输入</button>
              <button
                type="button"
                :class="{ active: draft.topicMode === 'ai' }"
                :disabled="topicImportBusy"
                @click="draft.topicMode = 'ai'"
              >AI 生成</button>
            </div>
          </div>

          <div v-if="draft.topicMode === 'ai'" class="topic-ai">
            <div v-if="!draft.picksExpanded" class="picks-summary">
              <div class="picks-summary-info">
                <span><strong>主题</strong> · {{ themesSummary }}</span>
                <span><strong>题材</strong> · {{ genresSummary }}</span>
              </div>
              <div class="picks-summary-actions">
                <button
                  type="button"
                  class="btn-outline"
                  :disabled="topicImportBusy"
                  @click="draft.picksExpanded = true"
                >修改选项</button>
                <button
                  type="button"
                  class="btn-generate"
                  :disabled="topicImportBusy"
                  @click="generateTopic"
                >{{ draft.generatingTopic ? '生成中…' : '重新生成' }}</button>
              </div>
            </div>

            <div v-else class="picks-body">
              <div class="picks-section">
                <div class="picks-head">
                  <span class="picks-title">主题</span>
                  <small>{{ draft.selectedThemeIds.length }} / {{ MAX_THEMES }}</small>
                </div>
                <div class="chip-grid">
                  <button
                    v-for="theme in themes"
                    :key="theme.id"
                    type="button"
                    class="pick-chip"
                    :class="{ active: draft.selectedThemeIds.includes(theme.id) }"
                    :disabled="draft.running || draft.generatingTopic || (!draft.selectedThemeIds.includes(theme.id) && draft.selectedThemeIds.length >= MAX_THEMES)"
                    @click="toggleThemeId(theme.id)"
                  >
                    <strong>{{ theme.label }}</strong>
                    <span>{{ theme.hint }}</span>
                  </button>
                </div>
              </div>

              <div class="picks-section">
                <div class="picks-head">
                  <span class="picks-title">题材</span>
                  <small>{{ draft.selectedGenreIds.length }} / {{ MAX_GENRES }}</small>
                </div>
                <div class="chip-grid genre-grid">
                  <button
                    v-for="g in genres"
                    :key="g.id"
                    type="button"
                    class="pick-chip"
                    :class="{ active: draft.selectedGenreIds.includes(g.id) }"
                    :disabled="draft.running || draft.generatingTopic || (!draft.selectedGenreIds.includes(g.id) && draft.selectedGenreIds.length >= MAX_GENRES)"
                    @click="toggleGenreId(g.id)"
                  >
                    <strong>{{ g.label }}</strong>
                    <span>{{ g.hint }}</span>
                  </button>
                </div>
              </div>

              <textarea
                ref="customReqRef"
                v-model="draft.customRequirement"
                rows="2"
                :disabled="draft.running || draft.generatingTopic"
                placeholder="额外要求（选填）"
                class="autosize custom-req"
                @input="autoresize($event.target as HTMLTextAreaElement)"
              ></textarea>

              <div class="ai-actions">
                <button
                  type="button"
                  class="btn-generate"
                  :disabled="topicImportBusy"
                  @click="generateTopic"
                >{{ draft.generatingTopic ? '生成中…' : draft.hasGeneratedTopic ? '重新生成' : '生成题目' }}</button>
                <small v-if="draft.topicError" class="error-inline">{{ draft.topicError }}</small>
                <small v-if="draft.pickError" class="error-inline">{{ draft.pickError }}</small>
              </div>
            </div>
          </div>

          <div class="topic-import">
            <input ref="topicFileInput" type="file" :accept="WRITING_FILE_TYPES" :disabled="topicImportBusy"
              aria-label="导入题目文件" hidden @change="fileSelected($event, 'topic')" />
            <button type="button" class="btn-outline" :disabled="topicImportBusy" @click="topicFileInput?.click()">
              {{ uploadLabel('topic') }}
            </button>
            <span v-if="draft.imports.topic.pending" class="import-status" role="status">正在提取 {{ draft.imports.topic.pendingName }}…</span>
          </div>
          <p v-if="draft.imports.topic.error" class="import-error" role="alert">{{ draft.imports.topic.error }}</p>
          <p v-for="item in draft.imports.topic.files" :key="item.name" class="import-status" role="status">
            <strong>{{ item.name }}</strong> · {{ importMessage(item) }}
          </p>
          <label v-if="draft.recent.length" class="topic-history">已生成的作文题（{{ draft.recent.length }}）
            <select aria-label="已生成的作文题" :disabled="draft.generatingTopic || draft.running || topicImportBusy"
              :value="draft.recent.includes(draft.topic) ? draft.topic : ''"
              @change="chooseSavedTopic(($event.target as HTMLSelectElement).value)">
              <option value="" disabled>选择历史作文题</option>
              <option v-for="(text,i) in draft.recent" :value="text" :key="text">{{ i+1 }}. {{ text }}</option>
            </select>
          </label>
          <textarea
            id="writing-topic"
            ref="topicRef"
            v-model="draft.topic"
            rows="4"
            :disabled="topicImportBusy"
            class="autosize"
            placeholder="作文题目与要求"
            @input="autoresize($event.target as HTMLTextAreaElement)"
          ></textarea>
        </div>
        <div class="essay-block">
          <label class="essay-label" for="writing-essay">作文正文</label>
          <div class="essay-upload" :class="{ dragging: draggingEssay }" :aria-busy="draft.imports.essay.pending"
            @dragover.prevent="draggingEssay = !essayImportBusy" @dragleave="draggingEssay = false"
            @drop.prevent="fileDropped">
            <input ref="essayFileInput" type="file" :accept="WRITING_FILE_TYPES" :disabled="essayImportBusy"
              aria-label="选择作文文件" hidden @change="fileSelected($event, 'essay')" />
            <div class="upload-intro">
              <strong>{{ draft.imports.essay.pending ? '正在提取正文…' : '从文件导入作文' }}</strong>
              <p id="writing-upload-types">JPG、PNG、WebP、PDF、DOCX、TXT · 单个文件最多 12 MB</p>
            </div>
            <div class="upload-actions">
              <button type="button" :disabled="essayImportBusy" aria-describedby="writing-upload-types"
                @click="chooseEssayFile(false)">{{ uploadLabel('essay') }}</button>
              <button v-if="draft.essay.trim()" type="button" class="btn-outline" :disabled="essayImportBusy"
                @click="chooseEssayFile(true)">追加一页</button>
            </div>
          </div>
          <p v-if="draft.imports.essay.pending" class="import-status" role="status">正在处理 {{ draft.imports.essay.pendingName }}…</p>
          <p v-if="draft.imports.essay.error" class="import-error" role="alert">{{ draft.imports.essay.error }}</p>
          <ul v-if="draft.imports.essay.files.length" class="import-files" aria-live="polite">
            <li v-for="(item, index) in draft.imports.essay.files" :key="index"><strong>{{ item.name }}</strong> · {{ importMessage(item) }}</li>
          </ul>
          <textarea
            id="writing-essay"
            ref="essayRef"
            v-model="draft.essay"
            rows="6"
            lang="en"
            :disabled="essayImportBusy"
            class="autosize essay-input"
            placeholder="英文正文"
            @input="autoresize($event.target as HTMLTextAreaElement)"
          ></textarea>
        </div>
        <WritingMethod v-if="!currentReview" :topic="draft.topic" :text="draft.essay" />
        <div class="form-foot">
          <span>{{ level }} · {{ wordCount }} 词 · 建议 {{ level === 'CET-6' ? '150–200' : '120–180' }} 词 · {{ models.find((item) => item.id === model)?.name || '跟随系统设置' }}</span>
          <button type="button" :disabled="!canReview" @click="review">
            {{ draft.running ? '多智能体评审中…' : '开始评审' }}
          </button>
        </div>
      </section>

      <section v-if="draft.running || draft.progress.length" class="panel progress-panel">
        <div class="progress-head">
          <h2>评审进度</h2>
          <span class="progress-percent">{{ draft.error ? '评审中断' : draft.flow.route === 'invalid' ? '本次未评分' : draft.streamDone ? (draft.result ? '评审完成' : '总分暂缺') : '评审中' }}</span>
        </div>
        <details v-if="draft.progress.length" class="progress-details">
          <summary>查看评审节点 ({{ draft.progress.length }})</summary>
          <div class="steps">
            <span v-for="(step, index) in draft.progress" :key="index" :class="{ warning: step.warning }">{{ step.warning ? '' : '✓ ' }}{{ step.label }}</span>
          </div>
        </details>
      </section>

      </div>

      <div v-if="draft.result" class="col-result">
      <section v-if="draft.result.route === 'invalid'" class="panel no-grade" role="status">
        <h2>本次未评分</h2>
        <p>{{ draft.result.summary }}</p>
      </section>
      <section v-else class="panel result-panel">
        <div class="score">
          <strong>{{ draft.result.score }}</strong><span>/ 15</span>
          <small>档位 {{ draft.result.band }} · {{ draft.result.route === 'chief_examiner' ? '主考官裁决' : '一致性融合' }}</small>
          <small>{{ resultModelName }}</small>
        </div>
        <div class="result-body">
          <WritingMethod v-if="currentReview" :topic="draft.reviewed.topic" :text="draft.reviewed.essay" :evidence="draft.result.evidence" checked />
          <p class="summary"><TeachingExplanation category="写作" :show-method="false" :material="draft.reviewed.topic" :text="draft.result.summary" question="哪句最能表达你的观点？后面的论据怎样支持它？" /></p>
          <div v-if="draft.result.dimensions && radarLabels.every(label => isWritingScore(label.score))" class="radar-block">
            <h3>五维评分</h3>
            <svg class="radar" viewBox="0 0 320 320" role="img" aria-label="五维评分雷达图">
              <polygon
                v-for="(pts, i) in radarGrid"
                :key="`grid-${i}`"
                :points="pts"
                class="radar-grid"
              />
              <line
                v-for="(axis, i) in radarAxes"
                :key="`axis-${i}`"
                :x1="RADAR_CX"
                :y1="RADAR_CY"
                :x2="axis.x2"
                :y2="axis.y2"
                class="radar-axis"
              />
              <polygon :points="radarPolygon" class="radar-shape" />
              <g v-for="(label, i) in radarLabels" :key="`label-${i}`">
                <text
                  :x="label.x"
                  :y="label.y"
                  class="radar-label"
                  text-anchor="middle"
                  dominant-baseline="middle"
                >{{ label.label }}</text>
                <text
                  :x="label.x"
                  :y="Number(label.y) + 14"
                  class="radar-score"
                  text-anchor="middle"
                  dominant-baseline="middle"
                >{{ label.score }}/15</text>
              </g>
            </svg>
          </div>
          <p v-else-if="draft.streamDone" class="missing-dimensions">分项暂缺。</p>
          <div class="columns">
            <div><h3>优点</h3><ul><li v-for="item in draft.result.strengths" :key="item">{{ item }}</li><li v-if="!draft.result.strengths.length">暂无</li></ul></div>
            <div><h3>优先改进</h3><ul><li v-for="item in draft.result.priorities" :key="item">{{ item }}</li><li v-if="!draft.result.priorities.length">暂无</li></ul></div>
          </div>
          <div v-if="draft.result.evidence.length" class="evidence">
            <h3>原文证据</h3>
            <article v-for="(item, index) in draft.result.evidence" :key="index" :class="item.polarity">
              <q>{{ item.quote }}</q><p><TeachingExplanation category="写作" :show-method="false" :material="item.quote" :text="item.explanation" :question="item.polarity==='supports' ? '这句话在哪一点上支撑了你的观点？' : '这句话里，哪个用词或衔接最需要修改？'" /></p>
            </article>
          </div>
        </div>
      </section>
      </div>
      </div>

      <WritingWorkflow :flow="draft.flow" :running="draft.running" :error="draft.error" :finished="draft.streamDone" />
      </template>

      <WritingRewritePractice v-else-if="pageMode === 'rewrite'" :level="level" />
      <WritingUpgradeStation v-else-if="pageMode === 'practice'" :level="level" :model="model" :mode="checkMode"
        :model-name="models.find(item => item.id === model)?.name || model" />
      <EssayStudio v-else :key="level" :level="level" :model="model" :mode="checkMode"
        :model-name="models.find(item => item.id === model)?.name || model"
        :busy="essayImportBusy || topicImportBusy" @review="importDraft" />
    </main>
  </div>
</template>

<style scoped>
.writing-wrap { height: calc(100vh - var(--cet-nav-h)); overflow-y: auto; background: var(--cet-body-bg); color: var(--cet-text); font-family: var(--cet-font); }
.writing-page { max-width: 920px; margin: 0 auto; padding: 20px 20px 64px; transition: max-width 320ms ease; }
.writing-page.wide { max-width: 1400px; }
.sub-tabs { display: flex; gap: 4px; margin-bottom: 20px; border-bottom: 1px solid var(--cet-card-border); }
.sub-tabs button { background: transparent; border: 0; border-bottom: 2px solid transparent; padding: 10px 18px; font-size: 15px; font-weight: 600; color: var(--cet-muted); cursor: pointer; transition: color 160ms ease, border-color 160ms ease; border-radius: 0; }
.sub-tabs button:hover { color: var(--cet-ink); }
.sub-tabs button.active { color: var(--cet-brand); border-bottom-color: var(--cet-brand); }
.topic-history select {display:block;width:100%;max-width:100%;margin:6px 0;padding:8px;color:inherit;background:var(--cet-panel);text-overflow:ellipsis}
.writing-page.block-page { padding-bottom: 24px; }
.block-page .sub-tabs { margin-bottom: 14px; }
.restore-draft { background:var(--cet-brand-tint); color:var(--cet-brand-deep); padding:8px 12px; border:0; border-radius:9px; cursor:pointer; }
#app .writing-page.block-page { max-width:1580px; }
#app .writing-page .sub-tabs { margin-bottom:16px; }
@media(max-width:560px) {
  #app .writing-page .sub-tabs { display:grid; grid-template-columns: repeat(2,minmax(0,1fr)); }
  #app .writing-page .sub-tabs button { padding:10px 2px; flex:auto; white-space:nowrap; }
  #app .writing-page.block-page { padding:10px 10px 24px; }
}
.practice-placeholder p { margin: 0; font-size: 15px; }
.writing-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; transition: grid-template-columns 320ms ease; }
.writing-layout.has-result { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.col-form, .col-result { min-width: 0; }
.col-result { animation: slide-in 320ms ease; }
@keyframes slide-in { from { opacity: 0; transform: translateX(12px); } to { opacity: 1; transform: none; } }
@media (max-width: 960px) { .writing-layout.has-result { grid-template-columns: minmax(0, 1fr); } }
header { margin-bottom: 20px; }
h1 { margin: 0; color: var(--cet-ink); font-size: 26px; }
header p { margin: 7px 0 0; color: var(--cet-muted); font-size: 15px; }
.panel { background: var(--cet-card-bg); border: 1px solid var(--cet-card-border); border-radius: 12px; padding: 20px; margin-bottom: 16px; }
label { display: block; margin-bottom: 16px; }
label span, h2, h3 { display: block; color: var(--cet-ink); font-weight: 600; }
label span { margin-bottom: 7px; font-size: 15px; }
textarea { width: 100%; box-sizing: border-box; resize: vertical; border: 1px solid var(--cet-input-border); border-radius: 7px; background: var(--cet-input-bg); color: var(--cet-input-text); padding: 10px 12px; font: 14px/1.6 var(--cet-font); outline: none; }
textarea.autosize { overflow: hidden; resize: none; min-height: 96px; }
textarea.autosize.essay-input { min-height: 150px; font-size: 15px; line-height: 1.7; }
textarea.autosize.custom-req { min-height: 56px; }
select { min-width: min(260px, 100%); max-width: 100%; border: 1px solid var(--cet-input-border); border-radius: 7px; background: var(--cet-input-bg); color: var(--cet-input-text); padding: 9px 11px; font: 14px var(--cet-font); outline: none; }
label small { display: block; margin-top: 6px; color: var(--cet-muted); font-size: 14px; }
textarea:focus, select:focus { border-color: var(--cet-brand); box-shadow: 0 0 0 2px var(--cet-brand-tint); }
.form-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; color: var(--cet-muted); font-size: 14px; }
button { border: 0; border-radius: 7px; padding: 9px 20px; background: var(--cet-brand); color: var(--cet-brand-fg); font-size: 16px; font-weight: 600; cursor: pointer; }
button:disabled { opacity: .5; cursor: not-allowed; }
h2 { margin: 0 0 12px; font-size: 15px; }
.progress-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 8px; }
.progress-head h2 { margin: 0; }
.progress-percent { color: var(--cet-brand-deep); font-weight: 600; font-size: 15px; font-variant-numeric: tabular-nums; }
.progress-bar { width: 100%; height: 8px; border: 0; border-radius: 999px; overflow: hidden; background: var(--cet-surface-2); appearance: none; -webkit-appearance: none; }
.progress-bar::-webkit-progress-bar { background: var(--cet-surface-2); border-radius: 999px; }
.progress-bar::-webkit-progress-value { background: var(--cet-brand); border-radius: 999px; transition: width 300ms ease; }
.progress-bar::-moz-progress-bar { background: var(--cet-brand); border-radius: 999px; }
.progress-details { margin-top: 12px; }
.progress-details summary { cursor: pointer; color: var(--cet-muted); font-size: 14px; padding: 4px 0; user-select: none; }
.progress-details summary:hover { color: var(--cet-ink); }
.progress-details[open] summary { margin-bottom: 8px; }
.steps { display: flex; flex-wrap: wrap; gap: 8px; }
.steps span { padding: 5px 9px; border-radius: 5px; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font-size: 14px; }
.steps .warning { background: var(--rl-tint); color: var(--rl-link); }
.error { padding: 12px 15px; border-radius: 7px; background: var(--cet-verdict-bad-bg); color: var(--cet-verdict-bad-fg); }
.result-panel { display: grid; grid-template-columns: 150px 1fr; gap: 24px; }
.no-grade h2 { margin: 0 0 8px; color: var(--rl-link); }
.no-grade p, .missing-dimensions { margin: 0; font-size: 16px; line-height: 1.65; }
.missing-dimensions { color: var(--rl-link); }
.score strong { display: block; color: var(--cet-brand); font-size: 64px; line-height: 1; }
.score span { color: var(--cet-muted); }
.score small { display: block; margin-top: 9px; color: var(--cet-muted); line-height: 1.5; }
.summary { margin-top: 0; line-height: 1.7; }
.columns { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
h3 { margin: 10px 0 6px; font-size: 15px; }
ul { margin: 0; padding-left: 20px; line-height: 1.7; font-size: 15px; }
.evidence article { border-left: 3px solid var(--cet-brand); padding: 8px 12px; margin-top: 9px; background: var(--cet-surface-2); font-size: 15px; }
.evidence article.limits { border-left-color: var(--cet-verdict-bad-fg); }
.evidence q { color: var(--cet-ink); font-weight: 600; }
.evidence p { margin: 5px 0 0; color: var(--cet-muted); }
.topic-block { margin-bottom: 16px; }
.topic-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; margin-bottom: 8px; gap: 8px 12px; }
.topic-label, .essay-label { margin: 0; color: var(--cet-ink); font-weight: 600; font-size: 15px; }
.topic-import { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-bottom: 8px; }
.essay-block { margin-bottom: 16px; }
.essay-label { margin-bottom: 8px; }
.essay-upload {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  padding: 14px 16px;
  margin-bottom: 10px;
  border: 1px dashed var(--cet-input-border);
  border-radius: 9px;
  background: var(--cet-brand-tint);
}
.essay-upload.dragging { border-color: var(--cet-brand); outline: 2px solid var(--cet-brand); }
.upload-intro { min-width: 0; }
.upload-intro strong { color: var(--cet-brand-deep); font-size: 15px; }
.upload-intro p { margin: 4px 0 0; color: var(--cet-muted); font-size: 14px; line-height: 1.5; }
.upload-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.upload-actions button { padding: 8px 14px; }
.import-status, .import-error, .import-files { margin: 0 0 8px; line-height: 1.55; font-size: 14px; overflow-wrap: anywhere; }
.import-status, .import-files { color: var(--cet-muted); }
.topic-import .import-status { margin: 0; }
.import-status strong, .import-files strong { color: var(--cet-ink); }
.import-error { color: var(--cet-verdict-bad-fg); }
.import-files { display: grid; gap: 3px; padding: 0; list-style: none; }
.mode-tabs { display: inline-flex; background: var(--cet-surface-2); border-radius: 8px; padding: 3px; gap: 2px; }
.mode-tabs button { padding: 6px 14px; font-size: 14px; border-radius: 6px; background: transparent; color: var(--cet-muted); font-weight: 500; cursor: pointer; }
.mode-tabs button.active { background: var(--cet-card-bg); color: var(--cet-ink); box-shadow: 0 1px 3px rgba(0,0,0,.06); }
.mode-tabs button:disabled { opacity: .5; cursor: not-allowed; }
.topic-ai { border: 1px dashed var(--cet-card-border); border-radius: 8px; padding: 12px; margin-bottom: 10px; background: var(--cet-surface-2); }
.picks-body { display: flex; flex-direction: column; gap: 12px; }
.picks-section { display: flex; flex-direction: column; gap: 6px; }
.picks-head { display: flex; align-items: baseline; gap: 8px; }
.picks-title { color: var(--cet-ink); font-size: 15px; font-weight: 600; }
.picks-head small { color: var(--cet-muted); font-size: 14px; }
.chip-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 8px; }
.chip-grid.genre-grid { grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); }
.pick-chip { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; padding: 9px 11px; border-radius: 7px; border: 1px solid var(--cet-input-border); background: var(--cet-card-bg); color: var(--cet-ink); text-align: left; cursor: pointer; transition: border-color 120ms ease, background 120ms ease; }
.pick-chip strong { font-size: 15px; font-weight: 600; }
.pick-chip span { font-size: 14px; color: var(--cet-muted); line-height: 1.35; }
.pick-chip.active { border-color: var(--cet-brand); background: var(--cet-brand-tint); }
.pick-chip.active strong { color: var(--cet-brand-deep); }
.pick-chip:disabled { opacity: .5; cursor: not-allowed; }
.picks-summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.picks-summary-info { display: flex; gap: 16px; flex-wrap: wrap; color: var(--cet-ink); font-size: 15px; }
.picks-summary-info strong { color: var(--cet-muted); font-weight: 500; margin-right: 3px; }
.picks-summary-actions { display: flex; gap: 8px; }
.custom-req { margin-bottom: 0; font-size: 15px; }
.ai-actions { display: flex; align-items: center; gap: 12px; }
.btn-generate { border: 0; border-radius: 7px; padding: 8px 16px; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font-weight: 600; cursor: pointer; font-size: 15px; }
.btn-generate:disabled { opacity: .5; cursor: not-allowed; }
.btn-outline { border: 1px solid var(--cet-input-border); background: transparent; border-radius: 7px; padding: 7px 14px; color: var(--cet-muted); font-weight: 500; cursor: pointer; font-size: 15px; }
.btn-outline:hover:not(:disabled) { color: var(--cet-ink); border-color: var(--cet-brand); }
.btn-outline:disabled { opacity: .5; cursor: not-allowed; }
.error-inline { color: var(--cet-verdict-bad-fg); font-size: 14px; }
.radar-block { margin-top: 12px; padding: 12px 0; }
.radar-block h3 { margin: 0 0 8px; font-size: 15px; }
.radar { display: block; margin: 0 auto; max-width: 320px; width: 100%; height: auto; }
.radar-grid { fill: none; stroke: var(--cet-card-border); stroke-width: 1; }
.radar-axis { stroke: var(--cet-card-border); stroke-width: 1; }
.radar-shape { fill: var(--cet-brand-tint); stroke: var(--cet-brand); stroke-width: 2; opacity: .85; }
.radar-label { fill: var(--cet-ink); font-size: 12px; font-weight: 600; }
.radar-score { fill: var(--cet-brand-deep); font-size: 11px; font-variant-numeric: tabular-nums; }
@media (max-width: 700px) { .result-panel, .columns { grid-template-columns: 1fr; } .score strong { font-size: 48px; } .theme-grid { grid-template-columns: 1fr 1fr; } }
</style>
