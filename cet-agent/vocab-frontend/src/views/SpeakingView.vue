<script setup lang="ts">
import { speakingCue } from '@/utils/speakingTeaching'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { trackLearning } from '@/utils/learningTrail'
import { bookFromLevel } from '@/composables/vocabSession'
import { useLevelSessions } from '@/composables/useLevelSessions'
import TopNav from '@/components/TopNav.vue'
import Live2dCanvas from '@/components/Live2dCanvas.vue'
import CharacterPicker from '@/components/speaking/CharacterPicker.vue'
import TaffyAvatar from '@/components/speaking/TaffyAvatar.vue'
import NailongAvatar from '@/components/speaking/NailongAvatar.vue'
import ExpressionAvatar from '@/components/speaking/ExpressionAvatar.vue'
import type { LocalModel } from '@/live2d/localModel'
import SpeakingShadowing from '@/components/SpeakingShadowing.vue'
import { useRoute } from 'vue-router'
import VoiceRibbon from '@/components/VoiceRibbon.vue'
import { motionAllowed } from '@/composables/studyMotion'
import { synthesize, transcribe } from '@/api/speech'
import {
  getOpening,
  listTopics,
  streamFreeTurn,
  streamPracticeTurn,
  type HistoryEntry,
  type SpeakingCharacter,
  type SpeakingPartner,
  type Topic,
} from '@/api/speaking'
import { createSentenceSpeaker } from '@/api/speechQueue'
import { logSession } from '@/api/vocab'

// Vite base=/vocab/ → 走 import.meta.env.BASE_URL 拼公共资源. 中文模型名要 encode.
const BASE = import.meta.env.BASE_URL
const MODEL_URL = `${BASE}models/jellyfish/${encodeURIComponent('星月水母.model3.json')}`
const matteId = 'nailong-matte-' + useId()
const characterKey = 'cet.speaking.partner'
function savedPartner(): SpeakingPartner {
  try {
    const saved = localStorage.getItem(characterKey)
    if (saved === 'taffy' || saved === 'nailong' || saved === 'expressions') return saved
  } catch { /* private browsing */ }
  return 'luna'
}
const character = ref<SpeakingPartner>(savedPartner())
const requestCharacter = computed<SpeakingCharacter>(() =>
  character.value === 'expressions' ? 'local' : character.value,
)
const imported = shallowRef<LocalModel>()
const localVersion = ref(0)
const avatarVersion = ref(0)
const isTaffy = computed(() => character.value === 'taffy')
const isNailong = computed(() => character.value === 'nailong')
const isExpressions = computed(() => character.value === 'expressions')
const voice = computed(() => {
  if (isNailong.value) return 'cet-nailong'
  if (isTaffy.value) return 'cet-taffy'
  if (isExpressions.value) return 'cet-xiaoyan'
  return undefined
})
const partnerName = computed(() => ({
  luna: '露娜',
  taffy: '塔菲',
  nailong: '奶龙',
  expressions: '晓艳老师',
  local: imported.value?.name || '本地角色',
})[character.value])
const background = computed(() => BASE + (isTaffy.value ? 'models/taffy/studio.svg' : 'speaking-background.png'))
type Avatar = typeof Live2dCanvas | typeof TaffyAvatar | typeof NailongAvatar | typeof ExpressionAvatar
const avatar = useTemplateRef<InstanceType<Avatar>>('avatar')
const ready = ref(false)
const preview = ref(false)
const previewError = ref('')
const previewText = computed(() => ({
  taffy: "Hi, I'm Taffy! Welcome to campus radio. What song should we play today?",
  nailong: "Hi, I'm Nailong! Let's practice English together. What made you smile today?",
  luna: "Hello, I'm Luna. Let's practice English together. How was your day?",
  local: 'In the morning, I usually take a walk.',
  expressions: "Hello, class! I'm your English coach, Xiaoyan. Let's try one more sentence together.",
})[character.value])
let previewRequest: AbortController | undefined
const requests = new AbortController()
let activeSpeaker: ReturnType<typeof createSentenceSpeaker> | undefined

type Mode = 'free' | 'practice' | 'shadowing'
const route = useRoute()
const mode = ref<Mode>(route.query.mode === 'shadowing' || route.query.mode === 'shadow' ? 'shadowing'
  : route.query.mode === 'practice' ? 'practice' : 'free')
onMounted(() => {
  if (mode.value === 'practice') void loadTopics()
})

function conversation() {
  return {
    selectedTopic: null as Topic | null,
    history: [] as HistoryEntry[],
    turnNo: 0,
    transcript: '',
    agentSaid: '',
    errMsg: '',
    drawerOpen: false,
  }
}
function sessions() { return { practice: conversation(), free: conversation() } }
const { level: selectedLevel, current } = useLevelSessions(() => ({
  luna: sessions(), taffy: sessions(), nailong: sessions(), expressions: sessions(), local: sessions(), localVersion: 0,
}))
const level = computed(() => bookFromLevel(selectedLevel.value))
const session = computed(() => current.value[character.value][mode.value === 'practice' ? 'practice' : 'free'])
watch([selectedLevel, localVersion], () => {
  if (isExpressions.value) ping()
  if (current.value.localVersion !== localVersion.value) {
    current.value.local = sessions()
    current.value.localVersion = localVersion.value
  }
}, { flush: 'sync' })

// --- 口语练习状态 ---
const topics = ref<Topic[]>([])
const openingPlaying = ref(false)
const topicsLoading = ref(false)

const topicsLoadError = ref('')
async function loadTopics() {
  if (topicsLoading.value || topics.value.length) return
  topicsLoading.value = true
  try {
    topicsLoadError.value = ''
    topics.value = await listTopics()
    if (topics.value.length === 0) {
      topicsLoadError.value = '暂无可用场景，请稍后重试。'
    }
  } catch (e) {
    topicsLoadError.value = '场景加载失败，请重试。'
    console.error('load topics failed', e)
  } finally {
    topicsLoading.value = false
  }
}

function ping() {
  avatar.value?.noteActivity()
}

function stopPreview() {
  previewRequest?.abort()
  previewRequest = undefined
  if (preview.value) avatar.value?.stopSpeech()
  preview.value = false
  previewError.value = ''
}

