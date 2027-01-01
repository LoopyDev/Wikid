<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch, watchEffect } from 'vue';
import { storeToRefs } from 'pinia';
import { useWorkspaceStore } from './stores/workspace';
import TiptapEditor from './components/TiptapEditor.vue';
import DatabaseTable from './components/DatabaseTable.vue';
import TopBar from './components/TopBar.vue';
import CollabAdminPanel from './components/CollabAdminPanel.vue';
import AdminSettingsPanel from './components/AdminSettingsPanel.vue';
import SearchDialog from './components/SearchDialog.vue';
import WorkspacesAdminPanel from './components/WorkspacesAdminPanel.vue';
import AdminUsersPanel from './components/AdminUsersPanel.vue';
import PageIcon from './components/PageIcon.vue';
import IconPicker from './components/IconPicker.vue';
import PageOverlay from './components/PageOverlay.vue';
import PageProperties from './components/PageProperties.vue';
import DatabaseFormPage from './components/DatabaseFormPage.vue';
import AiSidePanel from './components/AiSidePanel.vue';
import SecondaryPane from './components/SecondaryPane.vue';
import DashboardPage from './components/DashboardPage.vue';
import SettingsPopup from './components/SettingsPopup.vue';
import ComplianceSetupModal from './components/ComplianceSetupModal.vue';
import ExportModal from './components/ExportModal.vue';
import PageHistoryModal from './components/PageHistoryModal.vue';
import CreateWorkspaceModal from './components/CreateWorkspaceModal.vue';
import MoveToWorkspaceModal from './components/MoveToWorkspaceModal.vue';
import LoginPage from './components/LoginPage.vue';
import ChooseNewPassword from './components/ChooseNewPassword.vue';
import UserMenu from './components/UserMenu.vue';
import DeletePageModal from './components/DeletePageModal.vue';
import DuplicatePageModal from './components/DuplicatePageModal.vue';
import BinModal from './components/BinModal.vue';
import TemplatesModal from './components/TemplatesModal.vue';
import SaveTemplateModal from './components/SaveTemplateModal.vue';
import TemplateBanner from './components/TemplateBanner.vue';
import PageTree from './components/PageTree';
// (A picture, not the SVG: Safari draws an SVG with blur effects at low resolution)
import logoUrl from './assets/wikid-logo.png';
import { usePageSwitchHold } from './composables/usePageSwitchHold';
import { useTextHistory } from './composables/useTextHistory';
import { isInIconBrowser } from './utils/iconSearch';
import { api, AUTH_EXPIRED_EVENT, PASSWORD_CHANGE_REQUIRED_EVENT } from './api/client';
import { hasTypedContent } from './utils/docContent';
import { editorDocToMarkdown, editorDocToMarkdownAsync } from './utils/editorDoc';
import { exportPagesMarkdownZip } from './utils/markdownExport';
import { SYSTEM_ADMIN_ID } from './constants/system-admin';
import { CHEVRON_RIGHT } from './constants/icons';

const UNTITLED_PAGE_LABEL = 'Untitled page';

const isDevMode = computed(() => typeof window !== 'undefined' && window.location?.pathname === '/dev');
const workspace = useWorkspaceStore();
// Follow page changes other people make in the open workspace
watch(
  () => [workspace.activeWorkspaceId, workspace.activeUserId, workspace.hasApi, workspace.activeWorkspaceRole],
  () => workspace.syncWorkspaceEvents(),
  { immediate: true },
);
const {
  pages,
  privatePages,
  publicPages,
  workspaces,
  activeWorkspaceId,
  activeWorkspaceRole,
  activePageId,
  doc,
  loadingPages,
  loadingDoc,
  saving,
  error,
  titleDraft,
  privateOpen,
  publicOpen,
  invitations,
} = storeToRefs(workspace);
// Invitations sent while the tab was in the background show once it's back, and what the server
// offers now (the admin may have turned compliance or AI on or off)
const loadInvitationsOnReturn = () => {
  if (document.visibilityState !== 'visible') return;
  workspace.loadInvitations();
  if (workspace.activeUser) workspace.loadServerConfig();
};
onMounted(() => document.addEventListener('visibilitychange', loadInvitationsOnReturn));
onBeforeUnmount(() => document.removeEventListener('visibilitychange', loadInvitationsOnReturn));

const pageTitle = computed(() => {
  const draft = typeof titleDraft.value === 'string' ? titleDraft.value : '';
  if (draft !== null && draft !== undefined) {
    const trimmed = draft.trim();
    if (!trimmed) return '';
    if (trimmed.toLowerCase() === UNTITLED_PAGE_LABEL.toLowerCase()) return '';
    return draft;
  }
  const stored = workspace.currentPage?.title;
  if (typeof stored !== 'string') return '';
  const trimmed = stored.trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase() === UNTITLED_PAGE_LABEL.toLowerCase()) return '';
  return stored;
});
const pageTitleRef = ref(null);
const resizePageTitle = (el = pageTitleRef.value) => {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
};
const activeUser = computed(() => workspace.activeUser);
const activeWorkspaceName = computed(() => workspace.currentWorkspace?.workspace?.name || 'Workspace');
const canEditWorkspace = computed(() => workspace.canEditActiveWorkspace);
// The open page itself can't be edited once someone else has moved it to the Bin.
const canEditPage = computed(() => canEditWorkspace.value && !workspace.activePageRemotelyDeleted);
const remoteDeletionMessage = computed(() => {
  const deletion = workspace.activePageRemotelyDeleted ? workspace.remoteDeletion : null;
  if (!deletion) return '';
  const who = deletion.byMe ? 'You' : deletion.byName || 'Someone';
  if (deletion.pageId === deletion.openPageId) return `${who} moved this page to the Bin.`;
  const parent = deletion.pageTitle ? `"${deletion.pageTitle}"` : 'a page above this one';
  return `${who} moved ${parent} to the Bin, with this page inside it.`;
});
const isAdminUser = computed(() => activeUser.value?.id === SYSTEM_ADMIN_ID);
const activeView = ref('page');
const activeFormId = ref(null);
const pageTransitionKey = computed(() => {
  const workspaceKey = activeWorkspaceId.value || 'workspace';
  if (activeView.value === 'form') {
    return `${workspaceKey}:form:${activeFormId.value || 'form'}`;
  }
  return `${workspaceKey}:${activePageId.value || 'page'}`;
});
const isSysadminView = computed(() => typeof activeView.value === 'string' && activeView.value.startsWith('admin:'));
const isFormView = computed(() => activeView.value === 'form');
const isSetupPage = computed(() => workspace.currentPage?.setupStatus === 'PENDING');
const isDatabasePage = computed(() => !isFormView.value && workspace.currentPage?.kind === 'DATABASE');
const isDashboardPage = computed(() => !isFormView.value && workspace.currentPage?.kind === 'DASHBOARD');
const isDocPage = computed(
  () => !!workspace.currentPage && !isSysadminView.value && !isDatabasePage.value && !isDashboardPage.value && !isFormView.value
);
const isWikiHome = computed(() => {
  const page = workspace.currentPage;
  return !!page && !!page.wikiHomeId && page.wikiHomeId === page.id;
});
const wikiConfig = computed(() => {
  const raw = workspace.currentPage?.wikiConfig;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw;
});
const wikiDatabasePageId = computed(() => wikiConfig.value?.databasePageId || null);
const wikiViews = computed(() => {
  const fromConfig = Array.isArray(wikiConfig.value?.views) ? wikiConfig.value.views : null;
  if (fromConfig && fromConfig.length) return fromConfig;
  const views = [{ id: 'home', name: 'Home', type: 'home' }];
  if (wikiDatabasePageId.value) {
    views.push({ id: 'all-pages', name: 'All Pages', type: 'table', pageId: wikiDatabasePageId.value });
  }
  views.push({ id: 'gallery', name: 'Gallery', type: 'gallery' });
  return views;
});
const wikiViewId = ref('home');
const activeWikiView = computed(() => wikiViews.value.find((view) => view.id === wikiViewId.value) || wikiViews.value[0]);
const showWikiViewSelect = computed(() => isWikiHome.value && wikiViews.value.length > 1);
const showWikiHomeDoc = computed(() => !isWikiHome.value || activeWikiView.value?.type === 'home');
const activeWikiDatabasePageId = computed(() => {
  if (activeWikiView.value?.type !== 'table') return null;
  return activeWikiView.value?.pageId || wikiDatabasePageId.value || null;
});
const showWikiTable = computed(() => isWikiHome.value && !!activeWikiDatabasePageId.value);
const showWikiGallery = computed(() => isWikiHome.value && activeWikiView.value?.type === 'gallery');
const wikiDatabaseCollab = computed(() => {
  const pageId = activeWikiDatabasePageId.value;
  const workspaceId = workspace.currentPage?.workspaceId || workspace.activeWorkspaceId;
  if (!pageId || !workspaceId || !workspace.collabToken || !workspace.collabUrl) return null;
  return { docName: `ws:${workspaceId}:db:${pageId}`, token: workspace.collabToken, url: workspace.collabUrl };
});
const isDocLayout = computed(() => isDocPage.value && showWikiHomeDoc.value);
const useCollabStatus = computed(() => workspace.collabActive && !isDatabasePage.value && !isDashboardPage.value && showWikiHomeDoc.value);
const showNotConnected = computed(() => !!activeUser.value && !workspace.hasApi && !loadingPages.value);
const editorCollab = computed(() => {
  if (!workspace.collabDocName || !workspace.collabToken) return null;
  return { docName: workspace.collabDocName, token: workspace.collabToken, url: workspace.collabUrl };
});

// Moving between pages keeps the page being left on screen until the next one's content is in
const pageSurfaceRef = ref(null);
const {
  stage: pageHoldStage,
  holdEl: pageHoldRef,
  start: startPageHold,
  release: releasePageHold,
  debug: debugPageSwitch,
} = usePageSwitchHold({ describe: () => describePageShown() });
// The live document whose content the editor has, once it's arrived
const editorContentReadyFor = ref(null);
const handleEditorContentReady = (docName) => {
  debugPageSwitch('editor content ready', { docName: shortId(docName) });
  editorContentReadyFor.value = docName;
};
const shortId = (value) => (typeof value === 'string' ? value.slice(-6) : value ?? null);
// What the page shows right now, for the page switch timeline
const describePageShown = () => {
  const surface = pageSurfaceRef.value;
  const slot = surface?.querySelector(':scope > .page-body-slot');
  const body = slot?.querySelector(':scope > .page-body');
  const editorEl = body?.querySelector('.ProseMirror');
  return {
    page: shortId(activePageId.value),
    kind: workspace.currentPage?.kind || null,
    wiki: !!workspace.currentPage?.wikiConfig,
    loadingDoc: loadingDoc.value,
    error: error.value || null,
    liveDoc: shortId(workspace.collabDocName),
    hasToken: !!workspace.collabToken,
    readyFor: shortId(editorContentReadyFor.value),
    slot: slot ? slot.className : 'none',
    loadingMessage: !!slot?.querySelector(':scope > .muted'),
    body: body
      ? {
          opacity: getComputedStyle(body).opacity,
          height: Math.round(body.getBoundingClientRect().height),
          editor: editorEl ? { textLength: editorEl.textContent.length, blocks: editorEl.childElementCount, waiting: !!body.querySelector('.tiptap-wrapper--waiting') } : null,
          database: !!body.querySelector('.database-table'),
        }
      : null,
  };
};
const currentPageBody = () => pageSurfaceRef.value?.querySelector(':scope > .page-body-slot > .page-body') || null;
watch(
  pageTransitionKey,
  (next, previous) => {
    const pageToPage = previous && !previous.includes(':form:') && !next.includes(':form:') && !isSysadminView.value;
    // Only from a page that was on screen (not the app starting up)
    if (!pageToPage || !pageSurfaceRef.value) {
      if (previous) debugPageSwitch('switched without holding', { pageToPage: !!pageToPage, hadPage: !!pageSurfaceRef.value });
      return;
    }
    editorContentReadyFor.value = null;
    startPageHold(currentPageBody());
  },
  { flush: 'pre' }
);
const checkPageReady = async () => {
  // (Nor while switching workspace: until its page is in, the page on screen is the last one's)
  if (!pageHoldStage.value || loadingDoc.value || workspace.switchingWorkspace) return;
  await nextTick();
  if (!pageHoldStage.value) return;
  const body = currentPageBody();
  // A page without a live editor (a database, a wiki's list, an error) is ready once it's loaded;
  // one with an editor, once that has the page's content
  const hasEditor = !!body?.querySelector('.tiptap-wrapper');
  if (error.value) releasePageHold('error');
  else if (!hasEditor) releasePageHold(body ? 'loaded, no editor on the page' : 'loaded, no page body');
  else if (!workspace.collabDocName) releasePageHold('loaded, no live document');
  else if (editorContentReadyFor.value === workspace.collabDocName) releasePageHold('editor content synced');
  else debugPageSwitch('waiting for the editor content');
};
watch([pageHoldStage, loadingDoc, error, editorContentReadyFor, () => workspace.collabDocName, () => workspace.switchingWorkspace], checkPageReady, { flush: 'post' });
const rowPageOverlayId = ref(null);
const rowPageOverlayBaseId = ref(null);
const openRowPageOverlay = (pageOrId) => {
  const pageId = typeof pageOrId === 'string' ? pageOrId : pageOrId?.id;
  if (!pageId) return;
  rowPageOverlayId.value = pageId;
  rowPageOverlayBaseId.value = activePageId.value || null;
};
const closeRowPageOverlay = () => {
  rowPageOverlayId.value = null;
  rowPageOverlayBaseId.value = null;
};

provide('openRowPageOverlay', openRowPageOverlay);
const initialRoutePageId = ref(null);
const hasAppliedInitialRoute = ref(false);
const devDoc = ref({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Developer preview: bubble menus on code blocks and images.' }],
    },
    {
      type: 'codeBlock',
      attrs: { language: 'javascript' },
      content: [{ type: 'text', text: 'console.log(\"Hello bubble menu\");' }],
    },
    {
      type: 'image',
      attrs: {
        src: 'data:image/svg+xml;utf8,<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"320\" height=\"160\" viewBox=\"0 0 320 160\"><rect width=\"320\" height=\"160\" fill=\"%231f2937\"/><text x=\"50%\" y=\"50%\" dominant-baseline=\"middle\" text-anchor=\"middle\" fill=\"%23e5e7eb\" font-size=\"18\" font-family=\"Segoe UI, Arial\">Dev image block</text></svg>',
        alt: 'Dev preview',
      },
    },
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'Try hovering the code block and image to see their menus.' }],
    },
  ],
});
const showUserMenu = ref(false);
const showAiPanel = ref(false);
const aiPageContext = ref('');
watchEffect(async () => {
  if (!doc.value || !showAiPanel.value) {
    aiPageContext.value = '';
    return;
  }
  try {
    aiPageContext.value = await editorDocToMarkdownAsync(doc.value, (pageId) =>
      api.getDatabase(pageId, { userId: activeUser.value?.id, userName: activeUser.value?.name }),
    );
  } catch {
    try { aiPageContext.value = editorDocToMarkdown(doc.value); } catch { aiPageContext.value = ''; }
  }
});
const tiptapEditorRef = ref(null);
const aiSuggestionCount = computed(() => tiptapEditorRef.value?.activeSuggestions?.length ?? 0);
const summarizationPending = computed(() => tiptapEditorRef.value?.summarizationPending ?? false);
const summarizationStats = computed(() => tiptapEditorRef.value?.summarizationStats ?? { total: 0, cached: 0 });
const summarizeForAi = () => tiptapEditorRef.value?.summarizeForAi?.();
const handleAiSuggestions = (changes) => {
  tiptapEditorRef.value?.applyAiSuggestions?.(changes);
};
const getSerializedBlocksForAi = async () => await tiptapEditorRef.value?.serializeBlocksForAi?.() ?? [];
// The "move to workspace" dialog: the page being moved, while open.
const moveWorkspacePage = ref(null);
const openMoveToWorkspaceModal = (page) => {
  moveWorkspacePage.value = page;
  menuOpenFor.value = null;
};
const otherWorkspaces = computed(() =>
  workspaces.value.filter((entry) => entry.workspace?.id && entry.workspace.id !== activeWorkspaceId.value)
);

