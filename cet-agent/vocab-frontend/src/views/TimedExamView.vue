<script setup lang="ts">
import RetrievalSources from '@/components/RetrievalSources.vue'
import ExamReview from '@/components/ExamReview.vue'
import ExamHighlighter from '@/components/ExamHighlighter.vue'
import ExamReadingPaper from '@/components/ExamReadingPaper.vue'
import TeachingExplanation from '@/components/TeachingExplanation.vue'
import { activeMethod } from '@/composables/teaching'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { bookFromLevel, currentBook, type CetLevel } from '@/composables/vocabSession'
import TopNav from '@/components/TopNav.vue'
import LearningModel from '@/components/LearningModel.vue'
import {
  createTimedExam,
  ExamRequestError,
  enterTimedReading,
  fetchTimedExam,
  fetchTimedExamPool,
  fetchPastPapers,
  submitTimedWriting,
  type PastPaper,
  type PaperSource,
  saveTimedAnswers,
  startTimedExam,
  type ExamLevel,
  type ListeningPassage,
  type TimedExam,
  type TimedExamPoolStatus,
} from '@/api/timedExam'
import { readingParts, useExamReading } from '@/composables/useExamReading'

const level = ref<ExamLevel>(currentBook())
const legacyKey = 'cet-timed-exam-id'
const examKey = (book: ExamLevel) => legacyKey + '-' + book
const restoring = ref(false)
const loadError = ref('')
let disposed = false
let revision = 0
let polling = false
let poolRequest = 0
const exam = ref<TimedExam | null>(null)
const examSurface = ref<HTMLElement | null>(null)
const pool = ref<TimedExamPoolStatus | null>(null)
const loading = ref(false)
const startLoading = ref(false)
const nowMs = ref(Date.now())
const clockOffset = ref(0)
const writingAnswer = ref('')
const translationAnswer = ref('')
const listeningAnswers = ref<Record<string, string>>({})
const readingAnswers = ref<Record<string, string>>({})
const listeningPage = ref(0)
const listeningTab = ref<'questions' | 'preview'>('questions')
const source = ref<PaperSource>('real')
const papers = ref<PastPaper[]>([])
const selectedId = ref('')
const selectedPaper = computed(() => papers.value.find(p => p.id === selectedId.value))
const terms = computed(() => {
  const groups = new Map<string, PastPaper[]>()
  for (const paper of papers.value) {
    const label = `${paper.year} 年 ${paper.month} 月`
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label)!.push(paper)
  }
  return Array.from(groups, ([label, items]) => ({ label, items }))
})
const submitting = ref(false)
const confirming = ref(false)
const previewPart = ref('banked_cloze')
const catalogLoading = ref(false)
const audioRef = ref<HTMLAudioElement | null>(null)
const playingPassageId = ref<number | null>(null)
const audioNeedsClick = ref(false)
let playPending = false
const playbackError = ref('')
const saveState = ref<'saved' | 'saving' | 'error'>('saved')
let tickTimer: number | undefined
let pollTimer: number | undefined
let saveTimer: number | undefined
let poolTimer: number | undefined

const levelLock = computed(() => exam.value?.status === 'running'
  ? '考试进行中，交卷后可切换级别'
  : loading.value || startLoading.value ? '正在载入试卷，请稍候' : undefined)
const serverNow = computed(() => nowMs.value + clockOffset.value)
const phase = computed(() => exam.value?.phase)
const startedMs = computed(() => exam.value?.started_at ? Date.parse(exam.value.started_at) : 0)
const writingEndMs = computed(() => startedMs.value + (exam.value?.rules?.writing_seconds ?? 1800) * 1000)
const listeningStartMs = computed(() => exam.value?.writing_submitted_at
  ? Date.parse(exam.value.writing_submitted_at) : writingEndMs.value)
const prepSeconds = computed(() => exam.value?.rules?.listening_prep_seconds ?? 60)
const listeningEndMs = computed(() =>
  listeningStartMs.value + (exam.value?.listening_core_seconds || 0) * 1000,
)
const readingEndMs = computed(() => exam.value?.reading_started_at
  ? Date.parse(exam.value.reading_started_at) + (exam.value.rules?.reading_seconds ?? 4200) * 1000
  : 0,
)

const totalEndMs = computed(() => {
  if (exam.value?.ends_at) return Date.parse(exam.value.ends_at)
  if (!exam.value?.started_at || !exam.value.total_seconds) return 0
  return startedMs.value + exam.value.total_seconds * 1000
})
const totalRemaining = computed(() => Math.max(0, Math.ceil((totalEndMs.value - serverNow.value) / 1000)))
const moduleRemaining = computed(() => {
  if (phase.value === 'writing') return Math.max(0, Math.ceil((writingEndMs.value - serverNow.value) / 1000))
  if (phase.value === 'listening') return Math.max(0, Math.ceil((listeningEndMs.value - serverNow.value) / 1000))
  if (phase.value === 'transition' && exam.value?.transition_ends_at) {
    return Math.max(0, Math.ceil((Date.parse(exam.value.transition_ends_at) - serverNow.value) / 1000))
  }
  if (phase.value === 'reading') return Math.max(0, Math.ceil((readingEndMs.value - serverNow.value) / 1000))
  return 0
})

