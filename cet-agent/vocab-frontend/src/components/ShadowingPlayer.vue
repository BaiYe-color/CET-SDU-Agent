<script setup lang="ts">
import { speakingCue } from '@/utils/speakingTeaching'
import { trackLearning } from '@/utils/learningTrail'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { usePronunciationRecorder } from '@/composables/usePronunciationRecorder'
import { shadowingAsset, type ShadowingClip, type ShadowingCue } from '@/content/shadowingClips'
import {
  remember, savedShadowingProgress, savedShadowingRate, shadowingProgressKey, shadowingRateKey, shadowingRates,
} from '@/utils/shadowingProgress'

const props = defineProps<{ clip: ShadowingClip }>()
defineEmits<{ back: [] }>()

type Playback = { kind: 'full' } | { kind: 'line' | 'loop'; cue: ShadowingCue; compare?: true }
type Subtitle = 'en' | 'both' | 'off'
const video = ref<HTMLVideoElement | null>(null)
const audio = ref<HTMLAudioElement | null>(null)
const heading = ref<HTMLElement | null>(null)
const rate = ref(savedShadowingRate())
const temporaryRate = ref<number | null>(null)
const subtitle = ref<Subtitle>('en')
const progressKey = shadowingProgressKey(props.clip.level, props.clip.id)
const progress = savedShadowingProgress(progressKey, props.clip.cues.map(cue => cue.id))
const selectedId = ref(progress.cue)
const reviewIds = ref(progress.review)
const cueIndex = computed(() => props.clip.cues.findIndex(cue => cue.id === selectedId.value))
const currentCue = computed(() => props.clip.cues[cueIndex.value])
const reviewMarked = computed(() => reviewIds.value.includes(selectedId.value))
const currentMs = ref(0)
const playback = ref<Playback | null>(null)
const captionCue = computed(() => playback.value?.kind === 'full'
  ? props.clip.cues.find(cue => cue.startMs <= currentMs.value && currentMs.value < cue.endMs)
  : currentCue.value)
const durationMs = ref(props.clip.durationMs)
const ready = ref(false)
const resumeAt = ref<number | null>(null)
const waiting = ref(false)
const hearingOwn = ref(false)
const problem = ref('')
const notice = ref('')
const recordings = ref<Record<string, string>>({})
const recordedUrl = computed(() => recordings.value[selectedId.value])
const lineCue = computed(() => {
  if (subtitle.value === 'off' || !currentCue.value) return ''
  return speakingCue(currentCue.value.english, recordedUrl.value ? 'recording' : 'prompt',
    props.clip.cues[cueIndex.value - 1]?.english)
})
const subtitleList = ref<HTMLOListElement | null>(null)
let videoRequest = 0
let audioRequest = 0
let frame = 0
let recordingCueId = ''

const recorder = usePronunciationRecorder((blob) => {
  if (!recordingCueId) return
  const old = recordings.value[recordingCueId]
  if (old) URL.revokeObjectURL(old)
  recordings.value[recordingCueId] = URL.createObjectURL(blob)
  const index = props.clip.cues.findIndex(cue => cue.id === recordingCueId)
  if (index >= 0 && blob.size > 0) trackLearning('shadowing', 'complete', props.clip.level, {
    material_id: props.clip.id, index, total: props.clip.cues.length, mode: 'recording',
  })
  recordingCueId = ''
  notice.value = '录音已就绪。'
}, {
  audioConstraints: { echoCancellation: { ideal: true }, noiseSuppression: { ideal: true }, autoGainControl: { ideal: true } },
  messages: {
    unsupported: '录音需要 HTTPS 或 localhost，以及支持麦克风的浏览器。',
    interrupted: '录音被设备中断，请重录这句。',
    tooShort: '录音太短，请读完这句后再停止。',
    denied: '请在浏览器中允许使用麦克风，也可以继续听读。',
    noDevice: '未找到麦克风。连接设备后可以再试。',
  },
})
const micBusy = computed(() => recorder.state.value !== 'idle')
const recordLabel = computed(() => ({
  idle: recordedUrl.value ? '重录本句' : '录音跟读',
  requesting: '取消麦克风请求',
  recording: '停止录音',
  stopping: '正在整理录音…',
})[recorder.state.value])
const actionHint = computed(() => {
  if (recorder.state.value === 'recording') return '现在跟读这句'
  if (recorder.state.value === 'requesting') return '请在浏览器中允许麦克风'
  if (hearingOwn.value) return '正在回听我的录音'
  if (waiting.value) return '正在缓冲视频…'
  if (temporaryRate.value !== null) return `${temporaryRate.value}× 慢速重播`
  if (playback.value?.kind === 'full') return '正在播放完整片段'
  if (playback.value?.kind === 'loop') return '正在循环本句'
  if (playback.value) return '正在听原声'
  return notice.value
})

