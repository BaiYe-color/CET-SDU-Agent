<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import type { TimedExam } from '@/api/timedExam'
import { captureStroke, inkKey, inkRanges, inkTargets, loadInk, type InkRange, type Stroke } from './examHighlighter'

const props = defineProps<{ exam: TimedExam; surface: HTMLElement | null }>()
const key = computed(() => inkKey(props.exam))
const enabled = ref(false)
const strokes = shallowRef<Stroke[]>([])
const history = shallowRef<Stroke[][]>([])
const overlay = shallowRef<{ left: string; top: string; width: string; height: string }[]>([])
const native = ref(false)
const inkName = 'cet-exam-ink'
const answers = '.option-row, .cloze-blank, .answer-bank button, .answer-select'
let visible: InkRange[] = []
let removeNative: (() => void) | undefined
let fresh: Stroke | undefined
let fade: number | undefined
let frame = 0

function rects(range: Range) {
  return Array.from(range.getClientRects?.() || [])
}

function layout() {
  const root = props.surface
  if (!root || !visible.length || (native.value && !fresh)) {
    overlay.value = []
    return
  }
  const origin = root.getBoundingClientRect()
  const boxes = []
  for (const { range, stroke } of visible) {
    if (native.value && stroke !== fresh) continue
    const clip = range.startContainer.parentElement?.closest('.reading-work .source-pane')?.getBoundingClientRect()
    for (const rect of rects(range)) {
      const top = Math.max(rect.top, clip?.top ?? rect.top)
      const bottom = Math.min(rect.bottom, clip?.bottom ?? rect.bottom)
      const left = Math.max(rect.left, clip?.left ?? rect.left)
      const right = Math.min(rect.right, clip?.right ?? rect.right)
      if (bottom > top && right > left) boxes.push({
        left: `${left - origin.left - root.clientLeft}px`,
        top: `${top - origin.top - root.clientTop}px`,
        width: `${right - left}px`,
        height: `${bottom - top}px`
      })
    }
  }
  overlay.value = boxes
}

function align() {
  if (frame || !visible.length || (native.value && !fresh)) return
  frame = requestAnimationFrame(() => {
    frame = 0
    layout()
  })
}

function renderInk() {
  removeNative?.()
  removeNative = undefined
  visible = props.surface ? inkRanges(props.surface, strokes.value) : []
  native.value = false
  const { CSS, Highlight } = window as Window & {
    CSS?: { highlights?: Map<string, unknown> }
    Highlight?: new (...ranges: Range[]) => unknown
  }
  const registry = CSS?.highlights
  if (registry && Highlight && visible.length) {
    try {
      const layer = new Highlight(...visible.map(item => item.range))
      registry.set(inkName, layer)
      removeNative = () => {
        if (registry.get(inkName) === layer) registry.delete(inkName)
      }
      native.value = true
    } catch {
      native.value = false
    }
  }
  layout()
}

function save(next: Stroke[]) {
  strokes.value = next
  renderInk()
  try {
    if (next.length) localStorage.setItem(key.value, JSON.stringify(next))
    else localStorage.removeItem(key.value)
  } catch {
    return
  }
}

function edit(next: Stroke[], newest?: Stroke) {
  history.value = [...history.value.slice(-49), strokes.value]
  window.clearTimeout(fade)
  fresh = newest
  save(next)
  if (fresh && native.value) fade = window.setTimeout(() => {
    fresh = undefined
    layout()
  }, 360)
}

function undo() {
  const last = history.value.at(-1)
  if (!last && !strokes.value.length) return
  window.clearTimeout(fade)
  fresh = undefined
  history.value = history.value.slice(0, -1)
  save(last ?? strokes.value.slice(0, -1))
}

function block(event: Event) {
  event.preventDefault()
  event.stopPropagation()
}