function formatTime(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds))
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const s = safe % 60
  return h > 0
    ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

const {
  focus, activePart, activeSection, questionRemaining, partRemaining, focusError,
  resetClock, syncClock, selectPart, selectQuestion,
} = useExamReading(exam, serverNow)

function softTime(value: number) {
  return value <= 0 ? `已超 ${formatTime(-value)}` : formatTime(value)
}

const timeHint = computed(() => {
  const left = moduleRemaining.value
  if (phase.value === 'completed') return ''
  if (left === 0) return '这一阶段已结束，正在同步答卷。'
  if (phase.value === 'transition') return ''
  if (phase.value === 'writing' && left <= 60) return '作文即将自动提交。'
  if (phase.value === 'writing' && left <= 300) return '作文剩余不足 5 分钟。'
  if (phase.value === 'listening' && left <= 60) return '听力即将结束。'
  if (phase.value !== 'reading') return ''
  if (left <= 300) return '最后 5 分钟，到时自动交卷。'
  const remaining = partRemaining(activePart.value)
  if (remaining <= 0) return '本部分已超建议用时，仍可作答。'
  if (remaining <= 90) return '本部分建议用时即将结束。'
  if (focus.value === 'translation') return ''
  if (questionRemaining.value <= 0) return '本题已超建议用时。'
  if (questionRemaining.value <= 15) return '本题建议用时即将结束。'
  return ''
})

function phaseLabel(value = phase.value) {
  return ({ ready: '准备', writing: '作文', listening: '听力', transition: '听力收卷', reading: '阅读与翻译', completed: '考试结束' } as Record<string, string>)[value || 'ready']
}

type HistoryItem = { id: string; title: string; date: string; correct: number }
const historyKey = (book: ExamLevel) => examKey(book) + ':history'
function past(book: ExamLevel): HistoryItem[] {
  try {
    const rows = JSON.parse(localStorage.getItem(historyKey(book)) || '[]')
    return Array.isArray(rows) ? rows.filter(row => typeof row?.id === 'string') : []
  } catch { return [] }
}
const history = ref(past(level.value))
function remember(paper: TimedExam) {
  if (!paper.result) return
  const rows = past(paper.level)
  const item = { id: paper.id, title: paper.paper?.title || 'AI 模拟卷',
    date: new Date(paper.ends_at || paper.server_time).toLocaleString('zh-CN'),
    correct: paper.result.listening.correct + paper.result.reading.correct }
  history.value = [item, ...rows.filter(row => row.id !== paper.id)].slice(0, 30)
  try { localStorage.setItem(historyKey(paper.level), JSON.stringify(history.value)) } catch {
    ElMessage.warning('浏览器存储空间不足，本次复盘入口未保存。')
  }
}
async function reopen(id: string) {
  const current = revision
  loading.value = true
  try {
    const paper = await fetchTimedExam(encodeURIComponent(id))
    if (current !== revision || paper.phase !== 'completed' || paper.level !== level.value) return
    syncExam(paper)
    localStorage.setItem(examKey(paper.level), paper.id)
  } catch {
    if (current === revision) ElMessage.error('暂时无法打开这份历史答卷。')
  } finally {
    if (current === revision) loading.value = false
  }
}
function syncExam(value: TimedExam) {
  if (value.level !== level.value) throw new Error('试卷级别与当前选择不一致，请重新加载')
  const hydrate = value.id !== exam.value?.id || value.phase !== phase.value
  exam.value = value
  nowMs.value = Date.now()
  clockOffset.value = Date.parse(value.server_time) - nowMs.value
  if (!hydrate) {
    syncClock(value.reading?.clock)
    return
  }
  if (value.phase === 'completed') {
    remember(value)
    window.dispatchEvent(new CustomEvent('cet-learning-change', { detail: { level: value.level } }))
  }
  if (value.source) source.value = value.source
  if (confirming.value) ElMessageBox.close()
  confirming.value = false
  resetClock(value.reading?.clock)
  if (value.phase !== 'listening') {
    audioRef.value?.pause()
    playingPassageId.value = null
  }
  resetSaves()
  writingAnswer.value = value.writing?.answer || ''
  listeningAnswers.value = { ...value.listening?.answers }
  readingAnswers.value = { ...value.reading?.answers }
  translationAnswer.value = value.reading?.translation.answer || ''
  localStorage.setItem(examKey(value.level), value.id)
}

const currentPool = computed(() => pool.value?.levels[level.value] || null)
const paperReady = computed(() => source.value === 'ai'
  ? currentPool.value?.has_candidate === true
  : selectedPaper.value?.available === true)