const showCreateWorkspaceModal = ref(false);
// The export dialog: { format, rootPageId } while open.
const exportRequest = ref(null);
const menuOpenFor = ref(null);
const expanded = ref({});
const showEmojiPicker = ref(false);
const showSettingsPopup = ref(false);
const showBinModal = ref(false);
// Page templates: the Templates window, and saving the open page as one
const showTemplatesModal = ref(false);
const saveTemplatePage = ref(null);
const openSaveAsTemplate = () => {
  const page = workspace.currentPage;
  if (page) saveTemplatePage.value = { id: page.id, title: page.title || '' };
};
const setupError = ref('');
const setupSaving = ref(false);
const setupAutoCompleteTriggered = ref(false);
const setupSeedDoc = ref(null);
const setupSeedSelection = ref(null);
const setupDebugEnabled = () =>
  typeof window !== 'undefined' && window.localStorage?.getItem('wikid:debug-setup') === '1';
const logSetup = (...args) => {
  if (setupDebugEnabled()) {
    console.log('[setup-flow]', ...args);
  }
};
const collabStatusLabel = ref('');
const collabStatusState = ref('');
const collabConnectingVisible = ref(false);
const collabConnectingTimer = ref(null);
const showCollabDisconnected = computed(() => {
  if (!useCollabStatus.value) return false;
  if (collabStatusState.value === 'offline') return true;
  if (collabStatusState.value === 'connecting') return collabConnectingVisible.value;
  return false;
});
const collabSavingShownAt = ref(0);
const collabSavedDelay = ref(null);
const collabPresence = ref([]);
const collabAwarenessHandler = ref(null);
const collabAwarenessSource = ref(null);
const emojiMenuRef = ref(null);
const emojiTriggerRef = ref(null);
const isDarkTheme = ref(true);
// Full width is the page's own setting, the same for everyone (templates copy it). It used to be
// kept in each browser: a page set that way here moves onto the page the first time someone who can
// edit it opens it. Viewers can't change the page, so theirs stays in their browser.
const fullWidthStoragePrefix = 'wikid:page-full-width:';
const localFullWidth = ref(null); // this browser's own setting for the open page, if it has one
const readLocalFullWidth = (pageId) => {
  try {
    const stored = pageId ? localStorage.getItem(`${fullWidthStoragePrefix}${pageId}`) : null;
    return stored === null ? null : stored === 'true';
  } catch {
    return null;
  }
};
const forgetLocalFullWidth = (pageId) => {
  try {
    localStorage.removeItem(`${fullWidthStoragePrefix}${pageId}`);
  } catch {
    // Storage blocked: nothing kept to forget
  }
};
const isFullWidthPage = computed(() =>
  !canEditPage.value && localFullWidth.value !== null ? localFullWidth.value : !!workspace.currentPage?.fullWidth
);
const setFullWidthPreference = (nextValue) => {
  const next = !!nextValue;
  const pageId = activePageId.value;
  if (!pageId) return;
  if (canEditPage.value) {
    workspace.setPageFullWidth(pageId, next);
    return;
  }
  localFullWidth.value = next;
  try {
    localStorage.setItem(`${fullWidthStoragePrefix}${pageId}`, String(next));
  } catch {
    // Storage blocked: just for now, then
  }
};
const themeModeLabel = computed(() => (isDarkTheme.value ? 'Switch to light mode' : 'Switch to dark mode'));
const showLinksFooter = ref(false);
const titleYText = ref(null);
const titleObserver = ref(null);
const titleSyncedHandler = ref(null);
const collabTitleSaveTimer = ref(null);
const titleSeeded = ref(false);
const boundTitleDoc = ref(null);

const handleApiStatus = (event) => {
  const status = event?.detail?.status;
  if (status === 'offline') {
    workspace.setApiStatus(false);
  } else if (status === 'online') {
    workspace.setApiStatus(true);
  }
};

const handleBrowserOffline = () => {
  workspace.setApiStatus(false);
};

// Back from "Not connected" (Retry, the network coming back, or a check every few seconds): on
// the page you were on, not the workspace's first
const retryingConnection = ref(false);
const retryConnection = async () => {
  if (!activeUser.value || retryingConnection.value) return;
  retryingConnection.value = true;
  try {
    const routed = parsePageIdFromPath();
    const ok = await workspace.reconnect();
    if (!ok) return;
    // The page the address is for, if it isn't open (it failed to load while the connection was gone)
    if (routed && workspace.activePageId !== routed) {
      activeView.value = 'page';
      await workspace.openPageFromLink(routed);
    }
  } finally {
    retryingConnection.value = false;
  }
};
const handleBrowserOnline = () => {
  if (showNotConnected.value) retryConnection();
};
let reconnectTimer = null;
watch(
  () => showNotConnected.value,
  (showing) => {
    clearInterval(reconnectTimer);
    // Not while the browser knows it's offline (its 'online' event says when it's back)
    reconnectTimer = showing ? setInterval(() => navigator.onLine !== false && retryConnection(), 5000) : null;
  }
);
onBeforeUnmount(() => clearInterval(reconnectTimer));
const activeCollabDoc = ref(null);
const activeCollabProvider = ref(null);
const iconYMap = ref(null);
const iconObserver = ref(null);
const collabIconSaveTimer = ref(null);
const boundTitleProvider = ref(null);

const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 520;
const SIDEBAR_HANDLE_WIDTH = 8;
const sidebarWidth = ref(280);
// The sidebar tree's levels share out its width: each level the same step in, as far as the deepest
// level shown leaves room for titles. Close together in a narrow sidebar, a phone's drawer or a deep
// tree; further apart in a wide one (a step of a tenth of the width ran deep titles out of room,
// and never changed in the drawer)
const TREE_STEP_MIN = 10;
const TREE_STEP_MAX = 28;
// What's kept for a title: the row's left edge, its icon, a readable title and its buttons
const TREE_TITLE_ROOM = 6 + 28 + 150;
const sidebarTreeWidth = ref(0);
const deepestShownLevel = computed(() => {
  let deepest = 0;
  const lists = [workspace.privateOpen ? privatePages.value : [], workspace.publicOpen ? publicPages.value : []];
  for (const list of lists) {
    const byParent = new Map();
    for (const page of list) {
      const key = page.parentId ?? null;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(page);
    }
    const visit = (parentId, depth) => {
      for (const page of byParent.get(parentId) || []) {
        deepest = Math.max(deepest, depth);
        if (!isExpanded(page.id)) continue;
        // (An open page with nothing inside still shows a line one level in: "No pages inside")
        if (!byParent.has(page.id)) deepest = Math.max(deepest, depth + 1);
        visit(page.id, depth + 1);
      }
    };
    visit(null, 0);
  }
  return deepest;
});
const indentStep = computed(() => {
  const width = sidebarTreeWidth.value || sidebarWidth.value;
  if (!deepestShownLevel.value) return TREE_STEP_MAX;
  const step = Math.floor((width - TREE_TITLE_ROOM) / deepestShownLevel.value);
  return Math.max(TREE_STEP_MIN, Math.min(TREE_STEP_MAX, step));
});
const isResizing = ref(false);

// Split pane
const splitPageId = ref(null);
const isSplitResizing = ref(false);
const splitContainerRef = ref(null);
const splitPrimaryWidthPx = ref(null); // null = 50/50 flex
const splitResizeStartX = ref(0);
const splitWidthAtStart = ref(0);
const openPageInSplit = (pageId) => {
  menuOpenFor.value = null;
  // Two pages side by side don't fit a narrow screen: it opens on its own
  if (isNarrow.value) {
    openRowPageFull(pageId);
    return;
  }
  splitPageId.value = pageId;
};
const closeSplit = () => {
  splitPageId.value = null;
  splitPrimaryWidthPx.value = null;
};
const startSplitResize = (event) => {
  isSplitResizing.value = true;
  splitResizeStartX.value = event.clientX;
  const el = splitContainerRef.value;
  if (el) {
    const primaryEl = el.firstElementChild;
    splitWidthAtStart.value = primaryEl ? primaryEl.getBoundingClientRect().width : el.getBoundingClientRect().width / 2;
  }
  if (typeof document !== 'undefined') {
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';
  }
  event.preventDefault();
};
provide('openPageInSplit', openPageInSplit);
// On a narrow screen (a phone, a tablet upright) the sidebar is a drawer over the page, opened from the
// top bar, whatever the sidebar preference (which is left as it is for wider screens)
// A media query's match, kept up to date (older Safari has only addListener)
const useMediaQuery = (query) => {
  const media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query) : null;
  const matches = ref(!!media?.matches);
  const onChange = (event) => {
    matches.value = event.matches;
  };
  if (media?.addEventListener) media.addEventListener('change', onChange);
  else media?.addListener?.(onChange);
  onBeforeUnmount(() => {
    if (media?.removeEventListener) media.removeEventListener('change', onChange);
    else media?.removeListener?.(onChange);
  });
  return matches;
};
const isNarrow = useMediaQuery('(max-width: 900px)');
// A phone: the top bar names just the page you're on
const isPhone = useMediaQuery('(max-width: 640px)');
const isSidebarHidden = computed(() => isNarrow.value || !!workspace.userPreferences?.sidebarHidden);
const isSidebarPeek = ref(false);
const isSidebarDrawerOpen = computed(() => isNarrow.value && isSidebarPeek.value);
// The sidebar's own button: closes the drawer, or pins and unpins the sidebar
const showNarrowMenuButton = computed(() => isNarrow.value && (isSysadminView.value || isFormView.value));
const sidebarHeaderButtonLabel = computed(() => (isNarrow.value ? 'Close sidebar' : isSidebarHidden.value ? 'Pin sidebar' : 'Unpin sidebar'));
const isSidebarHovered = ref(false);
const sidebarRef = ref(null);
// The sidebar's width as drawn (dragged, or a phone's drawer), for the tree's levels (indentStep)
let sidebarResizeObserver = null;
watch(sidebarRef, (el) => {
  sidebarResizeObserver?.disconnect();
  sidebarResizeObserver = null;
  if (!el || typeof ResizeObserver === 'undefined') return;
  sidebarResizeObserver = new ResizeObserver(([entry]) => {
    // (A closed drawer measures nothing: kept at what it was when last shown)
    const width = Math.round(entry.contentRect.width);
    if (width > 0) sidebarTreeWidth.value = width;
  });
  sidebarResizeObserver.observe(el);
});
onBeforeUnmount(() => sidebarResizeObserver?.disconnect());
const sidebarPeekTimeout = ref(null);
const pointerStartX = ref(0);
const widthAtStart = ref(sidebarWidth.value);
// A window open over the page (search, Templates, the Bin, settings, a page's dialogs)
const windowOpen = computed(
  () =>
    showSearch.value ||
    showTemplatesModal.value ||
    showBinModal.value ||
    showSettingsPopup.value ||
    showCreateWorkspaceModal.value ||
    deleteModalVisible.value ||
    !!exportRequest.value ||
    !!saveTemplatePage.value ||
    !!duplicateRequest.value ||
    !!historyPageId.value ||
    !!moveWorkspacePage.value ||
    !!complianceSetupRequest.value
);
// The sidebar stays out while one of its menus, or a window from it, is open
const sidebarHoldOpen = computed(
  () => isSidebarHidden.value && (showUserMenu.value || !!menuOpenFor.value || windowOpen.value)
);

const appShellStyle = computed(() => ({
  '--sidebar-width': isSidebarHidden.value ? '0px' : `${sidebarWidth.value}px`,
  '--sidebar-handle-width': isSidebarHidden.value ? '0px' : `${SIDEBAR_HANDLE_WIDTH}px`,
  '--sidebar-panel-width': `${sidebarWidth.value}px`,
}));

const stopResizing = () => {
  if (isResizing.value) {
    isResizing.value = false;
  }
  if (isSplitResizing.value) {
    isSplitResizing.value = false;
  }
  if (typeof document !== 'undefined') {
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }
};

const handleMouseMove = (event) => {
  if (isResizing.value) {
    const delta = event.clientX - pointerStartX.value;
    sidebarWidth.value = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, widthAtStart.value + delta));
  }
  if (isSplitResizing.value) {
    const containerEl = splitContainerRef.value;
    const containerWidth = containerEl ? containerEl.getBoundingClientRect().width : 0;
    const delta = event.clientX - splitResizeStartX.value;
    const MIN_PANE = 300;
    const newWidth = splitWidthAtStart.value + delta;
    splitPrimaryWidthPx.value = containerWidth
      ? Math.max(MIN_PANE, Math.min(containerWidth - MIN_PANE, newWidth))
      : splitWidthAtStart.value;
  }
};

const startResize = (event) => {
  if (isSidebarHidden.value) return;
  isResizing.value = true;
  pointerStartX.value = event.clientX;
  widthAtStart.value = sidebarWidth.value;
  if (typeof document !== 'undefined') {
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';
  }
  event.preventDefault();
};

const toggleSidebar = (next) => {
  if (isNarrow.value) {
    // The drawer opens and closes; the preference stays for wider screens
    isSidebarPeek.value = typeof next === 'boolean' ? !next : !isSidebarPeek.value;
    clearSidebarPeekTimeout();
    return;
  }
  const shouldHide = typeof next === 'boolean' ? next : !isSidebarHidden.value;
  if (shouldHide) {
    stopResizing();
  }
  if (shouldHide === isSidebarHidden.value) return;
  if (!shouldHide) {
    isSidebarPeek.value = false;
    if (sidebarPeekTimeout.value) {
      clearTimeout(sidebarPeekTimeout.value);
      sidebarPeekTimeout.value = null;
    }
  }
  workspace.setSidebarHiddenPreference(shouldHide);
};

const showSidebar = () => toggleSidebar(false);

const clearSidebarPeekTimeout = () => {
  if (sidebarPeekTimeout.value) {
    clearTimeout(sidebarPeekTimeout.value);
    sidebarPeekTimeout.value = null;
  }
};

const openSidebarPeek = () => {
  if (!isSidebarHidden.value) return;
  clearSidebarPeekTimeout();
  isSidebarPeek.value = true;
};

const closeSidebarPeek = (force = false) => {
  clearSidebarPeekTimeout();
  if (!force && sidebarHoldOpen.value) return;
  isSidebarPeek.value = false;
};

