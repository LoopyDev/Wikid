import { computed, defineComponent, Fragment, h, onBeforeUnmount, ref, Teleport } from 'vue';
import PageIcon from './PageIcon.vue';
import { CHEVRON_RIGHT } from '../constants/icons';
import { SIDEBAR_PAGE_TYPE } from '../utils/sidebarDrag';

// The sidebar's page tree: one row per page, with drag-and-drop reordering and the page menu.
export default defineComponent({
  name: 'PageTree',
  props: {
    pages: { type: Array, required: true },
    parentId: { type: String, default: null },
    depth: { type: Number, default: 0 },
    activeId: { type: String, default: null },
    menuOpenFor: { type: [String, null], default: null },
    canEdit: { type: Boolean, default: true },
    isExpanded: { type: Function, required: true },
    toggleExpand: { type: Function, required: true },
    select: { type: Function, required: true },
    toggleMenu: { type: Function, required: true },
    duplicate: { type: Function, required: true },
    rename: { type: Function, required: true },
    moveVisibility: { type: Function, required: true },
    remove: { type: Function, required: true },
    exportHtml: { type: Function, required: false },
    addChild: { type: Function, required: true },
    toggleTree: { type: Function, required: true },
    convertToWiki: { type: Function, required: false },
    openInSplit: { type: Function, required: false },
    openInMoveWorkspace: { type: Function, required: false },
    onReorder: { type: Function, required: false },
    // Called with a page the pointer has rested on, to start loading it before the click
    prefetch: { type: Function, required: false },
    indentStep: { type: Number, default: 16 },
    // Lines joining each page to the one it's in (an account setting)
    showLines: { type: Boolean, default: true },
  },
  setup(props) {
    const suppressClickUntil = ref(0);
    const suppressClickAfterDrag = () => {
      suppressClickUntil.value = Date.now() + 300;
    };
    const shouldSuppressClick = () => Date.now() < suppressClickUntil.value;
    const childrenMap = computed(() => {
      const map = new Map();
      props.pages.forEach((page) => {
        const parentId = page.parentId ?? null;
        if (!map.has(parentId)) {
          map.set(parentId, []);
        }
        map.get(parentId).push(page);
      });
      // keep children ordered by their position so tree reflects reorder immediately
      for (const [key, list] of map.entries()) {
        map.set(
          key,
          [...list].sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
        );
      }
      return map;
    });

    const childrenOf = (parentId) => childrenMap.value.get(parentId ?? null) ?? [];

    const collectDescendants = (rootId) => {
      const stack = [rootId];
      const descendants = [];
      while (stack.length) {
        const currentId = stack.pop();
        const children = childrenOf(currentId);
        children.forEach((child) => {
          descendants.push(child.id);
          stack.push(child.id);
        });
      }
      return descendants;
    };

    const isSubtreeFullyExpanded = (rootId) => {
      const descendants = collectDescendants(rootId);
      return descendants.length > 0 && descendants.every((id) => props.isExpanded(id));
    };

    // The pointer's page, and the top-level page whose branch it's in: the rest of that branch is
    // lit up faintly. It lingers a moment after the pointer leaves, so moving between pages
    // doesn't flicker; one timer for the whole tree, so moving on can't clear the next highlight.
    const hoveredBranch = ref(null);
    let branchClearTimer = null;
    const hoverBranch = (rootId, pageId) => {
      clearTimeout(branchClearTimer);
      hoveredBranch.value = { rootId, pageId };
    };
    const leaveBranch = () => {
      clearTimeout(branchClearTimer);
      branchClearTimer = setTimeout(() => {
        hoveredBranch.value = null;
      }, 300);
    };
    onBeforeUnmount(() => clearTimeout(branchClearTimer));

    // Tree lines (├ └ │) joining each page to the one it's in: for a row `depth` levels in, one
    // column per level above it. `through` lists, for each column but the last, whether the page
    // there has more pages after it, so its line carries on down past this row; the last column is
    // this row's own join, ├ if more pages follow it, └ if it's the last. An open page with pages
    // inside also draws the top of the line down to them (`stem`), from under its icon.
    // Each line runs down from under the icon above: from its middle when there's room, moving
    // towards its left side as the levels close up, so the arm out to the next icon (├─) stays
    // long enough to read as one.
    const ICON_INSET = 6; // the icon's own left edge within its 28px slot
    const treeLines = (depth, through, isLast, stem = false) => {
      if (!props.showLines || (!depth && !stem)) return null;
      const step = props.indentStep;
      const lineOffset = Math.max(9, Math.min(14, step - 8));
      const lineAt = (column) => 6 + column * step + lineOffset;
      const armWidth = Math.max(2, step + ICON_INSET - lineOffset - 1);
      const kinds = depth ? [...through.map((goesOn) => (goesOn ? 'through' : 'none')), isLast ? 'elbow' : 'tee'] : [];
      const lines = kinds.map((kind, column) =>
        h('span', { class: `tree-line tree-line--${kind}`, 'data-line': kind, style: { left: `${lineAt(column)}px`, width: `${armWidth}px` } })
      );
      if (stem) lines.push(h('span', { class: 'tree-line tree-line--stem', style: { left: `${lineAt(depth)}px` } }));
      return h('span', { class: 'tree-lines', 'aria-hidden': 'true' }, lines);
    };

    const renderNode = (page, depth, rootId = page.id, through = [], isLast = true) => {
          const isOpen = props.isExpanded(page.id);
          const children = childrenOf(page.id);
          const subtreeFullyExpanded = isSubtreeFullyExpanded(page.id);
          const treeActionLabel = subtreeFullyExpanded ? 'Collapse all' : 'Expand all';
      const isDragging = ref(false);
      const isDragOver = ref(false);
      const dropMode = ref('none'); // 'above', 'into' or 'below'
      // Where on the row a drop lands: its top quarter above it, its bottom quarter below it (how a
      // page goes last: it could only go above a page, or into it), the rest into it. Below an open
      // page with pages showing in it is into it (its first page is what's below).
      const dropModeAt = (el, clientY) => {
        const rect = el.getBoundingClientRect();
        const ratio = rect.height ? (clientY - rect.top) / rect.height : 0.5;
        if (ratio <= 0.25) return 'above';
        if (ratio >= 0.75 && !(props.isExpanded(page.id) && childrenOf(page.id).length)) return 'below';
        return 'into';
      };
          const handleTreeAction = (event) => {
            event.stopPropagation();
            props.toggleTree(page, props.pages, subtreeFullyExpanded);
          };

      const handleDragStart = (event) => {
        if (!props.canEdit || !props.onReorder) return;
        // (A copy too: dropped into the open page it's linked, not moved; Option-drag on a Mac is a copy)
        event.dataTransfer.effectAllowed = 'copyMove';
        event.dataTransfer.setData('application/json', JSON.stringify({ id: page.id, parentId: page.parentId ?? null }));
        // Dropped into the open page, it's linked there (editorInputHandlers.js). Only under Wikid's own
        // type: as text, the browser would drop it into any text box (the search, a table cell)
        event.dataTransfer.setData(SIDEBAR_PAGE_TYPE, JSON.stringify({ id: page.id, title: page.title || '', workspaceId: page.workspaceId ?? null }));
        isDragging.value = true;
    };

      const handleDragEnd = () => {
        isDragging.value = false;
        isDragOver.value = false;
        if (typeof document !== 'undefined') {
          document.querySelectorAll('.drag-over').forEach((el) => {
            el.classList.remove('drag-over');
            el.removeAttribute('data-dragover');
            el.removeAttribute('data-drop-mode');
          });
        }
      };

      const handleDragOver = (event) => {
        if (!props.onReorder || !props.canEdit) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        isDragOver.value = true;
        if (event.currentTarget) {
          event.currentTarget.classList.add('drag-over');
          event.currentTarget.setAttribute('data-dragover', 'true');
          const nextMode = dropModeAt(event.currentTarget, event.clientY);
          dropMode.value = nextMode;
          event.currentTarget.setAttribute('data-drop-mode', nextMode);
        }
      };

      const clearDragVisual = (targetEl) => {
        if (targetEl?.classList) {
          targetEl.classList.remove('drag-over');
        }
        if (targetEl?.removeAttribute) {
          targetEl.removeAttribute('data-dragover');
          targetEl.removeAttribute('data-drop-mode');
        }
      };

      const handleDragLeave = (event) => {
        isDragOver.value = false;
        dropMode.value = 'none';
        clearDragVisual(event?.currentTarget);
      };

      const handleDrop = (event) => {
        if (!props.onReorder || !props.canEdit) return;
        event.preventDefault();
        // Recompute mode on drop in case dragleave fired before drop
        const el = event.currentTarget;
        if (el) {
          const nextMode = dropModeAt(el, event.clientY);
          dropMode.value = nextMode;
          el.setAttribute('data-drop-mode', nextMode);
        }
        try {
          const data = JSON.parse(event.dataTransfer.getData('application/json'));
        if (data?.id && data.id !== page.id) {
          props.onReorder({
            draggedId: data.id,
            targetId: page.id,
            targetParentId: page.parentId ?? null,
            dropMode: ['into', 'below'].includes(dropMode.value) ? dropMode.value : 'above',
          });
        }
        } catch {
          // ignore malformed drops
        }
        suppressClickAfterDrag();
        isDragOver.value = false;
        dropMode.value = 'none';
        clearDragVisual(event?.currentTarget);
      };

      const row = h(
        'div',
        {
          class: ['sidebar__item', {
            active: page.id === props.activeId,
            'menu-open': props.menuOpenFor === page.id,
            'tree-hovered': hoveredBranch.value?.rootId === rootId && hoveredBranch.value.pageId !== page.id,
          }],
          'data-depth': depth,
          'data-dragging': isDragging.value ? 'true' : 'false',
          'data-dragover': isDragOver.value ? 'true' : 'false',
          'data-drop-mode': dropMode.value,
          onClick: () => {
            if (shouldSuppressClick()) return;
            props.select(page);
          },
          style: { '--sidebar-item-indent': `${depth * props.indentStep}px` },
          draggable: !!props.onReorder,
          ...(props.canEdit ? {} : { draggable: false }),
          onDragstart: handleDragStart,
          onDragend: handleDragEnd,
          onDragover: handleDragOver,
          onDragleave: handleDragLeave,
          onDrop: handleDrop,
          onMouseenter: (e) => {
            const itemEl = e.currentTarget;
            // Only once the pointer rests here, so sweeping down the sidebar doesn't load every page
            clearTimeout(itemEl._prefetchTimer);
            if (props.prefetch && page.id !== props.activeId) {
              itemEl._prefetchTimer = setTimeout(() => props.prefetch(page), 150);
            }
            hoverBranch(rootId, page.id);
          },
          onMouseleave: (e) => {
            clearTimeout(e.currentTarget._prefetchTimer);
            leaveBranch();
          },
        },
        [
          treeLines(depth, through, isLast, isOpen),
          h(
            'div',
            { class: 'page-icon-slot' },
            [
              h(PageIcon, { class: 'page-icon', icon: page.icon, fallback: '📄', 'aria-hidden': 'true' }),
            h(
              'button',
              {
                class: ['page-chevron', { open: isOpen }],
                onClick: (e) => {
                  e.stopPropagation();
                  props.toggleExpand(page.id);
                },
              },
              h(
                'svg',
                {
                  class: 'chevron-icon',
                  viewBox: '0 0 16 16',
                  width: 16,
                  height: 16,
                  fill: 'currentColor',
                  'aria-hidden': 'true',
                },
                [h('path', { 'fill-rule': 'evenodd', d: CHEVRON_RIGHT })]
              )
            ),
          ]),
          h('div', { class: 'sidebar__title' }, page.title || 'Untitled page'),
          props.canEdit
            ? h('div', { class: 'page-actions' }, [
                h('button', {
                  class: 'page-add-btn',
                  onClick: (e) => {
                    e.stopPropagation();
                    props.addChild(page);
                    e.currentTarget?.blur?.();
                  },
                }, '+'),
                h('div', { class: 'page-menu-wrapper', 'data-menu-for': page.id }, [
                  h('button', {
                    class: 'page-menu-btn',
                    onClick: (e) => {
                      e.stopPropagation();
                      props.toggleMenu(page.id);
                      e.currentTarget?.blur?.();
                    },
                  }, '...'),
                  // Drawn on <body>, next to the button: the sidebar scrolls, so it would clip the menu.
                  props.menuOpenFor === page.id
                    ? h(Teleport, { to: 'body' }, h('div', {
                        class: 'page-menu context-menu',
                        onVnodeMounted(vnode) {
                          const el = vnode.el;
                          const button = document.querySelector(`.page-menu-wrapper[data-menu-for="${page.id}"]`);
                          if (!el || !button) return;
                          const anchor = button.getBoundingClientRect();
                          const menu = el.getBoundingClientRect();
                          const margin = 8;
                          const left = Math.min(anchor.right + 6, window.innerWidth - menu.width - margin);
                          const top = Math.min(anchor.bottom + margin, window.innerHeight - menu.height - margin);
                          el.style.left = `${Math.max(margin, left)}px`;
                          el.style.top = `${Math.max(margin, top)}px`;
                        },
                      }, [
                        h('button', { type: 'button', class: 'context-menu__item', onClick: (e) => { e.stopPropagation(); props.duplicate(page); } }, 'Duplicate'),
                        h('button', { type: 'button', class: 'context-menu__item', onClick: (e) => { e.stopPropagation(); props.rename(page); } }, 'Rename'),
                        props.openInSplit
                          ? h('button', { type: 'button', class: 'context-menu__item', onClick: (e) => { e.stopPropagation(); props.openInSplit(page.id); props.toggleMenu(null); } }, 'Open in split')
                          : null,
                        props.openInMoveWorkspace
                          ? h('button', { type: 'button', class: 'context-menu__item', onClick: (e) => { e.stopPropagation(); props.openInMoveWorkspace(page); props.toggleMenu(null); } }, 'Move to workspace…')
                          : null,
                        props.convertToWiki && page.kind !== 'DATABASE' && page.kind !== 'DASHBOARD' && !page.isHidden && page.wikiHomeId !== page.id
                          ? h('button', { type: 'button', class: 'context-menu__item', onClick: (e) => { e.stopPropagation(); props.convertToWiki(page); } }, 'Turn into wiki')
                          : null,
                        h(
                          'button',
                          {
                            type: 'button',
                            class: 'context-menu__item',
                            onClick: (e) => {
                              e.stopPropagation();
                              props.moveVisibility(page);
                            },
                          },
                          page.visibility === 'PRIVATE' ? 'Move to public' : 'Move to private'
                        ),
                        h('button', { type: 'button', class: 'context-menu__item', onClick: (e) => { e.stopPropagation(); props.exportHtml(page); } }, 'Export'),
                        h('button', { type: 'button', class: 'context-menu__item', onClick: (e) => { e.stopPropagation(); props.remove(page); } }, 'Delete'),
                        h('button', { type: 'button', class: 'context-menu__item', onClick: handleTreeAction }, treeActionLabel),
                      ]))
                    : null,
                ]),
              ])
            : null,
        ]
      );

      // A top-level page draws no line of its own (nothing above it to join)
      const childThrough = depth ? [...through, !isLast] : [];
      const childrenNodes = isOpen
        ? children.length
          ? children.map((child, index) => renderNode(child, depth + 1, rootId, childThrough, index === children.length - 1))
          : [
              h('div', { class: 'page-empty', style: { '--sidebar-item-indent': `${(depth + 1) * props.indentStep}px` } }, [
                treeLines(depth + 1, childThrough, true),
                'No pages inside',
              ]),
            ]
        : [];

      return h(Fragment, null, [row, ...childrenNodes]);
    };

    return () => childrenOf(props.parentId).map((page) => renderNode(page, props.depth));
  },
});
