<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { trackLearning } from '@/utils/learningTrail'
import { currentBook, bookFromLevel } from '@/composables/vocabSession'
import { motionAllowed } from '@/composables/studyMotion'
import { usePronunciationRecorder } from '@/composables/usePronunciationRecorder'
import { usePracticeAudio } from '@/composables/usePracticeAudio'
import { speechApi, type Exercise, type Practice, type Memory } from '@/api/pronunciation'
import TopNav from '@/components/TopNav.vue'
import VoiceAurora from '@/components/VoiceAurora.vue'
import VoiceReplay from '@/components/VoiceReplay.vue'
import AudioSelection from '@/components/AudioSelection.vue'
import AgentWorkflow, { type Step, type TeachingState } from '@/components/AgentWorkflow.vue'
import LivePitchPanel from '@/components/LivePitchPanel.vue'
import PronunciationFeedback from '@/components/PronunciationFeedback.vue'

const book = ref(currentBook())
const exercises = ref<Exercise[]>([])
const selectedId = ref('focus-blue')
const selected = computed(() => exercises.value.find((item) => item.id === selectedId.value))
const notice = ref('')
const playbackError = ref('')
const savedReference = shallowRef<Practice | null>(null)
const referenceLoading = ref(false)
const browserVoice = ref(false)
const readingAloud = ref(false)
let utterance: SpeechSynthesisUtterance | undefined
const error = ref('')
const available = ref<boolean | null>(null)
const uploadError = ref('')
const comparisonError = ref('')
const comparisonLoading = ref(false)
const initial = ref(true)
const checking = ref(false)
const file = shallowRef<Blob | null>(null)
const fileName = ref('')
const previewUrl = ref('')
const confirmed = ref(false)
const invalid = ref('')
const start = ref('')
const end = ref('')
const floor = ref(60)
const ceiling = ref(600)
const referenceId = ref('builtin')
const clipReady = computed(() => !!file.value && !invalid.value)
const pitchValid = computed(() =>
  Number.isFinite(floor.value) && Number.isFinite(ceiling.value) &&
  floor.value >= 50 && ceiling.value <= 1000 && floor.value < ceiling.value
)
const busy = ref(false)
const activeTake = ref<Practice | null>(null)
const archived = shallowRef<Practice | null>(null)
const current = computed({
  get: () => archived.value || activeTake.value,
  set: (take: Practice | null) => { activeTake.value = take }
})
const practices = ref<Practice[]>([])
const memory = ref<Memory>({ enabled: false, patterns: {}, facts: [] })
const comparison = ref<Practice | null>(null)
const olderComparison = ref<Practice | null>(null)
const interruptedId = ref('')
const freshPracticeId = ref('')
const synthesisPanel = ref<HTMLElement>()
const synthesisError = ref('')
const canSynthesize = computed(() => {
  const r = result.value
  return !!r?.words?.length && !!r.reference?.result?.words?.length && !r.quality.octave_jumps
})
const altering = ref(false)
const managing = ref(false)
const coachBusy = ref(false)
const teaching = shallowRef<TeachingState>()
const alteredUrl = ref('')
const synthesisMode = ref<'pitch' | 'prosody'>('prosody')
const synthesisVersion = ref('')
const recorder = usePronunciationRecorder(receiveRecording)
const pendingRecording = computed(() => recorder.state.value !== 'idle')
const recording = computed(() => recorder.state.value === 'recording')
const locked = computed(
  () => busy.value || pendingRecording.value || coachBusy.value || altering.value || managing.value
)
const audio = usePracticeAudio(
  () => !pendingRecording.value,
  (text) => {
    playbackError.value = text
  }
)
const player = audio.player
const area = audio.area
const input = ref<HTMLInputElement>()
const recordButton = ref<HTMLButtonElement>()
const workflow = ref<HTMLElement>()
const observation = ref<HTMLElement>()
const feedback = ref<InstanceType<typeof PronunciationFeedback>>()
const studio = ref<HTMLElement>()
const editor = ref<HTMLElement>()
let pollTimer: ReturnType<typeof setTimeout> | undefined
let disposed = false
let submittedId = ''
let submittedLevel = book.value
let refreshVersion = 0
let compareVersion = 0
let referenceVersion = 0
let selectionVersion = 0
let startedPolling = 0

const result = computed(() =>
  current.value?.status === 'completed' ? current.value.result : undefined
)
const lastScored = computed(() => practices.value.find((take) =>
  take.exercise_id === selectedId.value && take.status === 'completed' && !take.is_reference &&
  take.id !== activeTake.value?.id && Number.isFinite(take.observations?.score_total)
))
const needsScore = computed(() =>
  !archived.value && !pendingRecording.value && !busy.value && !interruptedId.value &&
  !Number.isFinite(result.value?.score?.total)
)
const failedTake = computed(() => needsScore.value && current.value?.status === 'failed')
const hasReport = computed(() => !!result.value || failedTake.value)
const playhead = computed(() => {
  const range = result.value?.selection
  if (!range) return 0
  if (area.value !== 'learner') return range.start_s
  return Math.min(range.end_s, Math.max(range.start_s, audio.position.value))
})
const trace = computed<Step[]>(() =>
  current.value?.trace?.length ? current.value.trace : result.value?.trace || []
)
const hasWorkflow = computed(() => busy.value || !!current.value || !!interruptedId.value)
const editing = computed(
  () =>
    !!file.value && !pendingRecording.value && !busy.value && !result.value && !interruptedId.value
)
const personalReferences = computed(() =>
  practices.value.filter(
    (p) => p.is_reference && p.exercise_id === selectedId.value && p.status === 'completed'
  )
)
const sampleUrl = computed(() => {
  if (result.value?.reference?.audio_url) return result.value.reference.audio_url
  if (referenceId.value !== 'builtin')
    return savedReference.value?.id === referenceId.value ? savedReference.value.audio_url : ''
  return selected.value?.reference_available ? '/api/pronunciation/samples/' + selectedId.value : ''
})
const sampleRange = computed(() => {
  if (result.value?.reference) return result.value.reference.result.selection
  return savedReference.value?.id === referenceId.value
    ? savedReference.value.result?.selection
    : undefined
})
const recordLabel = computed(() => ({
  idle: file.value || current.value ? '重新录音' : '开始录音',
  requesting: '取消等待',
  recording: '停止录音',
  stopping: '正在保存'
})[recorder.state.value])
const mutedRecord = computed(
  () =>
    !pendingRecording.value &&
    ((editing.value && clipReady.value) || !!result.value || !!interruptedId.value || busy.value)
)
const recordDisabled = computed(() =>
  recorder.state.value === 'stopping' || (!pendingRecording.value && locked.value)
)
const personalSample = computed(() => result.value?.reference
  ? result.value.reference.label.includes('本人')
  : referenceId.value !== 'builtin')
