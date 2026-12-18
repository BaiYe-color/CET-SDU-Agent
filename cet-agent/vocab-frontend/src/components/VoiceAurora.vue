<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { motionAllowed } from '@/composables/studyMotion'
import { createWater, waterLevel } from '../utils/voiceWater.js'
import { waterRenderer } from '../utils/waterRenderer.js'

const props = defineProps({
  signal: { type: Object, default: null },
  active: Boolean,
  paused: Boolean,
  pitch: Number,
  level: Number
})
const canvas = ref()
const hz = ref('—')
const volume = ref('—')
let observer, surface, water, motion, frame = 0, poll = 0, last = 0, sized = false

function resize() {
  const el = canvas.value
  if (!el || !surface) return
  const d = Math.min(window.devicePixelRatio || 1, 1.75, 1200 / Math.max(1, el.clientWidth))
  const width = Math.max(1, Math.round(el.clientWidth * d))
  const height = Math.max(1, Math.round(el.clientHeight * d))
  if (sized && el.width === width && el.height === height) return
  sized = true
  el.width = width
  el.height = height
  surface.draw()
}

function stop() {
  cancelAnimationFrame(frame)
  clearTimeout(poll)
  frame = poll = last = 0
}

function paint(now) {
  frame = poll = 0
  if (!surface || props.paused || document.hidden) return
  const dt = last ? (now - last) / 1000 : 1 / 60
  if (dt < .013) {
    frame = requestAnimationFrame(paint)
    return
  }
  const signal = props.active ? props.signal : null
  const sample = signal?.read()
  const input = signal?.status === 'live' ? sample : null
  const level = waterLevel(input)
  const pitch = level && input.pitch
  hz.value = Number.isFinite(pitch) && pitch >= 55 && pitch <= 1000 ? Math.round(pitch) : '—'
  volume.value = props.active ? Math.round(level * 100) : '—'
  if (motionAllowed.value && !motion?.matches) {
    if (water.advance(level ? input : null, dt)) surface.draw()
    if (water.moving) {
      last = now
      frame = requestAnimationFrame(paint)
      return
    }
  }
  last = 0
  if (signal) poll = window.setTimeout(() => paint(performance.now()), 40)
}

function run() {
  stop()
  if (!surface) return
  hz.value = volume.value = '—'
  if (props.paused || document.hidden || !motionAllowed.value || motion?.matches) {
    if (water.moving) {
      water.reset()
      surface.draw()
    }
    if (props.paused || document.hidden) return
  }
  if (props.active || water.moving) paint(performance.now())
}

onMounted(() => {
  motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  water = createWater()
  surface = waterRenderer(canvas.value, water)
  resize()
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(resize)
    observer.observe(canvas.value)
  }
  motion?.addEventListener?.('change', run)
  document.addEventListener('visibilitychange', run)
  run()
})
watch(() => [props.signal, props.active, props.paused, motionAllowed.value], run)
onBeforeUnmount(() => {
  stop()
  observer?.disconnect()
  surface?.dispose()
  surface = null
  motion?.removeEventListener?.('change', run)
  document.removeEventListener('visibilitychange', run)
})
</script>
<template>
  <div class="voice-aurora">
    <canvas ref="canvas" aria-hidden="true"></canvas>
    <div class="aurora-readings" role="group" aria-label="实时声音读数" aria-live="off">
      <span>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M1 10c4 0 3-6 6-6s3 12 6 12 2-6 6-6" />
        </svg>
        <span class="aurora-label">音高</span>
        <b>{{ hz }}</b> Hz
      </span>
      <span>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 14v-3m4.5 3V8M12 14V6m4.5 8V3" />
        </svg>
        <span class="aurora-label">音量</span>
        <b>{{ volume }}</b> %
      </span>
    </div>
  </div>
</template>

<style scoped>
.voice-aurora,
.voice-aurora::before,
.voice-aurora::after,
.voice-aurora :deep(*) {
  animation: none !important;
  transition: none !important;
}

.voice-aurora {
  position: relative;
  width: 100%;
  min-width: 0;
  aspect-ratio: 2.35 / 1;
  min-height: 140px;
  max-height: 360px;
  overflow: hidden;
  isolation: isolate;
  border-radius: 20px;
  background: #031128;
  pointer-events: none;
}

.voice-aurora::before {
  content: '';
  position: absolute;
  inset: 0;
  background: url('../assets/voice-stage.png') center / cover no-repeat;
  opacity: .42;
}

.voice-aurora canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

.aurora-readings {
  position: absolute;
  inset: auto 0 0;
  padding: 10px clamp(12px, 5%, 26px);
  display: flex;
  justify-content: space-between;
  color: #d6e9ff;
  font: 12px/1.45 system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
  text-shadow: 0 1px 4px #010621, 0 0 9px #010621;
  white-space: nowrap;
}

.aurora-readings > span {
  display: flex;
  align-items: center;
  gap: 4px;
}

.aurora-readings b {
  color: #f0f7ff;
  font-weight: 600;
  font-size: 14px;
  min-width: 3ch;
  text-align: right;
}

.aurora-readings svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: #89dfff;
  stroke-width: 1.7;
  stroke-linecap: round;
}

.aurora-readings > span + span svg {
  stroke: #c0adff;
}

.aurora-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
