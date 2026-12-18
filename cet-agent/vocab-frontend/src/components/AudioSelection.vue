<script setup lang="ts">
import { computed, ref, watch } from 'vue'

type Edge = 'start' | 'end'
type Bounds = [number, number]
const props = defineProps<{
  file: Blob
  start: string
  end: string
  time?: number
  disabled?: boolean
}>()
const emit = defineEmits<{
  'update:start': [value: string]
  'update:end': [value: string]
  seek: [time: number]
  invalid: [message: string]
}>()

const surface = ref<HTMLElement>()
const total = ref(0)
const exactEnd = ref(0)
const shape = ref('')
const recommendation = ref<Bounds>()
const error = ref('')
const hover = ref<number>()
const dragging = ref<Edge>()
const edges: Edge[] = ['start', 'end']
let drag: { pointer: number; x: number; first: number; last: number } | null = null
let tap: { pointer: number; x: number; y: number } | null = null
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const seconds = (n: number) => (n / 100).toFixed(2)
const percent = (n: number) => (100 * n) / total.value + '%'
const first = computed(() => clamp(Math.round(Number(props.start || 0) * 100), 0, total.value - 20))
const last = computed(() =>
  clamp(
    props.end ? Math.round(Number(props.end) * 100) : total.value,
    first.value + 20,
    total.value
  )
)
const cursor = computed(() =>
  props.time == null ? hover.value : clamp(props.time * 100, 0, total.value)
)
const duration = computed(() => {
  const to = last.value === total.value ? exactEnd.value : last.value / 100
  return Math.max(0, to - first.value / 100).toFixed(2)
})
const complete = computed(() => first.value === 0 && last.value === total.value)
const suggested = computed(() => {
  const bounds = recommendation.value
  return bounds && bounds[0] === first.value && bounds[1] === last.value
})

function choose(start: number, end: number, edge?: Edge) {
  if (props.disabled || !total.value) return
  start = clamp(Math.round(start), 0, total.value - 20)
  end = clamp(Math.round(end), 20, total.value)
  if (edge === 'start') start = Math.min(start, end - 20)
  else end = Math.max(end, start + 20)
  if ((end === total.value ? exactEnd.value : end / 100) - start / 100 < 0.1999) {
    if (edge === 'start' || end === total.value) start = Math.max(0, start - 1)
    else end++
  }
  const full = start === 0 && end === total.value
  emit('update:start', full ? '' : seconds(start))
  emit('update:end', full ? '' : end === total.value ? exactEnd.value.toFixed(3) : seconds(end))
}

function begin(event: PointerEvent, edge: Edge) {
  if (props.disabled || !event.isPrimary || event.button !== 0) return
  const target = event.currentTarget as HTMLElement
  target.focus({ preventScroll: true })
  target.setPointerCapture(event.pointerId)
  drag = { pointer: event.pointerId, x: event.clientX, first: first.value, last: last.value }
  dragging.value = edge
  hover.value = undefined
}
function move(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer || !surface.value || !dragging.value) return
  const delta =
    ((event.clientX - drag.x) / surface.value.getBoundingClientRect().width) * total.value
  if (dragging.value === 'start') choose(drag.first + delta, drag.last, 'start')
  else choose(drag.first, drag.last + delta, 'end')
}
function finish() {
  drag = null
  dragging.value = undefined
}
function step(event: KeyboardEvent, edge: Edge) {
  if (props.disabled) return
  const start = edge === 'start'
  const value = start ? first.value : last.value
  const amount = event.shiftKey ? 10 : 1
  const moves: Record<string, number> = {
    Home: start ? 0 : first.value + 20,
    End: start ? last.value - 20 : total.value,
    ArrowRight: value + amount,
    ArrowUp: value + amount,
    ArrowLeft: value - amount,
    ArrowDown: value - amount
  }
  if (!(event.key in moves)) return
  event.preventDefault()
  if (start) choose(moves[event.key], last.value, 'start')
  else choose(first.value, moves[event.key], 'end')
}