const canReadAloud = computed(() => browserVoice.value && !referenceLoading.value && !sampleUrl.value)
const normalPlaying = computed(() => readingAloud.value || (area.value === 'reference' && audio.rate.value === 1))
const slowPlaying = computed(() => area.value === 'reference' && audio.rate.value !== 1)
const samplePlaying = computed(() => area.value === 'reference' || readingAloud.value)
const sampleLabel = computed(() => {
  if (normalPlaying.value) return '停止示范'
  if (referenceLoading.value) return '载入参照'
  if (personalSample.value) return '听个人参照'
  if (!sampleUrl.value) return canReadAloud.value ? '浏览器朗读' : '示范暂缺'
  return '听标准示范'
})
const replayLabel = computed(() =>
  area.value === 'input' || area.value === 'learner'
    ? '停止回听'
    : end.value && !result.value ? '回听选段' : '回听录音'
)
const canSubmit = computed(() =>
  clipReady.value && confirmed.value && pitchValid.value && !locked.value &&
  !referenceLoading.value && available.value !== false && !interruptedId.value
)
const volume = computed(() => Math.min(100, Math.max(0, Math.round(recorder.level.value * 100))))
function stopReading() {
  if (utterance) {
    utterance.onend = utterance.onerror = null
    utterance = undefined
    window.speechSynthesis.cancel()
  }
  readingAloud.value = false
}
function stopListening() {
  stopReading()
  audio.stop()
}
function readAloud(rate: number) {
  if (!canReadAloud.value || !selected.value) return
  stopListening()
  playbackError.value = ''
  const speech = new SpeechSynthesisUtterance(selected.value.text)
  utterance = speech
  speech.lang = 'en-US'
  speech.rate = rate
  const finish = () => {
    if (utterance !== speech) return
    utterance = undefined
    readingAloud.value = false
  }
  speech.onend = finish
  speech.onerror = () => {
    finish()
    playbackError.value = '浏览器朗读失败，仍可录音。'
  }
  readingAloud.value = true
  window.speechSynthesis.speak(speech)
}
function reveal(element?: HTMLElement, block: ScrollLogicalPosition = 'nearest') {
  element?.scrollIntoView?.({ behavior: motionAllowed.value ? 'smooth' : 'instant', block })
}
function clearSynthesis() {
  synthesisError.value = ''
  if (area.value === 'synthesis') audio.stop()
  if (alteredUrl.value) URL.revokeObjectURL(alteredUrl.value)
  alteredUrl.value = ''
  synthesisVersion.value = ''
}
const sessionKey = 'cet.pronunciation.take'
function remember(id = '') {
  try {
    if (!id) sessionStorage.removeItem(sessionKey)
    else
      sessionStorage.setItem(
        sessionKey,
        JSON.stringify({
          id,
          reference: referenceId.value,
          floor: floor.value,
          ceiling: ceiling.value
        })
      )
  } catch {
    return
  }
}
function readSession() {
  try {
    const value = JSON.parse(sessionStorage.getItem(sessionKey) || 'null')
    if (value && typeof value.id === 'string')
      return value as {
        id: string
        reference: string
        floor: number
        ceiling: number
      }
  } catch {
    return
  }
}
function clearTake() {
  archived.value = null
  remember()
  compareVersion++
  comparisonLoading.value = false
  comparisonError.value = uploadError.value = ''
  stopReading()
  audio.detach()
  playbackError.value = ''
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  clearSynthesis()
  interruptedId.value = ''
  submittedId = ''
  freshPracticeId.value = ''
  previewUrl.value = ''
  file.value = null
  fileName.value = ''
  confirmed.value = false
  invalid.value = ''
  start.value = ''
  end.value = ''
  current.value = null
  comparison.value = olderComparison.value = null
  teaching.value = undefined
  error.value = notice.value = recorder.error.value = ''
}
function nextSentence() {
  const items = exercises.value
  if (locked.value || items.length < 2) return
  if (file.value && !activeTake.value?.result && !window.confirm('换一句会清除尚未分析的录音，继续吗？')) return
  const index = items.findIndex((item) => item.id === selectedId.value)
  clearTake()
  selectionVersion++
  selectedId.value = items[(index + 1) % items.length].id
  referenceId.value = 'builtin'
}
function receiveRecording(blob: Blob, name?: string) {
  const warning = recorder.error.value
  clearTake()
  previewUrl.value = URL.createObjectURL(blob)
  invalid.value = '读取波形中'
  file.value = blob
  const format = blob.type.split(/[;/]/)[1] || 'webm'
  fileName.value = name || '跟读录音.' + (format === 'mp4' ? 'm4a' : format)
  if (!name && warning) recorder.error.value = warning
  nextTick(() => reveal(editor.value))
}
function record() {
  if (recordDisabled.value || !selected.value) return
  if (pendingRecording.value) return recorder.stop()
  if (archived.value) leaveReport(false)
  stopReading()
  audio.detach()
  uploadError.value = playbackError.value = ''
  if (!interruptedId.value) error.value = notice.value = ''
  void recorder.start()
}
function upload(event: Event) {
  const el = event.target as HTMLInputElement
  const candidate = el.files?.[0]
  el.value = ''
  if (!candidate || locked.value) return
  uploadError.value = ''
  if (!candidate.size) uploadError.value = '音频文件为空，请重新选择。'
  else if (candidate.size > 12 * 1024 * 1024) uploadError.value = '音频文件请控制在 12 MB 以内。'
  else if (candidate.type.startsWith('video/') || /\.(mp4|mov|mkv|avi|m4v)$/i.test(candidate.name) ||
    (!candidate.type.startsWith('audio/') && !/\.(wav|mp3|m4a|flac|ogg|opus|aac|webm)$/i.test(candidate.name)))
    uploadError.value = '请导入音频文件，例如 WAV、MP3 或 M4A。'
  else receiveRecording(candidate, candidate.name)
}
function leaveReport(scroll = true) {
  if (!archived.value || locked.value) return
  stopListening()
  clearSynthesis()
  compareVersion++
  comparison.value = olderComparison.value = null
  comparisonLoading.value = false
  comparisonError.value = playbackError.value = error.value = ''
  archived.value = null
  teaching.value = undefined
  if (activeTake.value?.result) void compareLast(activeTake.value)
  if (scroll) nextTick(() => reveal(observation.value || editor.value || studio.value, 'start'))
}
async function viewLastReport() {
  const row = lastScored.value
  if (!row || locked.value || !needsScore.value) return
  stopListening()
  managing.value = true
  try {
    const detail = await speechApi<Practice>('/practices/' + row.id, { cache: 'no-store' })
    if (disposed || lastScored.value?.id !== row.id || detail.exercise_id !== selectedId.value ||
      detail.id !== row.id || detail.is_reference || detail.status !== 'completed' ||
      !Number.isFinite(detail.result?.score?.total)) throw new Error()
    clearSynthesis()
    teaching.value = undefined
    freshPracticeId.value = ''
    archived.value = detail
    void compareLast(detail)
    await nextTick()
    reveal(observation.value, 'start')
  } catch {
    if (!disposed) {
      error.value = '上次评分暂时无法读取。'
      void refresh().catch(() => {})
    }
  } finally {
    managing.value = false
  }
}
function practiceAgain() {
  if (recordDisabled.value || pendingRecording.value) return
  if (archived.value) leaveReport(false)
  recordButton.value?.focus({ preventScroll: true })
  reveal(studio.value, 'start')
  record()
}
function playReference(rate = 1) {
  if (pendingRecording.value || referenceLoading.value) return
  if (readingAloud.value || (area.value === 'reference' && audio.rate.value === rate)) return stopListening()
  if (!sampleUrl.value) return readAloud(rate)
  stopReading()
  void audio.play(sampleUrl.value, 'reference', sampleRange.value?.start_s, sampleRange.value?.end_s, rate)
}
function playSample() {
  if (samplePlaying.value) stopListening()
  else playReference()
}
function playInput(from?: number) {
  if (!previewUrl.value || pendingRecording.value) return
  stopReading()
  if (area.value === 'input' && from == null) return audio.stop()
  const stopAt =
    end.value && (from == null || from < Number(end.value)) ? Number(end.value) : undefined
  void audio.play(previewUrl.value, 'input', from ?? Number(start.value || 0), stopAt)
}
function seek(from: number, to?: number) {
  const practice = current.value
  const range = result.value?.selection
  if (!practice || !range || pendingRecording.value || !Number.isFinite(from)) return
  const startAt = Math.max(range.start_s, from)
  const stopAt = Math.min(range.end_s, to ?? range.end_s)
  if (!Number.isFinite(stopAt) || startAt >= stopAt) return
  stopReading()
  void audio.play(practice.audio_url, 'learner', startAt, stopAt)
}
function playCurrent() {
  if (area.value === 'learner') return audio.stop()
  if (result.value) seek(result.value.selection.start_s)
  else if (failedTake.value && current.value) {
    stopReading()
    void audio.play(current.value.audio_url, 'learner')
  }
}
function playPrevious() {
  stopReading()
  if (area.value === 'comparison') return audio.stop()
  const prev = comparison.value
  if (prev)
    void audio.play(
      prev.audio_url,
      'comparison',
      prev.result?.selection.start_s,
      prev.result?.selection.end_s
    )
}
watch(synthesisMode, clearSynthesis)
watch([start, end], () => {
  if (area.value === 'input') audio.stop()
  confirmed.value = false
})
watch(referenceId, async (id) => {
  const version = ++referenceVersion
  if (area.value === 'reference' || readingAloud.value) stopListening()
  savedReference.value = null
  referenceLoading.value = id !== 'builtin'
  if (id === 'builtin') return
  try {
    const take = await speechApi<Practice>('/practices/' + id)
    if (disposed || version !== referenceVersion || referenceId.value !== id) return
    if (!take.result || take.exercise_id !== selectedId.value || !take.is_reference)
      throw new Error()
    savedReference.value = take
  } catch {
    if (!disposed && version === referenceVersion && referenceId.value === id) {
      referenceId.value = 'builtin'
      notice.value = '个人参照读取失败，已切换为内置示范。'
    }
  } finally {
    if (version === referenceVersion) referenceLoading.value = false
  }
})
watch([recording, selectedId], () => {
  if (recording.value && recordButton.value?.getClientRects().length) reveal(recordButton.value)
})

