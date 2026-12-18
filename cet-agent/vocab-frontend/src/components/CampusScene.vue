<script setup lang="ts">
import { computed, ref } from 'vue'
import campus from '@/assets/campus/campus.webp'
import reading from '@/assets/campus/reading.webp'
import sound from '@/assets/campus/sound.webp'
import { motionAllowed } from '@/composables/studyMotion'

const props = defineProps<{ scene: 'campus' | 'reading' | 'sound'; playing?: boolean }>()
const scenes = { campus, reading, sound }
const flight = ref(0)

function point(x: number, y: number) {
  return `${x.toFixed(2)} ${y.toFixed(2)}`
}

function readingCurve(u: number, phase: number) {
  const wave = (offset: number) => Math.sin(phase - offset - .85 * u)
  const startX = 120 - 40 * u + 4 * wave(-1.3)
  const startY = 25 + 80 * u + 6 * wave(0)
  const leftX = 182 - 100 * u + 8 * wave(.35)
  const leftY = -18 + 160 * u + 18 * wave(1.35)
  const foldX = 230 + 10 * wave(1.2)
  const foldY = 98 + 52 * u + 13 * wave(2.6)
  const rightX = 278 + 100 * u + 8 * wave(3)
  const rightY = 205 - 192 * u + 22 * wave(3.85)
  const endX = 340 + 40 * u + 4 * wave(3.6)
  const endY = 160 - 96 * u + 7 * wave(5.1)
  return `M${point(startX, startY)} Q${point(leftX, leftY)} ${point(foldX, foldY)} Q${point(rightX, rightY)} ${point(endX, endY)}`
}

function soundCurve(u: number, phase: number) {
  const wave = (offset: number) => Math.sin(phase - offset + .6 * u)
  const start = 88 + 24 * u + 4 * wave(0)
  const end = 112 - 24 * u + 4 * wave(5.6)
  const left = 235 - 157.5 * u + 19 * wave(1.1)
  const trough = 19 + 162 * u + 22 * wave(2.5)
  const crest = 181 - 162 * u + 21 * wave(4.1)
  const a = 144 + 6 * wave(.4)
  const b = 230 + 7 * wave(2)
  const c = 326 + 6 * wave(3.6)
  return `M${point(12, start)} C${point(100, start)} ${point(106, left)} ${point(a, 100)} S${point(197, trough)} ${point(b, 100)} S${point(301, crest)} ${point(c, 100)} S${point(380, end)} ${point(448, end)}`
}

const strands = computed(() => {
  const curve = props.scene === 'reading' ? readingCurve : soundCurve
  return Array.from({ length: 27 }, (_, i) => {
    const frames = Array.from({ length: 24 }, (_, frame) =>
      curve(i / 26, frame * Math.PI / 12)
    )
    return { path: frames[0], values: [...frames, frames[0]].join(';') }
  })
})
</script>

<template>
  <div class="sky" :class="['sky-' + scene, { playing, 'live-lines': motionAllowed && scene !== 'campus' }]">
    <img :src="scenes[scene]" fetchpriority="high" alt="" class="sky-print">
    <div class="sky-copy"><slot /></div>
    <template v-if="motionAllowed">
      <svg v-if="scene !== 'campus'" class="study-lines" viewBox="0 0 460 200" fill="none" stroke="currentColor" aria-hidden="true" focusable="false">
        <path opacity=".34" stroke-dasharray="3 5" d="M0 100H460 M230 0V200 M60 20H400V180H60Z" />
        <path opacity=".84" d="M54 20h12m-6-6v12m334-6h12m-6-6v12M54 180h12m-6-6v12m334-6h12m-6-6v12" />
        <circle cx="230" cy="100" r="90" stroke-dasharray="1 4" opacity=".56" />
        <path v-for="(strand, index) in strands" :key="index" :d="strand.path" vector-effect="non-scaling-stroke" stroke-width=".92">
          <animate attributeName="d" :values="strand.values" :dur="scene === 'reading' ? '7.2s' : '5.6s'" repeatCount="indefinite" />
        </path>
      </svg>
      <button v-if="scene === 'campus'" class="glider-launch" type="button" aria-label="放飞纸飞机" @click="flight++">
        <svg viewBox="0 0 178 90" fill="none" aria-hidden="true"><path d="M2 76C26 84 69 78 70 51C71 24 35 38 50 59C65 80 118 52 145 23" stroke="white" stroke-width="2" stroke-dasharray="5 6" stroke-linecap="round"/></svg>
        <span :key="flight" class="approach" :class="{ launched: flight }">
          <span class="paper-plane"><i/><i/><i/><i/></span>
        </span>
      </button>
      <div v-if="scene === 'reading'" class="loose-pages" aria-hidden="true"><i v-for="n in 3" :key="n" :style="{ '--n': n }"/></div>
      <div v-if="scene === 'sound' && playing" aria-hidden="true" class="radio"><i/><i/><i/></div>
    </template>
  </div>
</template>