const scheduleSidebarPeekClose = (event) => {
  if (!isSidebarHidden.value) return;
  if (sidebarHoldOpen.value) return;
  const target = event?.relatedTarget;
  if (sidebarRef.value && target && (sidebarRef.value === target || sidebarRef.value.contains(target))) {
    return;
  }
  clearSidebarPeekTimeout();
  sidebarPeekTimeout.value = setTimeout(() => {
    if (sidebarHoldOpen.value) {
      sidebarPeekTimeout.value = null;
      return;
    }
    isSidebarPeek.value = false;
    sidebarPeekTimeout.value = null;
  }, 120);
};

const handleSidebarPreview = ({ open, event } = {}) => {
  // A drawer opens and closes with a tap, not by hovering (a tap on a touch screen hovers too)
  if (isNarrow.value) return;
  if (open) {
    openSidebarPeek();
  } else {
    scheduleSidebarPeekClose(event);
  }
};

const handleSidebarMouseEnter = () => {
  isSidebarHovered.value = true;
  if (!isSidebarHidden.value || isNarrow.value) return;
  openSidebarPeek();
};

const handleSidebarMouseLeave = () => {
  isSidebarHovered.value = false;
  if (!isSidebarHidden.value || isNarrow.value) return;
  if (sidebarHoldOpen.value) return;
  closeSidebarPeek();
};

// The drawer closes once a page is picked, and when the screen gets wide again
watch(activePageId, () => {
  if (isNarrow.value) isSidebarPeek.value = false;
});
watch(isNarrow, (narrow) => {
  isSidebarPeek.value = false;
  if (narrow && splitPageId.value) closeSplit();
});
// Escape closes it, unless it's for something else: a menu or window open, or text being edited
const handleDrawerKeydown = (event) => {
  if (event.key !== 'Escape' || !isSidebarDrawerOpen.value || event.defaultPrevented || sidebarHoldOpen.value) return;
  if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  isSidebarPeek.value = false;
};
if (typeof window !== 'undefined') window.addEventListener('keydown', handleDrawerKeydown);
onBeforeUnmount(() => typeof window !== 'undefined' && window.removeEventListener('keydown', handleDrawerKeydown));
watch(
  () => isSidebarHidden.value,
  (hidden) => {
    if (!hidden) {
      isSidebarPeek.value = false;
      clearSidebarPeekTimeout();
    }
  }
);

const applyTheme = (dark) => {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
};

const cleanupTitleCollab = () => {
  const awareness = collabAwarenessSource.value || activeCollabProvider.value?.awareness;
  if (awareness && collabAwarenessHandler.value) {
    awareness.off('update', collabAwarenessHandler.value);
  }
  collabAwarenessHandler.value = null;
  collabAwarenessSource.value = null;
  collabPresence.value = [];
  const provider = boundTitleProvider.value || activeCollabProvider.value || null;
  if (titleYText.value && titleObserver.value) {
    titleYText.value.unobserve(titleObserver.value);
  }
  if (iconYMap.value && iconObserver.value) {
    iconYMap.value.unobserve(iconObserver.value);
  }
  if (provider?.off && titleSyncedHandler.value) {
    provider.off('synced', titleSyncedHandler.value);
  }
  boundTitleProvider.value = null;
  boundTitleDoc.value = null;
  activeCollabDoc.value = null;
  activeCollabProvider.value = null;
  if (collabTitleSaveTimer.value) {
    clearTimeout(collabTitleSaveTimer.value);
    collabTitleSaveTimer.value = null;
  }
  if (collabIconSaveTimer.value) {
    clearTimeout(collabIconSaveTimer.value);
    collabIconSaveTimer.value = null;
  }
  titleYText.value = null;
  titleObserver.value = null;
  titleSyncedHandler.value = null;
  titleSeeded.value = false;
  iconYMap.value = null;
  iconObserver.value = null;
};

const persistCollabTitle = (rawTitle) => {
  if (!workspace.hasApi || !workspace.activePageId) return;
  if (!canEditPage.value) return;
  const user = activeUser.value;
  if (!user) return;
  if (collabTitleSaveTimer.value) {
    clearTimeout(collabTitleSaveTimer.value);
  }
  const payload = rawTitle || '';
  collabTitleSaveTimer.value = setTimeout(async () => {
    collabTitleSaveTimer.value = null;
    try {
      await api.updatePageTitle(workspace.activePageId, payload, { userId: user.id, userName: user.name });
    } catch (err) {
      console.warn('Collab title save failed', err);
    }
  }, 350);
};

const persistCollabIcon = (rawIcon) => {
  if (!workspace.hasApi || !workspace.activePageId) return;
  if (!canEditPage.value) return;
  const user = activeUser.value;
  if (!user) return;
  if (collabIconSaveTimer.value) {
    clearTimeout(collabIconSaveTimer.value);
  }
  const payload = rawIcon || null;
  collabIconSaveTimer.value = setTimeout(async () => {
    collabIconSaveTimer.value = null;
    try {
      await api.updatePageIcon(workspace.activePageId, payload, { userId: user.id, userName: user.name });
    } catch (err) {
      console.warn('Collab icon save failed', err);
    }
  }, 350);
};

const applyTitleFromY = (options = {}) => {
  if (!titleYText.value) return;
  const allowEmpty = !!options.allowEmpty;
  const next = titleYText.value.toString();
  const trimmed = next.trim();
  const hasExistingTitle = !!(workspace.currentPage?.title || titleDraft.value || '').trim();
  if (!allowEmpty && !trimmed && hasExistingTitle) {
    // Avoid clobbering an already-known title with an empty Y doc before sync completes.
    return;
  }
  workspace.applyCollabTitle(next);
};

const writeCollabTitle = (value, origin = 'title-local') => {
  if (!titleYText.value) return false;
  const current = titleYText.value.toString();
  titleYText.value.doc?.transact(() => {
    if (current) {
      titleYText.value.delete(0, current.length);
    }
    if (value) {
      titleYText.value.insert(0, value);
    }
  }, origin);
  return true;
};

const handleTitleYChange = (event) => {
  const origin = event?.transaction?.origin ?? event?.state;
  const nextTitle = titleYText.value?.toString() || '';
  const trimmedNext = nextTitle.trim();
  const previousTitle = workspace.currentPage?.title || '';
  // Only allow clearing the title from local user input, not from sync/initialization
  // which may deliver an empty Yjs doc before the title has been seeded.
  const isLocal = origin === 'title-local' || origin === 'title-seed';
  applyTitleFromY({ allowEmpty: isLocal });
  if (isLocal) {
    persistCollabTitle(trimmedNext);
  } else if (trimmedNext && (!previousTitle || previousTitle === 'Untitled page')) {
    // Backfill persisted title when it arrives from the collab doc but the DB still has none.
    persistCollabTitle(trimmedNext);
  }
};

const applyIconFromY = () => {
  if (!iconYMap.value) return;
  const next = iconYMap.value.get('icon') || null;
  // Before the server's copy arrives the live copy has no icon yet: keep showing the saved one
  if (!next && !boundTitleProvider.value?.isSynced) return;
  workspace.applyCollabIcon(next);
};

const handleIconYChange = (event) => {
  applyIconFromY();
  const origin = event?.transaction?.origin ?? event?.state;
  if (origin === 'icon-local') {
    persistCollabIcon(iconYMap.value?.get('icon') || null);
  }
};

// Repairs titles doubled by a bug in October 2026 (a title seeded before the server's copy
// arrived): the live title is the saved one repeated, which nobody types. Only the live copy was
// doubled, so the saved title comes from the server (the one here already shows the live title).
const repeatsOf = (text, unit) => !!unit && text.length > unit.length && text.length % unit.length === 0 && unit.repeat(text.length / unit.length) === text;
const looksRepeated = (text) => {
  for (let length = 1; length <= text.length / 2; length += 1) {
    if (repeatsOf(text, text.slice(0, length))) return true;
  }
  return false;
};
const repairDoubledTitle = async (doc) => {
  const pageId = workspace.activePageId;
  if (!pageId || !titleYText.value || !looksRepeated(titleYText.value.toString())) return;
  let saved = '';
  try {
    saved = ((await api.getPage(pageId, { userId: activeUser.value?.id, userName: activeUser.value?.name }))?.title || '').trim();
  } catch {
    return;
  }
  // Still the same page, and still doubled
  if (boundTitleDoc.value !== doc || !titleYText.value || !repeatsOf(titleYText.value.toString(), saved)) return;
  writeCollabTitle(saved, 'title-repair');
};

const setupTitleCollab = () => {
  if (isDatabasePage.value) {
    cleanupTitleCollab();
    return;
  }
  const doc = activeCollabDoc.value;
  const provider = activeCollabProvider.value;
  if (!workspace.collabActive || !doc || !provider) {
    cleanupTitleCollab();
    return;
  }
  if (boundTitleDoc.value === doc && titleYText.value) {
    return;
  }
  cleanupTitleCollab();
  boundTitleDoc.value = doc;
  titleYText.value = doc.getText('title');
  const observer = (event) => handleTitleYChange(event);
  titleYText.value.observe(observer);
  titleObserver.value = observer;
  iconYMap.value = doc.getMap('meta');
  const iconObs = (event) => handleIconYChange(event);
  iconYMap.value.observe(iconObs);
  iconObserver.value = iconObs;
  const syncedHandler = ({ state }) => {
    // Seed from the current page icon, once the server's copy is here (not before, or it could
    // replace a newer one)
    if (state && iconYMap.value && !iconYMap.value.get('icon') && workspace.currentPage?.icon) {
      iconYMap.value.set('icon', workspace.currentPage.icon);
    }
    if (state && titleYText.value) {
      repairDoubledTitle(doc);
      const hasTitle = titleYText.value.length > 0;
      const localTitle = (workspace.currentPage?.title || titleDraft.value || '').trim();
      const hasLocalTitle = !!localTitle && localTitle !== 'Untitled page';
      if (!hasTitle && hasLocalTitle && !titleSeeded.value) {
        writeCollabTitle(localTitle, 'title-seed');
        titleSeeded.value = true;
      }
    }
  };
  provider.on('synced', syncedHandler);
  titleSyncedHandler.value = syncedHandler;
  boundTitleProvider.value = provider;
  if (provider.isSynced) syncedHandler({ state: true });
  // Apply the latest collab state so the UI reflects the synced title/icon.
  applyTitleFromY();
  applyIconFromY();
};

onMounted(() => {
  if (isDevMode.value) {
    applyTheme(isDarkTheme.value);
    return;
  }
  applyInitialRoute();
  const savedTheme = typeof localStorage !== 'undefined' ? localStorage.getItem('wikid:theme') : null;
  if (savedTheme === 'light' || savedTheme === 'dark') {
    isDarkTheme.value = savedTheme === 'dark';
    applyTheme(isDarkTheme.value);
  } else {
    applyTheme(isDarkTheme.value);
  }
  workspace.restoreUserFromStorage();
  workspace.loadInitial();
  window.addEventListener('mousemove', handleMouseMove);
  window.addEventListener('mouseup', stopResizing);
  window.addEventListener('mousedown', handlePageMenuOutsideClick);
  window.addEventListener('mousedown', handleEmojiClickOutside);
  window.addEventListener('keydown', handleEmojiKeydown);
  window.addEventListener('keydown', handleSearchShortcut);
  window.addEventListener('hashchange', focusBlockFromHash);
  window.addEventListener('wikid:api-status', handleApiStatus);
  window.addEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
  window.addEventListener(PASSWORD_CHANGE_REQUIRED_EVENT, handlePasswordChangeRequired);
  window.addEventListener('wikid:page-title-updated', handleExternalTitleUpdated);
  window.addEventListener('offline', handleBrowserOffline);
  window.addEventListener('online', handleBrowserOnline);
  setTimeout(() => focusBlockFromHash(), 120);
});

watch(
  () => [
    workspace.collabActive,
    workspace.collabDocName,
    workspace.collabToken,
    activePageId.value,
  ],
  () => {
    setupTitleCollab();
  },
  { immediate: true }
);

watch(
  () => [activeCollabDoc.value, activeCollabProvider.value],
  () => setupTitleCollab(),
  { immediate: true }
);


watch(
  () => workspace.loadingDoc,
  (loading) => {
    if (!loading) {
      setTimeout(() => focusBlockFromHash(), 100);
    }
  },
  { immediate: true }
);

watch(
  () => [activePageId.value, workspace.currentPage?.id, canEditPage.value],
  ([pageId]) => {
    localFullWidth.value = readLocalFullWidth(pageId);
    const page = workspace.currentPage;
    if (localFullWidth.value === null || page?.id !== pageId || !canEditPage.value) return;
    // Set full width in this browser before it was the page's setting: move it onto the page
    if (localFullWidth.value && !page.fullWidth) workspace.setPageFullWidth(pageId, true);
    forgetLocalFullWidth(pageId);
    localFullWidth.value = null;
  },
  { immediate: true }
);

watch(
  pageTitle,
  () => {
    nextTick(() => resizePageTitle());
  },
  { immediate: true }
);
watch(pageTitleRef, (el) => {
  if (el) nextTick(() => resizePageTitle(el));
});

onBeforeUnmount(() => {
  cleanupTitleCollab();
  if (collabSavedDelay.value) {
    clearTimeout(collabSavedDelay.value);
    collabSavedDelay.value = null;
  }
  if (collabConnectingTimer.value) {
    clearTimeout(collabConnectingTimer.value);
    collabConnectingTimer.value = null;
  }
  if (isDevMode.value) return;
  window.removeEventListener('mousemove', handleMouseMove);
  window.removeEventListener('mouseup', stopResizing);
  window.removeEventListener('mousedown', handlePageMenuOutsideClick);
  window.removeEventListener('mousedown', handleEmojiClickOutside);
  window.removeEventListener('keydown', handleEmojiKeydown);
  window.removeEventListener('keydown', handleSearchShortcut);
  window.removeEventListener('hashchange', focusBlockFromHash);
  clearInterval(focusBlockRetry);
  window.removeEventListener('wikid:api-status', handleApiStatus);
  window.removeEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
  window.removeEventListener(PASSWORD_CHANGE_REQUIRED_EVENT, handlePasswordChangeRequired);
  window.removeEventListener('wikid:page-title-updated', handleExternalTitleUpdated);
  window.removeEventListener('offline', handleBrowserOffline);
  window.removeEventListener('online', handleBrowserOnline);
  stopResizing();
});