function choosePartner(id: SpeakingPartner, model?: LocalModel) {
  if (levelLock.value || (!model && id === character.value && ready.value)) return
  if (id === 'local' && !model && !imported.value) return
  stopPreview()
  if (id === character.value && !model) avatarVersion.value++
  if (model) {
    imported.value = model
    localVersion.value++
  }
  ready.value = false
  character.value = id
  if (id !== 'local') {
    try { localStorage.setItem(characterKey, id) } catch { /* private browsing */ }
  }
}

async function audition() {
  if (preview.value) return stopPreview()
  const target = avatar.value
  if (levelLock.value || !target || !ready.value) return
  const controller = previewRequest = new AbortController()
  preview.value = true
  previewError.value = ''
  try {
    const url = character.value === 'local' ? '/api/pronunciation/samples/pause-morning'
      : BASE + 'models/greetings/' + character.value + '.mp3' + (voice.value ? '?v=2' : '')
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) throw new Error('试听音频加载失败')
    const audio = await res.arrayBuffer()
    if (controller.signal.aborted) return
    target.noteActivity()
    target.applyExpressionIntent({ emotion: 'happy' })
    await target.speak(audio)
  } catch {
    if (!controller.signal.aborted) previewError.value = '试听失败，请检查浏览器声音权限后重试。'
  } finally {
    if (previewRequest === controller) {
      target.stopSpeech()
      previewRequest = undefined
      preview.value = false
    }
  }
}

function switchMode(next: Mode) {
  if (next === mode.value || recording.value || requestingMic.value || processing.value || openingPlaying.value) return
  ping()
  stopPreview()
  if (next === 'shadowing') ready.value = false
  mode.value = next
  if (next === 'practice') void loadTopics()
}

async function pickTopic(topic: Topic) {
  if (levelLock.value || !ready.value) return
  stopPreview()
  ping()
  session.value.selectedTopic = topic
  session.value.history = []
  session.value.turnNo = 0
  session.value.transcript = ''
  session.value.errMsg = ''
  openingPlaying.value = true
  try {
    const openingText = await getOpening(topic.id, level.value, requestCharacter.value, requests.signal)
    if (disposed) return
    session.value.history.push({ role: 'assistant', content: openingText })
    const audio = await synthesize(openingText, voice.value, requests.signal)
    if (disposed) return
    applyReplyIntent('neutral', null)
    await avatar.value?.speak(audio)
  } catch (e: unknown) {
    if (!disposed) session.value.errMsg = `开场失败: ${(e as Error)?.message ?? e}`
  } finally {
    openingPlaying.value = false
  }
}

function endPractice() {
  if (levelLock.value) return
  ping()
  // Log session (best-effort, non-blocking). Only if the user actually spoke.
  if (session.value.selectedTopic && session.value.turnNo > 0) {
    void logSession('speaking', null, {
      topic_id: session.value.selectedTopic.id,
      title: session.value.selectedTopic.title,
      level: level.value,
      turns: session.value.turnNo,
    })
  }
  session.value.selectedTopic = null
  session.value.history = []
  session.value.turnNo = 0
  session.value.transcript = ''
  session.value.errMsg = ''
}

function applyReplyIntent(emotion: string, gesture: string | null | undefined) {
  avatar.value?.applyExpressionIntent({ emotion, gesture: gesture ?? undefined })
}

// --- 麦克风: click-to-toggle ---
const recording = ref(false)
const requestingMic = ref(false)
const processing = ref(false)
const levelLock = computed(() => recording.value || requestingMic.value || processing.value || openingPlaying.value
  ? '本轮录音或播放结束后可以切换级别' : undefined)

// --- 对话抽屉 ---
const historyScrollRef = ref<HTMLElement | null>(null)
// 流式过程中如果 history 最新一条不是 assistant, agentSaid 就是"待入库"的当前回复
const streamingReply = computed(() => {
  if (!processing.value || !session.value.agentSaid) return ''
  const last = session.value.history[session.value.history.length - 1]
  return last?.role === 'assistant' ? '' : session.value.agentSaid
})
const turnCue = computed(() => {
  if (mode.value === 'shadowing' || preview.value || openingPlaying.value) return ''
  const { history, transcript } = session.value
  const last = history.at(-1)
  const index = history.length - (last?.role === 'assistant' ? 2 : 1)
  const answer = history[index]
  if (answer?.role === 'user' && answer.content === transcript) {
    const feedback = speakingCue(answer.content, 'transcript', history[index - 1]?.content)
    if (feedback) return feedback
  }
  const prompt = last?.role === 'assistant' ? last.content : history[index - 1]?.content
  const line = (prompt || previewText.value).trim().split(/(?<=[.!?])\s+/).at(-1) || ''
  return speakingCue(line, 'prompt')
})
const drawerBadge = computed(() =>
  // history 有内容且抽屉没开时展示一个圆点
  !session.value.drawerOpen && (session.value.history.length > 0 || !!streamingReply.value),
)

async function scrollDrawerToBottom() {
  await nextTick()
  const el = historyScrollRef.value
  if (el) el.scrollTop = el.scrollHeight
}

// 新消息 / 抽屉开启时自动滚到底
watch([() => session.value.history.length, () => session.value.agentSaid, () => session.value.drawerOpen], () => {
  if (session.value.drawerOpen) void scrollDrawerToBottom()
})
let mediaRecorder: MediaRecorder | undefined
let recStream: MediaStream | undefined
let recChunks: Blob[] = []
let disposed = false
const volume = ref(0)
let meterContext: AudioContext | null = null
let meterFrame = 0
function stopMeter() {
  cancelAnimationFrame(meterFrame)
  volume.value = 0
  void meterContext?.close().catch(() => {})
  meterContext = null
}
function startMeter() {
  if (!recStream || !motionAllowed.value || typeof AudioContext === 'undefined') return
  try {
    const ctx = meterContext = new AudioContext()
    const source = ctx.createMediaStreamSource(recStream)
    const analyser = ctx.createAnalyser()
    source.connect(analyser)
    analyser.fftSize = 512
    const data = new Float32Array(analyser.fftSize)
    let last = 0
    const sample = (now: number) => {
      if (ctx !== meterContext) return
      if (now - last > 50) {
        last = now
        analyser.getFloatTimeDomainData(data)
        let sum = 0
        for (const n of data) sum += n * n
        volume.value = Math.min(1, Math.sqrt(sum / data.length) * 5)
      }
      meterFrame = requestAnimationFrame(sample)
    }
    meterFrame = requestAnimationFrame(sample)
  } catch { stopMeter() }
}
watch(motionAllowed, enabled => { if (recording.value) enabled ? startMeter() : stopMeter() })
onBeforeUnmount(stopMeter)

