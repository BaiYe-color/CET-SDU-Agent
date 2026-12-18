<script setup lang="ts">
import { trainingQuery } from '@/utils/trainingTarget'
import { computed, nextTick, onMounted, ref } from 'vue'
import type { SpeakingLevel } from '@/api/speaking'
import { shadowingAsset, shadowingClips, type ShadowingClip } from '@/content/shadowingClips'
import { savedShadowingProgress, shadowingProgressKey } from '@/utils/shadowingProgress'
import ShadowingPlayer from './ShadowingPlayer.vue'

const props = defineProps<{ level: SpeakingLevel }>()
const selected = ref<ShadowingClip | null>(null)
const clips = computed(() => shadowingClips.filter(clip => clip.level === props.level))
const difficultyLabels: Record<ShadowingClip['difficulty'], string> = {
  beginner: '入门',
  intermediate: '进阶',
  advanced: '挑战',
}

function scrollToTop() {
  window.scrollTo({ top: 0, behavior: 'instant' })
}

const target = trainingQuery()
onMounted(() => {
  selected.value = clips.value.find(clip => clip.id === target.get('clip')) ?? null
  scrollToTop()
})

function progress(clip: ShadowingClip) {
  return savedShadowingProgress(shadowingProgressKey(clip.level, clip.id), clip.cues.map(cue => cue.id))
}

function choose(clip: ShadowingClip) {
  selected.value = clip
  scrollToTop()
}

function goBack() {
  const clip = selected.value
  selected.value = null
  if (clip) void nextTick(() => document.getElementById(`shadow-open-${clip.id}`)?.focus())
}
</script>

<template>
  <ShadowingPlayer v-if="selected" :key="selected.id" :clip="selected" @back="goBack" />
  <main v-else class="shadow-library" aria-labelledby="shadow-library-title">
    <header class="shadow-library-heading">
      <h1 id="shadow-library-title">影视跟读</h1>
    </header>
    <div v-if="clips.length" class="shadow-library-grid">
      <article v-for="(clip, index) in clips" :key="clip.id" class="shadow-library-card">
        <img :src="shadowingAsset(clip.poster)" alt="" width="880" height="495"
          :loading="index < 2 ? 'eager' : 'lazy'" decoding="async" />
        <div class="shadow-library-body">
          <div class="shadow-library-meta">
            <p class="shadow-library-source">{{ clip.film }} · {{ clip.category }}</p>
            <span class="shadow-library-difficulty" :data-difficulty="clip.difficulty">
              难度 · {{ difficultyLabels[clip.difficulty] }}
            </span>
          </div>
          <h2>{{ clip.title }}</h2>
          <p class="shadow-library-summary">{{ clip.description }}</p>
          <p class="shadow-library-length">{{ Math.round(clip.durationMs / 1000) }} 秒 · {{ clip.cues.length }} 句</p>
          <button :id="`shadow-open-${clip.id}`" type="button" class="shadow-library-open" @click="choose(clip)">
            {{ progress(clip).cue !== clip.cues[0].id || progress(clip).review.length ? '继续跟读' : '开始跟读' }}
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </article>
    </div>
    <p v-else role="status">当前级别还没有可练习的片段。</p>
  </main>
</template>

<style scoped>
.shadow-library { box-sizing: border-box; width: min(1080px, 100% - 40px); margin: 0 auto; padding-top: clamp(30px, 6vw, 70px); }
.shadow-library-heading { max-width: 650px; margin-bottom: 28px; }
.shadow-library-heading h1 { color: var(--cet-ink); font: 550 clamp(30px, 5vw, 48px)/1.1 var(--cet-font); margin: 0 0 12px; }
.shadow-library-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px; }
.shadow-library-card {
  display: flex; flex-direction: column;
  overflow: hidden; border-radius: 22px; border: 1px solid var(--cet-line);
  background: var(--cet-surface); box-shadow: var(--cet-shadow);
}
.shadow-library-card img { display: block; width: 100%; height: auto; aspect-ratio: 16 / 9; object-fit: cover; background: #1a2332; }
.shadow-library-body { display: flex; flex: 1; flex-direction: column; min-width: 0; align-items: flex-start; padding: clamp(18px, 3vw, 30px); }
.shadow-library-meta {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 10px;
  width: 100%; margin-bottom: 10px;
}
.shadow-library-source { min-width: 0; margin: 2px 0 0; color: var(--cet-brand-deep); font-size: 14px; }
.shadow-library-difficulty {
  flex: none; padding: 3px 9px; border-radius: 999px; white-space: nowrap;
  background: var(--cet-brand-tint); color: var(--cet-brand-deep);
  font-size: 12px; font-weight: 650; line-height: 1.5;
}
.shadow-library-difficulty[data-difficulty='beginner'] { background: var(--cet-verdict-ok-bg); color: var(--cet-verdict-ok-fg); }
.shadow-library-difficulty[data-difficulty='advanced'] { background: var(--cet-hint-bg); color: var(--cet-hint-fg); }
.shadow-library-card h2 { color: var(--cet-ink); margin: 0; font-size: clamp(22px, 2.7vw, 30px); line-height: 1.25; }
.shadow-library-summary { color: var(--cet-muted); margin: 10px 0; }
.shadow-library-length { font-size: 14px; margin: auto 0 12px; color: var(--cet-muted); }
.shadow-library-open {
  display: inline-flex; align-items: center; gap: 22px; color: var(--cet-brand-fg); background: var(--cet-brand);
  border: 1px solid transparent; border-radius: 10px; min-height: 44px; padding: 8px 16px; font: inherit; cursor: pointer;
  scroll-margin-top: calc(var(--cet-nav-h) + 16px);
}
.shadow-library-open:hover { filter: brightness(.9); }
@media (max-width: 640px) {
  .shadow-library { width: calc(100% - 28px); }
  .shadow-library-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
