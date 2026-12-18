<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type * as Three from 'three'
import { motionAllowed } from '@/composables/studyMotion'
import { disposeModel, stationIdFor, STUDY_STATIONS } from './learningModelResources'

const props = withDefaults(defineProps<{
  model: 'learning-desk' | 'reading-book' | 'listening-headphones' | 'study-mascot' | 'recording-microphone' | 'vocabulary-shelf'
    | 'stopwatch' | 'reviewers' | 'balance' | 'report'
  compact?: boolean
  energy?: number
  alt: string
  active?: boolean
  interactive?: boolean
  selectedId?: string
  stationLevels?: number[]
  expanded?: boolean
  zoom?: number
}>(), { active: true, interactive: false, expanded: false, zoom: 100 })
const emit = defineEmits<{ select: [id: string]; ready: [ready: boolean] }>()
const host = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const ready = ref(false)
const reducedMotion = ref(false)
const dragging = ref(false)
const base = `${import.meta.env.BASE_URL}illustrations/lab/`
const poster = computed(() => `${base}${props.model}.png`)
let T: typeof Three | undefined
let renderer: Three.WebGLRenderer | undefined
let scene: Three.Scene | undefined
let camera: Three.PerspectiveCamera | undefined
let pivot: Three.Group | undefined
let model: Three.Object3D | undefined
let mixer: Three.AnimationMixer | undefined
let environment: Three.WebGLRenderTarget | undefined
const stationWrappers = new Map<string, Three.Group>()
const stationMaterials = new Map<string, Three.MeshStandardMaterial[]>()
const displayedLevels = new Map<string, number>()
let frame = 0
let lastPaint = 0
let lastTime = 0
let visible = false
let disposed = false
let started = false
let hasAnimation = false
let media: MediaQueryList | undefined
let sizeObserver: ResizeObserver | undefined
let visibilityObserver: IntersectionObserver | undefined
const request = new AbortController()
const review = ['reviewers', 'balance', 'report'].includes(props.model)
const initial = { x: review ? .37 : .08, y: review ? -.44 : -.25 }
let phase = 0
let bounce = 0
let rotation = { ...initial }
let pointer: { id: number; x: number; y: number; distance: number } | undefined

function stopFrame() { cancelAnimationFrame(frame); frame = 0; lastTime = 0 }
function requestFrame() {
  if (!frame && !disposed && visible && !document.hidden && renderer) frame = requestAnimationFrame(render)
}
function render(now: number) {
  frame = 0
  if (!renderer || !scene || !camera || !pivot || disposed || !visible || document.hidden) return
  if (now - lastPaint < 1000 / 30) { requestFrame(); return }
  const moving = motionAllowed.value && props.active && !reducedMotion.value
  const animate = moving && (hasAnimation || !stationWrappers.size)
  const elapsed = lastTime ? Math.min((now - lastTime) / 1000, .06) : 0
  lastPaint = lastTime = now
  if (animate) {
    const energy = Math.min(1, Math.max(0, props.energy || 0))
    mixer?.update(elapsed * (1 + energy * 1.45))
    phase += elapsed
    bounce += (energy - bounce) * .28
  } else if (!moving) {
    bounce = 0
  }
  const lift = review ? .09 : props.model === 'stopwatch' ? .055 : props.model === 'study-mascot' ? .1 : 0
  pivot.position.y = moving ? Math.sin(phase * 2.4) * lift + bounce * .18 : 0
  pivot.scale.setScalar(1 + bounce * .08)
  let settling = false
  const approach = (from: number, to: number) => {
    if (Math.abs(from - to) < .001) return to
    if (!moving || dragging.value) return to
    settling = true
    return from + (to - from) * .3
  }
  pivot.rotation.x = approach(pivot.rotation.x, rotation.x)
  const sway = moving && !dragging.value && !stationWrappers.size && props.model !== 'recording-microphone'
  pivot.rotation.y = approach(pivot.rotation.y, rotation.y + (sway ? .16 * Math.sin(phase*1.3) : 0))
  camera.position.z = approach(camera.position.z, (props.expanded ? 8.1 : 7.2) * 100 / props.zoom)
  stationWrappers.forEach((wrapper, id) => {
    wrapper.position.x = approach(wrapper.position.x, props.expanded ? wrapper.children[0].position.x * .12 : 0)
    const selected = id === props.selectedId
    wrapper.position.z = approach(wrapper.position.z, (props.expanded ? .18 : 0) + (selected ? .38 : 0))
    wrapper.position.y = approach(wrapper.position.y, selected ? .1 : 0)
    wrapper.rotation.y = approach(wrapper.rotation.y, selected ? .094 : 0)
    wrapper.scale.setScalar(approach(wrapper.scale.x, id === props.selectedId ? 1.035 : 1))
    const materials = stationMaterials.get(id)
    if (materials?.length) {
      const target = props.stationLevels?.[STUDY_STATIONS.findIndex(station => station === id)] ?? 0
      const level = approach(displayedLevels.get(id) ?? 0, Number.isFinite(target) ? Math.max(0, Math.min(1, target)) : 0)
      displayedLevels.set(id, level)
      materials.forEach(material => {
        material.color.setRGB(.52 - .46 * level, .64 - .40 * level, .82 - .25 * level)
        material.emissive.setRGB(.02 * level, .06 * level, .12 * level)
        material.emissiveIntensity = .38 * level
      })
    }
  })
  try { renderer.render(scene, camera) } catch { fail(); return }
  if (animate || settling) requestFrame()
}
function release() {
  stopFrame()
  if (model) { mixer?.stopAllAction(); mixer?.uncacheRoot(model); disposeModel(model) }
  mixer = undefined
  model = undefined
  stationWrappers.clear()
  stationMaterials.clear()
  displayedLevels.clear()
  environment?.dispose()
  environment = undefined
  if (scene) scene.environment = null
  renderer?.dispose()
  renderer?.forceContextLoss()
  renderer = undefined
  scene = undefined
  pivot = undefined
}
function fail() { ready.value = false; emit('ready', false); release() }
function resize() {
  if (!host.value || !renderer || !camera) return
  const { width, height } = host.value.getBoundingClientRect()
  if (!width || !height) return
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5, 1400 / Math.max(width, height)))
  renderer.setSize(width, height, false)
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  requestFrame()
}
function reset() { rotation = { ...initial }; requestFrame() }
defineExpose({ reset })

