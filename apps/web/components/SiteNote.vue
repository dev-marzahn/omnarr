<script setup lang="ts">
import type { VNodeChild } from 'vue';

import type { NoteNode } from '~/lib/siteNotes';

const props = defineProps<{ nodes: NoteNode[] }>();

const render = (node: NoteNode): VNodeChild => {
  if (typeof node === 'string') return node;
  const children = node.children.map(render);
  return node.tag === 'a' ? h('a', { href: node.href, target: '_blank', rel: 'noopener noreferrer' }, children) : h(node.tag, children);
};
const NoteContent = () => props.nodes.map(render);
</script>

<template>
  <div
    class="text-sm text-muted wrap-anywhere [&_a]:text-default [&_a]:underline [&_a]:underline-offset-2 [&_b]:font-medium [&_b]:text-default [&_li]:my-1 [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5"
  >
    <NoteContent />
  </div>
</template>
