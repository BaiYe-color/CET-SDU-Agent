import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { routerKey } from 'vue-router'
import { bookFromLevel, currentLevel, type CetLevel } from '@/composables/vocabSession'
import { trackLearning } from '@/utils/learningTrail'
import { clearTrees, usedTree } from './treeStore'
import library from './topics.json'
import papers from './papers'

export const modes = [
  { id: 'term', name: '热词积累', en: 'TERMS' },
  { id: 'sentence', name: '逐句训练', en: 'SENTENCES' },
  { id: 'passage', name: '段落实战', en: 'PASSAGE' }
] as const
type Mode = typeof modes[number]['id']
interface Pair { zh: string; en: string; note: string; focus?: string; idea?: string }
interface Lesson { terms: Pair[]; sentences: Pair[] }
interface Article { id: string; title: string; date: string; url: string; excerpt: string }
interface NewsTopic { topic: string; source: Article }
interface Topic extends Lesson {
  id: string; topic: string; category: string; source?: Article; paper?: typeof papers[number]['paper']
}
interface Feedback {
  recorded?: boolean
  summary: string; improved: string
  changes: { quote: string; reason: string; suggestion: string; kind: string }[]
  meaning: number; vocabulary: number; grammar: number; flow: number
}
export interface Attempt {
  eventId?: string
  answer: string; assisted: boolean; at: number; timed: boolean; feedback?: Feedback
}
interface Exercise {
  draft: string; hints: number; revealed: boolean; submitted: boolean; stars: boolean
  attempts: Attempt[]; deadline: number; expired: boolean; viewed: boolean
}
interface Notebook {
  selected: string; passage?: string; mode: Mode; generated: Topic[]
  cursor: Record<string, number>; items: Record<string, Exercise>
}
function empty(): Notebook {
  return { selected: library[0].id, mode: 'term', generated: [], cursor: {}, items: {} }
}
const storage = (level: CetLevel) => 'cet:translation:1:' + level
function restore(level: CetLevel, fallback: Mode = 'term'): Notebook {
  try {
    const obj = JSON.parse(localStorage.getItem(storage(level)) || 'null')
    if (obj?.items && obj.cursor && Array.isArray(obj.generated) && modes.some(m => m.id === obj.mode)) {
      if (!obj.passage && (obj.mode === 'passage' || obj.items[obj.selected + ':passage:0'] || obj.generated.some((t: Topic) => t.id === obj.selected))) {
        obj.passage = obj.selected
      }
      return obj
    }
  } catch { /* use an in-memory notebook */ }
  return { ...empty(), mode: fallback }
}
function clean(): Exercise {
  return { draft: '', hints: 0, revealed: false, submitted: false, stars: false, attempts: [], deadline: 0, expired: false, viewed: false }
}
export const normalize = (value: string) => value.toLowerCase().normalize('NFKC').trim()
  .replace(/[‐‑–—]/g, '-').replace(/[’‘]/g, "'").replace(/[.!?。]+$/, '').replace(/\s+/g, ' ')
export const dateLabel = (at: number) => new Date(at).toLocaleString('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
async function request<T>(action: string, data: object, signal: AbortSignal): Promise<T> {
  const res = await fetch('/api/translation/' + action, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data), signal, redirect: 'error'
  })
  const value = await res.json().catch(() => null)
  if (!res.ok || !value) throw new Error(typeof value?.detail === 'string' ? value.detail : '请求失败，请稍后重试。')
  return value
}

