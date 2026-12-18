<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Measurement } from '@/api/pronunciation'
import { motionAllowed } from '@/composables/studyMotion'
import { buildScene, drawScene, type Camera, type Pick } from '@/utils/praatSpace'

const props = defineProps<{ result: Measurement; playhead?: number }>()
const emit = defineEmits<{ seek: [from: number, to?: number] }>()
const canvas = ref<HTMLCanvasElement>()
const scene = computed(() => buildScene(props.result))
const local = ref(0)
const selected = computed(() => scene.value.frames[local.value])
const turn = ref(false)
const zoom = ref(1)
const fmt = (n: number | null | undefined, d = 1) =>
  typeof n === 'number' && Number.isFinite(n) ? n.toFixed(d) : '—'
const clock = (n?: number) => fmt(n, 2)
const metric = computed(() => {
  const f = selected.value
  return [
    ['时间', clock(f?.time), 's'],
    ['音高 F₀', fmt(f?.pitch), 'Hz'],
    ['强度', fmt(f?.intensity), 'dB'],
    ['谐噪比 HNR', fmt(f?.hnr), 'dB']
  ]
})
const word = computed(() => {
  const time = selected.value?.time
  return props.result.words?.find(w => w.start_s <= time && w.end_s >= time)
})
const initial = () => ({ yaw: -0.38, tilt: 0.36, zoom: 1 })
let camera: Camera = initial()
let drag: { x: number; y: number; yaw: number; tilt: number; id: number } | undefined
let picks: Pick[] = []
let visible = false
let mounted = false
let reveal = 0
let animation = 0
let last = 0
let resize: ResizeObserver | undefined
let observer: IntersectionObserver | undefined
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

function redraw() {
  if (!visible || !mounted || animation || !scene.value.ready) return
  animation = requestAnimationFrame(paint)
}
function paint(now: number) {
  animation = 0
  if (!canvas.value || !visible || !scene.value.ready) return
  const elapsed = last ? Math.min(60, now - last) : 16
  last = now
  reveal = motionAllowed.value ? Math.min(1, reveal + elapsed / 1180) : 1
  if (turn.value && !drag) camera.yaw += elapsed / 7600
  camera.zoom = zoom.value
  picks = drawScene(canvas.value, scene.value, camera, local.value, 1 - (1 - reveal) ** 2)
  if (turn.value || reveal < 1) redraw()
}
function reset() {
  camera = initial()
  turn.value = false
  zoom.value = 1
  redraw()
}
function selectIndex(index: number) {
  local.value = clamp(index, 0, scene.value.frames.length - 1)
  reveal = 1
  redraw()
}
function point(event: PointerEvent) {
  if (!canvas.value || event.button !== 0) return
  canvas.value.setPointerCapture(event.pointerId)
  turn.value = false
  drag = { x: event.clientX, y: event.clientY, yaw: camera.yaw, tilt: camera.tilt, id: event.pointerId }
}
function move(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return
  camera.yaw = drag.yaw + (event.clientX - drag.x) / 145
  camera.tilt = clamp(drag.tilt + (event.clientY - drag.y) / 180, 0.07, 1.33)
  redraw()
}
function end(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId || !canvas.value) return
  if (event.type === 'pointerup' && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) {
    const box = canvas.value.getBoundingClientRect()
    const x = event.clientX - box.left
    const y = event.clientY - box.top
    let nearest = 40
    for (const p of picks) {
      const d = Math.hypot(p.x - x, p.y - y)
      if (d < nearest) {
        local.value = p.i
        nearest = d
      }
    }
    redraw()
  }
  drag = undefined
}
function step(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Home'].includes(event.key)) return
  event.preventDefault()
  turn.value = false
  if (event.key === 'Home') return reset()
  if (event.key === 'ArrowLeft') camera.yaw -= 0.12
  if (event.key === 'ArrowRight') camera.yaw += 0.12
  if (event.key === 'ArrowDown') camera.tilt -= 0.1
  if (event.key === 'ArrowUp') camera.tilt += 0.1
  camera.tilt = clamp(camera.tilt, 0.07, 1.33)
  redraw()
}
function replay() {
  if (!selected.value) return
  turn.value = false
  const range = props.result.selection
  const time = selected.value.time
  emit('seek', Math.max(range.start_s, word.value ? word.value.start_s - 0.06 : time - 0.35),
    Math.min(range.end_s, word.value ? word.value.end_s + 0.09 : time + 0.4))
}
function changeZoom(delta: number) {
  zoom.value = clamp(Math.round((zoom.value + delta) * 10) / 10, 0.7, 1.7)
  redraw()
}
watch(() => props.playhead, (time) => {
  const frames = scene.value.frames
  if (!frames.length || time == null || !Number.isFinite(time)) return
  let lo = 0, hi = frames.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (frames[mid].time < time) lo = mid + 1
    else hi = mid
  }
  const index = lo > 0 && time - frames[lo-1].time < frames[lo].time - time ? lo-1 : lo
  if (local.value !== index) selectIndex(index)
})
watch(scene, (next) => {
  reset()
  reveal = 0
  local.value = next.focus
  redraw()
}, { immediate: true })
watch(turn, redraw)
watch(motionAllowed, (motion) => {
  if (!motion) turn.value = false
  redraw()
})
onMounted(() => {
  mounted = true
  if (!canvas.value) return
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(redraw)
    resize.observe(canvas.value)
  }
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(entries => {
      visible = entries.some(e => e.isIntersecting)
      if (visible) redraw()
    }, { rootMargin: '50px' })
    observer.observe(canvas.value)
  } else {
    visible = true
    redraw()
  }
})
onBeforeUnmount(() => {
  mounted = false
  resize?.disconnect()
  observer?.disconnect()
  if (animation) cancelAnimationFrame(animation)
})
</script>

