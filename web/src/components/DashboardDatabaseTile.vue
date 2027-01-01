<script setup>
import { computed, ref, watch } from 'vue';
import DatabaseTable from './DatabaseTable.vue';
import PageIcon from './PageIcon.vue';
import { useWorkspaceStore } from '../stores/workspace';
import { api } from '../api/client';

// A dashboard tile showing a database: all its rows, or one of its saved views. While the layout is
// being edited, the database and view are chosen here; otherwise it's the database, live.

const props = defineProps({
  config: { type: Object, default: () => ({}) },
  editing: { type: Boolean, default: false },
  readonly: { type: Boolean, default: false },
});
const emit = defineEmits(['update:config']);

const workspace = useWorkspaceStore();
const databasePageId = computed(() => props.config?.databasePageId || null);
const viewId = computed(() => props.config?.viewId || null);
const page = computed(() => workspace.pages.find((p) => p.id === databasePageId.value) || null);
const available = computed(() => !!page.value && page.value.kind === 'DATABASE' && !page.value.isDeleted);
const databases = computed(() =>
  workspace.pages
    .filter((p) => p && p.kind === 'DATABASE' && !p.isDeleted && !p.isHidden && (!workspace.activeWorkspaceId || p.workspaceId === workspace.activeWorkspaceId))
    .slice()
    .sort((a, b) => (a.title || '').localeCompare(b.title || ''))
);

// The database's saved views, to choose one
const views = ref([]);
watch(
  () => (available.value ? databasePageId.value : null),
  async (pageId) => {
    views.value = [];
    if (!pageId || !workspace.activeUser) return;
    try {
      const res = await api.getDatabase(pageId, { userId: workspace.activeUser.id, userName: workspace.activeUser.name });
      if (databasePageId.value !== pageId) return;
      views.value = (Array.isArray(res?.views) ? res.views : [])
        .filter((view) => view?.id)
        .map((view) => ({ id: view.id, name: (view.name || '').trim() || 'View' }));
    } catch (err) {
      console.warn('Dashboard tile: loading the views failed', err);
    }
  },
  { immediate: true }
);

const collab = computed(() => {
  if (!databasePageId.value) return null;
  const workspaceId = page.value?.workspaceId || workspace.activeWorkspaceId;
  if (!workspaceId || !workspace.collabToken || !workspace.collabUrl) return null;
  return { docName: `ws:${workspaceId}:db:${databasePageId.value}`, token: workspace.collabToken, url: workspace.collabUrl };
});

const toolbarTarget = ref(null);
const chooseDatabase = (event) => emit('update:config', { databasePageId: event.target.value || null, viewId: null });
const chooseView = (event) => emit('update:config', { databasePageId: databasePageId.value, viewId: event.target.value || null });
const openDatabase = () => {
  if (available.value) workspace.openPageFromLink(databasePageId.value);
};

const message = computed(() => {
  if (!databasePageId.value) return databases.value.length ? 'No database chosen yet.' : 'No databases in this workspace yet.';
  if (!page.value) return 'This database is gone, or not yours to see.';
  if (page.value.isDeleted) return 'This database is in the bin.';
  return '';
});
</script>

<template>
  <div class="dashboard-tile">
    <div class="dashboard-tile__header">
      <button v-if="available" class="dashboard-tile__title" type="button" :title="`Open ${page.title || 'Untitled database'}`" @click="openDatabase">
        <PageIcon class="dashboard-tile__icon" :icon="page.icon" fallback="🗂️" aria-hidden="true" />
        <span>{{ page.title || 'Untitled database' }}</span>
      </button>
      <span v-else class="dashboard-tile__title dashboard-tile__title--none">Database</span>
      <div v-if="available && !editing" ref="toolbarTarget" class="dashboard-tile__toolbar"></div>
    </div>
    <div v-if="editing" class="dashboard-tile__settings">
      <label>
        <span>Database</span>
        <select :value="databasePageId || ''" :disabled="readonly" @change="chooseDatabase">
          <option value="">Choose a database</option>
          <option v-for="db in databases" :key="db.id" :value="db.id">{{ db.title || 'Untitled database' }}</option>
        </select>
      </label>
      <label v-if="available && views.length">
        <span>View</span>
        <select :value="viewId || ''" :disabled="readonly" @change="chooseView">
          <option value="">All rows</option>
          <option v-for="view in views" :key="view.id" :value="view.id">{{ view.name }}</option>
        </select>
      </label>
    </div>
    <p v-if="message" class="dashboard-tile__message muted">{{ message }}</p>
    <div v-else class="dashboard-tile__body">
      <DatabaseTable
        :page-id="databasePageId"
        :readonly="readonly || editing"
        :collab="collab"
        :view-id="viewId"
        :toolbar-teleport-to="editing ? null : toolbarTarget"
        embedded
      />
    </div>
  </div>
</template>