function locate(event: MouseEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  return clamp(((event.clientX - box.left) / box.width) * total.value, 0, total.value)
}
function markTap(event: PointerEvent) {
  if (event.isPrimary && event.button === 0) {
    tap = { pointer: event.pointerId, x: event.clientX, y: event.clientY }
  }
}
function seekTap(event: PointerEvent) {
  if (!tap || tap.pointer !== event.pointerId) return
  if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < 9) listen(locate(event))
  tap = null
}
function listen(at: number) {
  if (props.disabled) return
  hover.value = clamp(at, 0, total.value - 4)
  emit('seek', hover.value / 100)
}
function navigate(event: KeyboardEvent) {
  if (props.disabled) return
  const at = cursor.value ?? first.value
  if (event.key === 'Enter' || event.key === ' ') listen(at)
  else if (event.key === 'Home') hover.value = 0
  else if (event.key === 'End') hover.value = total.value
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    hover.value = clamp(at + (event.key === 'ArrowRight' ? 10 : -10), 0, total.value)
  } else return
  event.preventDefault()
}

async function envelope(audio: AudioBuffer, cancelled: () => boolean) {
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))
  const lower = new Float32Array(1000)
  const upper = new Float32Array(1000)
  const block = Math.round(audio.sampleRate / 100)
  const rms: number[] = []
  let deadline = performance.now() + 5
  for (let offset = 0; offset < audio.length; offset += block) {
    const end = Math.min(audio.length, offset + block)
    let energy = 0
    for (let i = offset; i < end; i++) {
      let sample = 0
      for (const channel of channels) sample += channel[i]
      sample /= channels.length
      const bin = Math.floor((1000 * i) / audio.length)
      lower[bin] = Math.min(lower[bin], sample)
      upper[bin] = Math.max(upper[bin], sample)
      energy += sample * sample
    }
    rms.push(Math.sqrt(energy / (end - offset)))
    if (performance.now() >= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (cancelled()) return
      deadline = performance.now() + 5
    }
  }
  const sorted = [...rms].sort((a, b) => a - b)
  const peak = sorted[sorted.length - 1]
  if (!(peak > 0.000001)) {
    return { duration: Math.round(audio.duration * 100), recommended: undefined, path: 'M0 49.5H1000V50.5H0Z' }
  }
  const loud = Math.max(sorted[Math.floor(sorted.length * 0.95)], peak / 10)
  const floor = sorted[Math.floor(sorted.length * 0.1)]
  const threshold = Math.max(loud * 0.05, Math.min(floor * 2.5, loud * 0.3))
  const active = rms.map(
    (value, i) => value >= threshold && (rms[i - 1] >= threshold || rms[i + 1] >= threshold)
  )
  const duration = Math.round(audio.duration * 100)
  const a = active.indexOf(true)
  const b = active.lastIndexOf(true)
  const start = Math.max(0, a - 10)
  const end = Math.min(duration, b + 15)
  const recommended: Bounds | undefined =
    a >= 0 && end - start >= 20 && (start > 0 || end < duration) ? [start, end] : undefined
  const height = (value: number) =>
    (
      50 -
      45 * Math.sign(value) * Math.min(1, Math.log1p((2.5 * Math.abs(value)) / loud) / Math.log(10))
    ).toFixed(1)
  let path = 'M0 50'
  for (let i = 0; i < upper.length; i++) path += 'L' + i + ' ' + height(upper[i])
  for (let i = lower.length - 1; i >= 0; i--) path += 'L' + i + ' ' + height(lower[i])
  return { duration, recommended, path: path + 'Z' }
}

watch(
  () => props.file,
  async (file, _, cleanup) => {
    let stale = false
    cleanup(() => {
      stale = true
    })
    finish()
    tap = null
    hover.value = undefined
    total.value = 0
    shape.value = ''
    error.value = ''
    emit('invalid', '正在读取录音波形…')
    recommendation.value = undefined
    const reject = (message: string) => {
      if (stale) return
      error.value = message
      emit('invalid', message)
    }
    if (!file?.size) return reject('录音文件为空，请重新录音或选择其他文件。')
    try {
      const bytes = await file.arrayBuffer()
      if (stale) return
      const decoder = new OfflineAudioContext(1, 1, 24000)
      const audio = await decoder.decodeAudioData(bytes)
      if (stale) return
      if (audio.duration > 30) return reject('录音超过 30 秒，请截短后再导入。')
      if (audio.duration < 0.25) return reject('录音不足 0.25 秒，请完整读一遍。')
      const result = await envelope(audio, () => stale)
      if (stale) return
      if (!result) return
      exactEnd.value = Math.floor(audio.duration * 1000) / 1000
      total.value = result.duration
      recommendation.value = result.recommended
      shape.value = result.path
      emit('invalid', '')
    } catch {
      reject('无法读取录音，请换用 WAV、MP3 或浏览器录制的音频。')
    }
  },
  { immediate: true }
)
</script>