async function startRecording() {
  stopPreview()
  requestingMic.value = true
  ping()
  session.value.errMsg = ''
  session.value.transcript = ''
  avatar.value?.setState('listening')
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (disposed) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    recStream = stream
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : ''
    mediaRecorder = new MediaRecorder(recStream, mime ? { mimeType: mime } : undefined)
    recChunks = []
    mediaRecorder.ondataavailable = (e) => e.data.size && recChunks.push(e.data)
    mediaRecorder.onstop = handleRecordingStop
    mediaRecorder.start()
    recording.value = true
    startMeter()
  } catch (e: unknown) {
    recStream?.getTracks().forEach(track => track.stop())
    recStream = undefined
    session.value.errMsg = `麦克风拒绝: ${(e as Error)?.message ?? e}`
    avatar.value?.setState('idle')
  } finally {
    requestingMic.value = false
  }
}

function stopRecording() {
  stopMeter()
  if (!mediaRecorder || mediaRecorder.state === 'inactive') return
  processing.value = !disposed
  mediaRecorder.stop()
  recStream?.getTracks().forEach((t) => t.stop())
  recStream = undefined
  recording.value = false
}

async function handleRecordingStop() {
  if (disposed) return
  processing.value = true
  avatar.value?.setState('thinking')
  const speaker = activeSpeaker = createSentenceSpeaker(async (buf) => {
    await avatar.value?.speak(buf)
  }, voice.value, requests.signal)
  try {
    const type = recChunks[0]?.type || 'audio/webm'
    const blob = new Blob(recChunks, { type })
    if (blob.size < 500) {
      session.value.errMsg = '录音太短, 请再试'
      return
    }
    const asr = await transcribe(blob, requests.signal)
    if (disposed) return
    session.value.transcript = asr.transcript || '(未识别)'
    if (!asr.transcript) {
      session.value.errMsg = asr.no_speech ? '没听清你说的, 请再试一次' : '识别为空, 请重试'
      return
    }
    session.value.history.push({ role: 'user', content: asr.transcript })

    let iter: AsyncGenerator<import('@/api/speaking').SpeakingStreamEvent>
    if (mode.value === 'practice' && session.value.selectedTopic) {
      iter = streamPracticeTurn(
        session.value.selectedTopic.id,
        level.value,
        asr.transcript,
        session.value.history.slice(0, -1),
        session.value.turnNo,
        requestCharacter.value, requests.signal,
      )
      session.value.turnNo += 1
    } else {
      iter = streamFreeTurn(asr.transcript, session.value.history.slice(0, -1), level.value, requestCharacter.value, requests.signal)
      trackLearning('speaking', 'complete', level.value, { mode: 'free', step: 'turn' })
    }

    let fullReply = ''
    let metaApplied = false
    session.value.agentSaid = ''
    for await (const evt of iter) {
      if (disposed) return
      if (evt.type === 'meta') {
        applyReplyIntent(evt.emotion, evt.gesture)
        metaApplied = true
      } else if (evt.type === 'text') {
        fullReply += evt.delta
        session.value.agentSaid = fullReply.trim()
        speaker.push(evt.delta)
      } else if (evt.type === 'error') {
        throw new Error(evt.message)
      } else if (evt.type === 'done') {
        break
      }
    }
    speaker.end()
    if (!metaApplied) applyReplyIntent('neutral', null)
    const finalText = fullReply.trim()
    if (finalText) session.value.history.push({ role: 'assistant', content: finalText })
    await speaker.waitDone()
  } catch (e: unknown) {
    if (disposed) return
    session.value.errMsg = (e as Error)?.message ?? String(e)
    speaker.cancel()
    avatar.value?.stopSpeech()
  } finally {
    avatar.value?.setState('idle')
    activeSpeaker = undefined
    processing.value = false
  }
}

function toggleMic() {
  if (!ready.value && !recording.value) return
  if (requestingMic.value || processing.value || openingPlaying.value) return
  if (mode.value === 'practice' && !session.value.selectedTopic) return
  if (recording.value) stopRecording()
  else void startRecording()
}

onBeforeUnmount(() => {
  disposed = true
  stopPreview()
  requests.abort()
  activeSpeaker?.cancel()
  if (mediaRecorder) mediaRecorder.onstop = null
  if (mediaRecorder?.state === 'recording') {
    stopRecording()
  }
})
</script>

