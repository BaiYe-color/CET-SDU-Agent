<script setup lang="ts">
import { computed } from 'vue'
import type { Fact } from '@/api/personal'
import { clock, kinds, modules, studyDay } from './overview'

const props = defineProps<{ rows: Fact[], grouped?: boolean }>()
const sources: Record<string,string> = { exam:'真题', ai:'AI', mock:'模考', user:'自主练习',browser:'本浏览器' }
const days = computed(() => {
  const byDay = new Map<string,Fact[]>()
  for (const fact of props.rows) {
    const key = props.grouped ? studyDay(fact.at) || '时间待确认' : ''
    if (!byDay.has(key)) byDay.set(key, [])
    byDay.get(key)!.push(fact)
  }
  return Array.from(byDay, ([date, events]) => ({ date, events }))
})
function duration(ms?: number | null) {
  if (ms == null || ms <= 0) return '用时未知'
  return ms < 60000 ? Math.max(1,Math.round(ms/1000)) + ' 秒' : Math.round(ms/6000)/10 + ' 分钟'
}
function canOpen(path?: string | null) { return path && /^\/(?![\/\\])/.test(path) }
</script>

<template>
  <section v-for="day in days" :key="day.date" class="lr-day">
    <h3 v-if="day.date" class="lr-day-heading">{{ day.date }}</h3>
    <article v-for="item in day.events" :key="item.id" class="lr-entry lr-record">
      <div class="lr-row lr-meta">
        <time :datetime="item.at">{{ grouped ? clock(item.at) : studyDay(item.at) }}</time>
        <span>{{ modules[item.module] || '其他练习' }}</span>
        <span v-if="item.source && sources[item.source]">{{ sources[item.source] }}</span>
        <span>{{ item.scene === 'mock' ? '模考' : item.id.startsWith('event:') ? '补充轨迹' : item.source === 'browser' ? '测评' : '本机记录' }}</span>
        <span class="lr-tag" :class="{ 'lr-good': item.kind === 'first' }">{{ kinds[item.kind] }}</span>
      </div>
      <div class="lr-row">
        <strong>{{ item.title }}</strong>
        <b v-if="item.correct != null && item.total" class="lr-num">{{ item.correct }} / {{ item.total }}</b>
      </div>
      <p>{{ item.detail }}</p>
      <p v-if="item.reason && item.reason !== item.detail" class="lr-note">{{ item.reason }}</p>
      <div v-if="grouped" class="lr-row lr-note">
        <span>{{ duration(item.duration_ms) }}</span>
        <RouterLink v-if="canOpen(item.path)" :to="item.path!">打开{{ modules[item.module] || '练习' }}</RouterLink>
      </div>
    </article>
  </section>
</template>
