<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import DashboardDatabaseTile from './DashboardDatabaseTile.vue';
import { useWorkspaceStore } from '../stores/workspace';
import { beginWrite } from '../utils/pendingWrites';
import { COLUMNS, MAX_TILES, addTile, moveTile, newTileId, readingOrder, removeTile, resizeTile, roomForAnother } from '../utils/dashboardLayout';
import { layoutOnItsWay, saveDashboardLayout } from '../utils/dashboardSaves';

// A dashboard page: tiles on a grid 12 columns wide, each showing live data. "Edit layout" lets
// someone who can edit the page add tiles, drag them (by their bar) and resize them (by their corner),
// or with a tile focused, move it with the arrow keys and resize it with Shift and the arrows. Each
// change is saved, the last one winning (see utils/dashboardLayout.js for how tiles make room).

const props = defineProps({
  page: { type: Object, required: true },
  readonly: { type: Boolean, default: false },
});

const ROW_HEIGHT = 56;
const GAP = 16;

const workspace = useWorkspaceStore();
// (A layout still on its way to the server, if there is one: newer than the page's)
const tilesFrom = (page) => {
  const layout = layoutOnItsWay(page?.id) || page?.dashboard;
  return Array.isArray(layout?.tiles) ? layout.tiles.map((tile) => ({ ...tile, config: { ...(tile.config || {}) } })) : [];
};
const tiles = ref(tilesFrom(props.page));
const editing = ref(false);
const canEdit = computed(() => !props.readonly);
watch(canEdit, (can) => {
  if (!can) editing.value = false;
});

// While a tile is dragged: the layout as it would be if dropped here
const draft = ref(null);
const shown = computed(() => draft.value || tiles.value);
const order = computed(() => new Map(readingOrder(shown.value).map((tile, index) => [tile.id, index])));

const tileStyle = (tile) => ({
  gridColumn: `${tile.x + 1} / span ${tile.w}`,
  gridRow: `${tile.y + 1} / span ${tile.h}`,
  order: order.value.get(tile.id),
  '--tile-rows': tile.h,
});

// Saving: a moment after the last change, all of the layout (in order, see utils/dashboardSaves.js)
const saveError = ref('');
let saveTimer = null;
let saveHold = null;
const sendNow = () => {
  clearTimeout(saveTimer);
  saveTimer = null;
  const hold = saveHold;
  saveHold = null;
  const pageId = props.page.id;
  const layout = { tiles: tiles.value };
  saveDashboardLayout(pageId, layout)
    .then((saved) => {
      saveError.value = '';
      // (The page's entry, so it opens again with this)
      if (workspace.pages.some((p) => p.id === pageId)) workspace.upsertPage({ id: pageId, dashboard: saved });
    })
    .catch((err) => {
      saveError.value = err?.message || "The layout couldn't be saved";
    })
    .finally(() => hold?.());
};
const save = () => {
  if (!canEdit.value) return;
  clearTimeout(saveTimer);
  saveHold = saveHold || beginWrite();
  saveTimer = setTimeout(sendNow, 400);
};
const change = (next) => {
  tiles.value = next;
  save();
};
// What's waiting goes now, rather than being lost with the page
onBeforeUnmount(() => {
  if (saveTimer) sendNow();
  stopDrag();
});

// Someone else's change, once it's reached this page (and nothing of this person's is waiting)
watch(
  () => props.page?.dashboard,
  () => {
    if (!saveTimer && !draft.value && !layoutOnItsWay(props.page?.id)) tiles.value = tilesFrom(props.page);
  }
);

const canAdd = computed(() => roomForAnother(tiles.value));
const addDatabaseTile = () => {
  const id = newTileId(tiles.value);
  change(addTile(tiles.value, { id, type: 'database', w: 6, h: 6, config: { databasePageId: null, viewId: null } }));
};
const removeOne = (tile) => change(removeTile(tiles.value, tile.id));
const setConfig = (tile, config) => change(tiles.value.map((t) => (t.id === tile.id ? { ...t, config } : t)));