async function start() {
  if (started || disposed || typeof WebGL2RenderingContext === 'undefined') return
  started = true
  try {
    const [three, { GLTFLoader }, { RoomEnvironment }] = await Promise.all([
      import('three'), import('three/addons/loaders/GLTFLoader.js'), import('three/addons/environments/RoomEnvironment.js'),
    ])
    if (disposed || !canvas.value) return
    T = three
    const response = await fetch(`${base}${props.model}.glb`, { signal: request.signal })
    if (!response.ok) throw new Error('Model unavailable')
    const gltf = await new GLTFLoader().parseAsync(await response.arrayBuffer(), base)
    if (disposed) { disposeModel(gltf.scene); return }
    model = gltf.scene
    const context = canvas.value.getContext('webgl2', { alpha: true, antialias: true })
    if (!context) { fail(); return }
    renderer = new three.WebGLRenderer({ canvas: canvas.value, context, alpha: true, antialias: true, powerPreference: 'low-power' })
    renderer.toneMapping = three.ACESFilmicToneMapping
    renderer.toneMappingExposure = .85
    scene = new three.Scene()
    const studio = new RoomEnvironment()
    const generator = new three.PMREMGenerator(renderer)
    try { environment = generator.fromScene(studio, .04); scene.environment = environment.texture }
    finally { generator.dispose(); studio.dispose() }
    scene.add(new three.HemisphereLight(0xffffff, 0x9dbce6, 1))
    const light = new three.DirectionalLight(0xffffff, 2)
    light.position.set(3, 5, 5)
    scene.add(light)
    camera = new three.PerspectiveCamera(36, 1, .1, 40)
    camera.position.set(0, props.model === 'reading-book' ? 3.6 : 1.1, 7.2)
    camera.lookAt(0, 0, 0)
    const bounds = new three.Box3().setFromObject(model)
    const size = bounds.getSize(new three.Vector3())
    const centered = new three.Group()
    centered.add(model)
    model.position.sub(bounds.getCenter(new three.Vector3()))
    centered.scale.setScalar(3.9 / Math.max(size.x, size.y, size.z))
    const stations: Three.Object3D[] = []
    model.traverse(node => { if (STUDY_STATIONS.some(id => id === node.userData.station_id)) stations.push(node) })
    for (const station of stations) {
      const wrapper = new three.Group()
      wrapper.name = `selection_${station.userData.station_id}`
      station.parent?.add(wrapper)
      wrapper.add(station)
      stationWrappers.set(station.userData.station_id, wrapper)
      const materials = new Set<Three.MeshStandardMaterial>()
      station.traverse(node => {
        const material = (node as Three.Mesh).material
        for (const candidate of Array.isArray(material) ? material : material ? [material] : []) {
          if ((candidate as Three.MeshStandardMaterial).isMeshStandardMaterial && candidate.name.startsWith('Mastery cover')) materials.add(candidate as Three.MeshStandardMaterial)
        }
      })
      if (materials.size) stationMaterials.set(station.userData.station_id, [...materials])
    }
    pivot = new three.Group()
    pivot.add(centered)
    pivot.rotation.set(initial.x, initial.y, 0)
    scene.add(pivot)
    mixer = new three.AnimationMixer(model)
    gltf.animations.forEach(clip => mixer!.clipAction(clip).play())
    hasAnimation = gltf.animations.length > 0
    mixer.setTime(0)
    ready.value = true
    emit('ready', true)
    resize()
  } catch { if (!disposed) fail() }
}
function motionChanged() {
  reducedMotion.value = media?.matches ?? false
  if (reducedMotion.value) mixer?.setTime(0)
  stopFrame()
  requestFrame()
}
function visibilityChanged() { stopFrame(); if (!document.hidden) { if (visible) void start(); requestFrame() } }
function pointerDown(event: PointerEvent) {
  if (!props.interactive || !ready.value || !event.isPrimary || event.button !== 0 || pointer) return
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, distance: 0 }
  dragging.value = true
  host.value?.setPointerCapture(event.pointerId)
  host.value?.focus({ preventScroll: true })
}
function pointerMove(event: PointerEvent) {
  if (!pointer || pointer.id !== event.pointerId) return
  const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y
  pointer.distance += Math.abs(dx) + Math.abs(dy)
  rotation.y += dx * .007
  rotation.x = Math.max(-.65, Math.min(.65, rotation.x + dy * .007))
  pointer.x = event.clientX; pointer.y = event.clientY
  requestFrame()
}
function pointerEnd(event: PointerEvent) {
  if (!pointer || pointer.id !== event.pointerId) return
  const click = pointer.distance < 6 && event.type === 'pointerup'
  pointer = undefined
  dragging.value = false
  if (host.value?.hasPointerCapture(event.pointerId)) host.value.releasePointerCapture(event.pointerId)
  if (click && T && camera && model && host.value) {
    const box = host.value.getBoundingClientRect()
    const ray = new T.Raycaster()
    scene?.updateMatrixWorld(true)
    ray.setFromCamera(new T.Vector2((event.clientX - box.left) / box.width * 2 - 1, 1 - (event.clientY - box.top) / box.height * 2), camera)
    for (const hit of ray.intersectObject(model, true)) {
      const id = stationIdFor(hit.object)
      if (id) { emit('select', id); break }
    }
  }
  requestFrame()
}
function keyDown(event: KeyboardEvent) {
  if (!props.interactive || event.target !== host.value) return
  if (event.key === 'ArrowLeft') rotation.y -= .16
  else if (event.key === 'ArrowRight') rotation.y += .16
  else if (event.key === 'ArrowUp') rotation.x = Math.max(-.65, rotation.x - .1)
  else if (event.key === 'ArrowDown') rotation.x = Math.min(.65, rotation.x + .1)
  else if (event.key === 'Home') reset()
  else return
  event.preventDefault(); requestFrame()
}
function contextLost(event: Event) { event.preventDefault(); fail() }
watch(() => [props.selectedId, props.expanded, props.zoom, props.stationLevels], requestFrame, { deep: true })
watch([() => props.active, motionAllowed], () => { stopFrame(); requestFrame() })
onMounted(() => {
  media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  reducedMotion.value = media?.matches ?? false
  media?.addEventListener('change', motionChanged)
  document.addEventListener('visibilitychange', visibilityChanged)
  canvas.value?.addEventListener('webglcontextlost', contextLost)
  if (typeof ResizeObserver !== 'undefined') { sizeObserver = new ResizeObserver(resize); if (host.value) sizeObserver.observe(host.value) }
  if (typeof IntersectionObserver !== 'undefined') {
    visibilityObserver = new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting)
      stopFrame()
      if (visible && !document.hidden) { void start(); requestFrame() }
    }, { threshold: .05 })
    if (host.value) visibilityObserver.observe(host.value)
  } else { visible = true; void start() }
})
onBeforeUnmount(() => {
  disposed = true
  request.abort()
  visibilityObserver?.disconnect()
  sizeObserver?.disconnect()
  media?.removeEventListener('change', motionChanged)
  document.removeEventListener('visibilitychange', visibilityChanged)
  canvas.value?.removeEventListener('webglcontextlost', contextLost)
  release()
})
</script>