const selectPage = (page) => {
  activeView.value = 'page';
  workspace.selectPage(page);
  // Picked in the drawer (the page already open too): the drawer goes
  if (isNarrow.value) isSidebarPeek.value = false;
};
const openRowPageFull = (pageId) => {
  if (!pageId) return;
  closeRowPageOverlay();
  const page = pages.value.find((item) => item.id === pageId) || null;
  if (page) {
    activeView.value = 'page';
    workspace.selectPage(page, { allowHidden: true });
    return;
  }
  if (workspace.hasApi) {
    activeView.value = 'page';
    workspace.loadPageDoc(pageId);
  }
};
const openFormPage = (formId) => {
  if (!formId) return;
  closeRowPageOverlay();
  activeView.value = 'form';
  activeFormId.value = formId;
  updateUrlForForm(formId);
};
provide('openFormPage', openFormPage);
const handleFormOpenPage = (pageId) => {
  if (!pageId) return;
  openRowPageFull(pageId);
};
// meta.selection: where the cursor is, carried to the live editor taking over a new page
const handleUpdateDoc = async (updated, meta = {}) => {
  const hasContent = hasTypedContent(updated);
  // Kept up to date until the live editor takes over from this local one, which can be a moment
  // after setup finishes: anything typed meanwhile goes across with the rest
  const localEditor = !editorCollab.value;
  // Meanwhile it isn't saved on its own: the live editor puts it in (with live editing set up)
  const handingOver = !!workspace.collabUrl && (isSetupPage.value || (setupAutoCompleteTriggered.value && localEditor));
  workspace.updateDoc(updated, { save: !handingOver });
  if ((isSetupPage.value || (setupAutoCompleteTriggered.value && localEditor)) && hasContent) {
    setupSeedDoc.value = updated;
    setupSeedSelection.value = meta.selection || null;
    logSetup('seed-doc', { captured: true });
  }
  if (!isSetupPage.value || setupAutoCompleteTriggered.value || setupSaving.value || !canEditPage.value) {
    logSetup('update', {
      setup: isSetupPage.value,
      triggered: setupAutoCompleteTriggered.value,
      saving: setupSaving.value,
      canEdit: canEditPage.value,
    });
    return;
  }
  if (!hasContent) {
    logSetup('update-empty', { setup: isSetupPage.value });
    return;
  }
  setupAutoCompleteTriggered.value = true;
  logSetup('auto-complete-start');
  // Without live editing, what's typed is saved now. With it, the live editor puts it in when it
  // takes over; saved as well, the server would fill the live document with it too, twice over.
  if (!workspace.collabUrl) {
    try {
      await workspace.saveDoc();
      logSetup('auto-complete-saved');
    } catch (err) {
      logSetup('auto-complete-save-failed', err?.message || err);
    }
  }
  const success = await chooseSetupKind('DOC');
  if (!success) {
    setupAutoCompleteTriggered.value = false;
    // No live editor to take it over: what's typed is saved the ordinary way
    await workspace.saveDoc().catch((err) => logSetup('auto-complete-save-failed', err?.message || err));
  }
};
const handleCollabStatus = ({ text, state }) => {
  const nextState = state || '';
  const nextText = text || '';
  const clearDelay = () => {
    if (collabSavedDelay.value) {
      clearTimeout(collabSavedDelay.value);
      collabSavedDelay.value = null;
    }
  };
  if (collabConnectingTimer.value) {
    clearTimeout(collabConnectingTimer.value);
    collabConnectingTimer.value = null;
  }
  if (nextState === 'connecting') {
    collabConnectingVisible.value = false;
    collabConnectingTimer.value = setTimeout(() => {
      collabConnectingVisible.value = collabStatusState.value === 'connecting';
      collabConnectingTimer.value = null;
    }, 900);
  } else {
    collabConnectingVisible.value = false;
  }
  if (nextState === 'saving') {
    collabSavingShownAt.value = Date.now();
    clearDelay();
    collabStatusLabel.value = nextText || 'Saving...';
    collabStatusState.value = 'saving';
    return;
  }
  if (nextState === 'saved') {
    const elapsed = collabSavingShownAt.value ? Date.now() - collabSavingShownAt.value : Infinity;
    const delay = Math.max(0, 1000 - elapsed);
    clearDelay();
    collabSavedDelay.value = setTimeout(() => {
      collabStatusLabel.value = nextText || 'Saved';
      collabStatusState.value = 'saved';
      collabSavedDelay.value = null;
      collabSavingShownAt.value = 0;
    }, delay);
    return;
  }
  clearDelay();
  collabStatusLabel.value = nextText;
  collabStatusState.value = nextState;
};
const notifyTitleUpdated = (pageId, title) => {
  if (typeof window === 'undefined' || !pageId) return;
  window.dispatchEvent(
    new CustomEvent('wikid:page-title-updated', {
      detail: { pageId, title },
    })
  );
};
const handleExternalTitleUpdated = (event) => {
  const detail = event?.detail || null;
  const pageId = detail?.pageId;
  if (!pageId) return;
  const nextTitle = typeof detail.title === 'string' ? detail.title : detail.title == null ? '' : String(detail.title);
  const existing = workspace.pages.find((page) => page.id === pageId) || null;
  if (existing && existing.title !== nextTitle) {
    const now = new Date().toISOString();
    workspace.updatePageInLists(pageId, (page) => ({ ...page, title: nextTitle, updatedAt: now }));
  }
  if (pageId !== activePageId.value) return;
  if (titleDraft.value !== nextTitle) {
    titleDraft.value = nextTitle;
  }
  if (workspace.collabActive && titleYText.value && titleYText.value.toString() !== nextTitle) {
    writeCollabTitle(nextTitle, 'title-external');
  }
};
const attachAwarenessListener = () => {
  const awareness = activeCollabProvider.value?.awareness || null;
  if (collabAwarenessSource.value && collabAwarenessHandler.value) {
    collabAwarenessSource.value.off('update', collabAwarenessHandler.value);
  }
  collabAwarenessHandler.value = null;
  collabAwarenessSource.value = awareness;
  if (awareness) {
    const handler = () => updateCollabPresence();
    awareness.on('update', handler);
    collabAwarenessHandler.value = handler;
    updateCollabPresence();
  } else {
    collabPresence.value = [];
  }
};

const handleCollabReady = (payload) => {
  const nextDoc = payload?.doc || null;
  const nextProvider = payload?.provider || null;
  const docChanged = nextDoc !== activeCollabDoc.value;
  const providerChanged = nextProvider !== activeCollabProvider.value;
  if (!docChanged && !providerChanged) return;
  activeCollabDoc.value = nextDoc;
  activeCollabProvider.value = nextProvider;
  attachAwarenessListener();
  setupTitleCollab();
};
const handleDatabasePresence = (presence) => {
  if (!isDatabasePage.value && !showWikiTable.value) return;
  if (!Array.isArray(presence)) return;
  collabPresence.value = presence;
};
const handleTitleInput = (event) => {
  if (!canEditPage.value) return;
  titleHistory.onInput(event);
  const target = event?.target;
  const value = target?.value ?? '';
  resizePageTitle(target);
  if (workspace.collabActive && titleYText.value) {
    handleCollabStatus({ text: 'Saving...', state: 'saving' });
    writeCollabTitle(value, 'title-local');
    workspace.applyCollabTitle(value);
    notifyTitleUpdated(activePageId.value, value);
    return;
  }
  workspace.updateTitleDraft(value);
  notifyTitleUpdated(activePageId.value, value);
};

// Ctrl+Z in the title undoes a run of typing in one go (see useTextHistory); a fresh history per page
const titleHistory = useTextHistory({ apply: (el) => handleTitleInput({ target: el }) });
watch(activePageId, () => titleHistory.reset());

// Restore on the "page is in the Bin" screen
const restoringProblemPage = ref(false);
const restoreProblemPage = async () => {
  if (restoringProblemPage.value) return;
  restoringProblemPage.value = true;
  try {
    await workspace.restoreProblemPage();
  } finally {
    restoringProblemPage.value = false;
  }
};

// ArrowDown on the title's last line: into the page, at its start (ArrowUp there comes back)
const handleTitleArrowDown = (event) => {
  const el = event.target;
  // At the end of the title (from its last line, the first ArrowDown gets there; it can wrap); not
  // while an input method is picking characters
  if (event.isComposing || event.keyCode === 229) return;
  if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || el.selectionStart !== el.value.length) return;
  if (tiptapEditorRef.value?.focusStart?.()) event.preventDefault();
};

const handleTitleEnter = (event) => {
  if (!canEditPage.value) return;
  if (isDatabasePage.value) return;
  if (!showWikiHomeDoc.value) return;
  event?.preventDefault?.();
  const editorRef = tiptapEditorRef.value;
  if (editorRef?.insertParagraphAtTop) {
    editorRef.insertParagraphAtTop();
  }
};

// Templates offered on the new-page screen: the workspace's, the person's own, then the built-in ones
const setupTemplates = computed(() => {
  const t = workspace.templates;
  return t ? [...t.workspace, ...t.personal, ...t.builtIn] : [];
});
watch(
  () => isSetupPage.value && canEditPage.value,
  (showing) => {
    if (showing && !workspace.templates) workspace.loadTemplates();
  },
  { immediate: true }
);
const chooseSetupTemplate = async (template) => {
  if (!workspace.currentPage || setupSaving.value) return;
  setupSaving.value = true;
  setupError.value = '';
  workspace.error = '';
  const made = await workspace.useTemplate(template.id, { pageId: workspace.currentPage.id });
  if (!made) setupError.value = workspace.error || "Couldn't make the page from the template";
  setupSaving.value = false;
};

// Page history, for the open page
const historyPageId = ref(null);
const openPageHistory = () => {
  historyPageId.value = workspace.currentPage?.id || null;
};
// The server puts a restored version on the page itself (into the live document, so everyone with it
// open sees it), title too. Without live editing, the editor shows it (and its next save keeps it).
const restorePageVersion = (content) => {
  if (!workspace.currentPage?.id || workspace.currentPage.id !== historyPageId.value) return;
  if (!workspace.collabActive) tiptapEditorRef.value?.replaceContent?.(content);
  workspace.loadPageList(workspace.activeWorkspaceId, { keepBin: true });
};

