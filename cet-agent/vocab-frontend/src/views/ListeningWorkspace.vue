<script setup lang="ts">
import TeachingExplanation from '@/components/TeachingExplanation.vue'
import { globalStyle, methodFor } from '@/composables/teaching'
import { listeningPreview, listeningReview } from '@/utils/listeningMethod'
import type { QuestionReview } from '@/utils/readingListeningReview'
import { computed, nextTick, onActivated, onDeactivated, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { bookFromLevel, type CetLevel } from '@/composables/vocabSession'
import { trackLearning } from '@/utils/learningTrail'
import { activityKey, freshMaterial, trainingQuery } from '@/utils/trainingTarget'
import { listeningSections } from '@/utils/listeningSections'
import LearningModel from '@/components/LearningModel.vue'
import CampusScene from '@/components/CampusScene.vue'
import GenerateListeningDialog from '@/components/GenerateListeningDialog.vue'
import {
  audioUrl,
  deleteGenerated,
  fetchGenerated,
  fetchPassage,
  fetchSet,
  fetchSets,
  fetchTags,
  regenerateAnalysis,
  regenerateAudio,
  SECTION_ICON,
  SECTION_LABEL,
  streamTutorChat,
  type AnalysisEntry,
  type ExamSetDto,
  type ExamSetSummary,
  type Level,
  type PassageDto,
  type QuestionDto,
  type Section,
  type TagAggregate,
  type TutorChatMessage,
} from '@/api/listening'

import ListeningStudy from '@/components/ListeningStudy.vue'
import { subtitleSentences, sentenceClip } from '@/utils/listeningSubtitles'
import ListeningCoach from '@/components/ListeningCoach.vue'
import { attemptHistory, submitAttempt, revealAttempt, locateQuestionEvidence, type QuestionEvidence, type EvidenceSpan, type Attempt, type Submission } from '@/api/listeningPractice'

type Source = 'exam' | 'ai'
const props = defineProps<{ level: CetLevel }>()
const target = trainingQuery()
const targetMessage = ref('')
const detail = ref<HTMLElement>()
const book = computed(() => bookFromLevel(props.level))
const SECTIONS = computed<readonly Section[]>(() => listeningSections[book.value])

// Some imported CET-6 papers label lectures separately from recordings.
function sectionGroup(section: Section) {
  return section === 'lecture' ? 'recording' : section
}

function matchesLevel(p: PassageDto) {
  return p.level === book.value && SECTIONS.value.includes(sectionGroup(p.section))
}

const lastAudioKey = 'cet-listening-last-v1:' + props.level
if (!target.has('passage') && !target.has('fresh') && !target.has('attempt')) {
  try {
    const id = Number(localStorage.getItem(lastAudioKey))
    if (Number.isSafeInteger(id) && id > 0) {
      target.set('passage',String(id))
      target.set('source','ai')
    }
  } catch { /* still load the list */ }
}
const activeSource = ref<Source>('exam')
const sets = ref<ExamSetSummary[]>([])
const tags = ref<TagAggregate[]>([])
const activeSet = ref<ExamSetDto | null>(null)
const generatedPassages = ref<PassageDto[]>([])
const activePassage = ref<PassageDto | null>(null)
const sectionFilter = ref<Section | 'all'>('all')
const tagFilter = ref<Set<string>>(new Set())
const showGenerateDialog = ref(false)
// Exam-simulation defaults: only options are visible without a click.
// Question stems and transcript are "audio-only" in a real exam, so they
// share one toggle. Answers stay behind their own toggle.
const showScript = ref(false)
const showAnswers = ref(false)

const visibleSets = computed(() =>
  sets.value.filter(s => s.level === book.value).sort((a, b) => a.set_no - b.set_no),
)

const sourcePassages = computed<PassageDto[]>(() => {
  if (activeSource.value === 'exam') return activeSet.value?.passages ?? []
  return generatedPassages.value
})

const filteredPassages = computed<PassageDto[]>(() =>
  sourcePassages.value.filter(p => {
    if (sectionFilter.value !== 'all' && sectionGroup(p.section) !== sectionFilter.value) return false
    if (tagFilter.value.size > 0 && !p.tags.some(t => tagFilter.value.has(t))) return false
    return true
  }),
)

// For real-exam side use the DB-side aggregation. For AI side count tags on
// the client from generatedPassages so the chip row reflects what's actually
// in the current AI list.
const visibleTags = computed<{ tag: string; count: number }[]>(() => {
  if (activeSource.value === 'exam') {
    return tags.value
      .filter(t => (book.value === 'cet4' ? t.cet4 : t.cet6) > 0)
      .map(t => ({ tag: t.tag, count: book.value === 'cet4' ? t.cet4 : t.cet6 }))
  }
  const counts = new Map<string, number>()
  for (const p of sourcePassages.value) {
    for (const t of p.tags) counts.set(t, (counts.get(t) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
})

const audioRef = ref<HTMLAudioElement | null>(null)
const audioRevision = ref(0)
const segmentAudioRef = ref<HTMLAudioElement | null>(null)
const playingSegment = ref<number | null>(null)
const mainPlaying = ref(false)
const activeSubtitle = ref<{ start: number; end: number } | null>(null)
const listeningNow = computed(() => mainPlaying.value || !!activeSubtitle.value)
watch(activePassage, () => { mainPlaying.value = false })
const subtitleFollowing = ref(false)
const subtitlePlaybackKind = ref<'clip' | 'speech' | ''>('')
let pendingSubtitle: { start: number; end: number } | null = null
let subtitleTicket = 0
let currentUtterance: SpeechSynthesisUtterance | null = null
const audioNow = ref(0)  // currentTime in seconds, for the on-screen readout

function resetReveal() {
  showScript.value = false
  showAnswers.value = false
}

// Segment playback: when the passage has been sliced (audio_start_sec set),
// jump the audio element to that offset and stop at audio_end_sec. Falls back
// to whole-file playback when null.
function applyAudioRange() {
  const el = audioRef.value
  const p = activePassage.value
  if (!el || !p) return
  if (p.audio_start_sec == null) return
  try {
    el.pause()
    el.currentTime = p.audio_start_sec
  } catch {
    // Some browsers throw if metadata isn't loaded yet; the loadedmetadata
    // handler below re-applies after the mp3 has been probed.
  }
}

function onAudioTimeUpdate() {
  const el = audioRef.value
  if (!el) return
  audioNow.value = el.currentTime
  const p = activePassage.value
  if (!p || p.audio_end_sec == null) return
  if (el.currentTime >= p.audio_end_sec) {
    // Seeking here emits another timeupdate and can repeatedly re-enter this
    // handler at the boundary. Leave the stopped playhead where it is.
    if (!el.paused) el.pause()
  }
}

function playSegment(index: number, url: string, range: { start: number; end: number } | null = null, follow = false) {
  const el = segmentAudioRef.value
  if (!el) return
  if (playingSegment.value === index && !el.paused) { stopPlayback(); return }
  stopPlayback()
  const ticket = subtitleTicket
  subtitleFollowing.value = follow
  subtitlePlaybackKind.value = 'clip'
  pendingSubtitle = range
  replayCount.value++
  el.playbackRate = speechRate.value
  el.src = url
  playingSegment.value = index
  void el.play().catch(() => {
    if (ticket !== subtitleTicket) return
    stopPlayback()
    ElMessage.error('句级录音播放失败，请重试或使用原音播放器')
  })
}
function onSegmentPlaying() { if (playingSegment.value !== null) activeSubtitle.value = pendingSubtitle }
function onSegmentPause() { if (segmentAudioRef.value?.paused) activeSubtitle.value = null }
function onSegmentError() {
  if (playingSegment.value === null) return
  stopPlayback()
  ElMessage.error('句级录音播放失败，请重试或使用原音播放器')
}
let intensiveId = activityKey()
let lastCompleted = -1
function continueSubtitle(offset: number | undefined) {
  if (offset === undefined || !activePassage.value || !showScript.value) return
  const rows = subtitleSentences(activePassage.value.transcript)
  const current = rows.findIndex(row => row.start === offset)
  const next = current >= 0 ? rows[current + 1] : undefined
  if (current >= 0 && current !== lastCompleted) {
    lastCompleted = current
    const p = activePassage.value
    const finished = !next && subtitleFollowing.value
    trackLearning('listening', finished ? 'complete' : 'checkpoint', p.level, {
      source: p.is_generated ? 'ai' : 'exam', activity_id: intensiveId, mode: 'intensive',
      material_id: p.id, assisted: true, skill: 'audio_text_gap',
      index: next ? current + 1 : current, total: rows.length,
    })
  }
  if (!subtitleFollowing.value) return
  if (next) replayEvidence(next.text, next.start, true)
  else { subtitleFollowing.value = false; subtitlePlaybackKind.value = ''; playbackNotice.value = '逐句跟听已完成' }
}
function onSegmentEnded() {
  const offset = pendingSubtitle?.start
  playingSegment.value = null
  pendingSubtitle = null
  activeSubtitle.value = null
  continueSubtitle(offset)
}
function stopSegmentAudio() {
  subtitleTicket++
  segmentAudioRef.value?.pause()
  playingSegment.value = null
  activeSubtitle.value = pendingSubtitle = null
  subtitleFollowing.value = false
  subtitlePlaybackKind.value = ''
}
function followSubtitles(offset?: number) {
  const p = activePassage.value
  if (!p || !showScript.value) return
  const rows = subtitleSentences(p.transcript)
  const first = rows.find(row => row.start === offset) || rows[0]
  if (first) {
    if (lastCompleted === rows.length - 1) { intensiveId = activityKey(); lastCompleted = -1 }
    replayEvidence(first.text, first.start, true)
  }
}

let setRequest = 0
async function selectSet(level: Level, setNo: number) {
  const request = ++setRequest
  stopSegmentAudio()
  const dto = await fetchSet(level, setNo)
  if (request !== setRequest || (dto.level && dto.level !== book.value)) return
  activeSet.value = { ...dto, passages: dto.passages.filter(matchesLevel) }
  if (activeSource.value !== 'exam') return
  activePassage.value = activeSet.value.passages[0] ?? null
  resetReveal()
}

function selectPassage(p: PassageDto) {
  targetMessage.value = ''
  if (activePassage.value === p) return
  stopSegmentAudio()
  activePassage.value = p
  resetReveal()
  // Wait for the reactive audio src update to flush, then seek.
  requestAnimationFrame(applyAudioRange)
}

function toggleTag(tag: string) {
  const next = new Set(tagFilter.value)
  if (next.has(tag)) next.delete(tag)
  else next.add(tag)
  tagFilter.value = next
}

function clearTags() {
  tagFilter.value = new Set()
}

async function loadGenerated() {
  try {
    const items = await fetchGenerated({ level: book.value, limit: 200 })
    const existing = new Set(generatedPassages.value.map(p => p.id))
    generatedPassages.value.push(...items.filter(p => matchesLevel(p) && !existing.has(p.id)))
    if (activeSource.value === 'ai' && !activePassage.value) {
      activePassage.value = sourcePassages.value[0] ?? null
    }
  } catch (e) {
    console.warn('[listening] load generated failed', e)
  }
}

function setSource(s: Source) {
  if (activeSource.value === s) return
  activeSource.value = s
  if (s === 'exam') {
    try { localStorage.removeItem(lastAudioKey) } catch {}
  }
  stopSegmentAudio()
  sectionFilter.value = 'all'
  tagFilter.value = new Set()
  resetReveal()
  activePassage.value = sourcePassages.value[0] ?? null
}

watch(activePassage, p => {
  if (!p?.is_generated || !matchesLevel(p)) return
  try { localStorage.setItem(lastAudioKey, String(p.id)) } catch {}
})

function onGenerated(p: PassageDto) {
  if (!matchesLevel(p)) return
  stopSegmentAudio()
  generatedPassages.value = [p, ...generatedPassages.value]
  if (activeSource.value !== 'ai') setSource('ai')
  activePassage.value = p
  resetReveal()
}

const regeneratingAudio = ref(false)
const regeneratingAnalysisFlag = ref(false)

// --- 解析对话面板 ---
type Letter = 'A' | 'B' | 'C' | 'D'
type ChatMsg = { role: 'user' | 'assistant'; content: string }

const panelOpen = ref(false)
const panelInput = ref('')
const panelSending = ref(false)
const panelChatMessages = ref<ChatMsg[]>([])
const panelBodyRef = ref<HTMLElement | null>(null)
// per-q_no scroll target refs; template callback ref writes into this map
const panelSeedRefs = reactive<Record<number, HTMLElement | null>>({})
function setPanelSeedRef(q_no: number, el: unknown) {
  panelSeedRefs[q_no] = (el as HTMLElement | null) ?? null
}

// 用户点选每题答案: {q_no: 'A'|'B'|'C'|'D'}
const selectedAnswers = ref<Record<number, Letter>>({})
// 高亮 transcript 里的哪个句子; 由错答触发
const highlightedEvidence = ref<string | null>(null)
// 结果仅在提交后展示。


const studyRef = ref<InstanceType<typeof ListeningStudy> | null>(null)
const evidenceByQuestion = ref<Record<number, QuestionEvidence & { method: string }>>({})
const evidenceRanges = ref<{ start: number; end: number }[]>([])
const locatingQuestion = ref<number | null>(null)
const focusedQuestion = ref<number | null>(null)
const coachRef = ref<InstanceType<typeof ListeningCoach> | null>(null)
const revealing = ref(false)
const result = ref<Attempt | null>(null)
const listeningMethod = computed(() => methodFor('听力'))
const evidenceMethod = computed(() => JSON.stringify([
  listeningMethod.value?.id, listeningMethod.value?.version, globalStyle.value?.id, globalStyle.value?.version,
]))
const listeningFeedback = computed(() => {
  const attempt = result.value
  const passage = activePassage.value
  const method = listeningMethod.value
  if (!method || !attempt || !passage || !showAnswers.value || attempt.revealed === false ||
      passage.id !== attempt.passage_id || attempt.source !== (passage.is_generated ? 'ai' : 'exam')) return
  const feedback = new Map<number, QuestionReview>()
  for (const q of passage.questions) {
    const row = attempt.questions.find(item => item.q_no === q.q_no)
    if (!row) continue
    const review = listeningReview(method, q, row, showScript.value ? passage.transcript : '',
      evidenceByQuestion.value[q.q_no], analysisEntryFor(q.q_no))
    if (review) feedback.set(q.q_no, review)
  }
  return feedback.size ? feedback : undefined
})
const history = ref<Attempt[]>([])
const submitting = ref(false)
const playCount = ref(0)
const pauseCount = ref(0)
const replayCount = ref(0)
const speechRate = ref(1)
const scriptViewed = ref(false)
const seenScripts = new Set<string>()
const revealedAttempts = new Set<string>()
const playbackNotice = ref('')
const passageKey = computed(() => activePassage.value
  ? (activePassage.value.is_generated ? 'ai' : 'exam') + ':' + activePassage.value.id : '')
let startedAt = Date.now()
let viewVersion = 0
let pendingSubmission: Submission | null = null
const hasPendingSubmission = ref(false)
const canSubmit = computed(() => !!activePassage.value?.questions.length &&
  activePassage.value.questions.every(q => !!selectedAnswers.value[q.q_no]))
const answeredCount = computed(() => activePassage.value?.questions.filter(q => !!selectedAnswers.value[q.q_no]).length ?? 0)
watch(showScript, value => {
  const p = activePassage.value
  if (!value || !p) return
  if (result.value) {
    // Revealing a prior attempt does not change that submission, but a later
    // retry must not claim a transcript the learner just saw was hidden.
    seenScripts.add(passageKey.value)
    return
  }
  scriptViewed.value = true
  if (seenScripts.has(passageKey.value)) return
  seenScripts.add(passageKey.value)
  trackLearning('listening','hint',p.level,{
    source:p.is_generated?'ai':'exam',material_id:p.id,step:'script',assisted:true,
  })
}, { flush:'sync' })
watch(() => result.value?.revealed !== false && result.value?.id, id => {
  const p = activePassage.value
  if (!id || !p || revealedAttempts.has(id)) return
  revealedAttempts.add(id)
  trackLearning('listening','hint',p.level,{
    source:p.is_generated?'ai':'exam',activity_id:id,material_id:p.id,step:'revealed',assisted:true,
  })
})
watch(speechRate, value => {
  if (audioRef.value) audioRef.value.playbackRate = value
  if (segmentAudioRef.value) segmentAudioRef.value.playbackRate = value
})
watch(() => result.value?.id, () => {
  evidenceByQuestion.value = {}
  evidenceRanges.value = []
  locatingQuestion.value = null
  focusedQuestion.value = null
})
function isWrongQuestion(qNo: number) {
  return result.value?.revealed !== false && result.value?.questions.some(q => q.q_no === qNo && q.is_correct === false)
}
async function focusLocated(evidence: QuestionEvidence, index = 0) {
  const span = evidence.spans[index]
  if (!span) return false
  const key = passageKey.value
  const attemptId = result.value?.id
  showScript.value = true
  highlightedEvidence.value = span.text
  evidenceRanges.value = evidence.spans.map(item => ({ start: item.start, end: item.end }))
  focusedQuestion.value = evidence.q_no
  await nextTick()
  if (passageKey.value !== key || result.value?.id !== attemptId) return false
  await studyRef.value?.focusEvidence?.(span.start)
  return true
}
async function locateQuestion(qNo: number) {
  const attempt = result.value
  if (!attempt || attempt.revealed === false || locatingQuestion.value !== null) return
  const cached = evidenceByQuestion.value[qNo]
  const method = evidenceMethod.value
  if (cached && (cached.origin === 'existing_analysis' || cached.method === method)) { await focusLocated(cached); return }
  const mine = viewVersion
  locatingQuestion.value = qNo
  try {
    const evidence = await locateQuestionEvidence(attempt.id, qNo)
    if (mine !== viewVersion || result.value?.id !== attempt.id || evidence.q_no !== qNo) return
    evidenceByQuestion.value = { ...evidenceByQuestion.value, [qNo]: { ...evidence, method } }
    await focusLocated(evidence)
  } catch (e) {
    if (mine === viewVersion && result.value?.id === attempt.id) ElMessage.error(String(e))
  } finally {
    if (mine === viewVersion && result.value?.id === attempt.id) locatingQuestion.value = null
  }
}
async function playLocated(evidence: QuestionEvidence, index: number) {
  if (!await focusLocated(evidence, index)) return
  const span: EvidenceSpan = evidence.spans[index]
  if (span.audio.kind === 'clip') {
    playSegment(span.audio.index, span.audio.url, { start: span.start, end: span.end })
    playbackNotice.value = '正在播放关键句对应录音'
  } else {
    speakEvidence(span.text, { start: span.start, end: span.end })
  }
}
function answerFor(q: QuestionDto): Letter | null {
  if (result.value?.revealed === false) return null
  return result.value?.questions.find(item => item.q_no === q.q_no)?.answer ?? null
}
async function loadHistory() {
  const p = activePassage.value
  if (!p) return
  const mine = viewVersion
  try {
    const rows = await attemptHistory(p.is_generated ? 'ai' : 'exam', p.id)
    if (mine === viewVersion) {
      history.value = rows
      const attempt = target.get('attempt')
      if (attempt && String(p.id) === target.get('passage') && target.get('fresh') !== '1' &&
          (target.get('source') === 'ai') === !!p.is_generated && !result.value && !submitting.value &&
          !answeredCount.value && !playCount.value && !showScript.value) {
        const item = rows.find(row => row.id === attempt)
        if (item) viewAttempt(item)
        else targetMessage.value = '未找到历史作答，可以重新练习。'
        target.delete('attempt')
      }
    }
  } catch (e) { if (mine === viewVersion) ElMessage.error('历史记录加载失败，可稍后重试') }
}
function viewAttempt(item: Attempt) {
  if (submitting.value) return
  result.value = item
  selectedAnswers.value = Object.fromEntries(item.questions.map(q => [q.q_no, q.user_answer]))
  showAnswers.value = item.revealed !== false
  showScript.value = item.revealed !== false
  panelOpen.value = false
  highlightedEvidence.value = null
  if (activePassage.value && item.analysis) activePassage.value.analysis = item.analysis
}
function restartPractice() {
  viewVersion++
  revealing.value = false
  stopPlayback()
  result.value = null
  selectedAnswers.value = {}
  pendingSubmission = null
  hasPendingSubmission.value = false
  startedAt = Date.now()
  playCount.value = pauseCount.value = replayCount.value = 0
  scriptViewed.value = seenScripts.has(passageKey.value)
  panelOpen.value = false
  highlightedEvidence.value = null
  resetReveal()
}
async function submitPractice() {
  const p = activePassage.value
  if (!p || submitting.value || result.value || !canSubmit.value) return
  submitting.value = true
  const mine = viewVersion
  pendingSubmission ??= {
    id: activityKey(), source: p.is_generated ? 'ai' : 'exam', passage_id: p.id,
    answers: { ...selectedAnswers.value }, duration_ms: Math.min(Date.now() - startedAt, 86400000),
    play_count: playCount.value, pause_count: pauseCount.value, replay_count: replayCount.value,
    speech_rate: speechRate.value, script_viewed: scriptViewed.value,
  }
  hasPendingSubmission.value = true
  try {
    const saved = await submitAttempt(pendingSubmission)
    if (mine !== viewVersion) return
    result.value = saved
    showAnswers.value = saved.revealed !== false
    if (saved.revealed === false) showScript.value = false
    history.value = [saved, ...history.value.filter(item => item.id !== saved.id)]
    if (saved.analysis) p.analysis = saved.analysis
    const wrong = saved.questions.find(q => q.is_correct === false)
    if (wrong && p.is_generated && saved.revealed !== false) await onWrongAnswer(wrong.q_no)
    if (mine !== viewVersion) return
    pendingSubmission = null
    hasPendingSubmission.value = false
  } catch (e) {
    if (mine === viewVersion) ElMessage.error(String(e) + '；可以重试提交或重新作答')
  } finally { if (mine === viewVersion) submitting.value = false }
}
async function revealAnswers() {
  const attempt = result.value
  if (!attempt || revealing.value) return
  if (attempt.revealed !== false) { showAnswers.value = !showAnswers.value; return }
  const mine = viewVersion
  revealing.value = true
  try {
    const updated = await revealAttempt(attempt.id)
    if (mine !== viewVersion || result.value?.id !== attempt.id) return
    result.value = updated
    history.value = history.value.map(item => item.id === updated.id ? updated : item)
    showAnswers.value = true
    if (activePassage.value && updated.analysis) activePassage.value.analysis = updated.analysis
    const wrong = updated.questions.find(q => q.is_correct === false)
    if (wrong && activePassage.value?.is_generated) await onWrongAnswer(wrong.q_no)
  } catch (e) { if (mine === viewVersion) ElMessage.error(String(e)) }
  finally { if (mine === viewVersion) revealing.value = false }
}
function stopPlayback() {
  mainPlaying.value = false
  coachRef.value?.stop()
  audioRef.value?.pause()
  stopSegmentAudio()
  if (currentUtterance) window.speechSynthesis?.cancel()
  currentUtterance = null
  playbackNotice.value = ''
}
function onMainPlay() {
  coachRef.value?.stop()
  stopSegmentAudio()
  if (currentUtterance) window.speechSynthesis?.cancel()
  playCount.value++
  if (playCount.value > 1) replayCount.value++
  const el = audioRef.value
  const p = activePassage.value
  if (el && p) {
    el.playbackRate = speechRate.value
    // Only an explicit play action restarts a completed passage. Also keep
    // native controls from starting outside the selected exam segment.
    const start = p.audio_start_sec ?? 0
    if (el.currentTime < start || (p.audio_end_sec != null && el.currentTime >= p.audio_end_sec)) {
      el.currentTime = start
    }
  }
}
function replayEvidence(text: string, offset?: number, follow = false) {
  if (!follow && offset !== undefined && focusedQuestion.value !== null) {
    const evidence = evidenceByQuestion.value[focusedQuestion.value]
    const index = evidence?.spans.findIndex(span => span.start === offset) ?? -1
    if (evidence && index >= 0) { void playLocated(evidence, index); return }
  }
  const p = activePassage.value
  if (!p) return
  highlightedEvidence.value = text
  evidenceRanges.value = []
  focusedQuestion.value = null
  const rows = subtitleSentences(p.transcript)
  const candidates = rows.filter(row => row.text === text)
  const row = offset === undefined ? (candidates.length === 1 ? candidates[0] : undefined) : rows.find(row => row.start === offset && row.text === text)
  const range = row ? { start: row.start, end: row.end } : null
  const clip = row ? sentenceClip(p, row.start) : undefined
  if (clip) {
    playSegment(clip.index, clip.url, range, follow)
    playbackNotice.value = '正在播放已有句级录音'
  } else speakEvidence(text, range, follow)
}
function speakEvidence(text: string, range: { start: number; end: number } | null = null, follow = false) {
  stopPlayback()
  if (!('speechSynthesis' in window)) {
    ElMessage.warning('当前浏览器不支持合成朗读，请使用上方原音播放器')
    return
  }
  const ticket = subtitleTicket
  subtitleFollowing.value = follow
  subtitlePlaybackKind.value = 'speech'
  replayCount.value++
  const utterance = new SpeechSynthesisUtterance(text.replace(/^[MW][:：]\s*/, ''))
  currentUtterance = utterance
  utterance.lang = 'en-US'
  utterance.rate = speechRate.value
  utterance.onstart = () => { if (ticket === subtitleTicket) activeSubtitle.value = range }
  utterance.onend = () => {
    if (ticket !== subtitleTicket) return
    activeSubtitle.value = null
    currentUtterance = null
    continueSubtitle(range?.start)
  }
  utterance.onerror = () => {
    if (ticket !== subtitleTicket) return
    activeSubtitle.value = null
    subtitleFollowing.value = false
    currentUtterance = null
    playbackNotice.value = '合成朗读未完成，请重试或使用原音播放器'
  }
  playbackNotice.value = '句级合成朗读'
  try { window.speechSynthesis.speak(utterance) }
  catch { activeSubtitle.value = null; subtitleFollowing.value = false; currentUtterance = null; playbackNotice.value = '合成朗读未完成，请重试或使用原音播放器' }
}
let pausedAt: number | null = null
onDeactivated(() => {
  pausedAt = Date.now()
  showGenerateDialog.value = false
  stopPlayback()
})
onActivated(() => {
  if (pausedAt !== null) startedAt += Date.now() - Math.max(startedAt, pausedAt)
  pausedAt = null
})
onBeforeUnmount(() => { viewVersion++; setRequest++; stopPlayback() })

// 换 passage 时重置所有本地状态
watch(() => passageKey.value, () => {
  intensiveId = activityKey()
  lastCompleted = -1
  viewVersion++
  revealing.value = false
  stopPlayback()
  result.value = null
  history.value = []
  pendingSubmission = null
  hasPendingSubmission.value = false
  startedAt = Date.now()
  playCount.value = 0
  pauseCount.value = 0
  replayCount.value = 0
  scriptViewed.value = seenScripts.has(passageKey.value)
  submitting.value = false
  panelOpen.value = false
  void loadHistory()
  selectedAnswers.value = {}
  highlightedEvidence.value = null
  panelChatMessages.value = []
  panelInput.value = ''
  panelSending.value = false
  regeneratingAnalysisFlag.value = false
})

function analysisEntryFor(q_no: number): AnalysisEntry | undefined {
  return activePassage.value?.analysis?.find(e => e.q_no === q_no)
}

function onSelectAnswer(q: QuestionDto, letter: Letter) {
  if (result.value || submitting.value || pendingSubmission) return
  selectedAnswers.value = { ...selectedAnswers.value, [q.q_no]: letter }
}

async function onWrongAnswer(q_no: number) {
  const entry = analysisEntryFor(q_no)
  if (entry?.evidence) {
    highlightedEvidence.value = entry.evidence
    if (!showScript.value) showScript.value = true  // 让高亮真的能看见
  }
  panelOpen.value = true
  await nextTick()
  const el = panelSeedRefs[q_no]
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

async function scrollPanelToBottom() {
  await nextTick()
  const el = panelBodyRef.value
  if (el) el.scrollTop = el.scrollHeight
}

async function sendChat() {
  const msg = panelInput.value.trim()
  const p = activePassage.value
  if (!msg || panelSending.value || !p?.is_generated) return
  panelInput.value = ''
  panelChatMessages.value.push({ role: 'user', content: msg })
  panelChatMessages.value.push({ role: 'assistant', content: '' })
  const mine = viewVersion
  const asstIdx = panelChatMessages.value.length - 1
  panelSending.value = true
  void scrollPanelToBottom()
  try {
    // history 只带对话轮, seed 分析不算历史
    const history: TutorChatMessage[] = panelChatMessages.value
      .slice(0, -2)
      .map(m => ({ role: m.role, content: m.content }))
    for await (const evt of streamTutorChat(p.id, msg, history)) {
      if (mine !== viewVersion) return
      if (evt.type === 'text') {
        panelChatMessages.value[asstIdx].content += evt.delta
        void scrollPanelToBottom()
      } else if (evt.type === 'error') {
        panelChatMessages.value[asstIdx].content = `[出错] ${evt.message}`
        break
      } else if (evt.type === 'done') {
        break
      }
    }
    if (!panelChatMessages.value[asstIdx].content) {
      panelChatMessages.value[asstIdx].content = '(空回复)'
    }
  } catch (e: any) {
    if (mine !== viewVersion) return
    panelChatMessages.value[asstIdx].content = `[出错] ${e?.message || e}`
  } finally {
    if (mine === viewVersion) panelSending.value = false
    void scrollPanelToBottom()
  }
}

async function onRegenerateAnalysis() {
  const p = activePassage.value
  if (!p?.is_generated || regeneratingAnalysisFlag.value) return
  regeneratingAnalysisFlag.value = true
  try {
    const updated = await regenerateAnalysis(p.id)
    const idx = generatedPassages.value.findIndex(x => x.id === p.id)
    if (idx >= 0) generatedPassages.value.splice(idx, 1, updated)
    if (activePassage.value?.is_generated && activePassage.value.id === p.id) {
      activePassage.value = { ...updated, analysis: updated.analysis ?? p.analysis }
    }
    ElMessage.success('解析已生成')
  } catch (e: any) {
    ElMessage.error(`解析生成失败：${e?.message || e}`)
  } finally {
    regeneratingAnalysisFlag.value = false
  }
}

async function onRegenerateAudio() {
  const p = activePassage.value
  if (!p || !p.is_generated || regeneratingAudio.value) return
  regeneratingAudio.value = true
  try {
    const updated = await regenerateAudio(p.id)
    // 同步替换列表 + 当前详情, 保留其他字段
    const idx = generatedPassages.value.findIndex(x => x.id === p.id)
    if (idx >= 0) generatedPassages.value.splice(idx, 1, updated)
    if (activePassage.value?.is_generated && activePassage.value.id === p.id) {
      activePassage.value = { ...updated, analysis: updated.analysis ?? p.analysis }
      if (updated.has_audio) {
        stopPlayback()
        audioRevision.value++
      }
    }
    ElMessage.success(updated.has_audio ? '音频生成成功' : '生成完成但文件缺失')
  } catch (e: any) {
    ElMessage.error(`音频生成失败：${e?.message || e}`)
  } finally {
    regeneratingAudio.value = false
  }
}

async function onDeleteActive() {
  const p = activePassage.value
  if (!p || !p.is_generated) return
  try {
    await ElMessageBox.confirm('删除这道生成题？此操作不可撤销。', '确认删除', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  try {
    await deleteGenerated(p.id)
    generatedPassages.value = generatedPassages.value.filter(x => x.id !== p.id)
    activePassage.value = sourcePassages.value[0] ?? null
    ElMessage.success('已删除')
  } catch (e: any) {
    ElMessage.error(`删除失败：${e?.message || e}`)
  }
}

async function loadInitial() {
  try {
    const [s, t] = await Promise.all([fetchSets(), fetchTags()])
    sets.value = s
    tags.value = t
    const first = s.find(x => x.level === book.value)
    if (first) await selectSet(first.level, first.set_no)
  } catch (e) {
    console.warn('[listening] initial load failed', e)
  }
}

async function openTarget() {
  const fresh = target.get('fresh') === '1'
  if ((!fresh && !target.has('passage')) || mainPlaying.value || answeredCount.value || result.value) return
  const mine = viewVersion
  try {
    const chosen = fresh ? await freshMaterial(book.value, 'listening', target.get('type')) : {
      material_id: Number(target.get('passage')), source: target.get('source') === 'ai' ? 'ai' : 'exam'
    }
    const id = chosen.material_id
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('未找到这段听力，请重新选题。')
    const ai = chosen.source === 'ai'
    const p = ai ? generatedPassages.value.find(p => p.id === id) :
      activeSet.value?.passages.find(p => p.id === id) ?? await fetchPassage(id)
    if (mine !== viewVersion || mainPlaying.value || answeredCount.value || result.value) return
    if (!p || !matchesLevel(p) || p.id !== id) throw new Error('听力材料已失效或级别不匹配，请重新选题。')
    if (!ai && p.set_no !== activeSet.value?.set_no) await selectSet(p.level, p.set_no)
    setSource(ai ? 'ai' : 'exam')
    selectPassage(sourcePassages.value.find(item => item.id === id) ?? p)
    await nextTick()
    if (pausedAt !== null) return
    detail.value?.scrollIntoView?.({ block: 'start' })
    if (!fresh && !target.has('attempt') && target.has('index')) {
      const index = Number(target.get('index'))
      const part = subtitleSentences(p.transcript)[index]
      if (!part) { targetMessage.value = '句子已更新，请从播放器重新开始。'; return }
      showScript.value = true
      await nextTick()
      await studyRef.value?.focusEvidence(part.start)
    }
  } catch (e) {
    targetMessage.value = e instanceof Error ? e.message : '未能打开听力任务，可手动选择。'
  }
}
onMounted(async () => {
  await Promise.all([loadInitial(), loadGenerated()])
  await openTarget()
})
</script>

<template>
  <div class="lis-shell">
    <div class="lis-workspace">
    <CampusScene scene="sound" :playing="listeningNow">
      <h1>听力训练与精听</h1>
    </CampusScene>
    <p v-if="targetMessage" role="status" class="lis-playback-notice">{{ targetMessage }}</p>
    <div class="lis-toolbar">
      <div class="lis-toolbar-row lis-source-row">
        <div class="lis-source-tabs">
          <button
            class="lis-source-tab"
            :class="{ active: activeSource === 'exam' }"
            :aria-pressed="activeSource === 'exam'"
            @click="setSource('exam')"
          >真题</button>
          <button
            class="lis-source-tab"
            :class="{ active: activeSource === 'ai' }"
            :aria-pressed="activeSource === 'ai'"
            @click="setSource('ai')"
          >
            AI 生成
            <span v-if="generatedPassages.length"
                  class="lis-source-count">
              {{ generatedPassages.length }}
            </span>
          </button>
        </div>
        <button
          v-if="activeSource === 'ai'"
          class="lis-source-cta"
          @click="showGenerateDialog = true"
        >+ 生成新题</button>
      </div>
      <div class="lis-toolbar-row" v-if="activeSource === 'exam'">
        <div class="lis-set-tabs">
          <button
            v-for="s in visibleSets"
            :key="`${s.level}-${s.set_no}`"
            class="lis-set-tab"
            :class="{ active: activeSet?.set_no === s.set_no }"
            @click="selectSet(s.level, s.set_no)"
          >
            {{ s.exam_year }}.{{ String(s.exam_month).padStart(2, '0') }} 第 {{ s.set_no }} 套
            <span class="lis-set-count">{{ s.passage_count }}</span>
          </button>
          <span v-if="!visibleSets.length" class="lis-hint">暂无 {{ book === 'cet4' ? 'CET-4' : 'CET-6' }} 数据</span>
        </div>
      </div>
      <div class="lis-toolbar-row">
        <button
          class="lis-chip"
          :class="{ active: sectionFilter === 'all' }"
          @click="sectionFilter = 'all'"
        >全部</button>
        <button
          v-for="sec in SECTIONS"
          :key="sec"
          class="lis-chip"
          :class="{ active: sectionFilter === sec }"
          @click="sectionFilter = sec"
        >{{ SECTION_ICON[sec] }} {{ SECTION_LABEL[sec] }}</button>
      </div>
      <div class="lis-toolbar-row" v-if="visibleTags.length">
        <span class="lis-tag-label">主题</span>
        <button
          v-for="t in visibleTags"
          :key="t.tag"
          class="lis-chip lis-tag-chip"
          :class="{ active: tagFilter.has(t.tag) }"
          @click="toggleTag(t.tag)"
        >
          {{ t.tag }}
          <span class="lis-tag-count">{{ t.count }}</span>
        </button>
        <button v-if="tagFilter.size" class="lis-chip lis-chip-ghost" @click="clearTags">清空</button>
      </div>
    </div>
    <main class="lis-main">
      <aside class="lis-sidebar">
        <div class="lis-library-heading"><strong>练习材料</strong><span>{{ filteredPassages.length }} 段</span></div>
        <div v-if="!filteredPassages.length" class="lis-empty">当前筛选下没有段落</div>
        <button
          v-for="p in filteredPassages"
          :key="p.id"
          class="lis-passage-item"
          :class="{ active: activePassage?.id === p.id }"
          @click="selectPassage(p)"
        >
          <div class="lis-passage-head">
            <span class="lis-passage-icon">{{ SECTION_ICON[p.section] }}</span>
            <span class="lis-passage-title">{{ SECTION_LABEL[p.section] }} {{ p.index_in_section }}</span>
            <span v-if="p.speakers === 'dual'" class="lis-speaker-badge">M/W</span>
          </div>
          <div v-if="p.tags.length" class="lis-passage-tags">
            <span v-for="tag in p.tags" :key="tag" class="lis-mini-tag">{{ tag }}</span>
          </div>
          <span class="lis-passage-meta">{{ p.questions.length }} 道题 · {{ p.speakers === 'dual' ? '双人对话' : '独白录音' }}</span>
        </button>
      </aside>
      <section class="lis-detail" ref="detail" v-if="activePassage" style="scroll-margin-top:calc(var(--cet-nav-h) + 12px)">
        <header class="lis-detail-head">
          <h2>
            {{ SECTION_ICON[activePassage.section] }}
            {{ SECTION_LABEL[activePassage.section] }} {{ activePassage.index_in_section }}
          </h2>
          <div v-if="activePassage.tags.length" class="lis-detail-tags">
            <span v-for="tag in activePassage.tags" :key="tag" class="lis-mini-tag">{{ tag }}</span>
          </div>
          <button
            v-if="activePassage.is_generated"
            class="lis-delete-btn"
            title="删除这道生成题"
            @click="onDeleteActive"
          >删除</button>
        </header>
        <div class="lis-player-card">
          <div class="lis-player-heading">
            <LearningModel class="listening-headphone-model" model="listening-headphones" alt="蓝白耳机" interactive compact :active="listeningNow" :energy="listeningNow ? .5 : 0" />
            <strong>听力播放器</strong>
            <span class="lis-player-badge">{{ book === 'cet4' ? 'CET-4' : 'CET-6' }}</span>
          </div>
        <template v-if="!activePassage.is_generated">
          <audio
            ref="audioRef"
            :src="audioUrl(activePassage.id, activePassage.is_generated ? 'ai' : 'exam')"
            controls
            preload="metadata"
            class="lis-audio"
            @play="onMainPlay"
            @playing="mainPlaying = true"
            @waiting="mainPlaying = false"
            @ended="mainPlaying = false"
            @error="mainPlaying = false"
            @pause="mainPlaying = false; pauseCount++"
            @loadedmetadata="applyAudioRange"
            @timeupdate="onAudioTimeUpdate"
          ></audio>
          <p class="lis-audio-hint">
            <span v-if="activePassage.audio_start_sec != null">
              段范围 {{ activePassage.audio_start_sec.toFixed(1) }}s –
              {{ activePassage.audio_end_sec?.toFixed(1) }}s ·
            </span>
            <span v-else class="lis-audio-hint-warn">正在播放完整录音 · </span>
            当前 {{ audioNow.toFixed(1) }}s
          </p>
        </template>
        <template v-else-if="activePassage.has_audio">
          <audio
            :key="audioRevision"
            ref="audioRef"
            :src="audioUrl(activePassage.id, activePassage.is_generated ? 'ai' : 'exam')"
            controls
            preload="metadata"
            class="lis-audio"
            @play="onMainPlay"
            @playing="mainPlaying = true"
            @waiting="mainPlaying = false"
            @ended="mainPlaying = false"
            @error="mainPlaying = false"
            @pause="mainPlaying = false; pauseCount++"
          ></audio>
          <p class="lis-audio-hint lis-ai-hint">
            合成朗读
            <span v-if="activePassage.scene_hint" class="lis-scene-hint">
              · 场景：{{ activePassage.scene_hint }}
            </span>
            <button
              class="lis-audio-regen-btn"
              :disabled="regeneratingAudio"
              @click="onRegenerateAudio"
            >
              {{ regeneratingAudio ? '重新生成中…' : '重新生成音频' }}
            </button>
          </p>
        </template>
        <p v-else class="lis-audio-hint lis-ai-hint">
          AI 生成 ·
          <span v-if="regeneratingAudio">正在合成音频…</span>
          <span v-else>音频未生成</span>
          <span v-if="activePassage.scene_hint" class="lis-scene-hint">
            · 场景：{{ activePassage.scene_hint }}
          </span>
          <button
            class="lis-audio-regen-btn"
            :disabled="regeneratingAudio"
            @click="onRegenerateAudio"
          >
            {{ regeneratingAudio ? '生成中…' : '生成音频' }}
          </button>
        </p>
        <audio ref="segmentAudioRef" preload="none" @playing="onSegmentPlaying" @pause="onSegmentPause" @error="onSegmentError" @ended="onSegmentEnded"></audio>
        <div class="lis-reveal-bar">
          <label>播放倍速
            <select v-model.number="speechRate" aria-label="播放语速">
              <option :value="0.75">0.75×</option><option :value="1">1×</option>
              <option :value="1.25">1.25×</option><option :value="1.5">1.5×</option>
            </select>
          </label>
          <button
            class="lis-reveal-btn"
            :class="{ active: showScript }"
            :disabled="result?.revealed === false"
            @click="showScript = !showScript"
          >
            {{ showScript ? '隐藏原文与题干' : '显示原文与题干' }}
          </button>
          <button
            class="lis-reveal-btn"
            :class="{ active: showAnswers }"
            :disabled="!result || revealing"
            @click="revealAnswers"
          >
            {{ revealing ? '正在揭晓…' : result?.revealed === false ? '跳过诊断，显示答案' : showAnswers ? '隐藏答案' : '显示答案' }}
          </button>
        </div>
        </div>
        <section class="lis-questions">
          <div class="lis-question-section-heading">
            <h3>听音作答</h3><span>{{ result ? '本段已提交' : '已选 ' + answeredCount + ' / ' + activePassage.questions.length + ' 题' }}</span>
          </div>
          <p v-if="!result && listeningMethod?.profile?.before" class="lis-method">
            <strong>{{ listeningMethod.title }}</strong>　{{ listeningMethod.profile.before }}
            {{ listeningPreview(listeningMethod, activePassage.questions) }}
          </p>
          <p v-else-if="listeningFeedback && listeningMethod?.profile?.after" class="lis-method">
            <strong>{{ listeningMethod.title }}</strong>　{{ listeningMethod.profile.after }}
          </p>
          <progress class="lis-answer-progress" :value="answeredCount" :max="activePassage.questions.length || 1" aria-label="本段答题进度"></progress>
          <ol class="lis-question-list">
            <li v-for="q in activePassage.questions" :key="q.id" class="lis-question">
              <div class="lis-question-header">
                <span class="lis-question-no">{{ q.q_no }}.</span>
                <span v-if="showScript" class="lis-question-stem">{{ q.stem }}</span>
                <span v-else class="lis-question-stem lis-question-stem-hidden">听录音作答</span>
              </div>
              <ul class="lis-options">
                <li
                  v-for="letter in (['A','B','C','D'] as const)"
                  :key="letter"
                  class="lis-option"
                  :class="{
                    correct: showAnswers && answerFor(q) === letter,
                    selected: selectedAnswers[q.q_no] === letter,
                    'sel-right': selectedAnswers[q.q_no] === letter && answerFor(q) && letter === answerFor(q),
                    'sel-wrong': selectedAnswers[q.q_no] === letter && answerFor(q) && letter !== answerFor(q),
                    'reveal-right': !!result && !!selectedAnswers[q.q_no] && answerFor(q) === letter && selectedAnswers[q.q_no] !== letter,
                  }"
                  role="button"
                  :aria-pressed="selectedAnswers[q.q_no] === letter"
                  :tabindex="result || submitting || hasPendingSubmission ? -1 : 0"
                  :aria-disabled="!!result || submitting || hasPendingSubmission"
                  @keydown.enter.prevent="onSelectAnswer(q, letter)"
                  @keydown.space.prevent="onSelectAnswer(q, letter)"
                  @click="onSelectAnswer(q, letter)"
                >
                  <span class="lis-option-letter">{{ letter }}</span>
                  <span class="lis-option-text">{{ q.options[letter] }}</span>
                  <span v-if="selectedAnswers[q.q_no] === letter" class="lis-option-selected">✓ 已选</span>
                </li>
              </ul>
              <div v-if="showAnswers && result" class="lis-answer-line">答案：{{ answerFor(q) || '暂无标准答案，本题未计分' }}</div>
              <p v-if="listeningFeedback?.has(q.q_no)" class="lis-method">
                <TeachingExplanation category="听力" phase="after" :show-method="false"
                  :text="listeningFeedback.get(q.q_no)?.text" :question="listeningFeedback.get(q.q_no)?.question ?? '哪一句原声支持这个答案？'" />
              </p>
              <div v-if="isWrongQuestion(q.q_no)" class="lis-question-evidence">
                <button class="lis-reveal-btn" :disabled="locatingQuestion !== null" @click="locateQuestion(q.q_no)">
                  {{ locatingQuestion === q.q_no ? '正在定位…' : '定位关键句' }}
                </button>
                <div v-if="evidenceByQuestion[q.q_no]" class="lis-evidence-card">
                  <p v-if="evidenceByQuestion[q.q_no].origin === 'existing_analysis' || evidenceByQuestion[q.q_no].method === evidenceMethod">
                    AI 辅助定位 · {{ evidenceByQuestion[q.q_no].reason }}
                  </p>
                  <div v-for="(span, index) in evidenceByQuestion[q.q_no].spans" :key="span.sentence_id">
                    <blockquote>{{ span.text }}</blockquote>
                    <button class="lis-reveal-btn" @click="playLocated(evidenceByQuestion[q.q_no], index)">
                      {{ span.audio.kind === 'clip' ? '定位并重听录音' : '定位并朗读关键句（合成）' }}
                    </button>
                  </div>
                </div>
              </div>
            </li>
          </ol>
        </section>
        <div class="lis-practice-actions">
          <button v-if="!result" class="lis-reveal-btn lis-submit-btn" :disabled="!canSubmit || submitting" @click="submitPractice">
            {{ submitting ? '正在保存…' : hasPendingSubmission ? '重试提交' : '提交本段答案' }}
          </button>
          <button v-if="result || hasPendingSubmission" class="lis-reveal-btn" :disabled="submitting" @click="restartPractice">重新作答</button>
          <p v-if="result" role="status">答对 {{ result.correct }} / {{ result.graded }} 题
            <span v-if="result.total !== result.graded">（{{ result.total - result.graded }} 题无标准答案，未计分）</span>
            · {{ result.script_viewed ? '辅助练习（看过原文）' : '听音作答' }} · 已保存
          </p>
        </div>
        <ListeningCoach v-if="result?.coach_available" ref="coachRef" :attempt="result" :show-answers="showAnswers" @reveal="revealAnswers" @stop="stopPlayback" />
        <details class="lis-history" @toggle="loadHistory">
          <summary>本段历史记录（最近 {{ history.length }} 次）</summary>
          <button class="lis-reveal-btn" @click="loadHistory">刷新记录</button>
          <p v-if="!history.length">暂无已提交记录。</p>
          <button v-for="item in history" :key="item.id" class="lis-reveal-btn" :disabled="submitting" @click="viewAttempt(item)">
            {{ new Date(item.created_at).toLocaleString() }} · {{ item.correct }}/{{ item.graded }}
            · {{ item.script_viewed ? '辅助练习' : '听音作答' }} · 查看
          </button>
        </details>
        <p role="status">{{ playbackNotice }}</p>
        <p v-if="focusedQuestion !== null" class="lis-evidence-heading">第 {{ focusedQuestion }} 题的原文依据已高亮</p>
        <ListeningStudy :playback="activeSubtitle" :following="subtitleFollowing" :playback-kind="subtitlePlaybackKind" @follow="followSubtitles" ref="studyRef" :evidence-ranges="evidenceRanges" :passage="activePassage" :enabled="showScript" :evidence="highlightedEvidence" @replay="replayEvidence" @stop="stopPlayback" />

      </section>
      <section class="lis-detail lis-detail-empty" v-else>
        <p v-if="activeSource === 'ai' && !sourcePassages.length">
          暂无 AI 生成题
        </p>
        <p v-else>未选择听力材料</p>
      </section>

      <!-- 解析对话面板: AI 生成题专属, 右侧滑出, handle 常驻 -->
      <aside
        v-if="activePassage && activePassage.is_generated && result && result.revealed !== false"
        class="lis-analysis-panel"
        :class="{ open: panelOpen }"
      >
        <button
          class="lis-panel-handle"
          :title="panelOpen ? '收起解析' : '展开解析'"
          @click="panelOpen = !panelOpen"
        >
          <span class="lis-panel-handle-arrow">{{ panelOpen ? '›' : '‹' }}</span>
          <span class="lis-panel-handle-label">解析</span>
          <span
            v-if="!panelOpen && (activePassage.analysis?.length || panelChatMessages.length)"
            class="lis-panel-handle-dot"
          ></span>
        </button>
        <header class="lis-panel-header">
          <span class="lis-panel-title">题目解析</span>
          <button
            class="lis-panel-regen"
            :disabled="regeneratingAnalysisFlag"
            @click="onRegenerateAnalysis"
          >
            {{ regeneratingAnalysisFlag ? '生成中…' : (activePassage.analysis ? '重新生成' : '生成解析') }}
          </button>
        </header>
        <div ref="panelBodyRef" class="lis-panel-body">
          <div v-if="!activePassage.analysis && !panelChatMessages.length" class="lis-panel-empty">
            <p v-if="regeneratingAnalysisFlag">正在生成分析…</p>
            <p v-else>暂无解析</p>
          </div>
          <template v-if="activePassage.analysis">
            <div
              v-for="entry in activePassage.analysis"
              :key="entry.q_no"
              :ref="el => setPanelSeedRef(entry.q_no, el)"
              class="lis-panel-bubble lis-panel-bubble-seed"
            >
              <div class="lis-panel-seed-head">
                <span class="lis-panel-seed-qno">Q{{ entry.q_no }}</span>
                <span class="lis-panel-seed-answer">
                  正确答案 {{ result.questions.find(x => x.q_no === entry.q_no)?.answer || '?' }}
                </span>
              </div>
              <p class="lis-panel-seed-line">
                <TeachingExplanation category="听力" phase="after" :show-method="false" :text="entry.correct_reason"
                  :question="listeningFeedback?.get(entry.q_no)?.question ?? '哪一句原声支持这个答案？'" />
              </p>
              <p
                v-for="(reason, letter) in entry.distractors"
                :key="letter"
                class="lis-panel-seed-line lis-panel-seed-distractor"
              >
                <strong>{{ letter }}.&nbsp;</strong>{{ reason }}
              </p>
              <p v-if="entry.evidence" class="lis-panel-seed-evidence">
                <span class="lis-panel-seed-evidence-label">原文依据：</span>
                <em>"{{ entry.evidence }}"</em>
                <button class="lis-reveal-btn" :disabled="locatingQuestion !== null" @click="locateQuestion(entry.q_no)">定位关键句</button>
              </p>
            </div>
          </template>
          <div
            v-for="(msg, i) in panelChatMessages"
            :key="`chat-${i}`"
            class="lis-panel-bubble"
            :class="`lis-panel-bubble-${msg.role}`"
          >
            <span v-if="msg.content">{{ msg.content }}</span>
            <span v-else class="lis-panel-typing">…</span>
          </div>
        </div>
        <div class="lis-panel-input-bar">
          <input
            v-model="panelInput"
            class="lis-panel-input"
            type="text"
            placeholder="询问题目或原文"
            :disabled="panelSending"
            @keydown.enter.prevent="sendChat"
          />
          <button
            class="lis-panel-send"
            :disabled="!panelInput.trim() || panelSending"
            @click="sendChat"
          >
            {{ panelSending ? '…' : '发送' }}
          </button>
        </div>
      </aside>
    </main>
    </div>
    <GenerateListeningDialog
      v-model="showGenerateDialog"
      :level="book"
      @created="onGenerated"
    />
  </div>
</template>

<style scoped>
.lis-workspace { max-width: 1120px; margin: 0 auto; padding: 34px 24px 60px; }
.lis-workspace, .lis-workspace * { box-sizing: border-box; }
.lis-hero { display: flex; align-items: center; justify-content: space-between; gap: 24px; margin-bottom: 26px; }
.lis-kicker { color: var(--cet-brand-deep); font-size: 11px; font-weight: 800; letter-spacing: .18em; }
.lis-hero h1 { margin: 8px 0 10px; color: var(--cet-ink); font-size: 29px; font-weight: 700; letter-spacing: -.5px; }
.lis-hero p { margin: 0; color: var(--cet-muted); font-size: 13px; line-height: 1.8; }
.lis-library-heading { display: flex; justify-content: space-between; align-items: center; padding: 4px 4px 14px; font-size: 13px; color: var(--cet-ink); }
.lis-library-heading span { font-size: 11px; color: var(--cet-muted); font-weight: 400; }
.lis-passage-meta { font-size: 11px; color: var(--cet-muted); }
.lis-player-card { padding: 20px; border: 1px solid var(--cet-line); border-radius: 12px; background: var(--cet-surface); margin-bottom: 26px; }
.lis-player-heading { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.lis-player-heading strong { font-size: 15px; font-weight: 600; color: var(--cet-ink); }
.lis-player-icon { display: grid; place-items: center; width: 42px; height: 42px; border-radius: 12px; background: var(--cet-brand-tint); color: var(--cet-brand-deep); font-size: 24px; }
.lis-player-badge { margin-left: auto; padding: 5px 9px; background: var(--cet-surface-2); color: var(--cet-muted); border: 1px solid var(--cet-line); border-radius: 6px; font-size: 11px; font-weight: 600; }
.lis-question-section-heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.lis-question-section-heading span { color: var(--cet-muted); font-size: 12px; }
.lis-answer-progress { appearance: none; display: block; width: 100%; height: 4px; border: 0; border-radius: 9px; overflow: hidden; background: var(--cet-line); margin: 10px 0 18px; }
.lis-answer-progress::-webkit-progress-bar { background: var(--cet-line); }
.lis-answer-progress::-webkit-progress-value { background: var(--cet-brand); transition: width .2s; }
.lis-answer-progress::-moz-progress-bar { background: var(--cet-brand); }
.lis-workspace button:focus-visible, .lis-workspace select:focus-visible, .lis-history summary:focus-visible { outline: 2px solid var(--cet-brand); outline-offset: 3px; }
.lis-method { margin: 12px 0; color: var(--cet-text); font-size: 15px; line-height: 1.75; overflow-wrap: anywhere; }
.lis-method strong { color: var(--cet-brand-deep); }
.lis-question-evidence { margin: 12px 0; }
.lis-evidence-card { margin-top: 8px; padding: 12px; border-left: 3px solid var(--cet-brand, #578); background: color-mix(in srgb, var(--cet-brand, #578) 6%, transparent); border-radius: 6px; }
.lis-evidence-card p, .lis-evidence-card blockquote { margin: 8px 0; line-height: 1.7; }
.lis-evidence-heading { font-size: 13px; color: var(--cet-brand, #578); }

.lis-practice-actions, .lis-history { margin: 16px 0; padding: 18px 20px; border: 1px solid var(--cet-line); border-radius: 12px; background: var(--cet-surface); }
.lis-practice-actions p { margin: 12px 0 0; color: var(--cet-muted); font-size: 12px; line-height: 1.7; }
.lis-practice-actions .lis-submit-btn { padding: 10px 22px; background: var(--cet-brand); border-color: var(--cet-brand); color: var(--cet-brand-fg); font-weight: 600; }
.lis-history summary { cursor: pointer; font-size: 13px; color: var(--cet-muted); }
.lis-detail :deep(.study), .lis-detail :deep(.coach) { padding: 20px; border-radius: 12px; border-color: var(--cet-line); background: var(--cet-surface); }
.lis-detail :deep(.study button), .lis-detail :deep(.coach button) { border-radius: 8px; }
.lis-history button { margin: 6px; }
.lis-reveal-btn:disabled { opacity: .45; cursor: not-allowed; }
.lis-option:focus-visible { outline: 2px solid var(--cet-brand, #378); }

.lis-shell {
  min-height: 100vh;
  background: var(--cet-body-bg);
  color: var(--cet-text);
  font-family: var(--cet-font);
}
.lis-toolbar {
  background: var(--cet-surface);
  border: 1px solid var(--cet-line);
  border-radius: 12px;
  padding: 18px 20px;
  margin-bottom: 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.lis-toolbar-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.lis-set-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.lis-set-tab {
  border: 1px solid var(--cet-line);
  background: var(--cet-surface-2);
  color: var(--cet-text);
  padding: 6px 12px;
  border-radius: 6px;
  font-size: 13px;
  cursor: pointer;
  transition: all 0.15s;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.lis-set-tab:hover { border-color: var(--cet-brand); }
.lis-set-tab.active {
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  border-color: var(--cet-brand);
}
.lis-set-count {
  font-size: 11px;
  opacity: 0.7;
  padding: 1px 6px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.1);
}
.lis-set-tab.active .lis-set-count { background: rgba(255, 255, 255, 0.25); }
.lis-hint { color: var(--cet-muted); font-size: 13px; }
.lis-source-row {
  justify-content: space-between;
}
.lis-source-tabs {
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  background: var(--cet-surface-2);
  border: 1px solid var(--cet-line);
  border-radius: 8px;
}
.lis-source-tab {
  border: 0;
  background: transparent;
  color: var(--cet-muted);
  padding: 6px 14px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.lis-source-tab:hover { color: var(--cet-ink); }
.lis-source-tab.active {
  background: var(--cet-surface);
  color: var(--cet-brand-deep);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}
.lis-source-count {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--cet-brand-tint);
  color: var(--cet-brand-deep);
}
.lis-source-tab.active .lis-source-count {
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
}
.lis-source-cta {
  border: 1px solid var(--cet-brand);
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  padding: 6px 14px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s;
}
.lis-source-cta:hover { filter: brightness(1.08); }
.lis-ai-hint {
  color: var(--cet-brand-deep);
  font-weight: 500;
}
.lis-scene-hint {
  color: var(--cet-muted);
  font-weight: 400;
}
.lis-audio-regen-btn {
  margin-left: 12px;
  border: 1px solid var(--cet-brand);
  background: transparent;
  color: var(--cet-brand-deep);
  padding: 3px 10px;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}
.lis-audio-regen-btn:hover:not(:disabled) {
  background: var(--cet-brand);
  color: white;
}
.lis-audio-regen-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.lis-delete-btn {
  margin-left: auto;
  border: 1px solid var(--cet-line);
  background: var(--cet-surface);
  color: var(--cet-muted);
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}
.lis-delete-btn:hover {
  border-color: #e11d48;
  color: #e11d48;
}
.lis-tag-label {
  color: var(--cet-muted);
  font-size: 13px;
  margin-right: 4px;
}
.lis-chip {
  border: 1px solid var(--cet-line);
  background: var(--cet-surface);
  color: var(--cet-text);
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.lis-chip:hover { border-color: var(--cet-brand); color: var(--cet-brand-deep); }
.lis-chip.active {
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  border-color: var(--cet-brand);
}
.lis-chip-ghost {
  color: var(--cet-muted);
  border-style: dashed;
}
.lis-tag-count {
  font-size: 11px;
  opacity: 0.7;
  padding: 0 4px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.08);
}
.lis-chip.active .lis-tag-count { background: rgba(255, 255, 255, 0.22); }
.lis-main {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  gap: 24px;
  align-items: start;
  position: relative;  /* 让 .lis-analysis-panel 绝对定位有锚点 */
}
.lis-sidebar {
  border: 1px solid var(--cet-line);
  border-radius: 12px;
  background: var(--cet-surface);
  padding: 12px;
  overflow-y: auto;
  max-height: calc(100vh - var(--cet-nav-h) - 48px);
  position: sticky;
  top: calc(var(--cet-nav-h) + 24px);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.lis-empty {
  color: var(--cet-muted);
  font-size: 13px;
  padding: 24px 8px;
  text-align: center;
}
.lis-passage-item {
  text-align: left;
  border: 1px solid transparent;
  background: var(--cet-surface-2);
  color: var(--cet-text);
  padding: 13px 12px;
  border-radius: 9px;
  cursor: pointer;
  transition: all 0.15s;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.lis-passage-item:hover { border-color: var(--cet-brand); }
.lis-passage-item.active {
  background: var(--cet-brand-tint);
  border-color: var(--cet-brand);
}
.lis-passage-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.lis-passage-icon { font-size: 16px; }
.lis-passage-title {
  font-weight: 600;
  font-size: 14px;
  color: var(--cet-ink);
}
.lis-speaker-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--cet-hint-bg);
  color: var(--cet-hint-fg);
  margin-left: auto;
}
.lis-passage-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.lis-mini-tag {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--cet-surface-2);
  color: var(--cet-muted);
  border: 1px solid var(--cet-line);
}
.lis-passage-item.active .lis-mini-tag {
  background: var(--cet-surface);
  color: var(--cet-brand-deep);
  border-color: var(--cet-brand-tint-2);
}
.lis-detail {
  min-width: 0;
}
.lis-detail-empty { color: var(--cet-muted); padding: 64px 24px; border: 1px dashed var(--cet-line); border-radius: 12px; background: var(--cet-surface); text-align: center; line-height: 1.8; }
.lis-detail-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
.lis-detail-head h2 {
  margin: 0;
  font-size: 20px;
  color: var(--cet-ink);
}
.lis-detail-tags {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.lis-audio {
  width: 100%;
  margin: 8px 0 6px;
}
.lis-audio-hint {
  color: var(--cet-muted);
  font-size: 12px;
  margin: 0 0 12px;
}
.lis-audio-hint-warn {
  color: var(--cet-hint-fg);
}
.lis-segment-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin: 8px 0 12px;
  padding: 10px;
  background: var(--cet-surface-2);
  border: 1px solid var(--cet-line);
  border-radius: 8px;
}
.lis-segment-title {
  color: var(--cet-muted);
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 2px;
}
.lis-segment-btn {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--cet-surface);
  color: var(--cet-text);
  font: inherit;
  font-size: 13px;
  line-height: 1.45;
  text-align: left;
  cursor: pointer;
}
.lis-segment-btn:hover,
.lis-segment-btn.active {
  border-color: var(--cet-brand);
  background: var(--cet-brand-tint);
  color: var(--cet-brand-deep);
}
.lis-segment-index {
  flex: 0 0 24px;
  color: var(--cet-muted);
  font-variant-numeric: tabular-nums;
}
.lis-transcript {
  background: var(--cet-card-bg);
  border: 1px solid var(--cet-card-border);
  border-radius: 8px;
  padding: 14px 18px;
  margin-bottom: 20px;
}
.lis-transcript h3, .lis-questions h3 {
  margin: 0 0 8px;
  font-size: 14px;
  color: var(--cet-muted);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}
.lis-transcript-body {
  color: var(--cet-text);
  line-height: 1.75;
  font-size: 15px;
  white-space: normal;
}
.lis-speaker {
  font-weight: 700;
  padding: 0 2px;
  margin-right: 2px;
}
.lis-speaker-M { color: #2563eb; }
.lis-speaker-W { color: #db2777; }
:root[data-theme="dark"] .lis-speaker-M { color: #60a5fa; }
:root[data-theme="dark"] .lis-speaker-W { color: #f472b6; }
.lis-reveal-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 16px 0 0;
  padding-top: 16px;
  border-top: 1px solid var(--cet-line);
}
.lis-reveal-bar label { display: flex; align-items: center; gap: 8px; margin-right: auto; font-size: 12px; color: var(--cet-muted); }
.lis-reveal-bar select { padding: 7px 9px; border-radius: 7px; border: 1px solid var(--cet-input-border); background: var(--cet-input-bg); color: var(--cet-input-text); }
.lis-reveal-btn {
  background: var(--cet-surface-2);
  color: var(--cet-text);
  border: 1px solid var(--cet-line);
  padding: 6px 14px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  transition: all 0.15s;
}
.lis-reveal-btn:hover { border-color: var(--cet-brand); color: var(--cet-brand-deep); }
.lis-reveal-btn.active {
  background: var(--cet-brand-tint);
  border-color: var(--cet-brand);
  color: var(--cet-brand-deep);
}
.lis-question-header {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-bottom: 8px;
  line-height: 1.5;
}
.lis-question-no {
  font-weight: 700;
  color: var(--cet-brand-deep);
  min-width: 30px;
}
.lis-question-stem {
  font-weight: 600;
  color: var(--cet-ink);
}
.lis-question-stem-hidden {
  font-weight: 400;
  color: var(--cet-muted);
  font-style: italic;
  font-size: 13px;
}
.lis-question-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.lis-question {
  background: var(--cet-card-bg);
  border: 1px solid var(--cet-card-border);
  border-radius: 12px;
  padding: 24px;
}
.lis-options {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.lis-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--cet-line);
  border-radius: 9px;
  background: var(--cet-surface-2);
  font-size: 14px;
  line-height: 1.5;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s;
}
.lis-option:hover:not(.sel-wrong):not(.sel-right) {
  background: var(--cet-brand-tint);
  border-color: var(--cet-brand);
}
.lis-option[aria-disabled="true"] { cursor: default; }
.lis-option-text { overflow-wrap: anywhere; }
.lis-option.selected {
  background: var(--cet-brand-tint);
  border-color: var(--cet-brand);
}
.lis-option-selected {
  margin-left: auto;
  flex-shrink: 0;
  font-weight: 600;
  font-size: 12px;
}
.lis-option.correct {
  background: var(--cet-verdict-ok-bg);
  color: var(--cet-verdict-ok-fg);
}
.lis-option.sel-right {
  background: var(--cet-verdict-ok-bg);
  color: var(--cet-verdict-ok-fg);
  border-color: var(--cet-verdict-ok-border);
}
.lis-option.sel-wrong {
  background: var(--cet-verdict-bad-bg);
  color: var(--cet-verdict-bad-fg);
  border-color: var(--cet-verdict-bad-border);
  text-decoration: line-through;
  text-decoration-thickness: 1px;
}
/* 选错时也把正确项自动亮出来 */
.lis-option.reveal-right {
  background: var(--cet-verdict-ok-bg);
  color: var(--cet-verdict-ok-fg);
  border-color: var(--cet-verdict-ok-border);
}
.lis-option-letter {
  font-weight: 700;
  min-width: 18px;
}
.lis-answer-line {
  margin-top: 8px;
  font-size: 13px;
  color: var(--cet-verdict-ok-fg);
  font-weight: 600;
}
/* Transcript 高亮: 错答后自动亮起 evidence 句子 */
.lis-evidence-hi {
  background: linear-gradient(180deg, transparent 40%, rgba(255, 220, 90, 0.55) 40%);
  padding: 1px 2px;
  border-radius: 2px;
  animation: lis-hi-pop 0.4s ease-out;
}
@keyframes lis-hi-pop {
  from { background-color: rgba(255, 220, 90, 0.85); }
  to   { background-color: transparent; }
}

/* --- 解析对话面板 --- */
.lis-analysis-panel {
  position: fixed;
  top: var(--cet-nav-h);
  right: 0;
  height: calc(100dvh - var(--cet-nav-h));
  width: min(420px, 92vw);
  transform: translateX(100%);
  transition: transform 0.28s cubic-bezier(0.4, 0, 0.2, 1);
  background: var(--cet-surface);
  border-left: 1px solid var(--cet-line);
  box-shadow: -6px 0 24px rgba(80, 110, 160, 0.12);
  display: flex;
  flex-direction: column;
  z-index: 20;
}
.lis-analysis-panel.open {
  transform: translateX(0);
}
.lis-panel-handle {
  position: absolute;
  left: -34px;
  top: 42%;
  width: 34px;
  height: 88px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 8px 0;
  background: var(--cet-surface);
  border: 1px solid var(--cet-line);
  border-right: none;
  border-radius: 10px 0 0 10px;
  box-shadow: -4px 2px 10px rgba(80, 110, 160, 0.1);
  cursor: pointer;
  color: var(--cet-brand-deep);
  font-family: inherit;
}
.lis-panel-handle:hover {
  background: var(--cet-brand-tint);
}
.lis-panel-handle-arrow {
  font-size: 20px;
  line-height: 1;
  font-weight: 600;
}
.lis-panel-handle-label {
  writing-mode: vertical-rl;
  font-size: 11px;
  letter-spacing: 2px;
}
.lis-panel-handle-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 8px;
  height: 8px;
  background: var(--cet-brand);
  border-radius: 50%;
  box-shadow: 0 0 0 2px var(--cet-surface);
}
.lis-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--cet-line);
  flex-shrink: 0;
}
.lis-panel-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--cet-brand-deep);
}
.lis-panel-regen {
  padding: 4px 10px;
  font-size: 12px;
  color: var(--cet-brand-deep);
  background: transparent;
  border: 1px solid var(--cet-brand);
  border-radius: 6px;
  cursor: pointer;
}
.lis-panel-regen:hover:not(:disabled) {
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
}
.lis-panel-regen:disabled { opacity: 0.5; cursor: not-allowed; }
.lis-panel-body {
  flex: 1;
  overflow-y: auto;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  scroll-behavior: smooth;
}
.lis-panel-empty {
  color: var(--cet-muted);
  font-size: 13px;
  text-align: center;
  padding: 30px 14px;
  line-height: 1.6;
}
.lis-panel-bubble {
  font-size: 13px;
  line-height: 1.55;
  padding: 10px 12px;
  border-radius: 10px;
  word-break: break-word;
  white-space: pre-wrap;
}
.lis-panel-bubble-seed {
  background: var(--cet-brand-tint);
  border: 1px solid var(--cet-brand-tint-2);
  color: var(--cet-text);
}
.lis-panel-seed-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  font-weight: 600;
}
.lis-panel-seed-qno {
  font-size: 13px;
  color: var(--cet-brand-deep);
}
.lis-panel-seed-answer {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--cet-verdict-ok-bg);
  color: var(--cet-verdict-ok-fg);
  font-weight: 600;
}
.lis-panel-seed-line {
  margin: 4px 0;
}
.lis-panel-seed-distractor {
  color: var(--cet-muted);
}
.lis-panel-seed-evidence {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px dashed var(--cet-brand-tint-2);
  color: var(--cet-muted);
  font-size: 12px;
}
.lis-panel-seed-evidence-label {
  font-weight: 600;
  color: var(--cet-brand-deep);
}
.lis-panel-bubble-user {
  align-self: flex-end;
  max-width: 85%;
  background: linear-gradient(135deg, var(--cet-brand-2), var(--cet-brand));
  color: var(--cet-brand-fg);
  border-bottom-right-radius: 3px;
}
.lis-panel-bubble-assistant {
  align-self: flex-start;
  max-width: 90%;
  background: var(--cet-surface-2);
  border: 1px solid var(--cet-line);
  color: var(--cet-text);
  border-bottom-left-radius: 3px;
}
.lis-panel-typing {
  color: var(--cet-muted);
  letter-spacing: 4px;
}
.lis-panel-input-bar {
  display: flex;
  gap: 8px;
  padding: 10px 12px;
  border-top: 1px solid var(--cet-line);
  background: var(--cet-surface);
  flex-shrink: 0;
}
.lis-panel-input {
  flex: 1;
  padding: 8px 10px;
  border: 1px solid var(--cet-input-border);
  background: var(--cet-input-bg);
  color: var(--cet-input-text);
  border-radius: 6px;
  font-size: 13px;
  font-family: inherit;
  outline: none;
}
.lis-panel-input:focus {
  border-color: var(--cet-brand);
}
.lis-panel-send {
  padding: 8px 16px;
  background: var(--cet-brand);
  color: var(--cet-brand-fg);
  border: none;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
.lis-panel-send:hover:not(:disabled) {
  filter: brightness(1.08);
}
.lis-panel-send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (max-width: 900px) {
  .lis-hero { align-items: flex-start; flex-direction: column; gap: 14px; }
  .lis-main { grid-template-columns: 190px minmax(0, 1fr); gap: 16px; }
  .lis-question { padding: 18px; }
}
@media (max-width: 640px) {
  .lis-workspace { padding: 24px 14px 40px; }
  .lis-hero h1 { font-size: 25px; }
  .lis-main { grid-template-columns: minmax(0, 1fr); }
  .lis-sidebar { position: static; max-height: 240px; }
  .lis-toolbar { padding: 14px; }
  .lis-player-card { padding: 16px; }
  .lis-question { padding: 16px; }
  .lis-option { padding: 12px 10px; }
  .lis-option-selected { font-size: 11px; }
  .lis-reveal-bar label { flex-basis: 100%; }
  .lis-reveal-btn { padding: 8px 10px; }
  .lis-practice-actions .lis-submit-btn { width: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .lis-workspace * { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
}
</style>
<style scoped src="./listeningDesk.css"></style>
<style scoped>
.lis-workspace .sky { margin-bottom: 20px; }
#app .lis-workspace .sky h1 { margin: 0; font: 650 clamp(22px,3vw,34px)/1.35 var(--cet-font); color: inherit; }
.lis-player-heading .listening-headphone-model { height: 80px; width: 82px; margin: -12px 0 -12px -10px; flex-shrink: 0; }
@media (max-width: 600px) {
  .lis-player-heading .listening-headphone-model { height: 64px; width: 60px; margin: -8px 0; }
}
</style>