watch([() => props.surface, enabled], ([root, active], _, clean) => {
  if (!root || !active) return
  let dragging = false
  let drawn = false
  function down(event: MouseEvent) {
    drawn = false
    dragging = false
    if (event.button !== 0 || !(event.target instanceof Element)) return
    if (event.target.closest(inkTargets)) {
      dragging = true
      window.getSelection()?.removeAllRanges()
    } else if (event.target.closest(answers)) block(event)
  }
  function up(event: MouseEvent) {
    if (!dragging || event.button !== 0) return
    dragging = false
    const selection = window.getSelection()
    if (!selection?.rangeCount || selection.isCollapsed || !root) return
    drawn = true
    const stroke = captureStroke(root, selection.getRangeAt(0))
    selection.removeAllRanges()
    if (!stroke.length) return
    const duplicate = strokes.value.some(previous => previous.length === stroke.length &&
      previous.every(({ key, start, end }, i) => {
        const part = stroke[i]!
        return part.key === key && part.start === start && part.end === end
      }))
    if (!duplicate) edit([...strokes.value, stroke], stroke)
  }
  function keydown(event: KeyboardEvent) {
    if (event.key === 'Tab' || event.key === 'Escape' || event.ctrlKey || event.metaKey) return
    if (event.target instanceof Element && event.target.matches('.option-row input, .answer-select')) block(event)
  }
  function click(event: MouseEvent) {
    if (!(event.target instanceof Element)) return
    if (drawn && event.detail) {
      drawn = false
      return block(event)
    }
    if (event.target.closest(answers)) block(event)
    const el = event.target.closest(inkTargets)
    if (!el) return
    for (let i = visible.length - 1; i >= 0; i--) {
      const { range, stroke } = visible[i]!
      if (!el.contains(range.startContainer)) continue
      if (rects(range).some(r => event.clientX >= r.left && event.clientX <= r.right &&
        event.clientY >= r.top && event.clientY <= r.bottom)) {
        block(event)
        edit(strokes.value.filter(item => item !== stroke))
        return
      }
    }
  }
  root.classList.add('exam-inking')
  root.addEventListener('mousedown', down, true)
  root.addEventListener('click', click, true)
  root.addEventListener('keydown', keydown, true)
  document.addEventListener('mouseup', up, true)
  clean(() => {
    root.classList.remove('exam-inking')
    root.removeEventListener('mousedown', down, true)
    root.removeEventListener('click', click, true)
    root.removeEventListener('keydown', keydown, true)
    document.removeEventListener('mouseup', up, true)
  })
}, { flush: 'post' })

watch([() => props.surface, key], ([root, storageKey], _, clean) => {
  if (!root) return
  enabled.value = false
  strokes.value = loadInk(storageKey)
  history.value = []
  root.classList.add('exam-ink-surface')
  renderInk()
  const changes = new MutationObserver(records => {
    if (!strokes.value.length) return
    if (records.some(({ target }) => {
      const el = target instanceof Element ? target : target.parentElement
      return !el?.closest('.exam-ink-layer, .exam-pen, .reading-tabs, .audio-status, .editor-footer')
    })) renderInk()
  })
  changes.observe(root, { subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['data-ink', 'data-ink-section', 'data-ink-offset', 'open'] })
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(align) : undefined
  resize?.observe(root)
  root.addEventListener('scroll', align, true)
  window.addEventListener('resize', align)
  window.addEventListener('storage', sync)
  function sync(event: StorageEvent) {
    if (event.key !== storageKey && event.key !== null) return
    history.value = []
    window.clearTimeout(fade)
    fresh = undefined
    strokes.value = loadInk(storageKey)
    renderInk()
  }
  clean(() => {
    changes.disconnect()
    resize?.disconnect()
    root.classList.remove('exam-ink-surface')
    root.removeEventListener('scroll', align, true)
    window.removeEventListener('resize', align)
    window.removeEventListener('storage', sync)
    window.clearTimeout(fade)
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    fresh = undefined
    removeNative?.()
    removeNative = undefined
  })
}, { immediate: true, flush: 'post' })
</script>

<template>
  <div class="exam-pen" role="group" aria-label="试卷标记">
    <button type="button" class="exam-pen-toggle" :aria-pressed="enabled" @click="enabled = !enabled">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m6 15-2 4 5-1 2-2-3-3Z" fill="#f8bc26" />
        <path d="m6.5 12.5 10-10 5 5-10 10Z" fill="#ffe37c" />
        <path d="m14 5 5 5M2 21q7-1 17 0" />
      </svg>
      <span>荧光笔</span>
    </button>
    <button type="button" aria-label="撤销" :disabled="!history.length && !strokes.length" @click="undo">撤销</button>
    <button type="button" aria-label="清除本卷标记" :disabled="!strokes.length" @click="edit([])">清除</button>
  </div>
  <Teleport v-if="surface" :to="surface">
    <div class="exam-ink-layer" :class="{ 'exam-ink-flash': native }" aria-hidden="true">
      <i v-for="(rect, i) in overlay" :key="i" :style="rect"></i>
    </div>
  </Teleport>