async function loadCatalog() {
  stopPoolPolling()
  const request = ++poolRequest
  loadError.value = ''
  catalogLoading.value = true
  pool.value = null
  papers.value = []
  try {
    if (source.value === 'ai') {
      await refreshPool()
      return
    }
    const result = await fetchPastPapers(level.value)
    if (request !== poolRequest || exam.value) return
    papers.value = result
    if (!selectedPaper.value?.available) selectedId.value = result.find(p => p.available)?.id || ''
  } catch {
    if (request === poolRequest) loadError.value = '暂时无法读取真题，请重试。'
  } finally {
    if (request === poolRequest) catalogLoading.value = false
  }
}

function switchSource(value: PaperSource) {
  if (loading.value || source.value === value) return
  source.value = value
  void loadCatalog()
}

async function refreshPool() {
  const request = poolRequest
  try {
    const result = await fetchTimedExamPool(level.value)
    if (request !== poolRequest || exam.value) return
    pool.value = result
    loadError.value = ''
    if (paperReady.value || !result.generation_enabled || currentPool.value?.status === 'empty') stopPoolPolling()
    else if (!poolTimer) startPoolPolling()
  } catch {
    if (request === poolRequest) loadError.value = '暂时无法查询试卷，请重试。'
  }
}

function startPoolPolling() {
  stopPoolPolling()
  poolTimer = window.setInterval(refreshPool, 5000)
}

function stopPoolPolling() {
  if (poolTimer) window.clearInterval(poolTimer)
  poolTimer = undefined
}

async function createPaper() {
  if (loading.value || exam.value || restoring.value) return
  if (!paperReady.value && !(source.value === 'ai' && currentPool.value?.last_error && pool.value?.generation_enabled)) {
    ElMessage.info('暂无可领取的试卷。')
    return
  }
  loading.value = true
  try {
    const paper = await createTimedExam(level.value, source.value, source.value === 'real' ? selectedId.value : undefined)
    if (disposed) {
      localStorage.setItem(examKey(paper.level), paper.id)
      return
    }
    stopPoolPolling()
    syncExam(paper)
    if (paper.status === 'preparing') startPolling()
  } catch (error) {
    if (error instanceof ExamRequestError && error.status === 425) {
      ElMessage.info(error.message)
      await refreshPool()
    } else ElMessage.error(error instanceof Error ? error.message : '创建试卷失败')
  } finally {
    loading.value = false
  }
}

async function refreshExam() {
  if (!exam.value || polling || submitting.value) return
  const current = revision
  polling = true
  try {
    const previousPhase = exam.value.phase
    const value = await fetchTimedExam(exam.value.id)
    if (current !== revision || value.id !== exam.value?.id || phase.value !== previousPhase) return
    syncExam(value)
    if (previousPhase !== value.phase) {
      if (value.phase === 'listening') ElMessage.info('作文已自动提交并锁定，现在进入听力准备。')
      if (value.phase === 'reading') ElMessage.info('阅读与翻译计时已开始，共 70 分钟。')
      if (value.phase === 'completed') ElMessage.success('总时间结束，试卷已自动提交。')
    }
    if (value.status === 'ready' || value.status === 'failed' || value.status === 'completed') {
      stopPolling()
    }
  } catch {
    // Keep the local countdown running while the next poll retries.
  } finally {
    if (current === revision) polling = false
  }
}

function startPolling(interval = 1500) {
  stopPolling()
  pollTimer = window.setInterval(refreshExam, interval)
}

function stopPolling() {
  if (pollTimer) window.clearInterval(pollTimer)
  pollTimer = undefined
}

async function startExam() {
  if (!exam.value || startLoading.value) return
  startLoading.value = true
  try {
    const started = await startTimedExam(exam.value.id)
    if (disposed) return
    syncExam(started)
    startPolling()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '开始考试失败')
  } finally {
    startLoading.value = false
  }
}

async function submitWriting() {
  if (!exam.value || phase.value !== 'writing' || submitting.value || confirming.value) return
  const id = exam.value.id
  confirming.value = true
  const ok = await ElMessageBox.confirm(
    (writingAnswer.value.trim() ? '' : '作文还是空白的。') +
    '提交后不能再查看或修改作文，将直接开始听力准备。阅读与翻译仍有完整的 70 分钟。',
    '现在提交作文吗？', { confirmButtonText: '提交并进入听力', cancelButtonText: '继续写作' },
  ).then(() => true, () => false)
  confirming.value = false
  if (!ok || exam.value?.id !== id || phase.value !== 'writing' || disposed) return
  submitting.value = true
  window.clearTimeout(saveTimer)
  pending = null
  try {
    const next = await submitTimedWriting(id, writingAnswer.value)
    if (disposed || exam.value?.id !== id || phase.value !== 'writing') return
    syncExam(next)
    ElMessage.success('作文已提交，听力准备时间开始了。')
  } catch (error) {
    if (disposed || exam.value?.id !== id) return
    if (!(error instanceof ExamRequestError && error.status === 409)) {
      ElMessage.info('暂时未确认交卷，正在重新同步。')
      queueSave()
    }
  } finally {
    submitting.value = false
    if (!disposed && phase.value === 'writing') void refreshExam()
  }
}