export function usePractice() {
  const level = ref(currentLevel())
  const state = ref(restore(level.value))
  const saveFailed = ref(false)
  const mode = computed(() => state.value.mode)
  const isTerm = computed(() => mode.value === 'term')
  const isPassage = computed(() => mode.value === 'passage')
  const examTopics = computed<Topic[]>(() => papers.filter(t => t.paper.book === bookFromLevel(level.value)).map(t => ({
    ...t, terms: [], category: t.paper.year + '年' + t.paper.month + '月 · 第' + t.paper.set + '套'
  })))
  const topics = computed<Topic[]>(() => [
    ...(isPassage.value ? examTopics.value : []),
    ...state.value.generated,
    ...library.map(t => ({ ...t, sentences: level.value === 'CET-4' ? t.sentences.slice(0, 5) : t.sentences }))
  ])
  const topic = computed(() => {
    const selected = isPassage.value ? state.value.passage : state.value.selected
    return topics.value.find(t => t.id === selected) ?? topics.value[0]
  })
  const isAI = computed(() => state.value.generated.some(t => t.id === topic.value.id))
  const questions = computed(() => {
    if (isTerm.value) return topic.value.terms
    const lines = topic.value.sentences
    return isPassage.value ? [{ zh: lines.map(l => l.zh).join(''), en: lines.map(l => l.en).join(' '), note: '' }] : lines
  })
  const prefix = computed(() => topic.value.id + ':' + mode.value)
  const index = computed(() => state.value.cursor[prefix.value] || 0)
  const question = computed(() => questions.value[index.value])
  const itemAt = (i: number) => state.value.items[prefix.value + ':' + i]
  const item = computed(() => itemAt(index.value))
  const itemKey = computed(() => [level.value,prefix.value,index.value].join(':'))
  watch(itemKey, () => { state.value.items[prefix.value + ':' + index.value] ??= clean() }, {immediate:true,flush:'sync'})
  const completed = computed(() => questions.value.filter((_, i) => itemAt(i)?.attempts.length).length)
  const last = computed(() => item.value.submitted && item.value.draft.trim() ? item.value.attempts.at(-1) : undefined)
  const exact = computed(() => normalize(item.value.draft) === normalize(question.value.en))
  const now = ref(Date.now())
  const timed = computed(() => Boolean(item.value.deadline))
  const running = computed(() => timed.value && !item.value.submitted)
  const left = computed(() => Math.max(0, Math.ceil((item.value.deadline - now.value) / 1000)))
  const clock = computed(() => [Math.floor(left.value / 60), left.value % 60].map(t => String(t).padStart(2, '0')).join(':'))
  const busy = ref('')
  const error = ref('')
  const topicInput = ref('')
  const material = ref('')
  const tools = ref(false)
  const newsOpen = ref(false)
  const news = ref<NewsTopic>()
  let recent: string[] = []
  const history = ref(false)
  const savedOnly = ref(false)
  let controller: AbortController | undefined
  function save() {
    try {
      localStorage.setItem(storage(level.value), JSON.stringify(state.value))
      saveFailed.value = false
    } catch { saveFailed.value = true }
  }
  let persistTimer: number
  function flush() { clearTimeout(persistTimer); save() }
  const stopSave = watch(state, () => {
    clearTimeout(persistTimer)
    persistTimer = window.setTimeout(save, 180)
  }, { deep:true })
  window.addEventListener('pagehide', flush)
  function cancel() {
    controller?.abort()
    controller = undefined
    busy.value = error.value = ''
  }
  function resetPanels() {
    cancel()
    newsOpen.value = tools.value = history.value = false
    news.value = undefined
    savedOnly.value = false
  }
  function changeLevel(next: CetLevel) {
    if (next === level.value || running.value) return
    flush()
    resetPanels()
    topicInput.value = material.value = ''
    const restored = restore(next, mode.value)
    const timedPassage = restored.items[restored.passage + ':passage:0']
    restored.mode = timedPassage?.deadline && !timedPassage.submitted ? 'passage' : mode.value
    level.value = next
    state.value = restored
    state.value.items[prefix.value + ':' + index.value] ??= clean()
    tick()
  }
  function selectTopic(id: string) {
    if (running.value) return
    resetPanels()
    const selected = topics.value.find(t => t.id === id)
    if (!selected) return
    if (!selected.paper) state.value.selected = id
    state.value.passage = id
  }
  function selectMode(next: Mode, continueTopic = false) {
    if (running.value) return
    resetPanels()
    if (next === 'passage' && continueTopic) state.value.passage = topic.value.id
    state.value.mode = next
    if (next === 'passage') state.value.passage = topic.value.id
  }
  function go(i: number) {
    if (running.value || i < 0 || i >= questions.value.length) return
    if (busy.value === 'review' || (!busy.value && !newsOpen.value && !tools.value)) cancel()
    history.value = false
    state.value.cursor[prefix.value] = i
  }
  function removeTopic() {
    if (!isAI.value || running.value) return
    const id = topic.value.id
    clearTrees(bookFromLevel(level.value), topic.value.sentences.map(l=>l.zh).join(""))
    selectTopic(library[0].id)
    state.value.generated = state.value.generated.filter(t => t.id !== id)
    for (const k of Object.keys(state.value.items)) if (k.startsWith(id + ':')) delete state.value.items[k]
    for (const k of Object.keys(state.value.cursor)) if (k.startsWith(id + ':')) delete state.value.cursor[k]
  }
  function clearLocal() {
    if (running.value) return
    resetPanels()
    clearTrees(bookFromLevel(level.value))
    state.value = empty()
    recent = []
    state.value.items[prefix.value + ':' + index.value] = clean()
    flush()
  }
  let pendingSave: Promise<void> | undefined
  function log(action: 'complete' | 'hint' | 'review', assisted: boolean, event_id?: string) {
    pendingSave = trackLearning('translation', action, level.value, {
      event_id,
      material_id: topic.value.id, source: topic.value.paper ? 'exam' : isAI.value ? 'ai' : 'library', mode: mode.value,
      index: index.value, assisted, ...(timed.value ? { duration_ms: Math.min(1800000, Math.max(0, Date.now() + 1800000 - item.value.deadline)) } : {})
    })
  }
  function reveal() {
    if (running.value) return
    item.value.revealed = item.value.viewed = true
    log('hint', true)
  }
  function hint() {
    if (running.value) return
    if (!item.value.hints) log('hint', true)
    item.value.hints++
  }
  const hints = computed(() => {
    const { en, note, zh } = question.value
    const words = en.split(/\s+/)
    if (isTerm.value) return ['共 ' + words.length + ' 个英文单词', words.map(w => w[0] + '…').join(' ')]
    if (topic.value.paper) {
      const lines = topic.value.sentences
      return [
        '先按原文划分 ' + lines.length + ' 句，逐句找出主语和谓语。',
        '重点短语：' + lines.map(t => t.focus).join('、'),
        lines.map((s, i) => (i + 1) + '. ' + s.idea).join('\n')
      ]
    }
    const terms = topic.value.terms.filter(t => zh.includes(t.zh))
    return [isPassage.value ? '先划分 ' + topic.value.sentences.length + ' 个句子，逐句核对主语、时间与逻辑关系。' : note,
      terms.length ? terms.map(t => t.zh + ' · ' + t.en).join(' / ') : '参考起句 · ' + words.slice(0, 3).join(' ') + '…',
      isPassage.value ? topic.value.sentences.map(s => s.note).join(' / ') : words.map((w, i) => i % 3 ? '____' : w).join(' ')]
  })
  function seenInOtherExercise() {
    const lesson = topic.value
    if (usedTree(bookFromLevel(level.value), lesson.sentences.map(l => l.zh).join(''))) return true
    const seen = (kind: Mode, i: number) => {
      const entry = state.value.items[lesson.id + ':' + kind + ':' + i]
      return !!(entry?.revealed || entry?.viewed || entry?.hints)
    }
    if (!isPassage.value && seen('passage', 0)) return true
    // A term's reference also displays its first bilingual example.
    return lesson.sentences.some((line, i) => {
      if (isTerm.value && !line.zh.includes(question.value.zh)) return false
      if (mode.value === 'sentence' && i !== index.value) return false
      if (mode.value !== 'sentence' && seen('sentence', i)) return true
      return lesson.terms.some((term, j) => (!isTerm.value || j !== index.value) && seen('term', j)
        && lesson.sentences.findIndex(s => s.zh.includes(term.zh)) === i)
    })
  }
  function submit(expired = false) {
    const e = item.value
    if (e.submitted || (!expired && !e.draft.trim())) return
    if (expired) e.expired = true
    e.submitted = true
    e.revealed = true
    if (!e.draft.trim()) { e.viewed = true; flush(); return }
    const repeated = !!e.attempts.length
    const assisted = repeated || e.viewed || !!e.hints || seenInOtherExercise()
    const eventId = crypto.getRandomValues(new Uint32Array(4)).join('-')
    e.attempts.push({ eventId, answer: e.draft.trim(), assisted, timed: timed.value, at: Date.now() })
    if (e.attempts.length > 6) e.attempts.splice(1, 1)
    log(repeated ? 'review' : 'complete', assisted, eventId)
    flush()
  }
  function retry() {
    if (running.value) return
    if (busy.value === 'review' || (!busy.value && !newsOpen.value && !tools.value)) cancel()
    history.value = false
    const e = item.value
    Object.assign(e, clean(), { viewed:true, attempts:e.attempts, stars:e.stars })
  }
  function startTimer() {
    if (running.value || item.value.submitted || item.value.revealed || item.value.hints || item.value.draft.trim()) return
    resetPanels()
    now.value = Date.now()
    item.value.deadline = now.value + 1800000
    flush()
  }
  function tick() {
    now.value = Date.now()
    if (running.value && !left.value) submit(true)
  }
  const timer = window.setInterval(tick, 500)
  tick()
  window.addEventListener('focus',tick)
  const router = inject(routerKey, null)
  const guidance = ref('')
  onMounted(() => {
    const route = router?.currentRoute.value
    const target = modes.find(m => m.id === route?.query.train)
    if (!router || !route || !target) return
    const query = {...route.query}
    delete query.train
    void router.replace({path:route.path,query})
    if (running.value) {
      guidance.value = '已恢复限时练习，请先完成当前段落。'
      return
    }
    selectMode(target.id)
    const fresh = topics.value.find(t =>
      !usedTree(bookFromLevel(level.value), t.sentences.map(l=>l.zh).join('')) && !Object.entries(state.value.items).some(([key,e]) =>
      key.startsWith(t.id + ':') && (e.draft || e.viewed || e.hints || e.revealed || e.attempts.length)))
    if (fresh) selectTopic(fresh.id)
  })
  onBeforeUnmount(() => {
    stopSave()
    flush()
    cancel()
    clearInterval(timer)
    window.removeEventListener('pagehide',flush)
    window.removeEventListener('focus',tick)
  })
  async function perform(kind: string, work: (signal: AbortSignal) => Promise<void>) {
    if (busy.value) return
    error.value = ''
    const current = new AbortController()
    controller = current
    busy.value = kind
    try { await work(current.signal) }
    catch (e) {
      if (!current.signal.aborted) error.value = e instanceof Error && !(e instanceof TypeError) ? e.message : '网络连接失败，请稍后重试。'
    } finally {
      if (controller === current) { busy.value = ''; controller = undefined }
    }
  }
  function search() {
    if (running.value || busy.value) return
    tools.value = false
    newsOpen.value = true
    return perform('search', async signal => {
      const saved = state.value.generated.flatMap(t => t.source ? [t.source.id] : []).reverse()
      const result = await request<NewsTopic>('search', {
        level: bookFromLevel(level.value), recent: [...saved, ...recent].slice(-30)
      }, signal)
      if (signal.aborted) return
      news.value = result
      recent = [...recent, result.source.id].slice(-10)
    })
  }
  function closeSearch() {
    cancel()
    newsOpen.value = false
    news.value = undefined
  }
  function generate(selection?: NewsTopic) {
    const title = selection?.topic || topicInput.value.trim()
    const source = selection?.source
    const context = source ? [source.date, source.title, source.excerpt].join('\n') : material.value.trim()
    if (!title || running.value) return
    if (state.value.generated.length >= 20) { error.value = '本级别已保存 20 个专题，请先删除不需要的自建专题。'; return }
    return perform('generate', async signal => {
      const lesson = await request<Lesson>('generate', {level:bookFromLevel(level.value), topic:title, material:context},signal)
      if (signal.aborted) return
      const id = 'ai-' + crypto.getRandomValues(new Uint32Array(3)).join('-')
      state.value.generated.unshift({...lesson, id, category:source ? '时政热点' : 'AI 原创', topic:title, source})
      state.value.selected = id
      state.value.passage = id
      if (!source) material.value = topicInput.value = ''
      newsOpen.value = false
      news.value = undefined
      tools.value = history.value = savedOnly.value = false
      flush()
    })
  }
  function review() {
    const attempt = last.value
    if (!attempt || !item.value.submitted || attempt.feedback) return
    return perform('review', async signal => {
      await Promise.race([pendingSave, new Promise<void>(resolve => window.setTimeout(resolve, 2000))])
      if (signal.aborted) return
      const result = await request<Feedback>('review', {level:bookFromLevel(level.value),mode:mode.value,zh:question.value.zh,
        event_id:attempt.eventId,answer:attempt.answer,reference:question.value.en},signal)
      if (!signal.aborted) {
        attempt.feedback = result
        flush()
        if (result.recorded) window.dispatchEvent(new CustomEvent('cet-learning-change', {detail:{level:bookFromLevel(level.value),action:'review'}}))
      }
    })
  }
  return {flush,level,state,topics,topic,mode,isTerm,isPassage,isAI,questions,index,question,itemAt,item,completed,last,exact,
    running,clock,busy,error,topicInput,material,tools,history,savedOnly,saveFailed,hints,
    newsOpen,news,search,closeSearch,guidance,
    changeLevel,selectTopic,selectMode,go,removeTopic,clearLocal,reveal,hint,submit,retry,startTimer,generate,review,cancel}
}