</template>

<style>
.exam-pen {
  display: inline-flex;
  gap: 4px;
  align-items: stretch;
  max-width: 100%;
}
.timer-panel .exam-pen { margin-top: 18px; width: 100% }
.exam-pen button {
  box-sizing: border-box;
  display: inline-flex;
  justify-content: center;
  align-items: center;
  padding: 0;
  min-width: 43px;
  white-space: nowrap;
  min-height: 44px;
  border: 1px solid var(--cet-card-border);
  border-radius: 2px;
  background: var(--cet-card-bg);
  color: var(--cet-ink);
  font: 500 16px/1.4 var(--cet-font);
  cursor: pointer;
}
.exam-pen button:disabled { cursor: not-allowed; color: var(--cet-muted); opacity: .52 }
.exam-pen button:not(:disabled):is(:hover,:focus-visible) { outline: 1px solid #e07639; outline-offset: -1px }
.exam-pen svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform .18s ease-out;
}
.exam-pen .exam-pen-toggle {
  flex: 1;
  gap: 5px;
  min-width: 82px;
}
.exam-pen-toggle svg { color: var(--cet-ink) }
.exam-pen-toggle[aria-pressed=true] {
  color: var(--cet-brand);
  background: var(--cet-surface-2);
  border-color: var(--cet-brand);
}
.exam-pen-toggle[aria-pressed=true] svg { transform: translateY(-2px) rotate(-14deg) }
.exam-pen-toggle span { position: relative; isolation: isolate }
.exam-pen-toggle span::after {
  content: "";
  position: absolute;
  inset: 52% -3px 5%;
  background: #f5c829;
  z-index: -1;
  opacity: 0;
  transform: skew(-12deg) rotate(-2deg);
  transform-origin: left;
}
.exam-pen-toggle[aria-pressed=true] span::after { animation: cet-ink-sweep .28s ease-out; opacity: .45 }
.exam-ink-surface { position: relative }
.exam-inking :is([data-ink], .instructions, .reading-passage > p, .passage-heading, .question-block > h3,
  .option-row > span, .answer-bank > button, .word-bank > span) {
  cursor: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cpath d='M2 22l3-8 12-12 5 5-12 12Z' fill='%23ffdd58' stroke='%23472b10' stroke-width='1.6'/%3E%3Cpath d='m5 14 5 5M2 22h8' stroke='%23472b10' stroke-width='2'/%3E%3C/svg%3E") 2 22, text;
  -webkit-user-select: text;
  user-select: text;
}
.exam-inking :is(.cloze-blank, .answer-select, .option-row input, .option-row b) {
  pointer-events: none;
  -webkit-user-select: none;
  user-select: none;
}
.exam-inking :is(.option-row, .answer-bank button, .cloze-blank):is(:active, :hover) { transform: none !important }
.exam-inking ::selection { background: #ffe56f; color: #35280f }
.exam-inking textarea::selection { background: Highlight; color: HighlightText }
::highlight(cet-exam-ink) {
  background-color: #ffe572;
  color: #35280f;
  text-decoration: underline #efc442;
}
.exam-ink-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.exam-ink-layer i {
  position: absolute;
  background: rgb(255 210 17 / 43%);
  clip-path: polygon(1% 7%, 37% 4%, 72% 6%, 100% 0, 99% 93%, 84% 96%, 48% 94%, 0 100%);
  transform-origin: left;
  animation: cet-ink-sweep .22s ease-out;
}
.exam-ink-flash i { background: rgb(255 183 0 / 40%); animation: cet-ink-sweep .32s ease-out forwards }
@keyframes cet-ink-sweep {
  from { transform: scaleX(0) skew(-9deg) }
  to { transform: scaleX(1) }
}
@media (max-width: 1050px) {
  .timer-panel .exam-pen { margin: 0; width: auto }
}
@media (prefers-reduced-motion: reduce) {
  .exam-pen svg { transition: none }
  .exam-pen span::after, .exam-ink-layer i { animation: none !important }
  .exam-ink-flash { display: none }
}
</style>