<template>
  <div class="sp-shell" :style="{ '--nailong-matte': `url(#${matteId})` }">
    <!-- Shared by the stage and picker. Keep highlights and teeth inside the
         silhouette, then subtract the white contribution at soft edges. -->
    <svg width="0" height="0" aria-hidden="true" style="position:absolute;pointer-events:none">
      <defs>
        <filter :id="matteId" x="0%" y="0%" width="100%" height="100%" color-interpolation-filters="sRGB" primitiveUnits="objectBoundingBox">
          <feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -3 0 5.8 -1.25 0" result="pale" />
          <feGaussianBlur in="pale" stdDeviation=".024 .018" result="area" />
          <feColorMatrix in="area" x="10%" y="2%" width="80%" height="63%" type="matrix" values="0 0 0 1 0  0 0 0 1 0  0 0 0 1 0  0 0 0 -8 3.15" result="interior" />
          <feColorMatrix in="SourceGraphic" type="matrix" values="0 0 0 1 0  0 0 0 1 0  0 0 0 1 0  -1.05 0 2.75 -0.52 0" result="light" />
          <feComposite in="light" in2="interior" operator="out" result="white" />
          <feComposite in="SourceGraphic" in2="white" operator="arithmetic" k2="1" k3="-1" />
        </filter>
      </defs>
    </svg>
    <TopNav active="speaking" :level-lock="levelLock" @level-change="selectedLevel = $event" />
    <div class="sp-stage-wrap" :class="{
        'sp-follow': mode === 'shadowing',
        radio: isTaffy && mode !== 'shadowing',
        nailong: isNailong && mode !== 'shadowing',
        expressions: isExpressions && mode !== 'shadowing',
      }"
      :style="mode === 'shadowing' || isNailong || isExpressions ? undefined : { backgroundImage: `url('${background}')` }">
      <div v-if="mode !== 'shadowing'" :key="avatarVersion" class="sp-stage">
        <TaffyAvatar v-if="isTaffy" ref="avatar" @ready="ready = true" @failed="ready = false" />
        <NailongAvatar v-else-if="isNailong" ref="avatar" @ready="ready = true" @failed="ready = false" />
        <ExpressionAvatar v-else-if="isExpressions" ref="avatar" :busy="!!levelLock || preview"
          @ready="ready = true" @failed="ready = false" />
        <Live2dCanvas v-else ref="avatar" :key="character + localVersion"
          :model-url="character === 'local' && imported ? imported : MODEL_URL"
          @ready="ready = true" @failed="ready = false" />
      </div>
      <CharacterPicker v-if="mode !== 'shadowing'" :selected="character" :name="partnerName"
        :local-name="imported?.name" :busy="!!levelLock" :playing="preview" :ready="ready"
        @choose="choosePartner" @import="choosePartner('local', $event)" @preview="audition" />
      <div v-if="preview || previewError" class="sp-preview" role="status">
        {{ previewError || previewText }}
      </div>

      <!-- 顶部模式切换 -->
      <div class="sp-mode-tabs" role="group" aria-label="口语训练模式">
        <button
          type="button"
          class="sp-tab"
          :class="{ active: mode === 'free' }"
          :aria-pressed="mode === 'free'"
          :disabled="recording || requestingMic || processing || openingPlaying"
          @click="switchMode('free')"
        >自由对话</button>
        <button
          type="button"
          class="sp-tab"
          :class="{ active: mode === 'practice' }"
          :aria-pressed="mode === 'practice'"
          :disabled="recording || requestingMic || processing || openingPlaying"
          @click="switchMode('practice')"
        >口语练习</button>
        <button
          type="button"
          class="sp-tab"
          :class="{ active: mode === 'shadowing' }"
          :aria-pressed="mode === 'shadowing'"
          :disabled="recording || requestingMic || processing || openingPlaying"
          @click="switchMode('shadowing')"
        >影视跟读</button>
      </div>

      <SpeakingShadowing v-if="mode === 'shadowing'" :key="level" :level="level" />

      <!-- 场景横幅 -->
      <div v-if="mode === 'practice' && session.selectedTopic" class="sp-scene-banner">
        <div class="sp-scene-title">{{ session.selectedTopic.title }}</div>
        <div class="sp-scene-desc">{{ session.selectedTopic.scene }} · {{ session.selectedTopic.role_desc }}</div>
        <button class="sp-end-btn" :disabled="!!levelLock" @click="endPractice">
          结束练习
        </button>
      </div>

      <!-- 主题选择器 -->
      <div v-if="mode === 'practice' && !session.selectedTopic && ready" v-show="!preview" class="sp-topic-picker">
        <div class="sp-picker-header">
          <span>选择练习场景</span>
          <span class="sp-picker-level-hint">{{ level === 'cet4' ? 'CET-4' : 'CET-6' }}</span>
        </div>
        <div v-if="topics.length" class="sp-topic-grid">
          <button
            v-for="t in topics"
            :key="t.id"
            class="sp-topic-card"
            @click="pickTopic(t)"
          >
            <div class="sp-topic-title">{{ t.title }}</div>
            <div class="sp-topic-scene">{{ t.scene }}</div>
            <div class="sp-topic-role">{{ t.role_desc }}</div>
          </button>
        </div>
        <div v-else class="sp-topic-empty">
          <div>{{ topicsLoadError || '加载中…' }}</div>
          <button v-if="topicsLoadError" class="sp-retry" @click="loadTopics">重试</button>
        </div>
      </div>

      <!-- 麦克风面板: 只保留按钮 + 错误提示, 对话搬到右侧抽屉 -->
      <div class="sp-mic-panel" v-if="mode === 'free' || (mode === 'practice' && session.selectedTopic)">
        <button
          type="button"
          class="sp-mic-btn"
          :class="{ recording, processing: processing || openingPlaying }"
          :disabled="(!ready && !recording) || requestingMic || processing || openingPlaying"
          :aria-pressed="recording"
          :aria-busy="requestingMic || processing || openingPlaying"
          @click="toggleMic"
        >
          <svg v-if="recording" class="sp-mic-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="3" /></svg>
          <svg v-else class="sp-mic-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><rect x="8" y="3" width="8" height="12" rx="4" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8" /></svg>
          <VoiceRibbon class="speaking-meter" :level="volume" :active="recording" />
          <span v-if="openingPlaying">开场中…</span>
          <span v-else-if="requestingMic">等待麦克风…</span>
          <span v-else-if="recording">停止说话</span>
          <span v-else-if="processing">处理中…</span>
          <span v-else>点击说话</span>
        </button>
        <div v-if="turnCue" class="sp-turn-cue">{{ turnCue }}</div>
        <div v-if="session.errMsg" class="sp-err">{{ session.errMsg }}</div>
      </div>

      <!-- 对话记录抽屉: 从右侧滑出, handle 常驻右边缘 -->
      <aside v-if="mode !== 'shadowing'" class="sp-history-drawer" :class="{ open: session.drawerOpen }">
        <button
          class="sp-drawer-handle"
          :title="session.drawerOpen ? '收起对话' : '展开对话'"
          :aria-expanded="session.drawerOpen"
          aria-controls="speaking-history-body"
          @click="session.drawerOpen = !session.drawerOpen"
        >
          <span class="sp-drawer-handle-arrow">{{ session.drawerOpen ? '›' : '‹' }}</span>
          <span class="sp-drawer-handle-label">对话</span>
          <span v-if="drawerBadge" class="sp-drawer-handle-dot"></span>
        </button>
        <header class="sp-drawer-header">
          <span class="sp-drawer-title">对话记录</span>
          <span class="sp-drawer-count">{{ session.history.length }} 轮</span>
        </header>
        <div id="speaking-history-body" ref="historyScrollRef" class="sp-drawer-body">
          <template v-if="session.history.length || streamingReply">
            <div
              v-for="(turn, i) in session.history"
              :key="i"
              class="sp-turn"
              :class="`sp-turn-${turn.role}`"
            >
              <div class="sp-turn-label">{{ turn.role === 'user' ? '你' : partnerName }}</div>
              <div class="sp-turn-body">{{ turn.content }}</div>
            </div>
            <div v-if="streamingReply" class="sp-turn sp-turn-assistant sp-turn-streaming">
              <div class="sp-turn-label">{{ partnerName }}</div>
              <div class="sp-turn-body">{{ streamingReply }}<span class="sp-cursor">▎</span></div>
            </div>
          </template>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.sp-shell {
  --sp-light: #ffffff;
  --sp-glass: rgb(255 255 255 / 90%);
  --sp-line: rgb(213 225 241 / 90%);
  --sp-shadow: rgb(54 85 132 / 14%);
  --sp-blue-light: #669ff1;
  --sp-blue-dark: #326cc2;
  --sp-blue-tint: #edf4ff;
  --sp-error: #bd4e64;
  --sp-error-tint: #fff0f3;
  min-height: 100vh;
  background: var(--cet-body-bg);
  color: var(--cet-text);
  font-family: var(--cet-font);
  display: flex;
  flex-direction: column;
}
.sp-stage-wrap {
  position: relative;
  flex: 1;
  min-height: calc(100vh - var(--cet-nav-h, 60px));
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  overflow: hidden;
}
.sp-stage-wrap.sp-follow { overflow: visible; padding: 24px 0 56px; }
#app .sp-shell .sp-follow .sp-mode-tabs { position: relative; inset: auto; transform: none; width: max-content; max-width: calc(100% - 24px); margin: 0 auto; background: var(--cet-surface); border-color: var(--cet-line); }
.sp-stage {
  width: 100%;
  height: 100%;
  position: absolute;
  inset: 0;
}

