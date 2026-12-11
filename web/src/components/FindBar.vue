<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { clearFind, findNext, findState, replaceAll, replaceCurrent, setFind } from '../tiptap/findReplace';

// Find (and replace) in the page: opened by the editor with Ctrl/⌘+F, at the top of the page.
// Enter goes to the next match, Shift+Enter the one before; Escape closes it, leaving the cursor on
// the match you were on. Replace isn't offered on a page you can only read.
const props = defineProps({
  editor: { type: Object, required: true },
  // Words chosen in the page, to look for straight away
  initialQuery: { type: String, default: '' },
});
const emit = defineEmits(['close']);

const query = ref(props.initialQuery);
const replacement = ref('');
const caseSensitive = ref(false);
const showReplace = ref(false);
const findInput = ref(null);
const replaceInput = ref(null);
const message = ref('');
// The plugin's matches, followed on each change to the page
const found = ref({ count: 0, index: -1 });

// (The editor isn't reactive: whether the page can be changed is read again with each change, as it
// can stop being, a page made read-only while the bar's open)
const canReplace = ref(props.editor.isEditable);
const view = () => props.editor.view;
const refresh = () => {
  const state = findState(props.editor.state);
  found.value = { count: state.matches.length, index: state.index };
  canReplace.value = props.editor.isEditable;
};
const countText = computed(() => {
  if (!query.value) return '';
  if (!found.value.count) return 'No matches';
  return `${found.value.index + 1} of ${found.value.count}`;
});

const search = () => {
  message.value = '';
  setFind(view(), { query: query.value, caseSensitive: caseSensitive.value });
};
const go = (step) => {
  message.value = '';
  findNext(view(), step);
};
const toggleCase = () => {
  caseSensitive.value = !caseSensitive.value;
  search();
};
const replaceOne = () => {
  if (!canReplace.value) return;
  replaceCurrent(view(), replacement.value);
};
const replaceEvery = () => {
  if (!canReplace.value) return;
  const count = replaceAll(view(), replacement.value);
  message.value = count ? `Replaced ${count}` : '';
};

const onFindKeydown = (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    go(event.shiftKey ? -1 : 1);
  }
};
const onReplaceKeydown = (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  if (event.metaKey || event.ctrlKey) replaceEvery();
  else replaceOne();
};

const close = ({ select = true } = {}) => {
  clearFind(view(), { select: select && found.value.count > 0 });
  emit('close');
  if (select) nextTick(() => props.editor.commands.focus(undefined, { scrollIntoView: false }));
};

/** Opened again (Ctrl/⌘+F while open): back to the Find box, its words chosen. */
const focus = ({ replace = false, text } = {}) => {
  if (text) {
    query.value = text;
    search();
  }
  if (replace && canReplace.value) showReplace.value = true;
  nextTick(() => {
    const input = replace && canReplace.value ? replaceInput.value : findInput.value;
    input?.focus();
    input?.select();
  });
};
defineExpose({ focus, close });

onMounted(() => {
  props.editor.on('transaction', refresh);
  props.editor.on('update', refresh);
  if (query.value) search();
  refresh();
  nextTick(() => {
    findInput.value?.focus();
    findInput.value?.select();
  });
});
onBeforeUnmount(() => {
  props.editor.off('transaction', refresh);
  props.editor.off('update', refresh);
  if (!props.editor.isDestroyed && findState(props.editor.state).query) clearFind(view());
});
</script>

<template>
  <div class="find-bar" role="search" aria-label="Find in page" contenteditable="false" @keydown.escape.stop.prevent="close()">
    <div class="find-bar__row">
      <button
        v-if="canReplace"
        type="button"
        class="find-bar__btn find-bar__toggle"
        :aria-expanded="showReplace"
        :aria-label="showReplace ? 'Hide replace' : 'Show replace'"
        :title="showReplace ? 'Hide replace' : 'Replace'"
        @click="showReplace = !showReplace"
      >
        <i :class="showReplace ? 'bi bi-chevron-down' : 'bi bi-chevron-right'" aria-hidden="true"></i>
      </button>
      <input
        ref="findInput"
        v-model="query"
        class="find-bar__input"
        type="text"
        placeholder="Find in page"
        aria-label="Find in page"
        autocomplete="off"
        spellcheck="false"
        @input="search"
        @keydown="onFindKeydown"
      />
      <span class="find-bar__count" aria-live="polite">{{ countText }}</span>
      <button
        type="button"
        class="find-bar__btn"
        :class="{ 'find-bar__btn--on': caseSensitive }"
        :aria-pressed="caseSensitive"
        aria-label="Match case"
        title="Match case"
        @click="toggleCase"
      >Aa</button>
      <button type="button" class="find-bar__btn" aria-label="Previous match" title="Previous (Shift+Enter)" :disabled="!found.count" @click="go(-1)">
        <i class="bi bi-chevron-up" aria-hidden="true"></i>
      </button>
      <button type="button" class="find-bar__btn" aria-label="Next match" title="Next (Enter)" :disabled="!found.count" @click="go(1)">
        <i class="bi bi-chevron-down" aria-hidden="true"></i>
      </button>
      <button type="button" class="find-bar__btn" aria-label="Close find" title="Close (Esc)" @click="close()">
        <i class="bi bi-x-lg" aria-hidden="true"></i>
      </button>
    </div>
    <div v-if="showReplace && canReplace" class="find-bar__row">
      <span class="find-bar__spacer" aria-hidden="true"></span>
      <input
        ref="replaceInput"
        v-model="replacement"
        class="find-bar__input"
        type="text"
        placeholder="Replace with"
        aria-label="Replace with"
        autocomplete="off"
        spellcheck="false"
        @keydown="onReplaceKeydown"
      />
      <button type="button" class="find-bar__action" :disabled="!found.count" title="Replace (Enter)" @click="replaceOne">Replace</button>
      <button type="button" class="find-bar__action" :disabled="!found.count" aria-label="Replace all" title="Replace all (Ctrl/⌘+Enter)" @click="replaceEvery">All</button>
    </div>
    <p v-if="message" class="find-bar__message" role="status">{{ message }}</p>
  </div>
</template>