<template>
  <section class="acoustic-space" aria-label="Praat 三维声学轨迹">
    <header>
      <h3 class="voice-section-title" data-section="PRAAT">声学轨迹</h3>
      <div v-if="scene.ready" class="axes-tools">
        <button type="button" :aria-pressed="turn" @click="turn = !turn">{{ turn ? '停止旋转' : '自动旋转' }}</button>
        <button type="button" aria-label="缩小模型" :disabled="zoom <= .7" @click="changeZoom(-.1)">−</button>
        <button type="button" aria-label="放大模型" :disabled="zoom >= 1.7" @click="changeZoom(.1)">＋</button>
        <button type="button" @click="reset">复位</button>
      </div>
    </header>
    <div v-if="scene.ready" class="studio">
      <div class="orbital">
        <div class="legend">
          <span>颜色 · 谐噪比</span><span>−5</span><i></i><span>30 dB</span>
          <span class="empty-key">缺测</span>
        </div>
        <canvas
          ref="canvas"
          role="img"
          tabindex="0"
          aria-label="时间、音高与强度的三维轨迹，颜色表示谐噪比。拖动或用方向键旋转，点选轨迹查看实测值。"
          @pointerdown="point" @pointermove="move" @pointerup="end"
          @pointercancel="end" @lostpointercapture="end" @keydown="step"
        ></canvas>
        <footer v-if="zoom !== 1"><span>{{ Math.round(zoom * 100) }}%</span></footer>
      </div>
      <aside>
        <div class="word-name" lang="en">{{ word?.text || '—' }}</div>
        <dl>
          <div v-for="[key, value, unit] in metric" :key="key">
            <dt>{{ key }}</dt><dd>{{ value }} <small>{{ unit }}</small></dd>
          </div>
        </dl>
        <button type="button" class="listen-frame" @click="replay">
          <svg width="14" height="15" viewBox="0 0 14 15" aria-hidden="true"><path fill="currentColor" d="M2 1.8q0-1.3 1.2-.6l9.2 5.7q1 .6 0 1.2l-9.2 5.7Q2 14.5 2 13.2Z"/></svg>
          {{ word ? '回听这个词' : '回听此处' }}
        </button>
      </aside>
      <div class="time-track">
        <span>{{ clock(scene.frames[0]?.time) }} s</span>
        <input aria-label="选择声学采样帧" type="range" min="0" :max="scene.frames.length - 1"
          :value="local" :aria-valuetext="clock(selected?.time) + ' 秒'"
          @input="selectIndex(Number(($event.target as HTMLInputElement).value))" />
        <span>{{ clock(scene.frames[scene.frames.length-1]?.time) }} s</span>
      </div>
    </div>
    <p v-else class="quiet">这段录音缺少同步的音高和强度帧。重新录制并分析后可查看完整轨迹。</p>
  </section>
