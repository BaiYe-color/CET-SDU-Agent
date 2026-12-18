<script setup lang="ts">
defineProps<{ current: 'bank' | 'guide' }>()
</script>

<template>
  <nav class="reading-switch" aria-label="阅读">
    <RouterLink to="/reading" :aria-current="current === 'bank' ? 'page' : undefined">阅读题库</RouterLink>
    <RouterLink to="/reading/coach" :aria-current="current === 'guide' ? 'page' : undefined">阅读指导</RouterLink>
  </nav>
</template>

<style scoped>
.reading-switch {
  display: flex;
  gap: 24px;
  align-items: stretch;
  width: min(1340px, 94vw);
  margin: 12px auto 0;
  border-bottom: 1px solid var(--rl-line, var(--cet-line));
}
.reading-switch a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 12px 4px;
  margin-bottom: -1px;
  color: var(--rl-muted, var(--cet-muted));
  border-bottom: 3px solid transparent;
  font: 650 16px/1.3 var(--rl-sans, sans-serif);
  text-decoration: none;
  transition: color .16s, border-color .16s;
}
.reading-switch a:hover, .reading-switch a:focus-visible { color: var(--rl-link, var(--cet-brand)); }
.reading-switch a[aria-current] { color: var(--rl-ink, var(--cet-text)); border-color: var(--rl-orange, var(--cet-brand)); }
</style>