// Serialize writes so two quick edits cannot arrive in the opposite order.
// A queued snapshot supersedes the previous one within the same phase.
let pending: Record<string, unknown> | null = null
let saving = false
let saveVersion = 0

function resetSaves() {
  saveVersion++
  window.clearTimeout(saveTimer)
  pending = null
  saving = false
  saveState.value = 'saved'
}

function queueSave(delay = 0) {
  if (phase.value === 'writing') pending = { writing: writingAnswer.value }
  else if (phase.value === 'listening') pending = { listening: { ...listeningAnswers.value } }
  else if (phase.value === 'reading') pending = {
    reading: { ...readingAnswers.value }, translation: translationAnswer.value,
  }
  else return
  saveState.value = 'saving'
  window.clearTimeout(saveTimer)
  if (!delay || moduleRemaining.value <= 2) void flushSave()
  else saveTimer = window.setTimeout(flushSave, delay)
}

async function flushSave() {
  if (saving || !exam.value || !pending) return
  const version = saveVersion
  const patch = pending
  pending = null
  saving = true
  try {
    await saveTimedAnswers(exam.value.id, patch)
    if (version !== saveVersion) return
    saving = false
    if (pending) void flushSave()
    else saveState.value = 'saved'
  } catch {
    if (version !== saveVersion) return
    saving = false
    pending ??= patch
    saveState.value = 'error'
    window.clearTimeout(saveTimer)
    if (disposed) return
    saveTimer = window.setTimeout(flushSave, 2000)
  }
}

function answerListening(qNo: number, answer: string) {
  listeningAnswers.value[String(qNo)] = answer
  queueSave()
}

function answerReading(qNo: number, answer: string) {
  selectQuestion(String(qNo))
  readingAnswers.value[String(qNo)] = answer
  queueSave()
}

const activeListeningPassage = computed<ListeningPassage | null>(() =>
  exam.value?.listening?.passages[listeningPage.value] || null,
)

const listeningElapsed = computed(() => Math.max(0, (serverNow.value - listeningStartMs.value) / 1000))
const activeSchedule = computed(() => {
  const schedule = exam.value?.listening?.schedule || []
  const elapsed = listeningElapsed.value
  return schedule.find(item => elapsed >= item.audio_start_offset && elapsed < item.category_break_end_offset)
    || (elapsed < prepSeconds.value ? null : schedule[schedule.length - 1])
})

const listeningStatus = computed(() => {
  if (phase.value !== 'listening') return ''
  const elapsed = listeningElapsed.value
  if (elapsed < prepSeconds.value) return `听力准备中，${Math.ceil(prepSeconds.value - elapsed)} 秒后自动播放。`
  const item = activeSchedule.value
  if (!item) return '正在同步听力播放时间轴…'
  if (elapsed < item.audio_end_offset) return `正在播放：${item.section_label}`
  if (elapsed < item.answer_end_offset) return `本段答题时间剩余 ${Math.ceil(item.answer_end_offset - elapsed)} 秒`
  if (elapsed < item.category_break_end_offset) return `本类题目结束，${Math.ceil(item.category_break_end_offset - elapsed)} 秒后开始下一类。`
  return '正在切换下一段听力…'
})

async function syncPlayback(force = false) {
  const player = audioRef.value
  if (phase.value !== 'listening' || !exam.value?.listening || !player) return
  const elapsed = listeningElapsed.value
  const item = activeSchedule.value
  const inPrep = elapsed < prepSeconds.value
  const passage = inPrep
    ? exam.value.listening.passages[0]
    : exam.value.listening.passages.find(value => value.id === item?.passage_id)

  if (!passage || (!inPrep && (!item || elapsed >= item.audio_end_offset))) {
    player.pause()
    return
  }
  const changed = playingPassageId.value !== passage.id
  if (changed) {
    playingPassageId.value = passage.id
    if (player.getAttribute('src') !== passage.audio_url) {
      player.src = passage.audio_url
      player.load()
    }
  }
  if (inPrep || !item) return
  const desiredTime = (item.audio_offset || 0) + Math.max(0, elapsed - item.audio_start_offset)
  if (player.readyState >= 1 && (changed || force || Math.abs(player.currentTime - desiredTime) > 1.25)) {
    player.currentTime = Math.min(desiredTime, Math.max(0, player.duration - 0.1))
  }
  if (!player.paused || playPending || (audioNeedsClick.value && !force)) return
  playPending = true
  try {
    await player.play()
    audioNeedsClick.value = false
    playbackError.value = ''
  } catch (error) {
    if (phase.value !== 'listening' || (error as Error).name === 'AbortError') return
    audioNeedsClick.value = true
    playbackError.value = '请点击启用音频，录音会从当前进度继续。'
  } finally {
    playPending = false
  }
}

