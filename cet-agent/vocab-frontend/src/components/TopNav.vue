<script setup lang="ts">
import { nextTick, ref, onMounted, onUnmounted, watch } from 'vue'
import { currentLevel, type CetLevel } from '@/composables/vocabSession'
import { motionAllowed } from '@/composables/studyMotion'
import RhineIcon from './RhineIcon.vue'
import ModelSettings from './settings/ModelSettings.vue'

const sections = [
  { key: 'chat', path: '/', label: '首页' },
  { key: 'vocab', path: '/typing', label: '词汇' },
  { key: 'reading', path: '/reading', label: '阅读' },
  { key: 'listening', path: '/listening', label: '听力' },
  { key: 'translation', path: '/translation', label: '翻译' },
  { key: 'writing', path: '/writing', label: '作文' },
  { key: 'exam', path: '/exam', label: '限时模考' },
  { key: 'speaking', path: '/speaking', label: '口语' },
  { key: 'pronunciation', path: '/pronunciation', label: '发音训练' },
  { key: 'progress', path: '/progress', label: '进度' },
  { key: 'games', path: '/games', label: '游戏' },
] as const

const props = defineProps<{
  levelLock?: string
  active: (typeof sections)[number]['key'] | 'skills'
}>()

const emit = defineEmits<{
  (e: 'home', event: MouseEvent): void
  (e: 'level-change', level: CetLevel): void
  (e: 'theme-change', theme: 'light' | 'dark'): void
}>()

const level = ref(currentLevel())
const theme = ref<'light' | 'dark'>('light')
const navLinks = ref<HTMLElement | null>(null)
const canScrollLeft = ref(false)
const canScrollRight = ref(false)
const appBase = import.meta.env.BASE_URL
const settingsDialog = ref<HTMLDialogElement | null>(null)
const editingModels = ref(false)
const settingsEntry = ref<HTMLButtonElement | null>(null)
const settingsBack = ref<HTMLButtonElement | null>(null)

function homeClick(event: MouseEvent) {
  if (event.button !== 0 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
  if (props.active === 'chat') emit('home', event)
}

async function showModelSettings(open: boolean) {
  editingModels.value = open
  await nextTick()
  const target = open ? settingsBack : settingsEntry
  target.value?.focus()
}

function openModelSettings() {
  if (!settingsDialog.value?.open) settingsDialog.value?.showModal()
  void showModelSettings(true)
}
defineExpose({ openModelSettings })

function applyTheme(t: 'light' | 'dark') {
  document.documentElement.setAttribute('data-theme', t)
}

function updateArrows() {
  const links = navLinks.value
  if (!links) return
  canScrollLeft.value = links.scrollLeft > 1
  canScrollRight.value = links.scrollWidth - links.clientWidth - links.scrollLeft > 1
}

function scrollLinks(direction: number) {
  const links = navLinks.value
  if (!links) return
  links.scrollBy({
    left: direction * Math.max(72, links.clientWidth - 72),
    behavior: motionAllowed.value ? 'smooth' : 'auto'
  })
}

function showActiveLink() {
  const links = navLinks.value
  if (!links || !links.clientWidth) return
  const active = links.querySelector<HTMLElement>('.active')
  if (active) {
    const box = active.getBoundingClientRect()
    const area = links.getBoundingClientRect()
    if (box.left < area.left || box.right > area.right) {
      links.scrollLeft += box.left - area.left - (area.width - box.width) / 2
    }
  }
  updateArrows()
}

watch(() => props.active, showActiveLink, { flush: 'post' })

onMounted(() => {
  showActiveLink()
  window.addEventListener('resize', showActiveLink)
  const savedTheme = localStorage.getItem('cet-agent-theme')
  if (savedTheme === 'dark' || savedTheme === 'light') theme.value = savedTheme
  applyTheme(theme.value)
})

onUnmounted(() => window.removeEventListener('resize', showActiveLink))

watch(theme, (v) => {
  localStorage.setItem('cet-agent-theme', v)
  applyTheme(v)
  emit('theme-change', v)
})

function pick(lv: CetLevel) {
  if (props.levelLock || lv === level.value) return
  level.value = lv
  localStorage.setItem('cet-agent-level', lv)
  window.dispatchEvent(new Event('cet-learning-level'))
  emit('level-change', lv)
}

function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark'
}
</script>

