<script setup lang="ts">
import type { RetrievalSource } from '@/utils/retrieval'

defineProps<{ items?: RetrievalSource[] }>()
</script>

<template>
  <details v-if="items?.length" class="cet-references">
    <summary>参考依据 <span>{{ items.length }}</span></summary>
    <ol>
      <li v-for="row in items" :key="row.source + row.excerpt">
        <strong>{{ row.source }}</strong>
        <p>{{ row.excerpt }}</p>
      </li>
    </ol>
  </details>
</template>

<style scoped>
.cet-references {
  color: var(--rl-muted, inherit);
  font-size: 1rem;
  font-weight: 650;
  line-height: 1.7;
  margin: 12px 0;
}
.cet-references summary {
  width: fit-content;
  cursor: pointer;
  color: var(--rl-link, inherit);
  font-weight: 700;
}
.cet-references summary span {
  margin-left: .4em;
  font-variant-numeric: tabular-nums;
}
.cet-references ol {
  list-style: none;
  max-height: 25rem;
  overflow: auto;
  padding: 0 1em;
  margin: .65em 0;
  border-left: 2px solid var(--rl-teal, currentColor);
}
.cet-references li + li { margin-top: 1em; }
.cet-references strong { color: var(--rl-ink, inherit); }
.cet-references p { margin: .15em 0; white-space: pre-line; overflow-wrap: anywhere; }
</style>