// Dragging a tile's bar moves it; dragging its corner resizes it. Whole cells at a time.
const gridRef = ref(null);
let drag = null;
const draggingId = ref(null);
const cellSize = () => {
  const width = gridRef.value?.getBoundingClientRect().width || 0;
  return { column: (width - GAP * (COLUMNS - 1)) / COLUMNS + GAP, row: ROW_HEIGHT + GAP };
};
const onPointerMove = (event) => {
  if (!drag) return;
  const { column, row } = cellSize();
  const across = Math.round((event.clientX - drag.startX) / column);
  const down = Math.round((event.clientY - drag.startY) / row);
  const { x, y, w, h } = drag.from;
  draft.value = drag.mode === 'move' ? moveTile(tiles.value, drag.id, x + across, y + down) : resizeTile(tiles.value, drag.id, w + across, h + down);
};
const onPointerUp = () => {
  if (!drag) return;
  const next = draft.value;
  stopDrag();
  if (next) change(next);
};
function stopDrag() {
  drag = null;
  draggingId.value = null;
  draft.value = null;
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', onPointerUp);
}
const startDrag = (event, tile, mode) => {
  if (!editing.value || event.button !== 0) return;
  event.preventDefault();
  drag = { id: tile.id, mode, startX: event.clientX, startY: event.clientY, from: { ...tile } };
  draggingId.value = tile.id;
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
};

// The keyboard, on a focused tile: arrows move it a cell, Shift and the arrows resize it
const STEPS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const onTileKey = (event, tile) => {
  if (!editing.value || event.target !== event.currentTarget) return;
  const step = STEPS[event.key];
  if (!step) return;
  event.preventDefault();
  const [across, down] = step;
  change(event.shiftKey ? resizeTile(tiles.value, tile.id, tile.w + across, tile.h + down) : moveTile(tiles.value, tile.id, tile.x + across, tile.y + down));
};
const tileLabel = (tile) => {
  const title = workspace.pages.find((p) => p.id === tile.config?.databasePageId)?.title || 'Database';
  return `${title} tile: ${tile.w} columns wide, ${tile.h} rows tall. Arrow keys move it; Shift and the arrow keys resize it`;
};
</script>

<template>
  <div class="dashboard" :class="{ 'dashboard--editing': editing }" :style="{ '--dashboard-row': `${ROW_HEIGHT}px`, '--dashboard-gap': `${GAP}px` }">
    <div v-if="canEdit" class="dashboard__bar">
      <button
        v-if="editing"
        class="ghost-btn"
        type="button"
        :disabled="!canAdd"
        :title="canAdd ? '' : `A dashboard holds up to ${MAX_TILES} tiles`"
        @click="addDatabaseTile"
      >
        + Add tile
      </button>
      <button class="ghost-btn" :class="{ 'ghost-btn--active': editing }" type="button" @click="editing = !editing">
        {{ editing ? 'Done' : 'Edit layout' }}
      </button>
      <span v-if="saveError" class="alert dashboard__error" role="alert">{{ saveError }}</span>
    </div>
    <div v-if="!shown.length" class="dashboard__empty muted">
      <template v-if="canEdit">No tiles yet. Choose <strong>Edit layout</strong>, then <strong>Add tile</strong>.</template>
      <template v-else>This dashboard has no tiles yet.</template>
    </div>
    <div v-else ref="gridRef" class="dashboard__grid">
      <section
        v-for="tile in shown"
        :key="tile.id"
        class="dashboard__tile"
        :class="{ 'dashboard__tile--dragging': draggingId === tile.id }"
        :style="tileStyle(tile)"
        :data-tile-id="tile.id"
        :tabindex="editing ? 0 : undefined"
        :aria-label="editing ? tileLabel(tile) : undefined"
        @keydown="onTileKey($event, tile)"
      >
        <div v-if="editing" class="dashboard__tile-bar" title="Drag to move" @pointerdown="startDrag($event, tile, 'move')">
          <span class="dashboard__tile-grip" aria-hidden="true">⠿</span>
          <span class="dashboard__tile-size">{{ tile.w }} × {{ tile.h }}</span>
          <button class="dashboard__tile-remove" type="button" aria-label="Remove tile" title="Remove tile" @pointerdown.stop @click="removeOne(tile)">×</button>
        </div>
        <DashboardDatabaseTile
          v-if="tile.type === 'database'"
          :config="tile.config"
          :editing="editing"
          :readonly="readonly"
          @update:config="setConfig(tile, $event)"
        />
        <div v-if="editing" class="dashboard__tile-resize" title="Drag to resize" aria-hidden="true" @pointerdown="startDrag($event, tile, 'resize')"></div>
      </section>
    </div>
  </div>
</template>