async function checkService() {
  if (checking.value) return
  checking.value = true
  try {
    available.value = (
      await speechApi<{ available: boolean }>('/status', { cache: 'no-store' })
    ).available
  } catch {
    available.value = false
  } finally {
    checking.value = false
  }
}
async function refresh() {
  const version = ++refreshVersion
  const rows = await speechApi<Practice[]>('/practices', { cache: 'no-store' })
  if (disposed || version !== refreshVersion) return
  practices.value = rows
}
async function loadMemory() {
  try {
    const details = await speechApi<Memory>('/memory', { cache: 'no-store' })
    if (!disposed && !managing.value) memory.value = details
  } catch {
    if (!disposed) notice.value = '练习记忆暂时无法读取，仍可继续跟读。'
  }
}
async function compareLast(take: Practice) {
  const key = take.result?.comparison_key
  if (!key || take.is_reference || take.id !== current.value?.id) return
  const version = ++compareVersion
  comparisonError.value = ''
  comparisonLoading.value = true
  try {
    await refresh()
    if (disposed || version !== compareVersion || current.value?.id !== take.id) return
    const rows = practices.value.length >= 100
      ? await speechApi<Practice[]>('/practices?exercise_id=' + encodeURIComponent(take.exercise_id), { cache: 'no-store' })
      : practices.value
    if (disposed || version !== compareVersion || current.value?.id !== take.id) return
    const candidates = rows
      .filter((p) => p.exercise_id === take.exercise_id && p.id !== take.id &&
        p.status === 'completed' && !p.is_reference && p.created_at < take.created_at &&
        p.observations?.comparison_key === key)
      .sort((a, b) => b.created_at - a.created_at)
    const score = take.result?.score
    const comparable = score?.status === 'scored' && score.comparison_key
      ? candidates.filter(p => p.observations?.score_key === score.comparison_key &&
          Number.isFinite(p.observations.score_total))
      : []
    const [last, older] = comparable.length ? comparable : candidates.slice(0, 1)
    if (!last) return
    const fetchTake = async (row: Practice) => {
      const detail = await speechApi<Practice>('/practices/' + row.id, { cache: 'no-store' })
      return detail.id === row.id && detail.result?.comparison_key === key && detail.exercise_id === take.exercise_id &&
        detail.status === 'completed' && !detail.is_reference && detail.created_at < take.created_at ? detail : null
    }
    const [detail, earlier] = await Promise.all([fetchTake(last), older ? fetchTake(older).catch(() => null) : null])
    if (disposed || version !== compareVersion || current.value?.id !== take.id) return
    comparison.value = detail
    olderComparison.value = earlier && detail && earlier.created_at < detail.created_at ? earlier : null
  } catch {
    if (!disposed && version === compareVersion && current.value?.id === take.id)
      comparisonError.value = '暂时无法读取上一遍的录音。'
  } finally {
    if (version === compareVersion) comparisonLoading.value = false
  }
}
function showComparison() {
  reveal(feedback.value?.comparisonPanel, 'start')
}
function progressComplete() {
  if (!freshPracticeId.value || freshPracticeId.value !== current.value?.id || !result.value ||
    pendingRecording.value || area.value || readingAloud.value) return
  const rect = workflow.value?.getBoundingClientRect()
  if (rect && rect.top < window.innerHeight && rect.bottom > 0)
    reveal(observation.value, 'start')
}
async function poll(id: string) {
  if (disposed || id !== submittedId) return
  let state: Practice
  try {
    if (performance.now() - startedPolling > 180000)
      throw new Error('分析仍在进行，稍后可继续查看。')
    state = await speechApi<Practice>('/practices/' + id, { cache: 'no-store' })
  } catch (caught) {
    if (disposed || id !== submittedId) return
    busy.value = false
    interruptedId.value = id
    error.value =
      caught instanceof TypeError
        ? '暂时连不上分析服务。录音已提交，可以继续查看进度。'
        : caught instanceof Error
          ? caught.message
          : '暂时无法读取录音分析进度。'
    return
  }
  if (disposed || id !== submittedId) return
  current.value = state
  if (!['completed', 'failed'].includes(state.status)) {
    const elapsed = performance.now() - startedPolling
    pollTimer = setTimeout(() => poll(id), elapsed < 2200 ? 100 : elapsed < 13000 ? 300 : 1000)
    return
  }
  busy.value = false
  if (state.status === 'failed') {
    void refresh().catch(() => {})
    nextTick(() => reveal(observation.value, 'start'))
    return
  }
  freshPracticeId.value = id
  practices.value = [state, ...practices.value.filter((item) => item.id !== id)]
  void compareLast(state)
  await loadMemory()
  if (disposed || id !== submittedId || !memory.value.enabled) return
  trackLearning('pronunciation', 'complete', submittedLevel, {
    event_id: 'speech-' + id,
    activity_id: id,
    mode: 'practice',
    skill: 'pronunciation'
  })
}
function follow(id: string) {
  if (pendingRecording.value || managing.value) return
  clearTimeout(pollTimer)
  startedPolling = performance.now()
  remember(id)
  submittedId = id
  submittedLevel = book.value
  interruptedId.value = ''
  busy.value = true
  error.value = ''
  void poll(id)
}
watch(busy, (active) => {
  if (active) nextTick(() => reveal(workflow.value, 'start'))
})
async function submit() {
  if (!selected.value || !file.value || !canSubmit.value) return
  if (
    (start.value === '') !== (end.value === '') ||
    (start.value !== '' &&
      !(Number(start.value) >= 0 && Number(end.value) - Number(start.value) >= 0.1999))
  ) {
    error.value = '请至少保留 0.2 秒，或恢复整段录音。'
    return
  }
  stopListening()
  clearTimeout(pollTimer)
  busy.value = true
  error.value = notice.value = interruptedId.value = freshPracticeId.value = ''
  current.value = comparison.value = olderComparison.value = null
  teaching.value = undefined
  const body = new FormData()
  body.set('file', file.value, 'recording.audio')
  body.set('exercise_id', selectedId.value)
  body.set('read_confirmed', 'true')
  body.set('pitch_floor', String(floor.value))
  body.set('pitch_ceiling', String(ceiling.value))
  body.set('reference_id', referenceId.value)
  if (start.value !== '') {
    body.set('start_s', start.value)
    body.set('end_s', end.value)
  }
  try {
    const state = await speechApi<{ id: string }>('/analyses', { method: 'POST', body })
    if (!disposed) follow(state.id)
  } catch (caught) {
    busy.value = false
    error.value = caught instanceof Error ? caught.message : '提交未完成。'
    void checkService()
  }
}
async function restoreRecording() {
  if (!current.value || locked.value) return
  managing.value = true
  try {
    const response = await fetch(current.value.audio_url, { credentials: 'same-origin' })
    if (!response.ok) throw new Error('录音已无法读取，请重新录音。')
    const blob = await response.blob()
    if (!disposed) {
      const bounds = result.value?.selection
      receiveRecording(blob, '上次录音')
      if (bounds && bounds.end_s - bounds.start_s >= 0.1999) {
        start.value = String(bounds.start_s)
        end.value = String(bounds.end_s)
      }
    }
  } catch (caught) {
    error.value = (caught as Error).message
  } finally {
    managing.value = false
  }
}
async function removePractice() {
  const item = current.value
  if (!item || locked.value || !window.confirm('删除这次录音、分析和对应教学记录？')) return
  managing.value = true
  try {
    await speechApi('/practices/' + item.id, { method: 'DELETE' })
    if (referenceId.value === item.id) referenceId.value = 'builtin'
    clearTake()
    await refresh()
    notice.value = '已删除本次练习。'
    reveal(studio.value, 'start')
  } catch (caught) {
    error.value = (caught as Error).message
  } finally {
    managing.value = false
  }
}
async function makeReference() {
  const item = current.value
  if (!item || locked.value) return
  managing.value = true
  try {
    await speechApi('/practices/' + item.id + '/reference', { method: 'POST' })
    await refresh()
    if (current.value?.id !== item.id) return
    referenceId.value = item.id
    remember(item.id)
    notice.value = '下次跟读将使用这次录音作参照。'
  } catch (caught) {
    error.value = (caught as Error).message
  } finally {
    managing.value = false
  }
}
async function changeMemory(enabled: boolean) {
  if (managing.value) return
  managing.value = true
  error.value = ''
  try {
    memory.value = await speechApi<Memory>('/memory', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    })
  } catch (caught) {
    error.value = (caught as Error).message
  } finally {
    managing.value = false
  }
}
function exportData() {
  if (!result.value) return
  const chart = result.value.chart
  const content = [
    'time_s,f0_hz,relative_semitones,energy_dbfs,intensity_db,hnr_db',
    ...chart.time_s.map(
      (t, i) => `${t},${chart.f0_hz[i] ?? ''},${chart.semitones[i] ?? ''},${chart.energy_dbfs[i]},${chart.intensity_db?.[i] ?? ''},${chart.hnr_db?.[i] ?? ''}`
    )
  ].join('\n')
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `pronunciation-${current.value?.id}.csv`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
async function alteredSample() {
  if (!current.value || altering.value) return
  const practiceId = current.value.id
  const mode = synthesisMode.value
  altering.value = true
  synthesisError.value = ''
  stopListening()
  try {
    const body = new FormData()
    body.set('mode', mode)
    const response = await fetch(`/api/pronunciation/practices/${practiceId}/resynthesis`, {
      method: 'POST',
      body
    })
    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      throw new Error(data.detail || '当前录音不适合生成试听，请检查参照和录音质量。')
    }
    const synthesized = await response.blob()
    if (disposed || current.value?.id !== practiceId || synthesisMode.value !== mode) return
    clearSynthesis()
    alteredUrl.value = URL.createObjectURL(synthesized)
    synthesisVersion.value = response.headers.get('X-Synthesis-Skill') || ''
    if (!area.value && !readingAloud.value) void audio.play(alteredUrl.value, 'synthesis')
  } catch (caught) {
    if (current.value?.id === practiceId && !disposed) synthesisError.value = (caught as Error).message
  } finally {
    altering.value = false
  }
}