function timeLabel(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function saveProgress() {
  remember(progressKey, { cue: selectedId.value, review: reviewIds.value })
}

function selectCue(cue: ShadowingCue) {
  if (selectedId.value === cue.id) return
  selectedId.value = cue.id
  saveProgress()
}

watch(selectedId, () => {
  const list = subtitleList.value
  const line = list?.querySelector<HTMLButtonElement>('[aria-current="true"]')
  if (!list || !line || list.scrollHeight <= list.clientHeight) return
  const bounds = list.getBoundingClientRect()
  const active = line.getBoundingClientRect()
  if (active.bottom > bounds.bottom || active.top < bounds.top) {
    list.scrollTop += active.top - bounds.top - 8
  }
}, { flush: 'post' })

function setVideoRate(player: HTMLVideoElement, value: number) {
  player.playbackRate = value
  player.preservesPitch = true
  if ('webkitPreservesPitch' in player) player.webkitPreservesPitch = true
}

function clearFrame() {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
}

function stopVideo() {
  videoRequest++
  clearFrame()
  playback.value = null
  waiting.value = false
  temporaryRate.value = null
  const player = video.value
  if (player) {
    player.pause()
    setVideoRate(player, rate.value)
    currentMs.value = player.currentTime * 1000
  }
}

function stopAudio() {
  audioRequest++
  hearingOwn.value = false
  audio.value?.pause()
}

function stopSound() {
  stopVideo()
  stopAudio()
}

function seekPlayer(player: HTMLVideoElement, targetMs: number) {
  const position = Math.max(0, Math.min(targetMs, durationMs.value))
  if (Math.abs(player.currentTime * 1000 - position) > 8) player.currentTime = position / 1000
  currentMs.value = position
}

async function requestVideoPlay(player: HTMLVideoElement, request: number) {
  try {
    await player.play()
    if (request === videoRequest && !player.paused) startChecking()
  } catch {
    if (request !== videoRequest) return
    stopSound()
    problem.value = '原声播放失败，请点击重试。'
  }
}

function playVideo(intent: Playback, startMs: number, slow: number | null = null) {
  const player = video.value
  if (!player || !ready.value || micBusy.value) return
  stopSound()
  problem.value = ''
  notice.value = ''
  resumeAt.value = null
  playback.value = intent
  temporaryRate.value = slow
  setVideoRate(player, slow ?? rate.value)
  seekPlayer(player, startMs)
  void requestVideoPlay(player, videoRequest)
}

function checkTime() {
  frame = 0
  const player = video.value
  const intent = playback.value
  if (!player || player.paused || player.seeking || !intent) return
  currentMs.value = player.currentTime * 1000
  if (intent.kind === 'full') {
    if (captionCue.value) selectCue(captionCue.value)
  } else if (currentMs.value >= intent.cue.endMs) {
    if (intent.kind === 'loop') {
      seekPlayer(player, intent.cue.startMs)
      startChecking()
      return
    }
    stopVideo()
    seekPlayer(player, intent.cue.endMs)
    notice.value = '本句播放结束。'
    if (intent.compare) void playOwn()
    return
  }
  startChecking()
}

function startChecking() {
  if (!frame && playback.value && !document.hidden && !video.value?.seeking) {
    frame = requestAnimationFrame(checkTime)
  }
}

function onVideoPlaying() {
  // Native media shortcuts must not start sound while the microphone is running.
  if (!playback.value || micBusy.value || hearingOwn.value) {
    video.value?.pause()
    return
  }
  waiting.value = false
  startChecking()
}

function onVideoPause() {
  if (video.value?.paused) clearFrame()
}

function onVideoEnd() {
  const intent = playback.value
  stopVideo()
  resumeAt.value = null
  notice.value = '播放结束。'
  if (intent?.kind === 'line' && intent.compare) void playOwn()
}

function onMetadata() {
  const player = video.value
  if (!player || !Number.isFinite(player.duration)) return
  durationMs.value = player.duration * 1000
  ready.value = true
  setVideoRate(player, rate.value)
  if (cueIndex.value > 0) seekPlayer(player, currentCue.value.startMs)
}

function onVideoError() {
  stopSound()
  ready.value = false
  problem.value = '视频加载失败。请重试，也可以先查看台词。'
}

function reloadVideo() {
  problem.value = ''
  video.value?.load()
}

function scrub(event: Event) {
  const player = video.value
  if (!player) return
  const position = Number((event.target as HTMLInputElement).value)
  stopSound()
  seekPlayer(player, position)
  selectCue(props.clip.cues.find(cue => position < cue.endMs) ?? props.clip.cues[props.clip.cues.length - 1])
  resumeAt.value = position < durationMs.value ? position : null
  notice.value = ''
}

function toggleFullPlayback() {
  if (playback.value) {
    const full = playback.value.kind === 'full'
    stopSound()
    resumeAt.value = full ? currentMs.value : null
  } else {
    playVideo({ kind: 'full' }, resumeAt.value ?? 0)
  }
}

function changeRate(event: Event) {
  rate.value = Number((event.target as HTMLSelectElement).value)
  remember(shadowingRateKey, rate.value)
  temporaryRate.value = null
  if (video.value) setVideoRate(video.value, rate.value)
}

function playLine(cue = currentCue.value) {
  if (!cue || micBusy.value) return
  selectCue(cue)
  if (ready.value) playVideo({ kind: 'line', cue }, cue.startMs)
}

function playComparison() {
  if (!recordedUrl.value) return
  const cue = currentCue.value
  playVideo({ kind: 'line', cue, compare: true }, cue.startMs)
}

function nextLine(offset: number) {
  const cue = props.clip.cues[cueIndex.value + offset]
  if (cue) playLine(cue)
}

function slowReplay() {
  const cue = currentCue.value
  const slower = rate.value > 0.75 ? 0.75 : 0.5
  playVideo({ kind: 'line', cue }, cue.startMs, slower)
}

function loopLine() {
  if (playback.value?.kind === 'loop') {
    stopSound()
    return
  }
  const cue = currentCue.value
  playVideo({ kind: 'loop', cue }, cue.startMs)
}

async function playOwn() {
  const player = audio.value
  const recording = recordedUrl.value
  if (!player || !recording || micBusy.value) return
  stopSound()
  problem.value = ''
  player.src = recording
  player.currentTime = 0
  hearingOwn.value = true
  const request = audioRequest
  try {
    await player.play()
  } catch {
    if (request !== audioRequest) return
    stopAudio()
    problem.value = '录音回听失败，请重录本句。'
  }
}

function record() {
  if (recorder.state.value === 'recording') return recorder.stop()
  if (recorder.state.value === 'requesting') {
    recordingCueId = ''
    return recorder.cancel()
  }
  if (micBusy.value) return
  stopSound()
  problem.value = ''
  notice.value = ''
  recordingCueId = selectedId.value
  void recorder.start()
}

function toggleReview() {
  reviewIds.value = reviewMarked.value
    ? reviewIds.value.filter(id => id !== selectedId.value)
    : [...reviewIds.value, selectedId.value]
  saveProgress()
}

function onVisibilityChange() {
  if (document.hidden) {
    stopSound()
    if (micBusy.value) {
      recordingCueId = ''
      recorder.cancel()
      notice.value = '页面离开前台，已结束当前录音。'
    }
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  heading.value?.focus({ preventScroll: true })
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  stopSound()
  Object.values(recordings.value).forEach(url => URL.revokeObjectURL(url))
})
</script>

<template>
  <main class="shadow-practice" aria-labelledby="shadow-clip-title">
    <header class="shadow-clip-header">
      <button type="button" class="shadow-control shadow-back" @click="$emit('back')">← 返回选片</button>
      <div>
        <p class="shadow-film">{{ clip.film }} · {{ clip.category }}</p>
        <h1 id="shadow-clip-title" ref="heading" tabindex="-1">{{ clip.title }}</h1>
      </div>
    </header>

    <div class="shadow-layout">
      <section class="shadow-player" aria-label="影视跟读播放器">
        <div class="shadow-screen">
          <video
            ref="video"
            :src="shadowingAsset(clip.video)"
            :poster="shadowingAsset(clip.poster)"
            playsinline webkit-playsinline preload="metadata"
            aria-label="原版电影片段"
            @loadedmetadata="onMetadata"
            @playing="onVideoPlaying"
            @pause="onVideoPause"
            @seeked="startChecking"
            @waiting="waiting = Boolean(playback)"
            @ended="onVideoEnd"
            @error="onVideoError"
          />
          <div v-if="subtitle !== 'off' && captionCue" class="shadow-captions">
            <span lang="en">{{ captionCue.english }}</span>
            <span v-if="subtitle === 'both'" class="shadow-caption-zh">{{ captionCue.chinese }}</span>
          </div>
        </div>

        <div class="shadow-deck">
          <div class="shadow-timeline">
            <span aria-hidden="true">{{ timeLabel(currentMs) }}</span>
            <input type="range" min="0" :max="durationMs" step="1" :value="Math.round(currentMs)"
              aria-label="视频播放位置" :aria-valuetext="`${timeLabel(currentMs)} / ${timeLabel(durationMs)}`"
              :disabled="!ready || micBusy" @input="scrub" />
            <span aria-hidden="true">{{ timeLabel(durationMs) }}</span>
          </div>
          <div class="shadow-toolbar">
            <button type="button" class="shadow-control" :disabled="!ready || micBusy" @click="toggleFullPlayback">
              {{ playback ? '暂停播放' : resumeAt !== null ? '继续播放' : '播放整段' }}
            </button>
            <label>倍速
              <select :value="rate" aria-label="倍速" @change="changeRate">
                <option v-for="speed in shadowingRates" :key="speed" :value="speed">{{ speed === 1 ? '1.0' : speed }}×</option>
              </select>
            </label>
            <label>字幕
              <select v-model="subtitle" aria-label="字幕">
                <option value="en">英文</option><option value="both">中英</option><option value="off">关闭</option>
              </select>
            </label>
          </div>
          <p v-if="waiting || !ready || problem" class="shadow-status" :role="problem ? 'alert' : 'status'">
            {{ problem || (ready ? '正在缓冲视频…' : '正在加载视频…') }}
            <button v-if="problem && !ready" type="button" class="shadow-retry" @click="reloadVideo">重试</button>
          </p>
        </div>
        <p class="shadow-credit">
          {{ clip.source.credit }} · 原片 {{ clip.source.excerpt }} · 截取并添加跟读字幕。
          <a :href="clip.source.page" target="_blank" rel="noopener noreferrer">作品来源</a> ·
          <a :href="clip.source.licenseUrl" target="_blank" rel="noopener noreferrer">{{ clip.source.license }}</a>
        </p>
      </section>

      <section class="shadow-transcript" aria-labelledby="shadow-transcript-title">
        <header class="shadow-transcript-heading">
          <h2 id="shadow-transcript-title">片段台词</h2>
          <span>{{ cueIndex + 1 }} / {{ clip.cues.length }}</span>
        </header>
        <ol ref="subtitleList" class="shadow-lines">
          <li v-for="cue in clip.cues" :key="cue.id">
            <button type="button" class="shadow-line" :aria-current="cue.id === selectedId ? 'true' : undefined"
              :disabled="micBusy" @click="playLine(cue)">
              <span class="shadow-line-time">{{ timeLabel(cue.startMs) }}</span>
              <span class="shadow-line-body">
                <span class="shadow-line-speaker">{{ cue.speaker }}</span>
                <span v-if="subtitle !== 'off'" lang="en">{{ cue.english }}</span>
                <span v-if="subtitle === 'both'" class="shadow-translation">{{ cue.chinese }}</span>
              </span>
              <span v-if="reviewIds.includes(cue.id)" class="shadow-mark">再练</span>
            </button>
          </li>
        </ol>
      </section>

      <section class="shadow-exercise" aria-labelledby="shadow-focus-title">
        <div class="shadow-exercise-heading">
          <div>
            <h2 id="shadow-focus-title">跟读本句</h2>
            <p v-if="actionHint" class="shadow-status" role="status">{{ actionHint }}</p>
          </div>
          <button type="button" class="shadow-control shadow-review" :aria-pressed="reviewMarked" @click="toggleReview">
            {{ reviewMarked ? '已标记再练' : '标记再练' }}
          </button>
        </div>
        <p v-if="subtitle !== 'off'" class="shadow-target" lang="en">{{ currentCue.english }}</p>
        <p v-if="subtitle === 'both'" class="shadow-translation">{{ currentCue.chinese }}</p>
        <p v-if="lineCue" class="shadow-tip">{{ lineCue }}</p>
        <p v-if="subtitle !== 'off' && currentCue.tip" class="shadow-tip">{{ currentCue.tip }}</p>
        <div class="shadow-actions" aria-label="台词播放">
          <button class="shadow-control" type="button" :disabled="cueIndex === 0 || micBusy || !ready" @click="nextLine(-1)">上一句</button>
          <button class="shadow-control shadow-primary" type="button" :disabled="micBusy || !ready" @click="playLine()">听本句</button>
          <button class="shadow-control" type="button" :disabled="micBusy || !ready" @click="slowReplay">慢速重播</button>
          <button class="shadow-control" type="button" :disabled="micBusy || !ready" :aria-pressed="playback?.kind === 'loop'" @click="loopLine">
            {{ playback?.kind === 'loop' ? '停止循环' : '单句循环' }}
          </button>
          <button class="shadow-control" type="button" :disabled="cueIndex === clip.cues.length - 1 || micBusy || !ready" @click="nextLine(1)">下一句</button>
        </div>
        <div class="shadow-actions shadow-record" aria-label="录音对照">
          <button class="shadow-control shadow-mic" type="button" :aria-pressed="recorder.state.value === 'recording'"
            :disabled="recorder.state.value === 'stopping'" @click="record">
            <span v-if="recorder.state.value === 'recording'" class="shadow-record-dot" aria-hidden="true" />
            {{ recordLabel }}
            <span v-if="recorder.state.value === 'recording'" class="shadow-elapsed">{{ timeLabel(recorder.elapsed.value * 1000) }}</span>
          </button>
          <button class="shadow-control" type="button" :disabled="!recordedUrl || micBusy" @click="hearingOwn ? stopSound() : playOwn()">
            {{ hearingOwn ? '停止回听' : '听我的录音' }}
          </button>
          <button v-if="recordedUrl" class="shadow-control" type="button" :disabled="!ready || micBusy"
            @click="playComparison">原声 → 我的录音</button>
        </div>
        <p v-if="recorder.error.value" class="shadow-status shadow-error" role="alert">{{ recorder.error.value }}</p>
        <audio ref="audio" preload="none" @ended="stopAudio" />
      </section>
    </div>
  </main>
</template>

<style scoped src="./shadowingPlayer.css"></style>