<style scoped>
.sky {
  position: relative;
  isolation: isolate;
  border-radius: 22px;
  background: #cce3fc;
  color: #142f54;
  overflow: hidden;
  display: flex;
  align-items: center;
  min-height: clamp(208px, 19vw, 278px);
}
.study-lines {
  display: none;
  position: absolute;
  top: 12px;
  right: 2%;
  width: 45%;
  height: calc(100% - 24px);
  color: var(--rl-ink);
  opacity: .5;
  pointer-events: none;
}
.sky-sound.playing .study-lines { opacity: .64; }
:global(html[data-rhine] #app .sky.live-lines::after) { display: none; }
:global(html[data-rhine] #app .sky.live-lines > .study-lines) { display: block; }
@media (max-width: 700px) {
  .sky .study-lines, .sky-sound.playing .study-lines { width: 44%; opacity: .2; }
}
.sky-print { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center 52%; z-index: -1; pointer-events: none; }
.sky-campus { min-height: clamp(245px, 24vw, 346px); }
.sky-campus .sky-print { object-position: center top; }
.sky-copy { margin: 26px 4.5%; position: relative; z-index: 1; max-width: 48%; }
:global([data-theme="dark"] .sky-print) { filter: brightness(.39) saturate(.79); }
:global([data-theme="dark"] .sky) { color: #fafcff; background: #21344a; }
.sky .glider-launch {
  position: absolute; left: 36%; top: 9%; width: 16%; aspect-ratio: 2;
  border: 0; background: none; cursor: pointer; padding: 0; perspective: 450px;
}
.glider-launch svg { position: absolute; inset: 0; width: 100%; opacity: .9; }
.approach { width: 38%; aspect-ratio: 1.5; position: absolute; left: 66%; top: 0; transform-style: preserve-3d; animation: fly-in 1.4s var(--cet-ease) both; }
.approach.launched { animation: circle-campus 2.8s ease-in-out both; }
.paper-plane { position: absolute; inset: 0; transform-style: preserve-3d; transform: rotateZ(-24deg) rotateX(42deg); animation: glide 4.8s ease-in-out infinite; }
.paper-plane i { position: absolute; inset: 0; background: #fff; clip-path: polygon(0 0,100% 50%,22% 50%); transform-origin: center; transform: rotateX(-17deg); }
.paper-plane i:nth-child(2) { background: #83abe8; clip-path: polygon(22% 50%,100% 50%,16% 86%); transform: rotateX(-65deg); }
.paper-plane i:nth-child(3) { background: #557fc8; clip-path: polygon(33% 50%,100% 50%,16% 86%); transform: rotateX(-104deg); }
.paper-plane i:nth-child(4) { background: #eff6ff; clip-path: polygon(33% 50%,100% 50%,16% 100%); transform: rotateX(20deg); }
@keyframes fly-in { from { transform: translate3d(-170%,140%,-180px) rotateZ(18deg); opacity: 0 } }
@keyframes glide { 50% { transform: translate3d(4px,-7px,15px) rotateZ(-19deg) rotateX(16deg); } }
@keyframes circle-campus {
  0%,100% { transform: translate3d(0,0,0); }
  29% { transform: translate3d(450%,30%,-100px) rotateZ(54deg) rotateX(40deg); }
  50% { transform: translate3d(520%,300%,0) rotateZ(174deg) rotateX(140deg); }
  76% { transform: translate3d(70%,240%,130px) rotateZ(236deg) rotateX(200deg); }
  100% { transform: rotateZ(360deg) rotateX(360deg); }
}
.loose-pages, .radio { position: absolute; inset: 0; perspective: 600px; pointer-events: none; }
.loose-pages i { position: absolute; left: 74%; top: 60%; height: 8%; aspect-ratio: .75; background: #fffdf4; border-radius: 1px 3px 2px 0; box-shadow: 0 1px 1px #a5783944; animation: page-drift 9s calc(var(--n) * -3s) linear infinite; }
@keyframes page-drift {
  0% { opacity: 0; transform: rotateX(75deg); }
  18%,72% { opacity: .95; }
  60% { transform: translate3d(-12vw,-4vw,65px) rotateY(180deg) rotateX(38deg) rotateZ(-32deg); }
  100% { transform: translate3d(-27vw,-10vw,-120px) rotateY(350deg) rotateZ(98deg); opacity: 0; }
}
.radio i { position: absolute; top: 37%; left: 75%; width: 18%; aspect-ratio: 1; border-radius: 100%; border: 2px solid white; animation: broadcast 2.4s ease-out infinite; }
.radio i:nth-child(2) { animation-delay: -.8s; }
.radio i:nth-child(3) { animation-delay: -1.6s; }
@keyframes broadcast { from { transform: translate(-50%,-50%) rotateX(67deg) scale(.2); } to { transform: translate(-50%,-50%) rotateX(67deg) scale(3.2); opacity: 0; } }
@media (max-width: 760px) {
  .sky { min-height: 180px; border-radius: 16px; }
  .sky-campus { min-height: 224px; }
  .sky-copy { max-width: 55%; margin: 18px 5%; }
  .sky .glider-launch { left: 44%; top: 8%; min-height: 44px; }
}
@media (max-width: 560px) {
  .sky { min-height: 150px; }
  .sky-copy { margin: 18px 16px; }
  .sky-print { object-position: 46% 50%; }
  .sky-campus { min-height: 250px; align-items: flex-start; }
  .sky-campus .sky-print { object-position: 87% bottom; object-fit: cover; height: 72%; top: auto; clip-path: ellipse(108% 100% at 100% 100%); }
  .sky-campus .sky-copy { max-width: 100%; margin: 18px 20px 0; }
  .sky-campus .glider-launch { width: 24%; left: 3%; top: 59%; }
}
</style>