async function loadPage() {
  initial.value = true
  error.value = ''
  const version = selectionVersion
  try {
    const catalog = await speechApi<{ exercises: Exercise[] }>('/catalog')
    if (disposed) return
    void checkService()
    exercises.value = catalog.exercises.filter(
      (item) =>
        ['sentence_stress', 'intonation', 'rhythm'].includes(item.kind) &&
        /\S+\s+\S+/.test(item.text)
    )
    if (!selected.value) selectedId.value = exercises.value[0]?.id || ''
    if (!selected.value) throw new Error('暂时没有可跟读的句子，请重新载入。')
    void loadMemory()
    try {
      await refresh()
    } catch {
      notice.value = '上次练习暂时无法读取，可以直接录音。'
      return
    }
    if (
      disposed ||
      version !== selectionVersion ||
      file.value ||
      locked.value ||
      area.value ||
      readingAloud.value
    )
      return
    const saved = readSession()
    const sentences = new Set(exercises.value.map((item) => item.id))
    const history = practices.value.filter((item) => sentences.has(item.exercise_id) && !item.is_reference)
      .sort((a, b) => b.created_at - a.created_at)
    const recent = history.find((item) => item.id === saved?.id)
    const take = recent || history.find((item) => ['queued', 'processing'].includes(item.status))
      || history.find((item) => item.status === 'completed' && Number.isFinite(item.observations?.score_total))
      || history.find((item) => item.status === 'completed')
    if (!take) return
    selectedId.value = take.exercise_id
    if (recent && saved) {
      if (saved.floor >= 50 && saved.floor < saved.ceiling && saved.ceiling <= 1000) {
        floor.value = saved.floor
        ceiling.value = saved.ceiling
      }
      if (personalReferences.value.some((p) => p.id === saved.reference))
        referenceId.value = saved.reference
    }
    if (['queued', 'processing'].includes(take.status)) {
      current.value = take
      follow(take.id)
    } else {
      try {
        const detail = await speechApi<Practice>('/practices/' + take.id, { cache: 'no-store' })
        if (
          disposed || version !== selectionVersion || area.value || readingAloud.value ||
          file.value ||
          locked.value ||
          selectedId.value !== detail.exercise_id ||
          take.id !== detail.id || (recent && readSession()?.id !== detail.id)
        )
          return
        current.value = detail
        if (detail.status === 'completed') {
          remember(detail.id)
          void compareLast(detail)
        }
      } catch {
        if (!disposed && !file.value && !locked.value)
          notice.value = '未能完整恢复上次练习，可继续录音。'
      }
    }
  } catch (caught) {
    error.value = (caught as Error).message
  } finally {
    initial.value = false
  }
}
onMounted(() => {
  browserVoice.value = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window
  void loadPage()
})
onBeforeUnmount(() => {
  disposed = true
  stopReading()
  clearTimeout(pollTimer)
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  if (alteredUrl.value) URL.revokeObjectURL(alteredUrl.value)
})
</script>