/* 模式 tab 悬浮在 stage 顶部 */
.sp-mode-tabs {
  position: absolute;
  top: 22px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: 6px;
  padding: 4px;
  background: rgba(255, 255, 255, 0.78);
  border: 1px solid rgba(120, 150, 200, 0.4);
  border-radius: 999px;
  box-shadow: 0 2px 12px rgba(80, 110, 160, 0.18);
  z-index: 3;
}
.sp-tab {
  padding: 6px 18px;
  font-size: 13px;
  color: #4a5a7a;
  background: transparent;
  border: none;
  border-radius: 999px;
  cursor: pointer;
  user-select: none;
}
.sp-tab:hover:not(:disabled) {
  background: rgba(120, 160, 220, 0.15);
}
.sp-tab.active {
  background: linear-gradient(135deg, #7ba8e0, #5f8bc8);
  color: white;
}
.sp-tab:disabled {
  opacity: 0.55;
  cursor: default;
}

/* 场景横幅 */
.sp-scene-banner {
  position: absolute;
  top: 76px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 8px 16px;
  background: rgba(255, 255, 255, 0.82);
  border: 1px solid rgba(120, 160, 220, 0.4);
  border-radius: 10px;
  box-shadow: 0 2px 10px rgba(80, 110, 160, 0.15);
  max-width: 90vw;
  z-index: 3;
}
.sp-scene-title {
  font-size: 14px;
  font-weight: 600;
  color: #2a4a7a;
}
.sp-scene-desc {
  font-size: 12px;
  color: #5a6a8a;
}
.sp-end-btn {
  padding: 4px 12px;
  font-size: 12px;
  color: #2a4a7a;
  background: rgba(200, 220, 245, 0.5);
  border: 1px solid rgba(120, 160, 220, 0.5);
  border-radius: 999px;
  cursor: pointer;
}
.sp-end-btn:hover:not(:disabled) {
  background: rgba(180, 210, 240, 0.75);
}
.sp-end-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

/* 主题选择器 */
.sp-topic-picker {
  position: absolute;
  top: 76px;
  left: 50%;
  transform: translateX(-50%);
  width: min(880px, 92vw);
  max-height: calc(100% - 100px);
  overflow-y: auto;
  padding: 16px 20px;
  background: rgba(255, 255, 255, 0.9);
  border: 1px solid rgba(120, 150, 200, 0.4);
  border-radius: 14px;
  box-shadow: 0 4px 20px rgba(80, 110, 160, 0.2);
  z-index: 3;
}
.sp-picker-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
  font-size: 13px;
  color: #4a5a7a;
  font-weight: 500;
}
.sp-picker-level-hint {
  font-size: 11px;
  color: #8899aa;
  font-weight: 400;
}
.sp-topic-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 10px;
}
.sp-topic-card {
  padding: 12px 14px;
  text-align: left;
  background: linear-gradient(135deg, rgba(240, 246, 255, 0.9), rgba(220, 232, 250, 0.9));
  border: 1px solid rgba(120, 160, 220, 0.3);
  border-radius: 10px;
  cursor: pointer;
  transition: transform 0.15s, box-shadow 0.15s;
  font: inherit;
}
.sp-topic-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 4px 12px rgba(80, 110, 160, 0.2);
  border-color: rgba(120, 160, 220, 0.6);
}
.sp-topic-title {
  font-size: 15px;
  font-weight: 600;
  color: #2a4a7a;
  margin-bottom: 4px;
}
.sp-topic-scene {
  font-size: 12px;
  color: #5a6a8a;
  margin-bottom: 4px;
  line-height: 1.4;
}
.sp-topic-role {
  font-size: 11px;
  color: #8899aa;
  font-style: italic;
}
.sp-topic-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 24px;
  color: #a55;
  font-size: 13px;
}
.sp-retry {
  padding: 5px 14px;
  font-size: 12px;
  background: rgba(120, 160, 220, 0.2);
  border: 1px solid rgba(120, 160, 220, 0.5);
  border-radius: 999px;
  cursor: pointer;
  color: #2a4a7a;
}