<template>
  <section class="audio-selection" aria-label="录音波形和选区">
    <p v-if="error" class="selection-error" role="alert">{{ error }}</p>
    <p v-else-if="!total" role="status">正在读取录音波形…</p>
    <template v-else>
      <div class="selection-times">
        <span
          >起点 <b>{{ seconds(first) }}</b> 秒</span
        >
        <span class="play-time" aria-live="off">
          {{ cursor != null ? seconds(cursor) + ' 秒' : (complete ? '整段 ' : '选段 ') + duration + ' 秒' }}
        </span>
        <span
          >终点 <b>{{ seconds(last) }}</b> 秒</span
        >
      </div>
      <div class="wave-window" :class="{ dragging, disabled, tight: last - first < total * 0.15 }">
        <div ref="surface" class="wave-surface">
          <div
            class="wave-seek"
            role="slider"
            aria-label="试听位置，左右键移动，回车播放"
            :tabindex="disabled ? -1 : 0"
            :aria-disabled="disabled"
            :aria-valuemin="0"
            :aria-valuemax="total / 100"
            :aria-valuenow="Number(seconds(cursor ?? first))"
            :aria-valuetext="seconds(cursor ?? first) + ' 秒'"
            @pointerdown="markTap"
            @pointerup="seekTap"
            @pointercancel="tap = null"
            @click="!$event.detail && listen(locate($event))"
            @keydown="navigate"
            @mousemove="hover = locate($event)"
            @mouseleave="hover = undefined"
            @focus="hover = first"
            @blur="hover = undefined"
          >
            <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
              <path :d="shape" />
            </svg>
            <svg
              class="selected-wave"
              viewBox="0 0 1000 100"
              preserveAspectRatio="none"
              :style="{
                clipPath: 'inset(0 ' + percent(total - last) + ' 0 ' + percent(first) + ')'
              }"
              aria-hidden="true"
            >
              <path :d="shape" />
            </svg>
          </div>
          <span
            v-if="cursor != null && !dragging"
            class="wave-cursor"
            :class="{ playing: time != null }"
            :style="{ left: percent(cursor) }"
          />
          <span
            v-for="edge in edges"
            :key="edge"
            :class="['wave-handle', edge, { active: edge === dragging }]"
            :style="{ left: percent(edge === 'start' ? first : last) }"
            role="slider"
            :tabindex="disabled ? -1 : 0"
            :aria-disabled="disabled"
            :aria-label="edge === 'start' ? '波形选区起点' : '波形选区终点'"
            :aria-valuemin="edge === 'start' ? 0 : (first + 20) / 100"
            :aria-valuemax="edge === 'start' ? (last - 20) / 100 : total / 100"
            :aria-valuenow="(edge === 'start' ? first : last) / 100"
            :aria-valuetext="seconds(edge === 'start' ? first : last) + ' 秒'"
            @pointerdown="begin($event, edge)"
            @pointermove="move"
            @pointerup="finish"
            @pointercancel="finish"
            @lostpointercapture="finish"
            @keydown="step($event, edge)"
          >
            <i aria-hidden="true" />
          </span>
        </div>
      </div>
      <div class="selection-tools">
        <span v-if="!complete">已选 {{ duration }} 秒</span>
        <button
          v-if="recommendation"
          type="button"
          :disabled="disabled || suggested"
          @click="choose(...recommendation)"
        >
          推荐选段
        </button>
        <button
          v-if="recommendation || !complete"
          type="button"
          :disabled="disabled || complete"
          @click="choose(0, total)"
        >
          恢复整段
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.audio-selection {
  --sw-ink: var(--desk-ink, #242b24);
  --sw-muted: var(--desk-hint, #655f52);
  --sw-track: var(--cet-surface-2, #f0eee5);
  --sw-wave: var(--rl-strong-line, #93968a);
  --sw-selection: color-mix(in srgb, var(--sw-accent) 11%, var(--rl-raised, #fffcf6));
  --sw-line: var(--desk-line, #d8d3c6);
  --sw-accent: var(--desk-accent, #185d55);
  --sw-cursor: var(--desk-em, #b4521e);
  --sw-grip: var(--desk-paper, #fffdf5);
  container-type: inline-size;
  min-width: 0;
  margin: 14px 0;
  color: var(--sw-muted);
  font-size: var(--desk-control, 16px);
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
}
.audio-selection p {
  margin: 10px 0;
}
.audio-selection .selection-error {
  color: var(--rl-error, var(--sw-cursor));
}
.selection-times,
.selection-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
}
.selection-times {
  position: relative;
  margin-bottom: 8px;
}
.selection-times b {
  color: var(--sw-ink);
  font-weight: 650;
  font-size: 1.1em;
}
.selection-times .play-time {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  color: var(--sw-cursor);
  white-space: nowrap;
  font-weight: 600;
}
.wave-window {
  padding-inline: 16px;
  background: var(--sw-track);
  border-radius: var(--rl-control, 9px);
  border: 1px solid var(--sw-line);
  user-select: none;
}
.wave-surface {
  position: relative;
  height: 100px;
}
.wave-seek {
  position: absolute;
  inset: 0;
  cursor: crosshair;
  touch-action: pan-y;
  border-radius: 10px;
}
.wave-seek svg {
  display: block;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  color: var(--sw-wave);
  fill: currentColor;
  pointer-events: none;
}
.wave-seek svg.selected-wave {
  color: var(--sw-accent);
  background: var(--sw-selection);
}
.wave-seek::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 0;
  right: 0;
  height: 1px;
  opacity: 0.32;
  background: var(--sw-accent);
}
.wave-cursor {
  position: absolute;
  pointer-events: none;
  width: 2px;
  left: 0;
  top: 0;
  height: 100%;
  background: var(--sw-cursor);
  opacity: 0.62;
  transform: translateX(-1px);
}
.wave-cursor.playing {
  opacity: 1;
}
.wave-cursor.playing::before {
  content: '';
  position: absolute;
  top: -2px;
  left: -4px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--sw-cursor);
}
.wave-handle {
  position: absolute;
  top: 0;
  height: 100%;
  width: 26px;
  transform: translateX(-50%);
  touch-action: none;
  cursor: ew-resize;
  outline: none;
}
.wave-handle::before {
  content: '';
  position: absolute;
  left: calc(50% - 1px);
  width: 2px;
  height: 100%;
  background: var(--sw-accent);
}
.wave-handle i {
  position: absolute;
  display: grid;
  place-items: center;
  width: 34px;
  height: 49px;
  left: calc(50% - 17px);
  touch-action: none;
}
.wave-handle.start i {
  top: 2px;
}
.wave-handle.end i {
  bottom: 2px;
}
.wave-handle i::before {
  content: '';
  grid-area: 1 / 1;
  width: 21px;
  height: 38px;
  border-radius: 7px;
  background: var(--sw-accent);

}
.wave-handle i::after {
  content: '';
  grid-area: 1 / 1;
  width: 8px;
  height: 14px;
  border-block: 2px solid var(--sw-grip);
  background: var(--sw-grip);
  background-clip: content-box;
  padding-block: 4px;
}
.wave-window.tight .wave-handle {
  pointer-events: none;
}
.wave-window.tight:not(.disabled) .wave-handle i {
  pointer-events: auto;
}
#app .audio-selection .wave-handle:focus-visible {
  outline: none !important;
}
.wave-handle.active {
  z-index: 2;
}
.wave-handle.active i::before {
  background: var(--sw-cursor);
}
.wave-window.disabled {
  pointer-events: none;
  opacity: 0.74;
}
.wave-seek:focus-visible,
.wave-handle:focus-visible i::before {
  outline: 2px solid var(--sw-cursor);
  outline-offset: 3px;
}
.selection-tools {
  margin-top: 12px;
  flex-wrap: wrap;
}
.selection-tools span {
  margin-right: auto;
}
#app .audio-selection .selection-tools button {
  padding: 8px 14px;
  min-height: 42px;
  border: 1px solid var(--sw-line);
  background: var(--rl-raised, transparent);
  color: var(--sw-accent);
  border-radius: var(--rl-control, 9px);
  font: 580 var(--desk-control, 16px)/1.4 var(--rl-sans, system-ui, sans-serif);
  cursor: pointer;
}
#app .audio-selection .selection-tools button:not(:disabled):hover {
  background: var(--sw-selection);
  border-color: var(--sw-accent);
}
#app .audio-selection .selection-tools button:disabled {
  color: var(--sw-muted);
  opacity: 0.68;
  cursor: not-allowed;
}
@container (max-width: 400px) {
  .selection-tools span {
    width: 100%;
    font-size: 15px;
  }
  .selection-tools button {
    flex: 1;
  }
  .selection-times {
    flex-wrap: wrap;
    gap: 3px;
  }
  .selection-times .play-time {
    position: static;
    transform: none;
    order: 1;
    flex-basis: 100%;
    font-size: 15px;
    text-align: center;
  }
}
</style>