const openExportModal = (format) => {
  exportRequest.value = { format: format || 'html', rootPageId: workspace.currentPage?.id || null };
};
const exportWorkspaceMarkdown = async () => {
  if (!workspace.activeUser || !workspace.pages.length) {
    return;
  }
  const userId = workspace.activeUser.id;
  const userName = workspace.activeUser.name;
  const pages = workspace.pages.filter((page) => !page.isTemplate && !page.isDeleted);
  if (!pages.length) {
    return;
  }
  const fileSafeName = (activeWorkspaceName.value || 'workspace')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'workspace';
  // Each page from the server, as it is now (see markdownExport.js)
  const blob = await exportPagesMarkdownZip(pages, {
    getMarkdown: async (pageId) => (await api.getPageExportMarkdown(pageId, { userId, userName })).markdown,
    fetchDatabase: (pageId) => api.getDatabase(pageId, { userId, userName }),
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `wikid-markdown-${fileSafeName}.zip`;
  link.click();
  URL.revokeObjectURL(url);
};

const isPointerInSidebar = (event) => {
  if (!event || !sidebarRef.value) return false;
  const { clientX, clientY } = event;
  if (typeof clientX !== 'number' || typeof clientY !== 'number') return false;
  const rect = sidebarRef.value.getBoundingClientRect();
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
};
const toggleUserMenu = (event) => {
  const willOpen = !showUserMenu.value;
  if (!willOpen && isSidebarHidden.value && isPointerInSidebar(event)) {
    isSidebarHovered.value = true;
    openSidebarPeek();
  }
  showUserMenu.value = willOpen;
};
const handleLogout = () => {
  showUserMenu.value = false;
  workspace.logout();
};
// Session cookie missing or expired: signed out, with the sign-in screen saying why, and back to
// this page after signing in
const handleAuthExpired = () => {
  if (workspace.activeUserId) workspace.expireSession(parsePageIdFromPath());
};
const handlePasswordChangeRequired = () => workspace.requirePasswordChange();

// Search (sidebar button or Cmd/Ctrl+K).
const showSearch = ref(false);
const searchShortcutLabel =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl K';
const openSearch = () => {
  closeMenu();
  showUserMenu.value = false;
  showSearch.value = true;
};
const openSearchResult = (pageId) => {
  showSearch.value = false;
  openRowPageFull(pageId);
};
const handleSearchShortcut = (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
  // Taken already: the page's own ⌘K, with words chosen or the cursor in a link (the link editor)
  if (event.defaultPrevented) return;
  if (!activeUser.value || workspace.mustChangePassword) return;
  event.preventDefault();
  if (showSearch.value) showSearch.value = false;
  else openSearch();
};
const openAdminView = (view) => {
  closeMenu();
  showUserMenu.value = false;
  showSettingsPopup.value = false;
  activeView.value = view;
  if (isNarrow.value) isSidebarPeek.value = false;
};
const openSettingsPopup = () => {
  closeMenu();
  showUserMenu.value = false;
  showSettingsPopup.value = true;
};
const closeSettingsPopup = () => {
  showSettingsPopup.value = false;
};
const toggleThemeMode = () => {
  isDarkTheme.value = !isDarkTheme.value;
  applyTheme(isDarkTheme.value);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem('wikid:theme', isDarkTheme.value ? 'dark' : 'light');
  }
};
// The view a workspace switch started from (to go back to, if it's called off or fails)
let viewBeforeSwitch = null;
const selectWorkspace = async (workspaceId) => {
  if (!workspaceId) return;
  if (workspaceId === workspace.activeWorkspaceId) {
    // Back to the one still open, while another is loading: that switch is called off
    if (workspace.switchingWorkspace) {
      workspace.cancelWorkspaceSwitch();
      releasePageHold('workspace switch called off');
      if (viewBeforeSwitch) activeView.value = viewBeforeSwitch;
    }
    return;
  }
  // Already on its way there
  if (workspace.switchingWorkspace === workspaceId) return;
  // (The view the first of several switches started from, if another is still loading)
  if (!workspace.switchingWorkspace) viewBeforeSwitch = activeView.value;
  const viewBefore = viewBeforeSwitch;
  const fromPage = !isSysadminView.value && activeView.value !== 'form';
  activeView.value = 'page';
  // The page on screen held (then placeholder lines) from now until the other workspace's page is
  // in; nothing typed meanwhile goes into it
  if (fromPage && pageSurfaceRef.value && activePageId.value) {
    document.activeElement?.blur?.();
    editorContentReadyFor.value = null;
    startPageHold(currentPageBody());
  }
  try {
    const switched = await workspace.selectWorkspaceById(workspaceId);
    if (!switched && !workspace.switchingWorkspace) releasePageHold('workspace not switched');
  } catch (err) {
    // Its pages couldn't be loaded: still where it was (the reason above the page), on the view it
    // was on
    console.warn('Switching workspace failed', err);
    if (!workspace.switchingWorkspace) {
      releasePageHold('workspace switch failed');
      activeView.value = viewBefore;
    }
  }
};
const selectWorkspaceFromMenu = async (workspaceId) => {
  showUserMenu.value = false;
  await selectWorkspace(workspaceId);
};
const openCreateWorkspaceModal = () => {
  showUserMenu.value = false;
  showCreateWorkspaceModal.value = true;
};
// keep old name so the "Create workspace" button in the empty-state still works
const createWorkspace = openCreateWorkspaceModal;
const createSetupPage = async (visibility) => {
  if (!activeWorkspaceId.value || !canEditWorkspace.value) return;
  activeView.value = 'page';
  showEmojiPicker.value = false;
  setupError.value = '';
  try {
    await workspace.createSetupPage(visibility || 'PUBLIC');
  } catch (err) {
    setupError.value = err?.message || 'Failed to create page';
  }
};
// The compliance setup dialog, opened by requestComplianceSetup; resolves with its result, or null.
const complianceSetupRequest = ref(null);
const requestComplianceSetup = (options = {}) => {
  if (!canEditWorkspace.value) return Promise.resolve(null);
  complianceSetupRequest.value?.resolve(null);
  return new Promise((resolve) => {
    complianceSetupRequest.value = {
      resolve,
      options: {
        allowTitle: options.allowTitle === true,
        defaultTitle: typeof options.defaultTitle === 'string' ? options.defaultTitle : 'Untitled database',
        template: options.template,
      },
    };
  });
};
const finishComplianceSetup = (result) => {
  const request = complianceSetupRequest.value;
  complianceSetupRequest.value = null;
  request?.resolve(result);
};
const handleComplianceSetup = async () => {
  if (!workspace.currentPage || !canEditPage.value) return;
  const result = await requestComplianceSetup({
    allowTitle: false,
    defaultTitle: workspace.currentPage?.title || 'Untitled database',
    template: 'inventory',
  });
  if (!result) return;
  await chooseSetupKind('DATABASE', { complianceMode: true, database: result.database });
};
const chooseSetupKind = async (kind, options = {}) => {
  if (!workspace.currentPage || !workspace.activeUser || !canEditPage.value) return false;
  setupSaving.value = true;
  setupError.value = '';
  let success = false;
  logSetup('setup-kind-start', { kind });
  try {
    const payload = {
      kind,
      setupStatus: 'COMPLETE',
      // (Typed so far into the live document, which a database or dashboard doesn't keep)
      title: pageTitle.value || '',
    };
    if (typeof options.complianceMode === 'boolean') {
      payload.complianceMode = options.complianceMode;
    }
    if (options.database) {
      payload.database = options.database;
    }
    const updated = await workspace.updatePageSetup(workspace.currentPage.id, payload);
    if (!updated) {
      setupError.value = workspace.error || 'Failed to finish setup';
    } else {
      success = true;
    }
  } catch (err) {
    setupError.value = err?.message || 'Failed to finish setup';
  } finally {
    setupSaving.value = false;
  }
  // (Compliance turned off since the page was loaded: no longer offered)
  if (!success && options.complianceMode) workspace.loadServerConfig();
  logSetup('setup-kind-finish', { kind, success });
  return success;
};
const toggleMenu = (pageId) => {
  menuOpenFor.value = menuOpenFor.value === pageId ? null : pageId;
};
const closeMenu = () => {
  menuOpenFor.value = null;
};
const handlePageMenuOutsideClick = (event) => {
  if (!menuOpenFor.value) return;
  const target = event?.target;
  if (target?.closest?.('.page-menu') || target?.closest?.('.page-menu-btn')) {
    return;
  }
  closeMenu();
};
const buildChildrenMap = (pages) => {
  const childrenMap = new Map();
  pages.forEach((page) => {
    const parentId = page.parentId ?? null;
    if (!childrenMap.has(parentId)) {
      childrenMap.set(parentId, []);
    }
    childrenMap.get(parentId).push(page);
  });
  childrenMap.forEach((list, key) => {
    list.sort((a, b) => {
      const posA = Number(a.position ?? 0);
      const posB = Number(b.position ?? 0);
      if (posA === posB) return (a.createdAt || 0) > (b.createdAt || 0) ? 1 : -1;
      return posA - posB;
    });
  });
  return childrenMap;
};
const traverseSubtree = (rootId, pages, callback) => {
  const childrenMap = buildChildrenMap(pages);
  const stack = [rootId];
  const visited = new Set();
  while (stack.length) {
    const currentId = stack.pop();
    if (!currentId || visited.has(currentId)) {
      continue;
    }
    visited.add(currentId);
    callback(currentId);
    const children = childrenMap.get(currentId);
    if (children) {
      children.forEach((child) => {
        stack.push(child.id);
      });
    }
  }
};
const expandSubtree = (rootId, pages) => {
  traverseSubtree(rootId, pages, (id) => {
    expanded.value[id] = true;
  });
};
const collapseSubtree = (rootId, pages) => {
  traverseSubtree(rootId, pages, (id) => {
    expanded.value[id] = false;
  });
};
const toggleTreeExpansion = (page, pages, shouldCollapse) => {
  if (shouldCollapse) {
    collapseSubtree(page.id, pages);
  } else {
    expandSubtree(page.id, pages);
  }
  closeMenu();
};

const promptRename = (page) => {
  const nextTitle = window.prompt('Rename page', page.title || 'Untitled page');
  if (nextTitle !== null && nextTitle.trim() !== '') {
    workspace.renamePage(page, nextTitle.trim());
  }
  closeMenu();
};
// A page with a database in it asks first whether the copy has its rows; others are copied at once
const duplicateRequest = ref(null);
const duplicatePage = (page) => {
  closeMenu();
  const databases = workspace.databasesIn(page.id);
  if (!databases.plain && !databases.compliance) {
    workspace.duplicatePage(page);
    return;
  }
  duplicateRequest.value = { page, ...databases, complianceOff: databases.compliance && !workspace.complianceAvailable };
};
const confirmDuplicate = ({ rows }) => {
  const { page } = duplicateRequest.value;
  duplicateRequest.value = null;
  workspace.duplicatePage(page, { rows });
};
const convertToWiki = async (page) => {
  if (!page?.id) return;
  await workspace.convertPageToWiki(page.id);
  wikiViewId.value = 'home';
  closeMenu();
};
const movePageVisibility = async (page) => {
  const target = page?.visibility === 'PRIVATE' ? 'PUBLIC' : 'PRIVATE';
  await workspace.movePageVisibility(page, target);
  closeMenu();
};
const deletePage = (page) => {
  closeMenu();
  confirmDeletePage(page);
};
const exportPageHtml = (page) => {
  closeMenu();
  exportRequest.value = { format: 'html', rootPageId: page?.id || null };
};
const addChildPage = async (page) => {
  await workspace.addChildPage(page);
  if (page?.id) {
    expanded.value[page.id] = true;
  }
  closeMenu();
};
const setPageIcon = (page) => {
  const nextIcon = window.prompt('Set icon (emoji or text)', page.icon || '');
  if (nextIcon !== null) {
    const trimmed = nextIcon.trim();
    if (workspace.collabActive && iconYMap.value) {
      handleCollabStatus({ text: 'Saving...', state: 'saving' });
      iconYMap.value.doc?.transact(() => {
        iconYMap.value.set('icon', trimmed || null);
      }, 'icon-local');
      workspace.applyCollabIcon(trimmed || null);
      persistCollabIcon(trimmed || null);
    } else {
      workspace.setPageIcon(page, trimmed);
    }
  }
  closeMenu();
};

const isExpanded = (id) => !!expanded.value[id];
// Opens these pages in the sidebar, e.g. parents restored from the Bin with a sub-page
const expandPages = (ids) => ids.forEach((id) => { expanded.value[id] = true; });
const toggleExpand = (id) => {
  expanded.value[id] = !expanded.value[id];
};

const prefetchSidebarPage = (page) => workspace.prefetchPage(page?.id);

const handlePageItemClick = (page) => {
  if (activePageId.value === page.id) {
    // In the drawer, the page already open with nothing under it to show: the drawer goes
    if (isNarrow.value && !pages.value.some((item) => item.parentId === page.id)) {
      isSidebarPeek.value = false;
      return;
    }
    toggleExpand(page.id);
  } else {
    selectPage(page);
  }
};

watch(
  () => activePageId.value,
  (id) => {
    if (activeView.value !== 'page') return;
    updateUrlForPage(id);
  }
);
// A page that couldn't be opened has the address while it shows, and gives it up when it goes
watch(
  () => workspace.pageProblem?.pageId,
  () => {
    if (activeView.value !== 'page' || activePageId.value) return;
    updateUrlForPage(null);
  }
);

watch(
  () => activeFormId.value,
  (id) => {
    if (activeView.value !== 'form') return;
    updateUrlForForm(id);
  }
);

watch(
  () => activeView.value,
  (view) => {
    if (view === 'form') {
      updateUrlForForm(activeFormId.value);
      return;
    }
    if (view === 'page') {
      updateUrlForPage(activePageId.value);
    }
  }
);

watch(
  () => activePageId.value,
  (id) => {
    if (!rowPageOverlayId.value) return;
    if (rowPageOverlayBaseId.value && id !== rowPageOverlayBaseId.value) {
      closeRowPageOverlay();
    }
  }
);

watch(
  () => workspace.currentPage?.id,
  () => {
    setupError.value = '';
    setupAutoCompleteTriggered.value = false;
    setupSeedDoc.value = null;
    setupSeedSelection.value = null;
  }
);

watch(
  () => workspace.currentPage?.id,
  () => {
    wikiViewId.value = 'home';
  }
);

watch(
  () => wikiViews.value,
  (views) => {
    if (!views?.length) {
      wikiViewId.value = 'home';
      return;
    }
    if (!views.some((view) => view.id === wikiViewId.value)) {
      wikiViewId.value = views[0]?.id || 'home';
    }
  },
  { immediate: true }
);

watch(
  () => showWikiHomeDoc.value,
  (show) => {
    if (!show) {
      collabPresence.value = [];
    } else {
      updateCollabPresence();
    }
  }
);

const applyInitialRoute = () => {
  if (hasAppliedInitialRoute.value) return;
  const routedFormId = parseFormIdFromPath();
  if (routedFormId) {
    activeFormId.value = routedFormId;
    activeView.value = 'form';
    hasAppliedInitialRoute.value = true;
    return;
  }
  const routedId = parsePageIdFromPath();
  if (routedId) {
    initialRoutePageId.value = routedId;
  }
  hasAppliedInitialRoute.value = true;
};

watch(
  () => workspace.loadingPages,
  (loading) => {
    if (!loading && initialRoutePageId.value) {
      if (workspace.hasApi) {
        activeView.value = 'page';
        workspace.openPageFromLink(initialRoutePageId.value);
      }
      initialRoutePageId.value = null;
    }
  }
);

const closeEmojiPicker = () => {
  showEmojiPicker.value = false;
};
const toggleIconPicker = () => {
  if (!canEditPage.value) return;
  if (showEmojiPicker.value) {
    closeEmojiPicker();
    return;
  }
  showEmojiPicker.value = true;
};
const choosePageIcon = (value) => {
  if (!canEditPage.value) return;
  if (workspace.currentPage) {
    if (workspace.collabActive && iconYMap.value) {
      handleCollabStatus({ text: 'Saving...', state: 'saving' });
      iconYMap.value.doc?.transact(() => {
        iconYMap.value.set('icon', value || null);
      }, 'icon-local');
      workspace.applyCollabIcon(value || null);
      persistCollabIcon(value || null);
    } else {
      workspace.setPageIcon(workspace.currentPage, value);
    }
  }
};
const handleEmojiClickOutside = (event) => {
  if (!showEmojiPicker.value) return;
  const target = event?.target;
  const path = event?.composedPath?.() || [];
  const menuHit = emojiMenuRef.value && (path.includes(emojiMenuRef.value) || emojiMenuRef.value.contains(target));
  const triggerHit = emojiTriggerRef.value && (path.includes(emojiTriggerRef.value) || emojiTriggerRef.value.contains(target));
  if (menuHit || triggerHit || isInIconBrowser(target)) {
    return;
  }
  closeEmojiPicker();
};
const handleEmojiKeydown = (event) => {
  if (event.key === 'Escape') {
    if (showSettingsPopup.value) {
      event.preventDefault();
      closeSettingsPopup();
    } else if (showUserMenu.value) {
      // The user menu closes too (it didn't), and focus goes back to its button
      event.preventDefault();
      showUserMenu.value = false;
      document.querySelector('aside.sidebar .user-switch')?.focus({ preventScroll: true });
    } else {
      closeEmojiPicker();
    }
  }
};

const pageChildren = computed(() => {
  if (!workspace.currentPage) return [];
  return pages.value.filter((page) => page.parentId === workspace.currentPage.id && !page.isHidden && !page.isDeleted);
});

const wikiPages = computed(() => {
  if (!isWikiHome.value || !workspace.currentPage) return [];
  const homeId = workspace.currentPage.id;
  return pages.value
    .filter((page) => {
      if (!page || page.isDeleted || page.isHidden) return false;
      if (page.kind === 'DATABASE') return false;
      if (page.id === homeId) return false;
      return page.wikiHomeId === homeId;
    })
    .slice()
    .sort((a, b) => {
      const posA = Number(a.position ?? 0);
      const posB = Number(b.position ?? 0);
      if (posA === posB) return (a.createdAt || 0) > (b.createdAt || 0) ? 1 : -1;
      return posA - posB;
    });
});

const getDescendantCount = (page) => workspace.getDescendantIds(page.id)?.length || 0;
const formatSubpageCount = (page) => {
  const count = getDescendantCount(page);
  if (!count) return 'Sub-page link';
  return `${count} sub-page${count === 1 ? '' : 's'}`;
};
const breadcrumbs = computed(() => {
  if (!workspace.currentPage) return [];
  const map = new Map(pages.value.map((p) => [p.id, p]));
  const chain = [];
  let current = workspace.currentPage;
  while (current) {
    chain.unshift(current);
    current = current.parentId ? map.get(current.parentId) : null;
  }
  return chain;
});

const deleteModalVisible = ref(false);
// The sidebar drawer closes when a window opens from it, so it's not left behind that
watch(windowOpen, (open) => {
  if (open && isNarrow.value) isSidebarPeek.value = false;
});
// (after the windows it watches are declared)
watch(
  () => sidebarHoldOpen.value,
  (hold) => {
    if (!isSidebarHidden.value || isNarrow.value) return;
    if (hold) {
      clearSidebarPeekTimeout();
      return;
    }
    if (!isSidebarHovered.value) {
      closeSidebarPeek();
    }
  }
);
const deleteModalTarget = ref(null);
const deleteModalResolver = ref(null);
const binCount = computed(() => workspace.binPages.length);
watch(
  () => isAdminUser.value,
  (allowed) => {
    if (!allowed && isSysadminView.value) {
      activeView.value = 'page';
    }
  }
);
const parsePageIdFromPath = () => {
  if (isDevMode.value || typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/\/doc\/([0-9a-fA-F-]{8}-[0-9a-fA-F-]{4}-[1-5][0-9a-fA-F-]{3}-[89abAB][0-9a-fA-F-]{3}-[0-9a-fA-F-]{12})/);
  return match?.[1] || null;
};
const parseFormIdFromPath = () => {
  if (isDevMode.value || typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/\/form\/([0-9a-fA-F-]{8}-[0-9a-fA-F-]{4}-[1-5][0-9a-fA-F-]{3}-[89abAB][0-9a-fA-F-]{3}-[0-9a-fA-F-]{12})/);
  return match?.[1] || null;
};
const updateUrlForPage = (pageId) => {
  if (isDevMode.value || typeof window === 'undefined') return;
  // Not while disconnected or signed out: the address is where you were, to go back to
  if (!workspace.hasApi || !workspace.activeUserId) return;
  // A page that couldn't be opened keeps its address, to try again or pass on
  const id = pageId || workspace.pageProblem?.pageId;
  const target = id ? `/doc/${id}` : '/';
  const hash = window.location.hash || '';
  if (window.location.pathname !== target || window.location.hash !== hash) {
    window.history.replaceState({}, '', `${target}${hash}`);
  }
};
const updateUrlForForm = (formId) => {
  if (isDevMode.value || typeof window === 'undefined') return;
  const target = formId ? `/form/${formId}` : '/';
  const hash = window.location.hash || '';
  if (window.location.pathname !== target || window.location.hash !== hash) {
    window.history.replaceState({}, '', `${target}${hash}`);
  }
};

// Opens a link to a block (#block-…) at that block, trying for a few seconds while the page loads
let focusBlockRetry = null;
const focusBlockFromHash = () => {
  if (typeof window === 'undefined') return;
  clearInterval(focusBlockRetry);
  const match = window.location.hash.match(/^#(block-[A-Za-z0-9_-]+)/);
  if (!match) return;
  const blockId = match[1].replace(/^block-block-/, 'block-'); // older links had the prefix twice
  const hash = window.location.hash;
  const started = Date.now();
  const attempt = () => window.location.hash !== hash || Date.now() - started > 5000 || tiptapEditorRef.value?.focusBlockById?.(blockId);
  if (attempt()) return;
  focusBlockRetry = setInterval(() => {
    if (attempt()) clearInterval(focusBlockRetry);
  }, 150);
};

const updateCollabPresence = () => {
  if (isDatabasePage.value || showWikiTable.value || !showWikiHomeDoc.value) {
    return;
  }
  const awareness = activeCollabProvider.value?.awareness;
  if (!awareness) {
    collabPresence.value = [];
    return;
  }
  const states = Array.from(awareness.getStates().values());
  const mapped = states
    .map((state) => {
      const user = state?.user;
      if (!user) return null;
      const name = typeof user.name === 'string' && user.name.trim() ? user.name.trim() : 'Guest';
      const color = typeof user.color === 'string' && user.color ? user.color : '#3b82f6';
      const letter = name.charAt(0).toUpperCase();
      return { name, color, letter };
    })
    .filter(Boolean);
  const unchanged =
    collabPresence.value.length === mapped.length &&
    collabPresence.value.every((entry, idx) => {
      const other = mapped[idx];
      return other && entry.name === other.name && entry.color === other.color && entry.letter === other.letter;
    });
  if (unchanged) return;
  collabPresence.value = mapped;
};

const childrenMapComputed = computed(() => {
  const map = new Map();
  pages.value.forEach((page) => {
    const parentId = page.parentId ?? null;
    if (!map.has(parentId)) {
      map.set(parentId, []);
    }
    map.get(parentId).push(page);
  });
  return map;
});

const buildSubtree = (rootId) => {
  const map = childrenMapComputed.value;
  const root = pages.value.find((p) => p.id === rootId);
  if (!root) return null;
  const buildNode = (page) => {
    const children = map.get(page.id) || [];
    return {
      ...page,
      children: children.map(buildNode),
    };
  };
  return buildNode(root);
};

const deleteModalSubtree = computed(() => {
  if (!deleteModalTarget.value) return null;
  return buildSubtree(deleteModalTarget.value.id);
});

const requestDeleteConfirmation = (pageId) =>
  new Promise((resolve) => {
    const page = pages.value.find((p) => p.id === pageId);
    if (!page) {
      resolve(false);
      return;
    }
    deleteModalTarget.value = page;
    deleteModalResolver.value = resolve;
    deleteModalVisible.value = true;
  });

const resetDeleteModal = () => {
  deleteModalVisible.value = false;
  deleteModalTarget.value = null;
  deleteModalResolver.value = null;
};

const cancelDeleteModal = () => {
  if (deleteModalResolver.value) {
    deleteModalResolver.value(false);
  }
  resetDeleteModal();
};

const confirmDeleteModal = async () => {
  if (!deleteModalTarget.value) {
    cancelDeleteModal();
    return;
  }
  const deletedPage = deleteModalTarget.value;
  const parentId = deletedPage.parentId;
  await workspace.deletePageCascade(deletedPage.id);
  if (parentId) {
    const hasRemainingChildren = workspace.pages.some(
      (p) => p.parentId === parentId && !p.isDeleted && !p.isHidden
    );
    if (!hasRemainingChildren) {
      expanded.value[parentId] = false;
    }
  }
  if (deleteModalResolver.value) {
    deleteModalResolver.value(true);
  }
  resetDeleteModal();
};

const handlePageBlockClick = (page) => {
  selectPage(page);
};

const handleBreadcrumbNavigate = (pageId) => {
  const page = pages.value.find((p) => p.id === pageId);
  if (page) {
    selectPage(page);
  }
};

// Dropping a page on the Private or Public section itself (its heading, or the space under it)
// moves it there, at the top level: pages are only drop targets for one another, so an empty
// section had nothing to drop onto
const sectionDropTarget = ref(null); // 'PRIVATE' or 'PUBLIC' while a page is dragged over it
const overPageRow = (event) => !!event.target?.closest?.('.sidebar__item');
const draggingPage = (event) => Array.from(event.dataTransfer?.types ?? []).includes('application/json');
const handleSectionDragOver = (visibility, event) => {
  if (!canEditWorkspace.value || !draggingPage(event)) return;
  // A page row under the pointer takes the drop itself
  if (overPageRow(event)) {
    if (sectionDropTarget.value === visibility) sectionDropTarget.value = null;
    return;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  sectionDropTarget.value = visibility;
};
const handleSectionDragLeave = (visibility, event) => {
  if (event.currentTarget?.contains?.(event.relatedTarget)) return;
  if (sectionDropTarget.value === visibility) sectionDropTarget.value = null;
};
const handleSectionDrop = async (visibility, event) => {
  sectionDropTarget.value = null;
  if (!canEditWorkspace.value || overPageRow(event)) return;
  event.preventDefault();
  let draggedId = null;
  try {
    draggedId = JSON.parse(event.dataTransfer.getData('application/json'))?.id ?? null;
  } catch {
    return;
  }
  const dragged = pages.value.find((p) => p.id === draggedId);
  if (!dragged) return;
  const current = dragged.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC';
  // Its subpages go with it; moved out from under a parent that stays, it goes to the top level
  if (current !== visibility) await workspace.movePageVisibility(dragged, visibility);
};
if (typeof window !== 'undefined') {
  window.addEventListener('dragend', () => {
    sectionDropTarget.value = null;
  });
}

const reorderPages = async ({ draggedId, targetId, targetParentId, dropMode = 'above' }) => {
  let dragged = pages.value.find((p) => p.id === draggedId);
  let target = pages.value.find((p) => p.id === targetId);
  if (!dragged || !target) return;
  if (dragged.workspaceId !== target.workspaceId) return;
  // prevent dropping into own descendant chain
  const descendants = workspace.getDescendantIds(draggedId);
  if (descendants.includes(targetId)) return;

  const targetVisibility = target.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC';
  if (dragged.visibility !== targetVisibility) {
    await workspace.movePageVisibility(dragged, targetVisibility);
    dragged = pages.value.find((p) => p.id === draggedId);
    target = pages.value.find((p) => p.id === targetId);
    if (!dragged || !target) return;
    if (dragged.visibility !== targetVisibility) return;
  }

  const newParentId = dropMode === 'into' ? targetId : target.parentId ?? null;
  const siblings = pages.value
    .filter((p) => {
      const matchesVisibility = targetVisibility === 'PRIVATE' ? p.visibility === 'PRIVATE' : p.visibility !== 'PRIVATE';
      return (p.parentId ?? null) === newParentId && matchesVisibility;
    })
    .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
  const filtered = siblings.filter((p) => p.id !== draggedId);
  let orderedIds;
  let reorderedSiblings;

  if (dropMode === 'into') {
    // move into target: append at end of its children
    const updated = [...filtered, { ...dragged, parentId: newParentId }];
    orderedIds = updated.map((p) => p.id);
    reorderedSiblings = updated.map((p, idx) => ({ ...p, parentId: newParentId, position: idx + 1 }));
  } else {
    // Above the target, or below it (after it: how a page goes last)
    const targetIndex = filtered.findIndex((p) => p.id === targetId);
    const insertIndex = targetIndex < 0 ? filtered.length : dropMode === 'below' ? targetIndex + 1 : targetIndex;
    filtered.splice(insertIndex, 0, { ...dragged, parentId: newParentId });
    orderedIds = filtered.map((p) => p.id);
    reorderedSiblings = filtered.map((p, idx) => ({ ...p, parentId: newParentId, position: idx + 1 }));
  }

  const prevState = [...workspace.pages];
  try {
    const others = workspace.pages.filter((p) => {
      if (p.id === draggedId) return false;
      const parent = p.parentId ?? null;
      if (parent === newParentId && orderedIds.includes(p.id)) return false;
      return true;
    });
    workspace.pages = [...others, ...reorderedSiblings];
    await api.reorderPages(newParentId, orderedIds, { userId: activeUser.value?.id, userName: activeUser.value?.name });
  } catch (err) {
    console.warn('Reorder failed', err);
    workspace.error = err?.message || 'Failed to reorder pages';
    workspace.pages = prevState;
  }
};

const confirmDeletePage = async (page) => {
  await requestDeleteConfirmation(page.id);
  closeMenu();
};

const handlePageBlockDelete = (page) => {
  confirmDeletePage(page);
};

const openBin = async () => {
  await workspace.loadBinPages();
  showBinModal.value = true;
};
const closeBin = () => {
  showBinModal.value = false;
  workspace.clearBinState();
};

if (typeof window !== 'undefined') {
  window.addEventListener('wikid:open-bin', openBin);
}
</script>

<template>
  <div v-if="isDevMode" class="dev-lab">
    <header class="dev-lab__header">
      <h1>Dev sandbox</h1>
      <p class="muted">Preview editor chrome: hover code/image blocks to see their menus.</p>
    </header>
    <section class="dev-lab__grid">
      <div class="dev-lab__panel">
        <h2 class="dev-lab__title">Tiptap editor (dark)</h2>
        <TiptapEditor
          :doc="devDoc"
          :request-delete-confirmation="() => null"
          :collab="null"
          @update:doc="(next) => { devDoc.value = next; }"
          @status="() => {}"
        />
      </div>
      <div class="dev-lab__panel dev-lab__panel--light" data-theme="light">
        <h2 class="dev-lab__title">Tiptap editor (light)</h2>
        <TiptapEditor
          :doc="devDoc"
          :request-delete-confirmation="() => null"
          :collab="null"
          @update:doc="(next) => { devDoc.value = next; }"
          @status="() => {}"
        />
      </div>
    </section>
  </div>
  <LoginPage v-else-if="!activeUser" />
  <div v-else-if="!workspace.sessionChecked" class="app-signing-in" role="status" aria-live="polite">Signing in…</div>
  <ChooseNewPassword v-else-if="workspace.mustChangePassword" />
  <div v-else class="app-shell" :class="{ 'app-shell--sidebar-hidden': isSidebarHidden, 'app-shell--narrow': isNarrow }" :style="appShellStyle">
    <div v-if="showNotConnected" class="not-connected-overlay" role="status" aria-live="polite">
      <div class="not-connected-card">
        <h1>Not connected</h1>
        <p class="muted">Connect to the server to continue.</p>
        <div class="not-connected-actions">
          <button class="ghost-btn" type="button" :disabled="retryingConnection" @click="retryConnection">
            {{ retryingConnection ? 'Trying…' : 'Retry' }}
          </button>
        </div>
      </div>
    </div>
    <div v-else-if="showCollabDisconnected" class="not-connected-overlay" role="status" aria-live="polite">
      <div class="not-connected-card">
        <h1>{{ collabStatusState === 'connecting' ? 'Reconnecting' : 'Realtime disconnected' }}</h1>
        <p class="muted">
          {{
            collabStatusState === 'connecting'
              ? 'Trying to reach the collaboration server. Editing is paused until it reconnects.'
              : 'The collaboration server is offline. Editing is paused until it reconnects.'
          }}
        </p>
      </div>
    </div>
    <div v-if="menuOpenFor" class="page-menu-overlay" @mousedown="closeMenu"></div>
    <div v-if="isSidebarDrawerOpen" class="sidebar-drawer-backdrop" aria-hidden="true" @click="toggleSidebar(true)"></div>
    <aside
      ref="sidebarRef"
      class="sidebar"
      :class="{ 'sidebar--menu-open': !!menuOpenFor, 'sidebar--floating': isSidebarHidden, 'sidebar--peek': isSidebarPeek }"
      :aria-hidden="isSidebarHidden && !isSidebarPeek"
      @mouseenter="handleSidebarMouseEnter"
      @mouseleave="handleSidebarMouseLeave"
    >
      <header class="sidebar__header">
        <button class="user-switch" type="button" @click="toggleUserMenu($event)">
          <img class="user-switch__logo" :src="logoUrl" alt="" draggable="false" />
          <span class="user-switch__label">
            <span class="user-name">{{ activeUser ? activeWorkspaceName : 'Log in' }}</span>
            <span
              v-if="activeUser && invitations.length"
              class="user-switch__badge"
              :title="invitations.length === 1 ? 'An invitation to a workspace' : `${invitations.length} invitations to workspaces`"
            >
              {{ invitations.length }}
              <span class="visually-hidden">{{ invitations.length === 1 ? 'invitation' : 'invitations' }}</span>
            </span>
            <span class="caret">▾</span>
          </span>
        </button>
        <button
          class="sidebar-hide-btn"
          type="button"
          :title="sidebarHeaderButtonLabel"
          :aria-label="sidebarHeaderButtonLabel"
          @click="toggleSidebar(isNarrow || !isSidebarHidden)"
        >
          <PageIcon
            v-if="isNarrow"
            class="sidebar-toggle-icon"
            icon="icon:x-lg"
            fallback="Close"
            aria-hidden="true"
          />
          <PageIcon
            v-else-if="isSidebarHidden"
            class="sidebar-toggle-icon"
            icon="icon:pin-angle-fill"
            fallback="Pin"
            aria-hidden="true"
          />
          <PageIcon
            v-else
            class="sidebar-toggle-icon"
            icon="icon:caret-left-fill"
            fallback="Unpin"
            aria-hidden="true"
          />
        </button>
      </header>

      <button class="sidebar-search-btn" type="button" @click="openSearch">
        <i class="bi bi-search" aria-hidden="true"></i>
        Search
        <kbd aria-hidden="true">{{ searchShortcutLabel }}</kbd>
      </button>

      <div
        class="sidebar__section"
        :class="{ 'sidebar__section--drop-target': sectionDropTarget === 'PRIVATE' }"
        :data-section="'private'"
        v-if="!loadingPages && activeWorkspaceId"
        @dragover="handleSectionDragOver('PRIVATE', $event)"
        @dragleave="handleSectionDragLeave('PRIVATE', $event)"
        @drop="handleSectionDrop('PRIVATE', $event)"
      >
        <button class="sidebar__section-title collapsible" type="button" @click="workspace.privateOpen = !workspace.privateOpen">
          <span>Private</span>
          <span class="caret" :class="{ open: workspace.privateOpen }">
            <svg class="chevron-icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
              <path fill-rule="evenodd" :d="CHEVRON_RIGHT" />
            </svg>
          </span>
          <span v-if="canEditWorkspace" class="section-actions">
            <button class="section-add-btn" type="button" @click.stop="createSetupPage('PRIVATE')">+</button>
          </span>
        </button>
        <div v-show="workspace.privateOpen">
          <p v-if="!privatePages.length" class="sidebar__section-empty">
            {{ sectionDropTarget === 'PRIVATE' ? 'Drop here to make it private' : 'No private pages' }}
          </p>
          <PageTree
            :pages="privatePages"
            :parent-id="null"
            :depth="0"
            :active-id="activePageId"
            :menu-open-for="menuOpenFor"
            :is-expanded="isExpanded"
            :toggle-expand="toggleExpand"
            :select="handlePageItemClick"
            :prefetch="prefetchSidebarPage"
            :toggle-tree="toggleTreeExpansion"
            :toggle-menu="toggleMenu"
            :duplicate="duplicatePage"
            :rename="promptRename"
            :move-visibility="movePageVisibility"
            :remove="deletePage"
            :export-html="exportPageHtml"
            :convert-to-wiki="convertToWiki"
            :open-in-split="openPageInSplit"
            :open-in-move-workspace="otherWorkspaces.length ? openMoveToWorkspaceModal : null"
            :add-child="addChildPage"
            :on-reorder="canEditWorkspace ? reorderPages : null"
            :indent-step="indentStep"
            :show-lines="workspace.userPreferences?.hideTreeLines !== true"
            :can-edit="canEditWorkspace"
          />
        </div>
      </div>

      <div
        class="sidebar__section"
        :class="{ 'sidebar__section--drop-target': sectionDropTarget === 'PUBLIC' }"
        :data-section="'public'"
        v-if="!loadingPages && activeWorkspaceId"
        @dragover="handleSectionDragOver('PUBLIC', $event)"
        @dragleave="handleSectionDragLeave('PUBLIC', $event)"
        @drop="handleSectionDrop('PUBLIC', $event)"
      >
        <button class="sidebar__section-title collapsible" type="button" @click="workspace.publicOpen = !workspace.publicOpen">
          <span>Public</span>
          <span class="caret" :class="{ open: workspace.publicOpen }">
            <svg class="chevron-icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
              <path fill-rule="evenodd" :d="CHEVRON_RIGHT" />
            </svg>
          </span>
          <span v-if="canEditWorkspace" class="section-actions">
            <button class="section-add-btn" type="button" @click.stop="createSetupPage('PUBLIC')">+</button>
          </span>
        </button>
        <div v-show="workspace.publicOpen">
          <p v-if="!publicPages.length" class="sidebar__section-empty">
            {{ sectionDropTarget === 'PUBLIC' ? 'Drop here to make it public' : 'No public pages' }}
          </p>
          <PageTree
            :pages="publicPages"
            :parent-id="null"
            :depth="0"
            :active-id="activePageId"
            :menu-open-for="menuOpenFor"
            :is-expanded="isExpanded"
            :toggle-expand="toggleExpand"
            :select="handlePageItemClick"
            :prefetch="prefetchSidebarPage"
            :toggle-tree="toggleTreeExpansion"
            :toggle-menu="toggleMenu"
            :duplicate="duplicatePage"
            :rename="promptRename"
            :move-visibility="movePageVisibility"
            :remove="deletePage"
            :export-html="exportPageHtml"
            :convert-to-wiki="convertToWiki"
            :open-in-split="openPageInSplit"
            :open-in-move-workspace="otherWorkspaces.length ? openMoveToWorkspaceModal : null"
            :add-child="addChildPage"
            :on-reorder="canEditWorkspace ? reorderPages : null"
            :indent-step="indentStep"
            :show-lines="workspace.userPreferences?.hideTreeLines !== true"
            :can-edit="canEditWorkspace"
          />
        </div>
      </div>
      <div class="sidebar__section" v-if="!loadingPages && isAdminUser">
        <div class="sidebar__section-title sidebar__section-title--static">Admin</div>
        <button
          class="sidebar__item sidebar__item--utility"
          :class="{ active: activeView === 'admin:users' }"
          type="button"
          @click="openAdminView('admin:users')"
        >
          <div class="page-icon-slot"><span class="page-icon" aria-hidden="true">👤</span></div>
          <div class="sidebar__title">Users</div>
        </button>
        <button
          class="sidebar__item sidebar__item--utility"
          :class="{ active: activeView === 'admin:workspaces' }"
          type="button"
          @click="openAdminView('admin:workspaces')"
        >
          <div class="page-icon-slot"><span class="page-icon" aria-hidden="true">🗂️</span></div>
          <div class="sidebar__title">Workspaces</div>
        </button>
        <button
          class="sidebar__item sidebar__item--utility"
          :class="{ active: activeView === 'admin:collab' }"
          type="button"
          @click="openAdminView('admin:collab')"
        >
          <div class="page-icon-slot"><span class="page-icon" aria-hidden="true">🔄</span></div>
          <div class="sidebar__title">Collaboration</div>
        </button>
        <button
          class="sidebar__item sidebar__item--utility"
          :class="{ active: activeView === 'admin:settings' }"
          type="button"
          @click="openAdminView('admin:settings')"
        >
          <div class="page-icon-slot"><span class="page-icon" aria-hidden="true">⚙️</span></div>
          <div class="sidebar__title">Settings</div>
        </button>
      </div>
      <div class="sidebar__empty" v-if="loadingPages">Loading...</div>
      <div class="sidebar__footer">
        <button class="bin-btn" type="button" @click="showTemplatesModal = true">📋 Templates</button>
        <button class="bin-btn" type="button" @click="openBin">
          🗑️ Bin
          <span class="bin-count" v-if="binCount">{{ binCount }}</span>
        </button>
      </div>
    </aside>
    <div
      class="sidebar-resize-handle"
      role="separator"
      aria-orientation="vertical"
      :aria-valuemin="MIN_SIDEBAR_WIDTH"
      :aria-valuemax="MAX_SIDEBAR_WIDTH"
      :aria-valuenow="sidebarWidth"
      :class="{ active: isResizing }"
      @mousedown.prevent="startResize"
    ></div>

    <main class="content" :class="{ 'content--narrow-menu': showNarrowMenuButton }">
      <!-- A narrow screen with no top bar (admin views, a form): the button that opens the sidebar -->
      <button
        v-if="showNarrowMenuButton"
        type="button"
        class="ghost-btn topbar-sidebar-toggle narrow-menu-btn"
        aria-label="Show sidebar"
        title="Show sidebar"
        @click="showSidebar"
      >
        <PageIcon class="topbar-sidebar-icon" icon="icon:list" fallback="Menu" aria-hidden="true" />
      </button>
      <div class="content-with-ai-panel">
        <AiSidePanel
          v-if="showAiPanel && !splitPageId && workspace.aiEnabled"
          :workspace-id="workspace.currentPage?.workspaceId || workspace.activeWorkspaceId || ''"
          :page-context="aiPageContext"
          :page-title="workspace.currentPage?.title || ''"
          :on-suggest="handleAiSuggestions"
          :get-serialized-blocks="getSerializedBlocksForAi"
          :summarization-pending="summarizationPending"
          :summarization-stats="summarizationStats"
          :summarize-for-ai="summarizeForAi"
          @close="showAiPanel = false"
        />
      <div
        ref="splitContainerRef"
        class="split-container"
        :class="{ 'split-container--active': !!splitPageId }"
        :style="splitPageId && splitPrimaryWidthPx ? { '--split-primary-width': splitPrimaryWidthPx + 'px' } : {}"
      >
      <div class="pane-col">
        <TopBar
          v-if="workspace.currentPage && !isSysadminView && !isFormView"
          :workspace-name="activeWorkspaceName"
          :crumbs="splitPageId || isPhone ? (breadcrumbs.length ? [breadcrumbs[breadcrumbs.length - 1]] : []) : breadcrumbs"
          :saving="saving"
          :collaborators="collabPresence"
          :status-label="useCollabStatus ? collabStatusLabel : ''"
          :status-state="useCollabStatus ? collabStatusState : ''"
          :full-width="isFullWidthPage"
          :show-full-width-toggle="!splitPageId && isDocLayout"
          :show-sidebar-toggle="isSidebarHidden"
          :show-ai-toggle="!splitPageId && isDocLayout && workspace.aiEnabled"
          :ai-panel-open="showAiPanel"
          :show-workspace-name="!splitPageId && !isPhone && !(breadcrumbs.length && breadcrumbs[0]?.title === '…')"
          :show-history="!splitPageId && isDocLayout && !isSetupPage"
          :show-find="isDocLayout && !isSetupPage && !!activePageId"
          :show-save-as-template="!splitPageId && isDocLayout && !isSetupPage && !workspace.currentPage?.isTemplate"
          @export="openExportModal"
          @history="openPageHistory"
          @find="tiptapEditorRef?.openFind()"
          @save-as-template="openSaveAsTemplate"
          @toggle-full-width="setFullWidthPreference"
          @toggle-sidebar="showSidebar"
          @preview-sidebar="handleSidebarPreview"
          @navigate="handleBreadcrumbNavigate"
          @menu-open="tiptapEditorRef?.blurEditor()"
          @toggle-ai="showAiPanel = !showAiPanel"
        />
        <div v-if="aiSuggestionCount > 0" class="ai-suggestion-bar">
          <span class="ai-suggestion-bar__label">
            ✦ {{ aiSuggestionCount }} AI suggestion{{ aiSuggestionCount !== 1 ? 's' : '' }}
          </span>
          <button class="ai-suggestion-bar__btn" type="button" @click="tiptapEditorRef?.acceptAllSuggestions?.()">Accept all</button>
          <button class="ai-suggestion-bar__btn ai-suggestion-bar__btn--revert" type="button" @click="tiptapEditorRef?.revertAllSuggestions?.()">Revert all</button>
        </div>
      <div :class="['wikid-mainframe', { 'wikid-mainframe--lock-scroll': rowPageOverlayId }]">
        <template v-if="activeView === 'admin:users'">
          <div class="frame-heading sysadmin-heading">
            <div class="sysadmin-heading__icon" aria-hidden="true">👤</div>
            <div>
              <h1 class="sysadmin-heading__title">Users</h1>
              <p class="muted">Create and manage user accounts.</p>
            </div>
          </div>
          <section class="sysadmin-body">
            <AdminUsersPanel v-if="isAdminUser" :admin-id="activeUser?.id" />
            <div v-else class="muted">Admin access required.</div>
          </section>
        </template>
        <template v-else-if="activeView === 'admin:workspaces'">
          <div class="frame-heading sysadmin-heading">
            <div class="sysadmin-heading__icon" aria-hidden="true">🗂️</div>
            <div>
              <h1 class="sysadmin-heading__title">Workspaces</h1>
              <p class="muted">Browse workspaces and manage membership.</p>
            </div>
          </div>
          <section class="sysadmin-body">
            <WorkspacesAdminPanel v-if="isAdminUser" :admin-id="activeUser?.id" />
            <div v-else class="muted">Admin access required.</div>
          </section>
        </template>
        <template v-else-if="activeView === 'admin:collab'">
          <div class="frame-heading sysadmin-heading">
            <div class="sysadmin-heading__icon" aria-hidden="true">🔄</div>
            <div>
              <h1 class="sysadmin-heading__title">Collaboration</h1>
              <p class="muted">Inspect collaboration persistence and materialization status.</p>
            </div>
          </div>
          <section class="sysadmin-body">
            <CollabAdminPanel v-if="isAdminUser" :admin-id="activeUser?.id" />
            <div v-else class="muted">Admin access required.</div>
          </section>
        </template>
        <template v-else-if="activeView === 'admin:settings'">
          <div class="frame-heading sysadmin-heading">
            <div class="sysadmin-heading__icon" aria-hidden="true">⚙️</div>
            <div>
              <h1 class="sysadmin-heading__title">Settings</h1>
              <p class="muted">Settings for everyone on this server.</p>
            </div>
          </div>
          <section class="sysadmin-body">
            <AdminSettingsPanel v-if="isAdminUser" />
            <div v-else class="muted">Admin access required.</div>
          </section>
        </template>
        <template v-else-if="isFormView">
          <Transition name="page-slide" mode="out-in">
            <!-- Made again for another form, not for the workspace changing under it (the form
                 switches to its own workspace once it's open, and that cleared what was typed) -->
            <div :key="`form:${activeFormId}`" class="page-surface page-surface--form">
              <DatabaseFormPage
                v-if="activeFormId"
                :form-id="activeFormId"
                @open-page="handleFormOpenPage"
              />
              <div v-else class="muted">Form not found.</div>
            </div>
          </Transition>
        </template>
        <template v-else-if="!activeWorkspaceId && !loadingPages">
          <div class="empty-state">
            <h1>No workspace</h1>
            <p class="muted">Create a workspace to get started.</p>
            <button class="ghost-btn ghost-btn-background" type="button" @click="createWorkspace">Create workspace</button>
          </div>
        </template>
        <template v-else-if="workspace.pageProblem && !workspace.currentPage">
          <div v-if="isSidebarHidden" class="empty-state-topbar">
            <button type="button" class="ghost-btn topbar-sidebar-toggle" aria-label="Show sidebar" title="Show sidebar" @click="showSidebar">
              <PageIcon class="topbar-sidebar-icon" icon="icon:list" fallback="Menu" aria-hidden="true" />
            </button>
          </div>
          <div class="empty-state page-problem" role="status">
            <template v-if="workspace.pageProblem.kind === 'binned'">
              <h1>This page is in the Bin</h1>
              <p v-if="workspace.canRestoreProblemPage" class="muted">Restore it to open it again.</p>
              <p v-else class="muted">Someone who can edit the workspace can restore it.</p>
              <button v-if="workspace.canRestoreProblemPage" class="ghost-btn ghost-btn-background" type="button" :disabled="restoringProblemPage" @click="restoreProblemPage">
                {{ restoringProblemPage ? 'Restoring…' : 'Restore' }}
              </button>
              <p v-if="workspace.pageProblem.restoreError" class="alert">{{ workspace.pageProblem.restoreError }}</p>
            </template>
            <template v-else-if="workspace.pageProblem.kind === 'missing'">
              <h1>This page doesn't exist</h1>
              <p class="muted">It may have been deleted for good, or the link is wrong.</p>
            </template>
            <template v-else-if="workspace.pageProblem.kind === 'moved'">
              <h1>{{ workspace.pageProblem.title ? `"${workspace.pageProblem.title}"` : 'This page' }} was moved to {{ workspace.pageProblem.workspaceName || 'another workspace' }}</h1>
              <p class="muted">Someone moved it while you had it open.</p>
              <button class="ghost-btn ghost-btn-background" type="button" :disabled="loadingDoc" @click="workspace.openProblemPage()">Open it there</button>
            </template>
            <template v-else-if="workspace.pageProblem.kind === 'forbidden' && workspace.pageProblem.changed">
              <h1>You can't open {{ workspace.pageProblem.title ? `"${workspace.pageProblem.title}"` : 'this page' }} any more</h1>
              <p class="muted">Someone made it private, or moved it to a workspace you're not in.</p>
            </template>
            <template v-else-if="workspace.pageProblem.kind === 'forbidden'">
              <h1>You can't open this page</h1>
              <p class="muted">It's private, or in a workspace you're not a member of.</p>
            </template>
            <template v-else>
              <h1>This page couldn't be loaded</h1>
              <p class="muted">{{ workspace.pageProblem.message }}</p>
              <button class="ghost-btn ghost-btn-background" type="button" :disabled="loadingDoc" @click="workspace.openProblemPage()">
                {{ loadingDoc ? 'Trying…' : 'Try again' }}
              </button>
            </template>
          </div>
        </template>
        <template v-else-if="!workspace.currentPage">
          <div v-if="isSidebarHidden" class="empty-state-topbar">
            <button
              type="button"
              class="ghost-btn topbar-sidebar-toggle"
              aria-label="Show sidebar"
              title="Show sidebar"
              @click="showSidebar"
              @mouseenter="handleSidebarPreview({ open: true, event: $event })"
              @mouseleave="handleSidebarPreview({ open: false, event: $event })"
            >
              <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M1 2.5A1.5 1.5 0 0 1 2.5 1h11A1.5 1.5 0 0 1 15 2.5v11a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 13.5v-11zm5.5 0H2.5a.5.5 0 0 0-.5.5v11a.5.5 0 0 0 .5.5h4V2.5zm1 12h5.5a.5.5 0 0 0 .5-.5v-11a.5.5 0 0 0-.5-.5H7.5v12z"/></svg>
            </button>
          </div>
          <div class="empty-state">
            <h1>Not much here at the moment...</h1>
            <p class="muted">Add pages to the workspace in the sidebar to get started.</p>
          </div>
        </template>
        <!-- While holding on to the last page, swap straight away: it stays on screen meanwhile -->
        <Transition v-else name="page-slide" :mode="pageHoldStage ? undefined : 'out-in'" :css="!pageHoldStage">
          <div :key="pageTransitionKey" ref="pageSurfaceRef" class="page-surface">
            <div
              class="frame-heading"
              :class="{
                'frame-heading--page': !isSysadminView,
                'frame-heading--doc': isDocLayout,
                'frame-heading--full': isFullWidthPage && isDocLayout,
              }"
            >
              <div class="page-icon-wrap">
                <button
                  ref="emojiTriggerRef"
                  class="page-icon-main"
                  type="button"
                  :disabled="!canEditPage"
                  @click="toggleIconPicker"
                >
                  <PageIcon
                    class="page-icon-main__icon"
                    :icon="workspace.currentPage?.icon"
                    fallback="📄"
                    aria-hidden="true"
                  />
                </button>
                <div v-if="showEmojiPicker" ref="emojiMenuRef" class="emoji-menu" @click.stop>
                  <IconPicker
                    :icon="workspace.currentPage?.icon || ''"
                    :open="showEmojiPicker"
                    :show-header="false"
                    @select="choosePageIcon"
                  />
                </div>
              </div>
              <textarea
                ref="pageTitleRef"
                class="page-title"
                rows="1"
                :value="pageTitle"
                :readonly="!canEditPage"
                @beforeinput="titleHistory.onBeforeInput"
                @input="handleTitleInput"
                @keydown="titleHistory.onKeyDown"
                @keydown.enter.prevent="handleTitleEnter"
                @keydown.down="handleTitleArrowDown"
                placeholder="Untitled page"
              ></textarea>
              <div v-if="showWikiViewSelect" class="wiki-view-selector">
                <span class="wiki-view-label">View</span>
                <select v-model="wikiViewId" class="wiki-view-select">
                  <option v-for="view in wikiViews" :key="view.id" :value="view.id">
                    {{ view.name || view.id }}
                  </option>
                </select>
              </div>
            </div>
            <div v-if="remoteDeletionMessage" class="page-deleted-notice" role="status">
              <span>{{ remoteDeletionMessage }}</span>
              <span class="page-deleted-notice__actions">
                <button v-if="canEditWorkspace" class="ghost-btn" type="button" @click="workspace.restoreRemotelyDeletedPage()">
                  Restore
                </button>
                <button class="ghost-btn" type="button" @click="workspace.leaveRemotelyDeletedPage()">Close</button>
              </span>
            </div>
            <TemplateBanner
              v-if="workspace.currentPage?.isTemplate && !isSetupPage && !splitPageId"
              :page="workspace.currentPage"
              @browse="showTemplatesModal = true"
              @delete="requestDeleteConfirmation"
            />
            <div
              class="page-body-slot"
              :class="{ 'page-body-slot--holding': pageHoldStage }"
            >
            <!-- Something that went wrong (a rename, a move): above the page, until dismissed or another page -->
            <div v-if="error" class="alert alert--banner" role="alert">
              <span>{{ error }}</span>
              <button class="alert__dismiss" type="button" aria-label="Dismiss" title="Dismiss" @click="workspace.error = null">×</button>
            </div>
            <div v-if="loadingDoc" class="muted">Loading page...</div>
            <section
              v-else
              class="page-body"
              :class="{ 'page-body--doc': isDocLayout, 'page-body--full': isFullWidthPage && isDocLayout }"
            >
              <DashboardPage
                v-if="isDashboardPage && activePageId"
                :key="activePageId"
                :page="workspace.currentPage"
                :readonly="!canEditPage"
              />
              <DatabaseTable
                v-else-if="isDatabasePage && activePageId"
                :page-id="activePageId"
                :readonly="!canEditPage"
                @collabready="handleCollabReady"
                @collabpresence="handleDatabasePresence"
              />
              <template v-else>
                <template v-if="showWikiTable">
                  <DatabaseTable
                    v-if="activeWikiDatabasePageId"
                    :page-id="activeWikiDatabasePageId"
                    :readonly="!canEditPage"
                    :collab="wikiDatabaseCollab"
                    embedded
                    @collabpresence="handleDatabasePresence"
                  />
                </template>
                <template v-else-if="showWikiGallery">
                  <div class="wiki-gallery">
                    <div v-if="!wikiPages.length" class="muted">No pages yet.</div>
                    <div v-else class="wiki-gallery-grid">
                      <div
                        v-for="page in wikiPages"
                        :key="page.id"
                        class="wiki-gallery-card"
                        role="button"
                        tabindex="0"
                        @click="handlePageBlockClick(page)"
                        @keydown.enter.prevent="handlePageBlockClick(page)"
                        @keydown.space.prevent="handlePageBlockClick(page)"
                      >
                        <PageIcon class="wiki-gallery-card__icon" :icon="page.icon" fallback="📄" aria-hidden="true" />
                        <div class="wiki-gallery-card__body">
                          <div class="wiki-gallery-card__title">{{ page.title || 'Untitled page' }}</div>
                          <div class="wiki-gallery-card__meta">{{ page.updatedAt ? new Date(page.updatedAt).toLocaleString() : '' }}</div>
                        </div>
                      </div>
                    </div>
                  </div>
                </template>
                <template v-else>
                  <PageProperties
                    v-if="activePageId"
                    :page-id="activePageId"
                    :readonly="!canEditPage"
                  />
                  <TiptapEditor
                    ref="tiptapEditorRef"
                    v-if="activePageId"
                    find-from-page
                    :key="`${activePageId || 'no-page'}-${editorCollab?.docName || 'local'}`"
                    :doc="doc"
                    :seed-doc="setupSeedDoc"
                    :seed-selection="setupSeedSelection"
                    :page-id="activePageId"
                    :collab="editorCollab"
                    :readonly="!canEditPage"
                    :placeholder="isSetupPage ? 'Start typing to create a regular page' : ''"
                    :seed-collab-on-mount="setupAutoCompleteTriggered"
                    :request-delete-confirmation="requestDeleteConfirmation"
                    :request-compliance-setup="requestComplianceSetup"
                    @update:doc="handleUpdateDoc"
                    @status="handleCollabStatus"
                    @collabready="handleCollabReady"
                    @contentready="handleEditorContentReady"
                  />
                  <div v-if="isSetupPage && !setupAutoCompleteTriggered" class="setup-callout">
                    <p class="muted">Or select from one of these page types:</p>
                    <div class="create-page__options create-page__cards">
                      <button
                        class="create-page__card"
                        type="button"
                        :disabled="setupSaving || !canEditPage"
                        @click="chooseSetupKind('DOC')"
                      >
                        <div class="create-page__card-title">Page</div>
                        <div class="create-page__card-desc">Rich text docs with headings, blocks, and embeds.</div>
                      </button>
                      <button
                        class="create-page__card"
                        type="button"
                        :disabled="setupSaving || !canEditPage"
                        @click="chooseSetupKind('DATABASE')"
                      >
                        <div class="create-page__card-title">Database</div>
                        <div class="create-page__card-desc">Structured tables with fields, rows, and filters.</div>
                      </button>
                      <button
                        class="create-page__card"
                        type="button"
                        :disabled="setupSaving || !canEditPage"
                        @click="chooseSetupKind('DASHBOARD')"
                      >
                        <div class="create-page__card-title">Dashboard</div>
                        <div class="create-page__card-desc">Tiles showing your databases at a glance, live.</div>
                      </button>
                      <button
                        v-if="workspace.complianceAvailable"
                        class="create-page__card"
                        type="button"
                        :disabled="setupSaving || !canEditPage"
                        @click="handleComplianceSetup"
                      >
                        <div class="create-page__card-title">Compliance database</div>
                        <div class="create-page__card-desc">Audit-grade records with immutable revisions.</div>
                      </button>
                    </div>
                    <template v-if="setupTemplates.length">
                      <p class="muted">Or start from a template:</p>
                      <div class="setup-templates">
                        <button
                          v-for="template in setupTemplates"
                          :key="template.id"
                          class="setup-template"
                          type="button"
                          :disabled="setupSaving || !canEditPage"
                          @click="chooseSetupTemplate(template)"
                        >
                          <PageIcon :icon="template.icon" fallback="📄" aria-hidden="true" />
                          <span>{{ template.title }}</span>
                        </button>
                        <button class="setup-template setup-template--more" type="button" @click="showTemplatesModal = true">
                          All templates…
                        </button>
                      </div>
                    </template>
                    <span v-if="setupError" class="alert">{{ setupError }}</span>
                    <p v-if="setupSaving" class="muted">Saving setup...</p>
                  </div>
                </template>
              </template>
              <div v-if="pageChildren.length && showWikiHomeDoc" class="page-links-footer inline">
                <button class="page-links-toggle" type="button" @click="showLinksFooter = !showLinksFooter">
                  <span class="page-links-toggle-label">Sub-pages ({{ pageChildren.length }})</span>
                  <span class="page-links-toggle-caret" :class="{ open: showLinksFooter }">
                    <svg class="chevron-icon" viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
                      <path fill-rule="evenodd" :d="CHEVRON_RIGHT" />
                    </svg>
                  </span>
                </button>
                <div v-show="showLinksFooter" class="page-links-panel">
                  <div class="page-links-grid">
                    <div
                      v-for="page in pageChildren"
                      :key="page.id"
                      class="page-link-block"
                      role="button"
                      tabindex="0"
                      @click="handlePageBlockClick(page)"
                      @keydown.enter.prevent="handlePageBlockClick(page)"
                      @keydown.space.prevent="handlePageBlockClick(page)"
                    >
                      <div class="page-link-main">
                        <PageIcon class="page-link-icon" :icon="page.icon" fallback="📄" aria-hidden="true" />
                        <div class="page-link-text">
                          <span class="page-link-title">{{ page.title || 'Untitled page' }}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>
            <!-- After the page's own body, so anything looking for the editor finds the live one -->
            <div
              v-if="pageHoldStage"
              ref="pageHoldRef"
              class="page-hold"
              :class="`page-hold--${pageHoldStage}`"
              :data-stage="pageHoldStage"
              inert
              aria-hidden="true"
            >
              <div class="page-hold__copy"></div>
              <div
                v-if="pageHoldStage === 'skeleton'"
                class="page-hold__skeleton"
                :class="{ 'page-hold__skeleton--full': isFullWidthPage }"
              >
                <span v-for="line in 5" :key="line" class="page-hold__line"></span>
              </div>
            </div>
            </div>
          </div>
        </Transition>
      </div><!-- /wikid-mainframe -->
      </div><!-- /pane-col -->
      <template v-if="splitPageId">
        <div
          class="split-resize-handle"
          :class="{ active: isSplitResizing }"
          @mousedown.prevent="startSplitResize"
        ></div>
        <SecondaryPane
          :page-id="splitPageId"
          @close="closeSplit"
          @navigate="(id) => { splitPageId = id; }"
        />
      </template>
      </div><!-- /split-container -->
      </div><!-- /content-with-ai-panel -->

      <Transition name="drawer-slide">
        <PageOverlay
          v-if="rowPageOverlayId"
          :page-id="rowPageOverlayId"
          :readonly="!canEditWorkspace"
          :request-delete-confirmation="requestDeleteConfirmation"
          :request-compliance-setup="requestComplianceSetup"
          @close="closeRowPageOverlay"
          @openfull="openRowPageFull"
        />
      </Transition>

      <ComplianceSetupModal
        v-if="complianceSetupRequest"
        v-bind="complianceSetupRequest.options"
        @submit="finishComplianceSetup"
        @cancel="finishComplianceSetup(null)"
      />

      <CreateWorkspaceModal v-if="showCreateWorkspaceModal" @close="showCreateWorkspaceModal = false" />

      <!-- Move to workspace modal -->
      <MoveToWorkspaceModal
        v-if="moveWorkspacePage"
        :page="moveWorkspacePage"
        :workspaces="otherWorkspaces"
        @close="moveWorkspacePage = null"
      />

      <PageHistoryModal
        v-if="historyPageId"
        :page-id="historyPageId"
        :can-restore="canEditPage"
        @restore="restorePageVersion"
        @close="historyPageId = null"
      />
      <ExportModal
        v-if="exportRequest"
        :format="exportRequest.format"
        :root-page-id="exportRequest.rootPageId"
        @close="exportRequest = null"
      />
      <UserMenu
        v-if="showUserMenu"
        @dismiss="toggleUserMenu"
        @settings="openSettingsPopup"
        @logout="handleLogout"
        @create-workspace="openCreateWorkspaceModal"
        @select-workspace="selectWorkspaceFromMenu"
      />
      <SettingsPopup
        v-if="showSettingsPopup"
        :theme-mode-label="themeModeLabel"
        @close="closeSettingsPopup"
        @toggle-theme="toggleThemeMode"
        @export-markdown="exportWorkspaceMarkdown"
      />
      <DeletePageModal
        v-if="deleteModalVisible"
        :page="deleteModalTarget"
        :subtree="deleteModalSubtree"
        @cancel="cancelDeleteModal"
        @confirm="confirmDeleteModal"
      />
      <DuplicatePageModal
        v-if="duplicateRequest"
        :page="duplicateRequest.page"
        :has-plain="duplicateRequest.plain"
        :has-compliance="duplicateRequest.compliance"
        :compliance-off="duplicateRequest.complianceOff"
        @cancel="duplicateRequest = null"
        @confirm="confirmDuplicate"
      />
      <TemplatesModal v-if="showTemplatesModal" @close="showTemplatesModal = false" />
      <SaveTemplateModal
        v-if="saveTemplatePage"
        :page-id="saveTemplatePage.id"
        :page-title="saveTemplatePage.title"
        @close="saveTemplatePage = null"
      />
      <BinModal v-if="showBinModal" @close="closeBin" @restored-parents="expandPages" />
      <SearchDialog v-if="showSearch" @open="openSearchResult" @close="showSearch = false" />
    </main>
  </div>
</template>
