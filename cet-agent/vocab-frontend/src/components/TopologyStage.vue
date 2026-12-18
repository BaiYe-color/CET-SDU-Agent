<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

type Unit = { id: string; label: string; status: string; detail?: string; value?: string }
type Route = { from: string; to: string; status: string }
const props = withDefaults(
  defineProps<{
    kind: 'writing' | 'speech'
    nodes: Unit[]
    links?: Route[]
    selected?: string
    motion?: boolean
  }>(),
  { selected: '', motion: true }
)
const emit = defineEmits<{ select: [id: string]; ready: []; unavailable: [] }>()
const panel = ref<HTMLElement>()
const detail = ref<HTMLElement>()
const upper = ref(false)
const canvas = ref<HTMLCanvasElement>()
const loaded = ref(false)
const slow = ref(false)
const request = new AbortController()
let loadingTimer: number | undefined
const big = ref(false)
const pinned = ref(false)
const labels = new Map<string, HTMLElement>()
const stateText: Record<string, string> = {
  pending: '等待执行',
  completed: '已完成',
  skipped: '已跳过',
  running: '进行中',
  warning: '结果受限',
  failed: '执行失败'
}
const focus = computed(() => props.nodes.find((x) => x.id === props.selected))
const extraStates = computed(() =>
  ['warning', 'failed', 'skipped'].filter((s) => props.nodes.some((n) => n.status === s))
)
let scene: ReturnType<(typeof import('@/utils/topologyScene.js'))['beginTopology']> | undefined
let disposed = false
let previousOverflow = ''
function label(id: string, el: unknown) {
  if (el instanceof HTMLElement) labels.set(id, el)
  else labels.delete(id)
}
function select(id: string) {
  emit('select', id === props.selected ? '' : id)
}
watch(
  () => props.selected,
  async (id) => {
    if (!id || !panel.value) return
    const node = labels.get(id)?.getBoundingClientRect()
    const frame = panel.value.getBoundingClientRect()
    upper.value = !!node && node.top > frame.top + frame.height * 0.48
    await nextTick()
    if (disposed || !detail.value || props.selected !== id) return
    const box = detail.value.getBoundingClientRect()
    if (box.top < (big.value ? 4 : 102) || box.bottom > window.innerHeight - 6) {
      detail.value.scrollIntoView?.({
        block: 'nearest',
        behavior: props.motion ? 'smooth' : 'instant'
      })
    }
  },
  { flush: 'post' }
)
function sync() {
  scene?.update({
    nodes: props.nodes,
    links: props.links,
    motion: props.motion,
    selected: props.selected
  })
}
function unavailable() {
  if (!disposed) emit('unavailable')
}
function fullscreenChanged() {
  big.value = document.fullscreenElement === panel.value || pinned.value
  nextTick(() => scene?.resize())
}
function unpin() {
  if (!pinned.value) return
  pinned.value = false
  document.body.style.overflow = previousOverflow
  fullscreenChanged()
}
async function fullscreen() {
  if (!panel.value) return
  if (pinned.value) return unpin()
  if (document.fullscreenElement === panel.value) {
    await document.exitFullscreen()
    return
  }
  try {
    await panel.value.requestFullscreen()
  } catch {
    if (disposed) return
    previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    pinned.value = true
    fullscreenChanged()
  }
}
function keyboard(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (pinned.value) unpin()
  else if (props.selected) emit('select', '')
}
watch(() => [props.nodes, props.links, props.selected, props.motion], sync, { flush: 'post' })
onMounted(async () => {
  document.addEventListener('fullscreenchange', fullscreenChanged)
  document.addEventListener('keydown', keyboard)
  try {
    if (typeof WebGL2RenderingContext !== 'function') return unavailable()
    loadingTimer = window.setTimeout(() => {
      slow.value = true
    }, 10000)
    const file = import.meta.env.BASE_URL + 'models/topology-' + props.kind + '.glb'
    const [{ beginTopology }, data] = await Promise.all([
      import('@/utils/topologyScene.js'),
      fetch(file, { signal: request.signal }).then((response) => {
        if (!response.ok) throw new Error('无法加载拓扑文件')
        return response.arrayBuffer()
      })
    ])
    if (disposed || !canvas.value) return
    scene = beginTopology({
      canvas: canvas.value,
      data,
      labels: () => labels,
      onSelect: select,
      onReady: () => {
        window.clearTimeout(loadingTimer)
        loaded.value = true
        emit('ready')
      },
      onUnavailable: unavailable
    })
    sync()
  } catch {
    unavailable()
  }
})
onBeforeUnmount(() => {
  disposed = true
  window.clearTimeout(loadingTimer)
  request.abort()
  document.removeEventListener('fullscreenchange', fullscreenChanged)
  document.removeEventListener('keydown', keyboard)
  unpin()
  scene?.dispose()
  scene = undefined
  labels.clear()
})
</script>