<template>
  <div ref="host" class="learning-model" :class="{ interactive, dragging, ready }" role="group" :aria-label="alt" data-practice-control
    :tabindex="interactive && ready ? 0 : undefined"
    @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerEnd" @pointercancel="pointerEnd" @lostpointercapture="pointerEnd" @keydown="keyDown">
    <img v-if="!ready" class="model-poster" :src="poster" :alt="alt" loading="lazy" />
    <canvas ref="canvas" v-show="ready" aria-hidden="true" />
  </div>
</template>

<style scoped>
/* Hallmark · component: porcelain study models · accepted blue-white system */
.learning-model { position: relative; width: 100%; height: 380px; min-width: 0; isolation: isolate; }
.learning-model::before { content: ''; position: absolute; z-index: -1; inset: 10% 8% 12%; border-radius: 50%; background: radial-gradient(ellipse, color-mix(in srgb, var(--cet-brand) 5%, transparent), transparent 68%); pointer-events: none; }
.learning-model::after { content: ''; position: absolute; z-index: -1; inset: auto 20% 8%; height: 22px; border-radius: 50%; background: radial-gradient(ellipse, color-mix(in srgb, var(--cet-brand) 14%, transparent), transparent 70%); pointer-events: none; }
.learning-model.interactive.ready { cursor: grab; touch-action: pan-y; }
.learning-model.dragging { cursor: grabbing; }
.learning-model canvas, .model-poster { display: block; width: 100%; height: 100%; object-fit: contain; }
.learning-model:focus-visible { outline: 2px solid var(--cet-brand); outline-offset: 3px; }
</style>