const previewSections = computed(() => exam.value?.reading_preview || [])
const previewSection = computed(() => previewSections.value.find(s => s.type === previewPart.value))
async function enterReadingNow() {
  if (!exam.value) return
  try {
    const current = revision
    const value = await enterTimedReading(exam.value.id)
    if (current !== revision || phase.value !== 'transition') return
    syncExam(value)
    ElMessage.success('已跳过等待，阅读与翻译 70 分钟现在开始。')
    startPolling()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '暂时无法进入阅读')
  }
}

function clearPaper() {
  revision++
  poolRequest++
  polling = false
  stopPolling()
  stopPoolPolling()
  resetSaves()
  audioRef.value?.pause()
  playingPassageId.value = null
  audioNeedsClick.value = false
  playbackError.value = ''
  exam.value = null
  pool.value = null
  loadError.value = ''
  writingAnswer.value = translationAnswer.value = ''
  listeningAnswers.value = {}
  readingAnswers.value = {}
  listeningPage.value = 0
  listeningTab.value = 'questions'
  previewPart.value = 'banked_cloze'
  resetClock()
  confirming.value = false
}

async function abandonAndRestart() {
  const current = revision
  if (exam.value?.status === 'running') {
    const ok = await ElMessageBox.confirm('离开后这次作答将无法继续。要返回选卷页吗？', '结束本次练习', {
      confirmButtonText: '返回选卷', cancelButtonText: '继续考试',
    }).then(() => true, () => false)
    if (!ok || current !== revision) return
  }
  localStorage.removeItem(examKey(level.value))
  clearPaper()
  await loadCatalog()
}

function onLevelChange(value: CetLevel) {
  if (levelLock.value || level.value === bookFromLevel(value)) return
  level.value = bookFromLevel(value)
  history.value = past(level.value)
  void restorePaper()
}

async function restorePaper() {
  clearPaper()
  const current = revision
  const key = examKey(level.value)
  const savedKey = localStorage.getItem(key) ? key : legacyKey
  const saved = localStorage.getItem(savedKey)
  restoring.value = !!saved
  if (saved) {
    try {
      const paper = await fetchTimedExam(saved)
      if (current !== revision) return
      const destination = examKey(paper.level)
      // A legacy id belongs to the level returned by the server.
      if (paper.status !== 'failed' && !localStorage.getItem(destination)) {
        localStorage.setItem(destination, paper.id)
      }
      if (destination !== savedKey || paper.status === 'failed') localStorage.removeItem(savedKey)
      if (paper.status !== 'failed' && paper.level === level.value) {
        syncExam(paper)
        if (paper.status === 'preparing' || paper.status === 'running') startPolling()
        return
      }
      if (paper.status === 'running') ElMessage.info('另一级别的模考仍在计时，切换到对应级别即可继续。')
    } catch (error) {
      if (current !== revision) return
      if (error instanceof ExamRequestError && error.status === 404) localStorage.removeItem(savedKey)
      else {
        loadError.value = '暂时无法恢复试卷，已保留进度。进行中的考试仍在计时。'
        return
      }
    } finally {
      if (current === revision) restoring.value = false
    }
  }
  await loadCatalog()
}

onMounted(() => {
  window.addEventListener('pagehide', flushSave)
  tickTimer = window.setInterval(() => {
    nowMs.value = Date.now()
    if (exam.value?.status === 'running' && moduleRemaining.value === 0) void refreshExam()
    if (phase.value === 'listening') void syncPlayback()
    if (pending && !saving && moduleRemaining.value <= 2 && saveState.value === 'saving') void flushSave()
  }, 250)
  void restorePaper()
})

onBeforeUnmount(() => {
  disposed = true
  if (confirming.value) ElMessageBox.close()
  revision++
  poolRequest++
  window.removeEventListener('pagehide', flushSave)
  window.clearInterval(tickTimer)
  window.clearTimeout(saveTimer)
  void flushSave()
  stopPolling()
  stopPoolPolling()
  audioRef.value?.pause()
})
</script>