</template>

<style scoped>
.acoustic-space { font-weight: 750; font-variant-numeric: tabular-nums;
  margin-top: 22px;
  padding-top: 0;
  color: var(--desk-ink);
}
header, .axes-tools, .legend, footer, .time-track, .listen-frame, dl div {
  display: flex;
  align-items: center;
}
header, footer, dl div, .time-track { justify-content: space-between; }
header { gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
h3 { font-weight: 800; margin: 0 0 3px; font-size: 21px; color: var(--desk-ink); }
p { margin: 0; color: var(--desk-hint); font-size: 15px; }
.axes-tools { flex-wrap: wrap; gap: 8px; }
.acoustic-space button {
  background: var(--desk-raised);
  border: 1px solid var(--desk-line);
  color: var(--desk-ink);
  border-radius: var(--desk-radius, 10px);
  padding: 8px 15px;
  min-width: 42px;
  min-height: 42px;
  font: 700 15px/1.35 var(--rl-sans, sans-serif);
  cursor: pointer;
  transition: transform 140ms ease, border-color 140ms ease, background-color 140ms ease;
}
.acoustic-space button:hover:not(:disabled) { border-color: var(--desk-accent); transform: translateY(-1px); }
.acoustic-space button:active:not(:disabled) { transform: scale(.97); }
.acoustic-space button:disabled { opacity: .48; cursor: default; }
.acoustic-space button[aria-pressed=true], .acoustic-space button.listen-frame {
  background: var(--desk-accent);
  color: var(--desk-raised);
  border-color: transparent;
}
.studio {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(202px, 22%, 256px);
  gap: 0 12px;
  font-variant-numeric: tabular-nums;
  background: var(--desk-raised);
  border: 1px solid var(--desk-line);
  border-radius: 18px;
  overflow: hidden;
}
.orbital {
  min-width: 0;
  position: relative;
  isolation: isolate;
  background: radial-gradient(ellipse at 50% 70%, #214448 0, #142c32 53%, #111f25 95%);
  color: #deeae7;
}
canvas { display: block; width: 100%; height: clamp(328px, 28vw, 410px); cursor: grab; touch-action: none; }
canvas:active { cursor: grabbing; }
canvas:focus-visible { outline: 2px solid #ffb47d; outline-offset: -4px; }
.legend, footer {
  pointer-events: none;
  position: absolute;
  z-index: 1;
  left: 19px;
  right: 19px;
  font-size: 15px;
  letter-spacing: .01em;
  line-height: 1.4;
}
.legend { top: 14px; gap: 9px; flex-wrap: wrap; }
.legend i { width: min(100px, 15%); height: 6px; border-radius: 4px; background: linear-gradient(90deg, #ff995b, #f1d072, #70e2c0, #73c1ff); }
.empty-key::before { content: ''; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #9daeb4; margin: 0 5px; }
footer { justify-content: flex-end; bottom: 12px; color: #bdd1d0; }
aside { align-self: center; padding: 17px clamp(15px, 1.6vw, 24px) 17px 8px; min-width: 0; }
.word-name { font: 700 25px/1.26 var(--rl-sans, sans-serif); overflow-wrap: anywhere; }
dl { margin: 10px 0 16px; }
dl div { border-bottom: 1px solid var(--desk-line); gap: 5px; padding: 12px 0; }
dt { font-weight: 750; font-size: 15px; color: var(--desk-hint); }
dd { margin: 0; white-space: nowrap; font: 800 19px/1.25 var(--rl-mono, monospace); }
dd small { font: 700 14px/1.2 var(--rl-sans, sans-serif); color: var(--desk-hint); }
.listen-frame { gap: 8px; justify-content: center; width: 100%; }
.time-track { border-top: 1px solid var(--desk-line); grid-column: 1/-1; padding: 12px 18px; gap: 14px; }
.time-track span { white-space: nowrap; font: 700 14px/1.35 var(--rl-mono, monospace); }
.time-track input { min-width: 0; flex: 1; width: 100%; accent-color: var(--desk-accent); cursor: pointer; }
.quiet { padding: 12px 0; }
@media(max-width: 870px) {
  .studio { grid-template-columns: 1fr; }
  aside { padding: 14px 18px; }
  dl { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 0 16px; }
  dl div { flex-wrap: wrap; }
}
</style>