<template>
  <TopNav
    active="pronunciation"
    :level-lock="locked ? '当前录音或分析结束后可切换级别' : undefined"
    @level-change="book = bookFromLevel($event)"
  />
  <main class="pronunciation-page">
    <audio
      ref="player"
      preload="none"
      controls
      hidden
      @playing="audio.tick"
      @seeked="audio.tick"
      @timeupdate="audio.tick"
    />
    <header class="sound-heading">
      <h1 id="practice-heading">发音纠正</h1>
      <div v-if="selected" class="desk-actions">
        <button v-if="archived" type="button" class="solid-button" :disabled="locked" @click="leaveReport()">
          返回本次练习
        </button>
        <button v-else-if="hasReport && !pendingRecording" type="button" class="quiet-button" @click="reveal(observation, 'start')">
          查看评分
        </button>
        <button v-else-if="needsScore && lastScored && !failedTake" type="button" class="quiet-button"
          :disabled="locked" @click="viewLastReport">查看上次评分</button>
        <button v-if="exercises.length > 1" type="button" class="quiet-button" :disabled="locked" @click="nextSentence">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 10a8 8 0 0 0-14-3L3 10m0-5v5h5M4 14a8 8 0 0 0 14 3l3-3m0 5v-5h-5" />
          </svg>
          换一句
        </button>
        <button type="button" class="quiet-button" :disabled="locked" @click="input?.click()">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 15v3q0 2 2 2h12q2 0 2-2v-3M12 15V4m-5 5 5-5 5 5" />
          </svg>
          导入音频
        </button>
        <input
          ref="input"
          type="file"
          hidden
          accept="audio/*,.wav,.m4a,.ogg,.mp3,.flac,.opus,.aac"
          :disabled="locked"
          @change="upload"
        />
      </div>
    </header>
    <div v-if="!selected" class="speech-sheet load-message" :role="initial ? 'status' : 'alert'">
      {{ initial ? '正在载入句子…' : error }}
      <button v-if="!initial" class="quiet-button" type="button" @click="loadPage">重新载入</button>
    </div>
    <div v-else class="practice-desk">
      <section ref="studio" class="speech-sheet read-studio" aria-labelledby="practice-heading">
        <div class="text-and-actions">
          <div class="prompt-copy">
            <p lang="en" class="phrase" aria-live="polite" :class="{ long: selected.text.length > 30 }">
              {{ selected.text }}
            </p>
          </div>
          <div class="control-strip">
            <label v-if="personalReferences.length && !result" class="reference-picker">
              发音参照
              <select v-model="referenceId" :disabled="locked" aria-label="发音参照">
                <option value="builtin">标准示范</option>
                <option v-for="item in personalReferences" :key="item.id" :value="item.id">
                  本人录音 · {{ new Date(item.created_at * 1000).toLocaleString('zh-CN') }}
                </option>
              </select>
            </label>
            <div class="primary-actions">
              <button
                class="quiet-button sample"
                :class="{ playing: normalPlaying }"
                type="button"
                :disabled="pendingRecording || (!sampleUrl && !canReadAloud)"
                @click="playReference()"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect v-if="normalPlaying" x="5" y="5" width="14" height="14" rx="2" fill="currentColor" />
                  <path v-else d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>
                </svg>
                {{ sampleLabel }}
              </button>
              <button
                type="button"
                class="quiet-button slower"
                :class="{ playing: slowPlaying }"
                :disabled="pendingRecording || !sampleUrl"
                :aria-label="slowPlaying ? '停止慢放' : '以 0.75 倍速播放示范'"
                @click="playReference(0.75)"
              >
                {{ slowPlaying ? '停止慢放' : '0.75× 慢放' }}
              </button>
              <button
                ref="recordButton"
                type="button"
                class="record-toggle"
                :class="[mutedRecord ? 'quiet-button' : 'solid-button', { capturing: recording }]"
                :disabled="recordDisabled"
                @click="record"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect v-if="pendingRecording" x="5" y="5" width="14" height="14" rx="2" fill="currentColor" />
                  <path v-else d="M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6"/>
                </svg>
                {{ recordLabel }}
              </button>
            </div>
            <div v-if="recording" class="record-meter">
              <span role="status">录音中</span>
              <span class="level-track" role="meter" aria-label="实时麦克风音量" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="volume">
                <i :style="{ transform: 'scaleX(' + volume / 100 + ')' }" />
              </span>
              <time aria-live="off">{{ recorder.elapsed.value.toFixed(1) }} / 30 秒</time>
            </div>
            <p v-else-if="pendingRecording" class="record-state" role="status">
              {{ recorder.state.value === 'requesting' ? '请在浏览器中允许使用麦克风。' : '正在保存录音…' }}
            </p>
            <p v-if="recorder.error.value" role="alert" class="speech-error">{{ recorder.error.value }}</p>
            <p v-if="uploadError" role="alert" class="speech-error">{{ uploadError }}</p>
            <p v-if="playbackError && !editing && !result" class="speech-error" role="alert">{{ playbackError }}</p>
          </div>
        </div>
        <VoiceReplay v-if="area && player && !pendingRecording" :key="area" class="signal-visual" :media="player" />
        <VoiceAurora
          v-else
          class="signal-visual"
          :active="recording"
          :signal="recorder.signal.value"
          :level="recorder.level.value"
          :pitch="recorder.pitch.value"
        />
      </section>
      <div v-if="available === false && !result && !busy && !pendingRecording" class="speech-error service-message" role="status">
        <span>分析服务未连接，仍可录音和回听。</span>
        <button type="button" class="quiet-button" :disabled="checking" @click="checkService">
          {{ checking ? '检测中…' : '重新检测' }}
        </button>
      </div>
      <p v-if="notice && !result" class="speech-note" role="status">{{ notice }}</p>
      <p v-if="error && !interruptedId && !editing && !result" class="speech-error" role="alert">{{ error }}</p>
      <div v-if="hasWorkflow" :key="archived?.id || 'active'" v-show="!pendingRecording" ref="workflow" class="speech-sheet flow-place">
        <AgentWorkflow
          :trace="trace"
          :busy="busy"
          :started-at="current?.created_at"
          :status="interruptedId ? 'interrupted' : current?.status"
          :teaching-state="teaching"
          :error="interruptedId ? error : current?.error"
          @complete="progressComplete"
        >
          <template #actions>
            <div v-if="hasReport && current" class="flow-nav">
              <button v-if="failedTake" type="button" class="quiet-button" :disabled="locked"
                @click="file ? reveal(editor, 'start') : restoreRecording()">
                {{ file ? '调整选段' : '取回录音' }}
              </button>
              <button v-if="comparison" type="button" class="quiet-button" @click="showComparison">
                前后对比
              </button>
              <button type="button" class="quiet-button" @click="reveal(feedback?.advicePanel, 'start')">
                智能体发音指导
              </button>
              <button type="button" class="quiet-button" @click="reveal(synthesisPanel, 'start')">
                PSOLA 原声重合成
              </button>
              <button type="button" class="solid-button" @click="reveal(observation, 'start')">
                查看评分
              </button>
            </div>
            <button
              v-else-if="interruptedId"
              class="solid-button"
              type="button"
              :disabled="locked"
              @click="follow(interruptedId)"
            >
              继续查看进度
            </button>
          </template>
        </AgentWorkflow>
      </div>
      <div v-if="!hasWorkflow || pendingRecording || editing" class="review-layout" :class="{ 'with-editor': editing }">
        <section v-if="editing && file" ref="editor" class="speech-sheet clip-panel" aria-labelledby="clip-heading">
          <header class="piece-heading">
            <h2 id="clip-heading" class="voice-section-title" data-section="PLAYBACK">回听与分析</h2>
            <a class="quiet-button" :href="previewUrl" :download="fileName">下载录音</a>
          </header>
          <AudioSelection
            v-model:start="start"
            v-model:end="end"
            :file="file"
            :disabled="locked"
            :time="area === 'input' ? audio.position.value : undefined"
            @seek="playInput"
            @invalid="invalid = $event"
          />
          <label class="confirm-line" :class="{ checked: confirmed }">
            <input v-model="confirmed" type="checkbox" :disabled="locked || !clipReady" />
            <span>我已完整读出这句话</span>
          </label>
          <div class="review-actions">
            <button
              type="button"
              class="replay-action"
              :class="[canSubmit ? 'quiet-button sample' : 'solid-button', { playing: area === 'input' }]"
              :disabled="locked || !clipReady"
              @click="playInput()"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect v-if="area === 'input'" x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/>
                <path v-else d="M3 13a9 9 0 0 1 18 0m-18 0h4v7H5a2 2 0 0 1-2-2zm18 0h-4v7h2a2 2 0 0 0 2-2z"/>
              </svg>
              {{ replayLabel }}
            </button>
            <button class="solid-button analyze-take" type="button" :disabled="!canSubmit" @click="submit">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 11v2m4-6v10m5-14v18m5-14v10m4-6v2"/>
              </svg>
              {{ current?.status === 'failed' ? '重新分析' : '分析发音' }}
            </button>
          </div>
          <p v-if="playbackError" class="speech-error" role="alert">{{ playbackError }}</p>
          <p v-if="error" class="speech-error" role="alert">{{ error }}</p>
          <p v-if="!pitchValid" class="speech-error" role="alert">音高范围须在 50 至 1000 Hz 之间，下限要低于上限。</p>
          <div v-if="available === false" class="record-note">分析服务未连接，重新检测成功后可提交。</div>
          <details class="pitch-settings">
            <summary class="quiet-button">分析设置</summary>
            <div class="settings-fields">
              <label>音高下限 <input v-model.number="floor" min="50" max="999" type="number" :disabled="locked"/> Hz</label>
              <label>上限 <input v-model.number="ceiling" min="51" max="1000" type="number" :disabled="locked"/> Hz</label>
            </div>
            <label class="remember-speech">
              <input type="checkbox" :checked="memory.enabled" :disabled="locked"
                @change="changeMemory(($event.target as HTMLInputElement).checked)"/>
              允许教学建议参考以往练习摘要
            </label>
            <p class="record-note">录音保留 30 天。教学模型会接收题目和测量数据。</p>
          </details>
        </section>
        <LivePitchPanel
          :exercise="selected"
          :file="pendingRecording ? null : file"
          :sample-url="sampleUrl"
          :sample-start="sampleRange?.start_s"
          :sample-end="sampleRange?.end_s"
          :media="player"
          :signal="recorder.signal.value"
          :recording="recording"
          :elapsed="recorder.elapsed.value"
          :start="start"
          :end="end"
          @seek="playInput"
        />
      </div>
      <div v-if="hasReport && current" v-show="!pendingRecording" ref="observation" class="observation" :class="{ 'missed-score': failedTake }">
        <div v-if="archived" class="report-return">
          <strong>上次评分 · {{ new Date(archived.created_at * 1000).toLocaleString('zh-CN') }}</strong>
          <button class="quiet-button" type="button" :disabled="locked" @click="leaveReport()">返回本次练习</button>
        </div>
        <div v-else-if="needsScore && lastScored" class="report-return">
          <strong>上次评分 · {{ lastScored.observations?.score_total?.toFixed(1) }}</strong>
          <button class="quiet-button" type="button" :disabled="locked" @click="viewLastReport">查看上次评分</button>
        </div>
        <PronunciationFeedback
          ref="feedback"
          :key="current.id"
          :practice="current"
          :previous="comparison"
          :older="olderComparison"
          :exercise="selected"
          :fresh="freshPracticeId === current.id"
          :busy="busy || pendingRecording || altering || managing"
          :retry-disabled="locked"
          :comparing="comparisonLoading"
          :comparison-error="comparisonError"
          :playback-error="playbackError"
          :media="area ? player : null"
          :playhead="playhead"
          @seek="seek"
          @retry="practiceAgain"
          @retry-comparison="current && compareLast(current)"
          @play-current="playCurrent"
          @play-previous="playPrevious"
          @play-reference="playSample"
          @coach-busy="coachBusy = $event"
          @progress="teaching = $event"
        >
          <template #synthesis>
            <section ref="synthesisPanel" class="resynthesis" aria-labelledby="synthesis-heading">
              <header class="piece-heading">
                <h2 id="synthesis-heading" class="voice-section-title" data-section="PSOLA">原声重合成</h2>
                <label class="synthesis-select">
                  <select v-model="synthesisMode" aria-label="重合成方式" :disabled="altering">
                    <option value="prosody">音高、强度与时长</option>
                    <option value="pitch">仅调整音高</option>
                  </select>
                </label>
              </header>
              <div class="tune-area">
                <button type="button" class="quiet-button" :class="{ playing: area === 'learner' }" @click="playCurrent">
                  {{ area === 'learner' ? '停止原声' : '听我的原声' }}
                </button>
                <button type="button" class="quiet-button" :class="{ playing: samplePlaying }" :disabled="!sampleUrl" @click="playSample">
                  {{ samplePlaying ? '停止示范' : result?.reference?.label.includes('本人') ? '听个人参照' : '听标准音' }}
                </button>
                <button v-if="!alteredUrl" class="solid-button" type="button" :disabled="!canSynthesize || altering"
                  :aria-busy="altering" @click="alteredSample">
                  {{ altering ? '重合成中…' : '生成纠正音' }}
                </button>
                <template v-else>
                  <button type="button" class="solid-button" :title="synthesisVersion"
                    @click="area === 'synthesis' ? audio.stop() : audio.play(alteredUrl, 'synthesis')">
                    {{ area === 'synthesis' ? '停止纠正音' : '听纠正音' }}
                  </button>
                  <a class="quiet-button" :href="alteredUrl" :download="selected.id + '-' + synthesisMode + '.wav'">下载纠正音</a>
                </template>
              </div>
              <p v-if="synthesisError" class="speech-error" role="alert">{{ synthesisError }}</p>
              <p v-else-if="!canSynthesize" class="speech-note" role="status">
                {{ !result ? '本次没有可用于重合成的声学轨迹。' : !result.reference ? '需要同题参照音。' : result.quality.octave_jumps ? '音高跳变过大，请调整音高范围后再试。' : '未能定位完整发音，请重新跟读。' }}
              </p>
            </section>
          </template>
          <template #tools>
            <p v-if="error && !interruptedId" class="speech-error" role="alert">{{ error }}</p>
            <p v-if="notice" class="speech-note" role="status">{{ notice }}</p>
            <div v-if="!archived" class="tools-content">
              <button
                v-if="!current.is_reference && result?.score?.total != null"
                class="quiet-button"
                :disabled="locked || current.id === referenceId"
                @click="makeReference"
              >
                {{ current.id === referenceId ? '已设为下次参照' : '设为下次参照' }}
              </button>
              <a class="quiet-button" :href="current.audio_url" :download="fileName || '跟读录音'"
                >下载录音</a
              >
              <button class="quiet-button" :disabled="locked" @click="restoreRecording">
                重新选段
              </button>
              <button v-if="result" class="quiet-button" @click="exportData">导出曲线数据</button>
              <button class="quiet-button remove-item" :disabled="locked" @click="removePractice">
                删除本次
              </button>
            </div>
          </template>
        </PronunciationFeedback>
      </div>
    </div>
  </main>
</template>

<style scoped src="./pronunciationPorcelain.css"></style>