<template>
  <div class="exam-page">
    <TopNav active="exam" :level-lock="levelLock" @level-change="onLevelChange" />
    <header class="exam-hero">
      <div>
        <h1>{{ level === 'cet4' ? '四级' : '六级' }}限时模考</h1>
        <p v-if="exam?.paper?.title || levelLock">{{ exam?.paper?.title || levelLock }}</p>
      </div>
      <button v-if="exam" :disabled="startLoading || submitting" class="ghost-btn" type="button" @click="abandonAndRestart">{{ exam.status === 'running' ? '退出本场' : '重新选卷' }}</button>
    </header>

    <main v-if="!exam" class="launch-card paper-launch">
      <p v-if="restoring" role="status">正在恢复试卷…</p>
      <template v-else-if="loadError && !catalogLoading">
        <p role="alert">{{ loadError }}</p>
        <button class="primary-btn" @click="restorePaper">重试</button>
        <button v-if="source === 'ai'" class="ghost-btn" @click="switchSource('real')">返回真题</button>
      </template>
      <template v-else>
        <div class="paper-head">
          <h2>选择试卷</h2>
          <div class="source-switch" role="group" aria-label="试卷来源">
            <button :aria-pressed="source === 'real'" :disabled="loading" @click="switchSource('real')">历年真题</button>
            <button :aria-pressed="source === 'ai'" :disabled="loading" @click="switchSource('ai')">AI 生成</button>
          </div>
        </div>
        <p v-if="catalogLoading" role="status">正在读取试卷…</p>
        <template v-else-if="source === 'real'">
          <div v-for="term in terms" :key="term.label" class="paper-term">
            <h3>{{ term.label }}</h3>
            <div class="paper-choices" role="group" :aria-label="term.label">
              <button v-for="paper in term.items" :key="paper.id" class="past-paper"
                :disabled="loading || !paper.available" :aria-pressed="selectedId === paper.id"
                :aria-label="paper.title" @click="selectedId = paper.id">
                <span class="paper-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 12h8m-8 4h5"/>
                  </svg>
                </span>
                <span>第{{ ['一','二','三'][paper.set_no - 1] }}套<small>{{ paper.reason || (paper.set_no === 3 ? '与第一套共用听力' : '含听力原声') }}</small></span>
                <span class="paper-radio" aria-hidden="true"></span>
              </button>
            </div>
          </div>
          <p v-if="!papers.length">该级别暂无真题。</p>
          <div v-else class="paper-footer">
            <span>已选 {{ selectedPaper?.title || '暂无可用试卷' }}</span>
            <button class="primary-btn" :disabled="loading || !paperReady" @click="createPaper">
              {{ loading ? '正在载入…' : '确认选卷' }}
            </button>
          </div>
        </template>
        <div v-else class="ai-choices">
          <LearningModel model="stopwatch" class="exam-watch" alt="模考秒表" interactive :energy="loading ? 1 : 0" />
          <h3>AI 生成模拟卷</h3>
          <p class="pool-state" :class="currentPool?.status" role="status">
            <template v-if="paperReady">整套试题与听力已就绪。</template>
            <template v-else-if="!pool?.generation_enabled">AI 出题或语音服务暂不可用。</template>
            <template v-else-if="currentPool?.status === 'empty'">{{ currentPool.last_error || '暂时没有可领取的试卷。' }}</template>
            <template v-else>正在准备试卷…</template>
          </p>
          <button v-if="paperReady || (currentPool?.status === 'empty' && pool?.generation_enabled && currentPool.last_error)"
            class="primary-btn" :disabled="loading" @click="createPaper">
            {{ loading ? '正在领取…' : paperReady ? '领取模拟卷' : '重新生成' }}
          </button>
          <button v-else class="ghost-btn" @click="switchSource('real')">选择历年真题</button>
        </div>
      </template>
      <section v-if="history.length && !restoring" class="past-results">
        <h3>考后复盘 · 最近答卷</h3>
        <button v-for="row in history" :key="row.id" :disabled="loading" @click="reopen(row.id)">
          <span>{{ row.title }} · {{ row.date }}</span><strong>答对 {{ row.correct }} / 55　查看复盘</strong>
        </button>
      </section>
    </main>

    <main v-else-if="exam.status === 'preparing'" class="launch-card">
      <LearningModel model="stopwatch" class="exam-watch" alt="正在准备试卷" interactive :energy=".75" />
      <h2>正在准备试卷</h2>
    </main>

    <main v-else-if="exam.status === 'failed'" class="launch-card error-card">
      <div class="launch-icon">!</div>
      <h2>试卷生成未完成</h2>
      <p>{{ exam.error_message }}</p>
      <button class="primary-btn" @click="abandonAndRestart">返回选卷</button>
    </main>

    <main v-else-if="exam.status === 'ready'" class="launch-card ready-card">
      <div class="launch-icon">✓</div>
      <h2>{{ exam.paper?.title || 'AI 模拟卷已就绪' }}</h2>
      <div class="rule-grid">
        <div><strong>30 分钟</strong><span>作文，可提前提交</span></div>
        <div><strong>随录音时长</strong><span>听力，可预览后续试题</span></div>
        <div><strong>70 分钟</strong><span>阅读与翻译</span></div>
      </div>
      <p>作文提交后无法返回，提前交卷会相应缩短总时间。听力结束后，阅读和翻译仍有 70 分钟。</p>
      <p class="source-note">选词填空 10 分钟 · 长篇匹配 15 分钟 · 仔细阅读每篇 10 分钟 · 翻译 25 分钟</p>
      <p v-if="exam.source === 'real'" class="source-note">真题与参考答案由瑞斯拜英语整理。</p>
      <button class="primary-btn" :disabled="startLoading" @click="startExam">
        {{ startLoading ? '正在核对录音…' : '开始考试' }}
      </button>
    </main>

    <div v-else class="exam-running" :class="{ finished: phase === 'completed' }">
      <aside v-if="phase !== 'completed'" class="timer-panel">
        <div class="timer-title">总剩余时间</div>
        <div class="timer-value">{{ formatTime(totalRemaining) }}</div>
        <div class="phase-chip">{{ phaseLabel() }}</div>
        <div class="module-timer">
          <span>本阶段</span><strong>{{ formatTime(moduleRemaining) }}</strong>
        </div>
        <template v-if="phase === 'reading'">
          <div class="module-timer focus-timer">
            <span>{{ activePart.name }}</span><strong>{{ softTime(partRemaining(activePart)) }}</strong>
          </div>
          <div v-if="focus !== 'translation'" class="module-timer focus-timer">
            <span>第 {{ focus }} 题</span><strong>{{ softTime(questionRemaining) }}</strong>
          </div>
          <div v-if="focusError" role="status" class="time-hint">正在重新同步小题用时…</div>
        </template>
        <div v-if="timeHint" role="status" class="time-hint">{{ timeHint }}</div>
        <div class="save-state" :class="saveState">
          {{ saveState === 'saving' ? '正在保存…' : saveState === 'error' ? '保存失败，将重试' : '答案已自动保存' }}
        </div>
        <ExamHighlighter v-if="phase !== 'transition'" :exam="exam" :surface="examSurface" />
      </aside>

      <main ref="examSurface" class="exam-shell">
        <section v-if="phase === 'writing' && exam.writing" class="paper-card">
          <div class="section-heading">
            <div><span>PART I</span><h2>Writing</h2></div>
            <div class="hard-lock">到时自动提交并锁定</div>
          </div>
          <div class="instructions" data-ink="writing">{{ exam.writing.prompt }}</div>
          <textarea v-model="writingAnswer" :disabled="submitting || moduleRemaining === 0" maxlength="20000" @input="queueSave(500)" class="answer-editor" spellcheck="true" placeholder="Write your essay here…"></textarea>
          <div class="editor-footer"><span>{{ writingAnswer.trim() ? writingAnswer.trim().split(/\s+/).length : 0 }} words</span>
            <button class="primary-btn" :disabled="confirming || submitting || moduleRemaining === 0" @click="submitWriting">
              {{ submitting ? '正在提交…' : '提交作文并进入听力' }}
            </button>
          </div>
        </section>

        <section v-else-if="phase === 'listening' && exam.listening" class="paper-card listening-card">
          <div class="section-heading">
            <div><span>PART II</span><h2>Listening Comprehension</h2></div>
            <div class="hard-lock">听力结束前可修改全部答案</div>
          </div>
          <div class="audio-status" :class="{ warning: audioNeedsClick }">
            <div><strong>{{ listeningStatus }}</strong></div>
            <button v-if="audioNeedsClick" type="button" @click="syncPlayback(true)">启用音频</button>
          </div>
          <p v-if="playbackError" class="playback-error">{{ playbackError }}</p>
          <audio ref="audioRef" preload="auto" @loadedmetadata="syncPlayback(true)" @timeupdate="syncPlayback()"></audio>
          <div class="mode-tabs">
            <button :class="{ active: listeningTab === 'questions' }" @click="listeningTab = 'questions'">听力作答</button>
            <button :class="{ active: listeningTab === 'preview' }" @click="listeningTab = 'preview'">预览阅读与翻译</button>
          </div>

          <template v-if="listeningTab === 'questions' && activeListeningPassage">
            <nav class="listening-pages" aria-label="跳转听力题组">
              <button v-for="(page, index) in exam.listening.passages" :key="page.id"
                :aria-pressed="index === listeningPage" @click="listeningPage = index">
                {{ page.questions[0]?.q_no }}–{{ page.questions.at(-1)?.q_no }}
              </button>
            </nav>
            <div class="passage-nav">
              <button :disabled="listeningPage === 0" @click="listeningPage--">上一页</button>
              <strong>{{ activeListeningPassage.section_label }} {{ activeListeningPassage.index_in_section }} · 第 {{ listeningPage + 1 }}/{{ exam.listening.passages.length }} 页</strong>
              <button :disabled="listeningPage === exam.listening.passages.length - 1" @click="listeningPage++">下一页</button>
            </div>
            <div v-for="question in activeListeningPassage.questions" :key="question.id" class="question-block">
              <h3>{{ question.stem ? question.q_no + '. ' + question.stem : 'Question ' + question.q_no }}</h3>
              <label v-for="(text, letter) in question.options" :key="letter" class="option-row" :class="{ selected: listeningAnswers[String(question.q_no)] === letter }">
                <input type="radio" :disabled="moduleRemaining === 0" :name="`l-${question.q_no}`" :checked="listeningAnswers[String(question.q_no)] === letter" @change="answerListening(question.q_no, String(letter))">
                <b>{{ letter }}</b><span>{{ text }}</span>
              </label>
            </div>
          </template>
          <div v-else class="preview-area">
            <nav class="listening-pages" aria-label="选择预览内容">
              <button v-for="(name, key) in { banked_cloze: '选词填空', paragraph_matching: '长篇匹配', careful_reading: '仔细阅读', translation: '翻译' }"
                :key="key" :aria-pressed="key === previewPart" @click="previewPart = key">{{ name }}</button>
            </nav>
            <ExamReadingPaper v-if="previewSection" :key="previewSection.id" :section="previewSection"
              :data-ink-section="previewSection.type" :answers="{}" :disabled="true" />
            <article v-else-if="exam.translation_preview" class="translation-preview">
              <h3>Translation</h3><p data-ink="translation">{{ exam.translation_preview.prompt }}</p>
            </article>
          </div>
        </section>

        <section v-else-if="phase === 'transition'" class="paper-card transition-card">
          <div class="transition-icon">✓</div>
          <h2>听力已收卷并锁定</h2>
          <p><strong>{{ moduleRemaining }} 秒</strong>后进入阅读。</p>
          <button class="primary-btn" @click="enterReadingNow">立即进入阅读</button>
        </section>

        <section v-else-if="phase === 'reading' && exam.reading" class="paper-card reading-card">
          <div class="section-heading">
            <div><span>PART III & IV</span><h2>Reading & Translation</h2></div>
          </div>
          <div class="reading-tabs" role="group" aria-label="阅读与翻译题型">
            <button v-for="part in readingParts" :key="part.key" :class="{ active: activePart.key === part.key }"
              :aria-pressed="activePart.key === part.key" :disabled="moduleRemaining === 0" @click="selectPart(part)">
              {{ part.name }}<strong>{{ softTime(partRemaining(part)) }}</strong>
            </button>
          </div>
          <p v-if="moduleRemaining === 0" role="status">整场作答已结束，正在同步成绩。</p>
          <ExamReadingPaper v-else-if="activeSection" :key="activePart.key" :section="activeSection"
            :data-ink-section="activeSection.type" :data-ink-offset="activePart.key === 'careful_two' ? 1 : 0"
            :answers="readingAnswers" :focus="focus" :disabled="moduleRemaining === 0"
            @focus-question="selectQuestion" @answer="answerReading" />
          <div v-else-if="focus === 'translation'" class="translation-work">
            <div class="instructions" data-ink="translation-instruction">{{ exam.source === 'real' ? 'Translate the following passage from Chinese into English.' : exam.reading.translation.instruction }}</div>
            <article class="translation-source" data-ink="translation">{{ exam.reading.translation.prompt }}</article>
            <textarea v-model="translationAnswer" :disabled="moduleRemaining === 0" maxlength="30000" @input="queueSave(500)" class="answer-editor translation-editor" placeholder="Write your English translation here…"></textarea>
          </div>
        </section>

        <section v-else-if="phase === 'completed' && exam.result" class="paper-card result-card">
          <h2>考试结束，试卷已提交</h2>
          <p>客观题答对题数，不折算官方成绩。</p>
          <div class="result-grid">
            <div><span>听力</span><strong>{{ exam.result.listening.correct }} / {{ exam.result.listening.total }}</strong></div>
            <div><span>阅读</span><strong>{{ exam.result.reading.correct }} / {{ exam.result.reading.total }}</strong></div>
            <div><span>作文词数</span><strong>{{ exam.result.writing_word_count }}</strong></div>
            <div><span>翻译词数</span><strong>{{ exam.result.translation_word_count }}</strong></div>
          </div>
          <TeachingExplanation v-if="activeMethod" question="回想一下，哪道题让你在两个选项之间犹豫了最久？"
            :text="exam.result.listening.correct * exam.result.reading.total < exam.result.reading.correct * exam.result.listening.total
              ? '先复盘听力。重听最犹豫的那道题，记下决定答案的转折词。再对照解析，找出选项里的同义表达。'
              : '先复盘阅读。选一道犹豫过的题，把题干里的限定词与原文逐一对照。再检查干扰项有没有扩大范围。'" />
          <RetrievalSources :items="exam.references" />
          <ExamReview :key="exam.id" :exam="exam" />
        </section>
      </main>
    </div>
  </div>
</template>

<style scoped src="./examDesk.css"></style>
<style scoped>
.exam-shell :deep(.matching-help) { display: none }
</style>
