<script setup lang="ts">
import { computed } from 'vue'
import type { Measurement } from '@/api/pronunciation'
import { pitchSummary } from './ProsodyChart.vue'

const props = defineProps<{ result: Measurement; previous?: Measurement; older?: Measurement }>()
const format = (v: number | null | undefined, digits = 1) =>
  v != null && Number.isFinite(v) ? v.toFixed(digits) : '—'
const recordings = computed(() => {
  const rows = [{ label: '本次', data: props.result }]
  if (props.previous) rows.push({ label: '上次', data: props.previous })
  if (props.result.reference) rows.push({ label: '示范', data: props.result.reference.result })
  return rows
})
const observations = [
  { name: '最低音高', unit: 'Hz', read: (r: Measurement) => pitchSummary(r.chart.f0_hz).minimum },
  { name: '中位音高', unit: 'Hz', read: (r: Measurement) => r.features.median_f0_hz },
  { name: '结束音高', unit: 'Hz', read: (r: Measurement) => pitchSummary(r.chart.f0_hz).ending },
  {
    name: '音域跨度',
    unit: '半音',
    digits: 2,
    read: (r: Measurement) => r.features.pitch_range_st
  },
  {
    name: '收尾变化',
    unit: '半音',
    digits: 2,
    read: (r: Measurement) => r.features.ending_delta_st
  },
  {
    name: '分析时长',
    unit: '秒',
    digits: 2,
    read: (r: Measurement) => r.selection.end_s - r.selection.start_s
  },
  {
    name: '有效音高',
    unit: '%',
    read: (r: Measurement) =>
      r.quality.total_frames ? (r.quality.valid_frames * 100) / r.quality.total_frames : null
  }
]
const components = computed(() => props.result.score?.components || [])
function scores(record?: Measurement) {
  const now = props.result.score
  const past = record?.score
  if (now?.status !== 'scored' || past?.status !== 'scored' || !now.comparison_key ||
      past.comparison_key !== now.comparison_key || now.version !== past.version ||
      record?.exercise_id !== props.result.exercise_id) return
  return new Map(past.components.map(part => [part.code, part.value]))
}
const previousScores = computed(() => scores(props.previous))
const olderScores = computed(() => previousScores.value ? scores(props.older) : undefined)
const evidence = computed(() => props.result.visuals)
const subsegments = computed(() =>
  (evidence.value?.regions || []).map((r, idx) => ({
    ...r,
    difference: evidence.value?.deviations[idx]?.value
  }))
)
</script>

<template>
  <section class="measure-detail" aria-label="分段与复练对照">
    <h3 class="voice-section-title" data-section="COMPARISON">分段与复练对照</h3>
    <div class="measure-body">
      <div>
        <h4>录音对照</h4>
        <table aria-label="本次和同条件参照的实际声学测量">
          <thead>
            <tr>
              <th scope="col">测量值</th>
              <th v-for="row in recordings" :key="row.label" scope="col">{{ row.label }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="obs in observations" :key="obs.name">
              <th scope="row">
                {{ obs.name }} <span>{{ obs.unit }}</span>
              </th>
              <td v-for="row in recordings" :key="row.label">
                {{ format(obs.read(row.data), obs.digits) }}
              </td>
            </tr>
          </tbody>
        </table>
        <template v-if="subsegments.length">
          <h4>分段音高</h4>
          <table aria-label="按选区三等分的分段音高">
            <thead>
              <tr>
                <th scope="col">选区</th>
                <th scope="col">中位数 Hz</th>
                <th v-if="result.reference" scope="col">与示范相差<br />半音</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="piece in subsegments" :key="piece.label">
                <th scope="row">{{ piece.label }}</th>
                <td>{{ format(piece.median_f0_hz) }}</td>
                <td v-if="result.reference">{{ format(piece.difference, 2) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="evidence?.contour_mae_st != null">
            音高轮廓平均偏差 {{ format(evidence.contour_mae_st, 2) }} 半音
          </p>
        </template>
      </div>
      <div>
        <template v-if="components.length">
          <h4>分项得分</h4>
          <table aria-label="分项得分和权重">
            <thead>
              <tr>
                <th scope="col">分项</th>
                <th scope="col">权重</th>
                <th scope="col">本次</th>
                <th v-if="previousScores" scope="col">上次</th>
                <th v-if="olderScores" scope="col">上上次</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="part in components" :key="part.code">
                <th scope="row">{{ part.label }}</th>
                <td>{{ format(part.weight * 100) }}%</td>
                <td class="current-score">{{ format(part.value) }}</td>
                <td v-if="previousScores">{{ format(previousScores.get(part.code)) }}</td>
                <td v-if="olderScores">{{ format(olderScores.get(part.code)) }}</td>
              </tr>
            </tbody>
          </table>
        </template>
        <template v-if="result.syllables.length">
          <h4>元音测量</h4>
          <table aria-label="音节中元音核的时长和音量">
            <thead>
              <tr>
                <th scope="col">音节</th>
                <th scope="col">时长 秒</th>
                <th scope="col">音量 dBFS</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(sound, i) in result.syllables" :key="i">
                <th scope="row">{{ sound.label }}</th>
                <td>{{ format(sound.duration_s, 3) }}</td>
                <td>{{ format(sound.energy_dbfs) }}</td>
              </tr>
            </tbody>
          </table>
        </template>
        <p v-for="warning in result.quality.warnings" :key="warning">{{ warning }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.measure-detail {
  --line: 1px solid var(--rl-line);
  margin-top: 28px;
  font-size: 16px;
  font-variant-numeric: tabular-nums;
}
.measure-body {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px clamp(20px, 4vw, 52px);
  padding: 22px 0;
}
.measure-body > div {
  min-width: 0;
}
.measure-body h4 {
  margin: 22px 0 10px;
  font-size: 19px;
  color: var(--rl-ink);
}
.measure-body h4:first-child {
  margin-top: 0;
}
.measure-body table {
  width: 100%;
  text-align: right;
  border-collapse: collapse;
}
.measure-body th,
.measure-body td {
  padding: 9px 2px;
  border-bottom: var(--line);
  font-weight: 700;
  overflow-wrap: anywhere;
}
.measure-body th:first-child {
  text-align: left;
}
.measure-body th span {
  font-weight: 700;
  color: var(--rl-muted);
}
.measure-body thead th {
  font-weight: 700;
  line-height: 1.45;
  color: var(--rl-ok);
}
.measure-body td:nth-child(2) {
  font-weight: 700;
}
.measure-body p {
  color: var(--rl-muted);
  margin: 9px 0 0;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.measure-body td.current-score { color: var(--rl-ok); }
@container (max-width: 790px) {
  .measure-body {
    grid-template-columns: minmax(0, 1fr);
  }
}
@container (max-width: 420px) {
  .measure-body th span {
    display: block;
  }
  .measure-body td,
  .measure-body th {
    font-size: 15px;
  }
}
</style>