<template>
  <nav class="cet-topnav" aria-label="主导航">
    <div class="cet-topnav-inner">
      <a :href="`${appBase}#/`" class="cet-brand" @click="homeClick">
        <svg class="cet-mark" viewBox="0 0 44 42" width="41" height="40" aria-hidden="true">
          <path fill="currentColor" d="M2 39 18 3h9L11 39zm13 0 11-25 5 11-6 14zm13-10 4.7-10 9.1 20H32z"/>
          <path fill="#E07639" d="M31 3h11l-5.5 12z"/>
        </svg>
        <span class="cet-wordmark">CET Agent<small>RHINE LAB / 莱茵生命</small></span>
      </a>
      <div class="cet-nav-links">
        <button type="button" class="cet-nav-arrow" :disabled="!canScrollLeft" aria-label="向左滚动导航" @click="scrollLinks(-1)">
          <svg viewBox="0 0 20 20" width="20" height="20" fill="none" aria-hidden="true">
            <path d="m12.5 4-6 6 6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <div ref="navLinks" class="cet-nav-scroll" @scroll.passive="updateArrows">
          <a v-for="section in sections" :key="section.key" :href="`${appBase}#${section.path}`"
            class="cet-nav-link" :class="{ active: props.active === section.key }"
            @click="section.key === 'chat' && homeClick($event)"
            :aria-current="props.active === section.key ? 'page' : undefined">{{ section.label }}</a>
        </div>
        <button type="button" class="cet-nav-arrow" :disabled="!canScrollRight" aria-label="向右滚动导航" @click="scrollLinks(1)">
          <svg viewBox="0 0 20 20" width="20" height="20" fill="none" aria-hidden="true">
            <path d="m7.5 4 6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <a :href="`${appBase}#/skills`" class="cet-nav-link cet-nav-market" :class="{ active: props.active === 'skills' }" :aria-current="props.active === 'skills' ? 'page' : undefined">方法市场</a>
      </div>
      <div class="cet-nav-right">
        <div class="cet-level" role="group" :aria-label="props.levelLock || '考试级别'" :title="props.levelLock">
          <button type="button" class="cet-level-btn" :class="{ active: level === 'CET-4' }"
            :aria-pressed="level === 'CET-4'" :disabled="!!props.levelLock" @click="pick('CET-4')">CET-4</button>
          <button type="button" class="cet-level-btn" :class="{ active: level === 'CET-6' }"
            :aria-pressed="level === 'CET-6'" :disabled="!!props.levelLock" @click="pick('CET-6')">CET-6</button>
        </div>
        <button type="button" class="cet-theme-toggle cet-settings-toggle" title="设置" aria-label="设置"
          aria-haspopup="dialog" aria-controls="cet-settings" @click="settingsDialog?.showModal()">
          <RhineIcon name="settings" width="20" height="20" stroke-linejoin="round" stroke-width="1.7" />
        </button>
        <button type="button" class="cet-theme-toggle" :title="theme === 'dark' ? '切换浅色' : '切换深色'" @click="toggleTheme">
          <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.7" fill="none" aria-hidden="true">
            <path v-if="theme === 'light'" d="M20.7 14.3A9 9 0 0 1 9.7 3.3a9 9 0 1 0 11 11Z"/>
            <g v-else><circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/></g>
          </svg>
        </button>
      </div>
    </div>
  </nav>
  <Teleport to="body">
    <dialog id="cet-settings" ref="settingsDialog" class="cet-settings" aria-labelledby="cet-settings-title"
      :class="{ expanded: editingModels }" @close="editingModels = false"
      @click.self="settingsDialog?.close()" @keydown.stop>
      <div>
        <header>
          <button v-if="editingModels" ref="settingsBack" type="button" class="back" aria-label="返回设置"
            @click="showModelSettings(false)">
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
              <path d="M9 3 2 10l7 7M2 10h16" fill="none" stroke="currentColor" stroke-width="1.7"/>
            </svg>
          </button>
          <h2 id="cet-settings-title">{{ editingModels ? '模型配置' : '设置' }}</h2>
          <button type="button" aria-label="关闭设置" @click="settingsDialog?.close()">
            <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M4 4L16 16M4 16L16 4" stroke="currentColor" stroke-width="1.7" />
            </svg>
          </button>
        </header>
        <ModelSettings v-if="editingModels" />
        <button v-else ref="settingsEntry" type="button" class="model-entry" autofocus
          aria-label="模型配置" @click="showModelSettings(true)">
          <RhineIcon name="blocks" width="26" height="26" />
          <span>模型配置<small>主文本模型、语音与其他专用模型</small></span>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <path d="m7 4 6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.7"/>
          </svg>
        </button>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.cet-settings {
  box-sizing: border-box;
  margin: auto;
  padding: 0;
  width: min(400px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  max-width: calc(100vw - 24px);
  overscroll-behavior: contain;
  border: 1px solid var(--rl-strong-line);
  background: var(--rl-stripe) 0 0 / 100% 3px no-repeat var(--rl-panel);
  font: 15px/1.5 var(--rl-sans);
  color: var(--rl-ink);
}
.cet-settings::backdrop { background: var(--el-mask-color); }
.cet-settings.expanded { width: min(880px, calc(100vw - 24px)); }
.cet-settings header {
  display: flex;
  gap: 12px;
  align-items: center;
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--rl-stripe) 0 0 / 100% 3px no-repeat var(--rl-panel);
  padding: 14px 20px 11px;
  border-bottom: 1px solid var(--rl-line);
}
.cet-settings h2 { font-size: 20px; margin: 0 auto 0 0; font-weight: 760; }
.cet-settings button { display: grid; place-items: center; background: none; color: inherit; border: 1px solid var(--rl-line); cursor: pointer; }
.cet-settings header button { width: 34px; height: 34px; }
.cet-settings .model-entry {
  margin: 20px;
  width: calc(100% - 40px);
  grid-template-columns: auto 1fr auto;
  text-align: left;
  gap: 14px;
  padding: 15px;
  background: var(--rl-raised);
  font-size: 16px;
  font-weight: 700;
}
.model-entry span { justify-self: start; }
.model-entry small { display: block; margin-top: 4px; font-size: 13px; font-weight: 400; color: var(--rl-muted); }
.model-entry svg { color: var(--rl-link); }
.cet-settings button:hover { color: var(--rl-link); border-color: var(--rl-orange); }
</style>