<template>
  <div
    ref="panel"
    class="topology"
    :class="[kind, { big, pinned, loaded }]"
    :aria-label="kind === 'writing' ? '作文评审三维运行图' : '发音分析三维运行图'"
    role="group"
  >
    <div class="model-space">
      <canvas
        ref="canvas"
        class="model-viewport"
        tabindex="0"
        aria-label="拖动旋转，右键平移，双指或点按后滚轮缩放"
        @keydown.home.prevent="scene?.reset()"
        @keydown.+.prevent="scene?.zoom(1.22)"
        @keydown.-.prevent="scene?.zoom(1 / 1.22)"
      />
      <div v-if="!loaded" class="model-loading" role="status">
        正在载入三维拓扑
        <button v-if="slow" type="button" class="model-lite" @click="unavailable">
          先看文字进度
        </button>
      </div>
      <button
        v-for="(node, i) in nodes"
        :ref="(el) => label(node.id, el)"
        :key="node.id"
        type="button"
        :data-stage="node.id"
        class="model-label"
        :tabindex="loaded ? 0 : -1"
        :class="[
          node.status,
          {
            lit: node.status !== 'pending' && node.status !== 'skipped',
            picked: node.id === selected,
            teaching: kind === 'speech' && i >= 9
          }
        ]"
        :aria-label="[node.label, stateText[node.status], node.value].filter(Boolean).join('，')"
        :aria-pressed="node.id === selected"
        :aria-current="node.status === 'running' ? 'step' : undefined"
        @focus="scene?.highlight(node.id)"
        @blur="scene?.highlight('')"
        @pointerenter="scene?.highlight(node.id)"
        @pointerleave="scene?.highlight('')"
        @click="select(node.id)"
      >
        <span v-if="kind === 'speech'" class="number">{{ String(i + 1).padStart(2, '0') }}</span>
        <span>{{ node.label }}</span>
        <span v-if="node.status === 'warning' || node.status === 'failed'" class="flag">!</span>
        <span v-if="node.value" class="metric">{{ node.value }}</span>
      </button>
    </div>
    <div class="model-tools">
      <div class="model-legend">
        <span class="completed">已完成</span><span class="running">进行中</span>
        <span v-for="s in extraStates" :key="s" :class="s">{{ stateText[s] }}</span>
        <span class="interaction">拖动旋转，点节点看详情</span>
      </div>
      <div class="model-ops" role="group" aria-label="调整三维视角">
        <button type="button" aria-label="缩小" title="缩小" @click="scene?.zoom(1 / 1.22)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>
        </button>
        <button type="button" aria-label="放大" title="放大" @click="scene?.zoom(1.22)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14" /></svg>
        </button>
        <button type="button" aria-label="复位视角" title="复位视角" @click="scene?.reset()">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 5v6h6M3.5 11A8.6 8.6 0 1 1 6 18.2" /></svg
          >复位
        </button>
        <button type="button" :aria-label="big ? '退出全屏' : '全屏查看'" @click="fullscreen">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              :d="
                big ? 'M8 3v5H3m13-5v5h5M3 16h5v5m8 0v-5h5' : 'M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5'
              "
            />
          </svg>
          {{ big ? '退出' : '全屏' }}
        </button>
      </div>
    </div>
    <aside
      v-if="focus"
      ref="detail"
      class="model-evidence"
      :class="[focus.status, { upper }]"
      aria-live="polite"
    >
      <div class="evidence-title">
        <strong>{{ focus.label }}</strong>
        <span>{{ stateText[focus.status] }}</span>
        <span v-if="focus.value">{{ focus.value }}</span>
        <button
          class="model-close"
          type="button"
          aria-label="关闭节点详情"
          @click="emit('select', '')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6" /></svg>
        </button>
      </div>
      <p>{{ focus.detail }}</p>
    </aside>
  </div>
</template>

<style scoped src="./topologyStage.css"></style>