/* 麦克风面板 */
.sp-mic-panel {
  position: absolute;
  left: 16px;
  bottom: 24px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
  max-width: 380px;
  z-index: 3;
}
.sp-mic-btn {
  padding: 10px 22px;
  font-size: 14px;
  color: white;
  background: linear-gradient(135deg, #7ba8e0, #5f8bc8);
  border: none;
  border-radius: 999px;
  cursor: pointer;
  user-select: none;
  box-shadow: 0 2px 12px rgba(80, 110, 160, 0.25);
}
.sp-mic-btn:hover:not(:disabled) {
  background: linear-gradient(135deg, #8ab5e8, #6e9ad0);
}
.sp-mic-btn.recording {
  background: linear-gradient(135deg, #e07b7b, #c85f5f);
  animation: sp-pulse 1.2s ease-in-out infinite;
}
.sp-mic-btn.processing {
  background: linear-gradient(135deg, #b0b0b0, #909090);
  cursor: default;
}
@keyframes sp-pulse {
  0%, 100% { box-shadow: 0 2px 12px rgba(200, 95, 95, 0.35); }
  50%      { box-shadow: 0 2px 20px rgba(200, 95, 95, 0.6); }
}
.sp-turn-cue {
  padding: 0 8px 4px;
  color: var(--cet-ink);
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.sp-err {
  padding: 6px 12px;
  background: rgba(255, 220, 220, 0.85);
  border: 1px solid rgba(200, 100, 100, 0.5);
  border-radius: 8px;
  font-size: 12px;
  color: #a33;
  max-width: 380px;
}

/* --- 对话抽屉 --- */
.sp-history-drawer {
  position: absolute;
  top: 0;
  right: 0;
  height: 100%;
  width: min(400px, 92vw);
  transform: translateX(100%);
  transition: transform 0.28s cubic-bezier(0.4, 0, 0.2, 1);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(8px);
  border-left: 1px solid rgba(120, 150, 200, 0.4);
  box-shadow: -6px 0 24px rgba(80, 110, 160, 0.15);
  display: flex;
  flex-direction: column;
  z-index: 20;
}
.sp-history-drawer.open {
  transform: translateX(0);
}

.sp-drawer-handle {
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
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid rgba(120, 150, 200, 0.35);
  border-right: none;
  border-radius: 10px 0 0 10px;
  box-shadow: -4px 2px 10px rgba(80, 110, 160, 0.12);
  cursor: pointer;
  color: #4a5a7a;
  font-family: inherit;
}
.sp-drawer-handle:hover {
  background: rgba(240, 246, 255, 0.98);
  color: #2a4a7a;
}
.sp-drawer-handle-arrow {
  font-size: 20px;
  line-height: 1;
  font-weight: 600;
}
.sp-drawer-handle-label {
  writing-mode: vertical-rl;
  font-size: 11px;
  letter-spacing: 2px;
}
.sp-drawer-handle-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 8px;
  height: 8px;
  background: #e07b7b;
  border-radius: 50%;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.9);
}

.sp-drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 1px solid rgba(120, 150, 200, 0.2);
  flex-shrink: 0;
}
.sp-drawer-title {
  font-size: 14px;
  font-weight: 600;
  color: #2a4a7a;
}
.sp-drawer-count {
  font-size: 11px;
  color: #8899aa;
}

.sp-drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 14px 16px 22px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  scroll-behavior: smooth;
}
.sp-drawer-empty {
  color: #8899aa;
  font-size: 13px;
  text-align: center;
  padding: 40px 20px;
}

.sp-turn {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-width: 85%;
}
.sp-turn-user {
  align-self: flex-end;
  align-items: flex-end;
}
.sp-turn-assistant {
  align-self: flex-start;
  align-items: flex-start;
}
.sp-turn-label {
  font-size: 10px;
  color: #8899aa;
  padding: 0 4px;
}
.sp-turn-body {
  padding: 8px 12px;
  border-radius: 12px;
  font-size: 13px;
  line-height: 1.5;
  word-break: break-word;
  white-space: pre-wrap;
}
.sp-turn-user .sp-turn-body {
  background: linear-gradient(135deg, #7ba8e0, #6e9ad0);
  color: white;
  border-bottom-right-radius: 4px;
}
.sp-turn-assistant .sp-turn-body {
  background: rgba(230, 240, 255, 0.9);
  color: #234;
  border: 1px solid rgba(120, 160, 220, 0.3);
  border-bottom-left-radius: 4px;
}
.sp-turn-streaming .sp-turn-body {
  background: rgba(240, 246, 255, 0.9);
  border-style: dashed;
}
.sp-cursor {
  display: inline-block;
  margin-left: 2px;
  color: #7ba8e0;
  animation: sp-cursor-blink 1s steps(1) infinite;
}
@keyframes sp-cursor-blink {
  50% { opacity: 0; }
}

#app .sp-shell { font-size: 16px; }
#app .sp-shell .sp-mode-tabs { top: 24px; gap: 4px; padding: 5px; border-color: var(--sp-line); background: var(--sp-glass); border-radius: 16px; backdrop-filter: blur(12px); box-shadow: inset 0 1px 0 var(--sp-light), 0 8px 24px -12px var(--sp-shadow); }
#app .sp-shell .sp-tab { min-height: 44px; padding: 10px 22px; border-radius: 11px; font: inherit; color: var(--cet-muted); transition: transform 160ms cubic-bezier(.23, 1, .32, 1); }
#app .sp-shell .sp-tab.active { background: linear-gradient(180deg, var(--sp-blue-light), var(--cet-brand)); color: var(--sp-light); box-shadow: inset 0 1px 0 color-mix(in srgb, var(--sp-light) 45%, transparent), 0 3px 6px var(--sp-shadow); }
#app .sp-shell .sp-scene-banner { top: 94px; width: min(880px, calc(100% - 48px)); box-sizing: border-box; padding: 16px 20px; gap: 12px 20px; border-color: var(--sp-line); border-radius: 16px; background: var(--sp-glass); backdrop-filter: blur(12px); box-shadow: 0 8px 24px -12px var(--sp-shadow); }
#app .sp-shell .sp-scene-title { font-size: 18px; font-weight: 500; color: var(--cet-ink); flex-shrink: 0; }
#app .sp-shell .sp-scene-desc { font-size: 16px; line-height: 1.6; color: var(--cet-muted); text-wrap: pretty; }
#app .sp-shell :is(.sp-end-btn, .sp-retry) { min-height: 44px; padding: 8px 16px; border-radius: 10px; background: var(--sp-light); border: 1px solid var(--sp-line); color: var(--cet-brand); font: inherit; flex-shrink: 0; }
#app .sp-shell .sp-topic-picker { top: 94px; width: min(880px, calc(100% - 48px)); max-height: calc(100% - 118px); box-sizing: border-box; padding: 24px; border-color: var(--sp-line); border-radius: 24px; background: var(--sp-glass); backdrop-filter: blur(12px); box-shadow: inset 0 1px 0 var(--sp-light), 0 24px 60px -24px var(--sp-shadow); }
#app .sp-shell .sp-picker-header { margin-bottom: 24px; gap: 16px; font-size: 20px; font-weight: 500; color: var(--cet-ink); }
#app .sp-shell .sp-picker-level-hint { font-size: 16px; color: var(--cet-muted); }
#app .sp-shell .sp-topic-grid { gap: 12px; }
#app .sp-shell .sp-topic-card { min-width: 0; padding: 20px; border-color: var(--sp-line); border-radius: 16px; background: linear-gradient(150deg, var(--sp-light), var(--cet-body-bg)); box-shadow: inset 0 1px 0 var(--sp-light); transform: none; transition: transform 180ms cubic-bezier(.23, 1, .32, 1); }
#app .sp-shell .sp-topic-title { margin-bottom: 12px; font-size: 18px; line-height: 1.4; font-weight: 500; color: var(--cet-ink); }
#app .sp-shell .sp-topic-scene { font-size: 16px; line-height: 1.7; color: var(--cet-muted); text-wrap: pretty; }
#app .sp-shell .sp-topic-role { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--sp-line); font-size: 15px; font-style: normal; line-height: 1.6; color: var(--cet-brand); }
#app .sp-shell .sp-topic-empty { color: var(--cet-muted); font-size: 16px; gap: 16px; padding: 40px 24px; }
#app .sp-shell .sp-mic-panel { left: 24px; bottom: 24px; gap: 12px; padding: 8px; max-width: min(380px, calc(100% - 72px)); border: 1px solid var(--sp-line); border-radius: 24px; background: var(--sp-glass); backdrop-filter: blur(12px); box-shadow: inset 0 1px 0 var(--sp-light), 0 12px 32px -16px var(--sp-shadow); }
#app .sp-shell .sp-mic-btn { display: inline-flex; align-items: center; justify-content: center; gap: 12px; min-height: 56px; padding: 14px 24px; border: 1px solid var(--sp-blue-light); border-radius: 17px; background: linear-gradient(180deg, var(--sp-blue-light), var(--cet-brand)); color: var(--sp-light); font: 500 17px/1.5 var(--cet-font); box-shadow: inset 0 1px 0 color-mix(in srgb, var(--sp-light) 45%, transparent), 0 4px 8px var(--sp-shadow); transition: transform 160ms cubic-bezier(.23, 1, .32, 1); }
#app .sp-shell .sp-mic-icon { width: 24px; height: 24px; flex-shrink: 0; }
#app .sp-shell .sp-mic-btn.recording { background: var(--sp-error); border-color: var(--sp-error); animation: none; }
#app .sp-shell .sp-mic-btn.processing { background: var(--cet-surface-2); border-color: var(--sp-line); color: var(--cet-muted); box-shadow: none; }
#app .sp-shell .sp-err { max-width: 100%; font-size: 16px; line-height: 1.6; background: var(--sp-error-tint); border-color: color-mix(in srgb, var(--sp-error) 35%, var(--sp-light)); color: var(--sp-error); border-radius: 12px; padding: 12px; overflow-wrap: anywhere; }
#app .sp-shell .sp-history-drawer { width: min(420px, calc(100% - 56px)); border-color: var(--sp-line); background: var(--sp-glass); backdrop-filter: blur(16px); box-shadow: -12px 0 40px -24px var(--sp-shadow); transition: transform 240ms cubic-bezier(.23, 1, .32, 1); }
#app .sp-shell .sp-drawer-handle { left: -44px; width: 44px; height: 100px; background: var(--sp-glass); border-color: var(--sp-line); border-radius: 14px 0 0 14px; color: var(--cet-brand); box-shadow: -4px 2px 12px var(--sp-shadow); }
#app .sp-shell .sp-drawer-handle-label { font-size: 16px; letter-spacing: 0; }
#app .sp-shell .sp-drawer-handle-dot { background: var(--cet-brand); box-shadow: 0 0 0 2px var(--sp-light); }
#app .sp-shell .sp-drawer-header { padding: 24px; border-color: var(--sp-line); }
#app .sp-shell .sp-drawer-title { font-size: 20px; font-weight: 500; color: var(--cet-ink); }
#app .sp-shell .sp-drawer-count { font-size: 16px; color: var(--cet-muted); font-variant-numeric: tabular-nums; }
#app .sp-shell .sp-drawer-body { padding: 24px; gap: 20px; scroll-behavior: auto; }
#app .sp-shell .sp-drawer-empty { font-size: 16px; color: var(--cet-muted); padding: 40px 12px; }
#app .sp-shell .sp-turn { gap: 6px; }
#app .sp-shell .sp-turn-label { font-size: 14px; color: var(--cet-muted); }
#app .sp-shell .sp-turn-body { font-size: 16px; line-height: 1.75; padding: 12px 16px; border-radius: 16px; }
#app .sp-shell .sp-turn-user .sp-turn-body { color: var(--sp-light); background: var(--sp-blue-dark); border-bottom-right-radius: 5px; }
#app .sp-shell .sp-turn-assistant .sp-turn-body { color: var(--cet-ink); background: var(--sp-light); border-color: var(--sp-line); border-bottom-left-radius: 5px; box-shadow: 0 2px 6px var(--sp-shadow); }
#app .sp-shell .sp-cursor { color: var(--cet-brand); }
#app .sp-shell button:focus-visible { outline: 2px solid var(--cet-brand); outline-offset: 4px; }
#app .sp-shell button:active:not(:disabled) { transform: scale(.98); }
#app .sp-shell button:disabled { cursor: not-allowed; }
@media (hover: hover) and (pointer: fine) {
  #app .sp-shell .sp-topic-card:hover { transform: translateY(-2px); border-color: var(--sp-blue-light); box-shadow: 0 8px 18px -8px var(--sp-shadow); }
  #app .sp-shell .sp-tab:not(.active):hover { background: var(--sp-blue-tint); }
  #app .sp-shell .sp-mic-btn:hover:not(:disabled):not(.recording) { background: linear-gradient(180deg, var(--sp-blue-light), var(--sp-blue-dark)); }
  #app .sp-shell .sp-mic-btn.recording:hover { background: var(--sp-error); }
}
@media (max-width: 600px) {
  #app .sp-shell .sp-mode-tabs { top: 16px; }
  #app .sp-shell .sp-tab { padding-inline: clamp(8px, 3vw, 18px); font-size: 14px; white-space: nowrap; }
  #app .sp-shell .sp-topic-picker { top: 82px; width: calc(100% - 32px); max-height: calc(100% - 102px); padding: 20px 16px; }
  #app .sp-shell .sp-topic-grid { grid-template-columns: minmax(0, 1fr); }
  #app .sp-shell .sp-picker-header { margin-bottom: 20px; font-size: 18px; }
  #app .sp-shell .sp-scene-banner { top: 82px; width: calc(100% - 32px); flex-wrap: wrap; padding: 16px; }
  #app .sp-shell .sp-scene-desc { flex-basis: 100%; order: 2; }
  #app .sp-shell .sp-end-btn { margin-left: auto; }
  #app .sp-shell .sp-mic-panel { left: 16px; bottom: 16px; }
  #app .sp-shell .sp-drawer-header, #app .sp-shell .sp-drawer-body { padding: 20px 16px; }
}
@media (prefers-reduced-motion: reduce) {
  #app .sp-shell :is(.sp-history-drawer, .sp-tab, .sp-topic-card, .sp-mic-btn) { transition: none; }
  #app .sp-shell .sp-cursor, #app .sp-shell .sp-mic-btn.recording { animation: none; }
  #app .sp-shell .sp-topic-card:hover, #app .sp-shell button:active:not(:disabled) { transform: none; }
}
.radio {
  --sp-blue-light: #f58c91;
  --sp-blue-dark: #ae3656;
  --sp-blue-tint: #fff0f0;
  --cet-brand: #cd4963;
  --sp-shadow: rgb(115 61 82 / 20%);
  --sp-line: rgb(230 200 198 / 80%);
}
.sp-stage-wrap.nailong { background: var(--rl-bg); }
.nailong .sp-preview { background: #4f3218ed; }
.sp-stage-wrap.expressions {
  color-scheme: dark;
  --cet-brand: #ff995d;
  --cet-brand-fg: #26180f;
  --cet-body-bg: #10141c;
  --cet-ink: #f1f4fa;
  --cet-muted: #bec7d6;
  --cet-surface: #202632;
  --cet-surface-2: #2d3545;
  --cet-line: #394251;
  --sp-light: var(--cet-surface);
  --sp-glass: rgb(30 36 48 / 95%);
  --sp-blue-light: #ffb47d;
  --sp-blue-dark: #ff9252;
  --sp-blue-tint: var(--cet-surface-2);
  --sp-shadow: rgb(0 0 0 / 45%);
  --sp-line: var(--cet-line);
  color: var(--cet-ink);
  background: radial-gradient(ellipse at 50% 45%, #1b2330, #0e121a 63%, #090c12);
}
.sp-preview {
  pointer-events: none; position: absolute; bottom: 38px; left: 50%; transform: translateX(-50%);
  z-index: 4; width: max-content; max-width: min(550px, calc(100% - 460px)); box-sizing: border-box;
  padding: 12px 22px; background: #212340db; border: 1px solid #ffffff60; text-align:center;
  font-size: 17px; line-height: 1.55; border-radius: 16px; color: white; text-wrap: balance;
}
@media (max-width:860px) {
  #app .sp-shell .sp-mic-panel { left:auto; right:16px; padding:5px; border-radius:16px }
  #app .sp-shell .sp-mic-btn { min-height:44px; padding:8px 14px; border-radius:11px; font-size:15px; gap:7px }
  #app .sp-shell .sp-topic-picker { max-height:calc(100% - 190px); }
  #app .sp-shell .sp-err { position:absolute; right:0; bottom:calc(100% + 8px); width:calc(100vw - 48px); max-width:80vw }
  .sp-preview { bottom: 100px; max-width:calc(100% - 48px); font-size:16px }
}
@media (max-width:600px) {
  #app .sp-shell .sp-mic-panel {right:10px}
  #app .sp-shell .sp-mic-btn {padding-inline:10px}
  #app .sp-shell .speaking-meter { width:28px }
  #app .sp-shell .sp-topic-picker { max-height:calc(100% - 170px); }
  .sp-shell {min-height:100dvh}
  .sp-stage-wrap {min-height:calc(100dvh - var(--cet-nav-h, 100px))}
  .sp-preview {bottom:85px}
}
@media (max-height:550px) and (orientation:landscape) {
  #app .sp-shell .sp-mode-tabs {top:6px}
  #app .sp-shell .sp-topic-picker {top:68px;max-height:calc(100% - 152px)}
  #app .sp-shell .sp-scene-banner {top:64px;padding-block:4px}
  #app .sp-shell .sp-scene-desc {display:none}
}

/* 横幅和试听字幕高度随文案换行，角色占用剩余空间。 */
.sp-stage-wrap:is(.radio, .nailong, .expressions) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto auto minmax(120px, 1fr) auto;
  justify-items: center;
  padding: 24px 0 clamp(16px, 3.5dvh, 40px);
  min-height: calc(100dvh - var(--cet-nav-h, 66px));
  box-sizing: border-box;
}
#app .sp-shell :is(.radio, .nailong, .expressions) :is(.sp-mode-tabs, .sp-scene-banner, .sp-stage, .sp-preview) {
  position: relative;
  inset: auto;
  transform: none;
}
:is(.radio, .nailong, .expressions) .sp-mode-tabs { grid-row: 1; }
:is(.radio, .nailong, .expressions) .sp-scene-banner { grid-row: 2; margin-top: 12px; }
:is(.radio, .nailong, .expressions) .sp-stage { grid-row: 3; height: auto; margin-top: 8px; }
:is(.radio, .nailong, .expressions) .sp-preview { grid-row: 4; margin-top: 8px; max-width: min(550px, calc(100% - 560px)); }
/* 塔菲在屏幕下沿截到膝盖，试听字幕叠在画面上，避免腿部悬空。 */
.sp-stage-wrap.radio { padding-bottom: 0; }
.radio .sp-stage, .radio .sp-preview { grid-area: 3 / 1; }
.radio .sp-preview { align-self: end; margin-bottom: clamp(16px, 3.5dvh, 40px); }
@media (max-width: 860px) {
  .sp-stage-wrap:is(.radio, .nailong, .expressions) { padding-top: 16px; }
  .sp-stage-wrap:is(.nailong, .expressions) { padding-bottom: 88px; }
  .radio .sp-preview { margin-bottom: 88px; }
  :is(.radio, .nailong, .expressions) .sp-preview { max-width: calc(100% - 32px); padding: 9px 14px; }
}
@media (max-height: 550px) and (orientation: landscape) {
  .sp-stage-wrap:is(.radio, .nailong, .expressions) { padding-top: 6px; }
  :is(.radio, .nailong, .expressions) .sp-scene-banner { margin-top: 4px; }
  :is(.radio, .nailong, .expressions) .sp-preview { font-size: 14px; padding-block: 4px; }
}
</style>
