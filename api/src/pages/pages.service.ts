import { Injectable, BadRequestException, NotFoundException, ForbiddenException, ConflictException } from '@nestjs/common';
import { Prisma, BlockType, WorkspaceRole, type Page, DatabaseFieldType, PageKind, PageVisibility, PageSetupStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEditorContent } from './editor-doc.util';
import { withoutBlockIds } from './block-id.util';
import { deleteDatabasesWithContents } from '../utils/delete-databases.util';
import { isUuid } from '../utils/uuid.util';
import { PageAccessService } from './page-access.service';
import { DatabaseSetupService } from './database-setup.service';
import { CollabSyncService } from './collab-sync.service';
import { WikiService } from './wiki.service';
import { PageContentService } from './page-content.service';
import { SettingsService } from '../settings/settings.service';
import { DatabaseCopyService } from './database-copy.service';
import { normalizeDashboardLayout, remapDashboardDatabases } from './dashboard-layout.util';
import { MAX_LISTED_IDS, POSITION_INCREMENT, canEdit, normalizePageTitle, canReadOthersPrivatePages } from './pages.shared';

// Pages: listing, reading, editing, edit locks, visibility, moving, reordering, setup,
// bin and permanent delete, and the legacy blocks API.
@Injectable()
export class PagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PageAccessService,
    private readonly databaseSetup: DatabaseSetupService,
    private readonly collabSync: CollabSyncService,
    private readonly wiki: WikiService,
    private readonly pageContent: PageContentService,
    private readonly settings: SettingsService,
    private readonly databaseCopy: DatabaseCopyService,
  ) {}

  private locks = new Map<string, { userId: string; userName: string; expires: number }>();
  private readonly LOCK_TTL_MS = 2 * 60 * 1000; // 2 minutes

  private readonly MIN_GAP = new Prisma.Decimal('0.0001');

  clearLocks() {
    this.locks.clear();
  }

  private cleanupLocks() {
    const now = Date.now();
    for (const [pageId, lock] of this.locks.entries()) {
      if (lock.expires <= now) {
        this.locks.delete(pageId);
      }
    }
  }

  private claimLock(pageId: string, userId?: string, userName?: string) {
    this.cleanupLocks();
    const now = Date.now();
    const safeUserId = userId || 'unknown';
    const safeUserName = userName || 'Someone';
    const existing = this.locks.get(pageId);
    if (existing && existing.expires > now) {
      // If the same display name is trying to claim, allow takeover to avoid stale-lock UX in dev/demo.
      if (existing.userId !== safeUserId && existing.userName !== safeUserName) {
        return existing;
      }
    }
    const next = { userId: safeUserId, userName: safeUserName, expires: now + this.LOCK_TTL_MS };
    this.locks.set(pageId, next);
    return next;
  }

  private async nextPosition(workspaceId: string, parentId: string | null) {
    const last = await this.prisma.page.findFirst({
      where: { workspaceId, parentId },
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    if (!last?.position) return POSITION_INCREMENT;
    return last.position.plus(POSITION_INCREMENT);
  }

  // The workspace's pages for its sidebar, without their content (each page's own request has that:
  // with it, the list ran to megabytes, fetched again on every live change). `ids`: only these, for
  // catching up with a live change.
  async listPages(params: { workspaceId?: string; userId?: string; userName?: string; includeDeleted?: boolean; state?: string; includeTemplates?: boolean; ids?: string[] }) {
    const { workspaceId, userId, userName, includeDeleted, state, includeTemplates } = params;
    const ids = params.ids;
    if (ids && (!ids.length || ids.length > MAX_LISTED_IDS || !ids.every((id) => isUuid(id)))) {
      throw new BadRequestException(`ids must be 1 to ${MAX_LISTED_IDS} page ids`);
    }
    if (!userId) {
      throw new BadRequestException('userId is required');
    }
    const targetKey = workspaceId || `personal-${userId}`;
    const workspace = await this.access.resolveWorkspaceByKeyOrId(targetKey, userId, userName);
    const membership = await this.access.requireMembership(userId, workspace.id);
    const isAdmin = canReadOthersPrivatePages(userId);

    const onlyBin = state === 'bin';
    const visibilityFilter = isAdmin
      ? {}
      : membership.role === WorkspaceRole.VIEWER
        ? { visibility: PageVisibility.PUBLIC }
        : {
            OR: [
              { visibility: PageVisibility.PUBLIC },
              { visibility: PageVisibility.PRIVATE, authorId: userId },
            ],
          };
    const pages = await this.prisma.page.findMany({
      where: {
        workspaceId: workspace.id,
        ...(includeDeleted || onlyBin ? {} : { isDeleted: false }),
        ...(onlyBin ? { isDeleted: true } : {}),
        // Templates have their own list (the web app asks for them too, and keeps them out of its
        // page tree); a deleted one is in the Bin with the rest
        ...(onlyBin || includeTemplates ? {} : { isTemplate: false }),
        ...(ids ? { id: { in: ids } } : {}),
        ...visibilityFilter,
      },
      // (Nor a dashboard's layout: only the open page needs it, and getPage has it)
      omit: { content: true, dashboard: true },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
    const databasePageIds = pages.filter((page) => page.kind === PageKind.DATABASE).map((page) => page.id);
    if (!databasePageIds.length) return pages;
    const databases = await this.prisma.database.findMany({
      where: { pageId: { in: databasePageIds } },
      select: { pageId: true, complianceMode: true },
    });
    const complianceByPageId = new Map(databases.map((entry) => [entry.pageId, entry.complianceMode]));
    return pages.map((page) =>
      page.kind === PageKind.DATABASE
        ? { ...page, databaseComplianceMode: complianceByPageId.get(page.id) ?? false }
        : page
    );
  }

  async getPage(id: string, user?: { userId?: string; userName?: string }) {
    await this.access.requirePageAccess(id, user);
    const page = await this.prisma.page.findUniqueOrThrow({ where: { id } });
    const lock = this.claimLock(id, user?.userId, user?.userName);
    return {
      ...page,
      content: normalizeEditorContent(page.content),
      lockedBy: lock.userId,
      lockedByName: lock.userName,
    };
  }

  /** Saves a dashboard page's layout (the last save wins; see dashboard-layout.util.ts). */
  async updateDashboard(id: string, layout: unknown, user?: { userId?: string; userName?: string }) {
    const { page } = await this.access.requirePageAccess(id, user, { requireWrite: true });
    if (page.kind !== PageKind.DASHBOARD) throw new BadRequestException('Only a dashboard page has a layout');
    const dashboard = normalizeDashboardLayout(layout);
    const updated = await this.prisma.page.update({
      where: { id },
      data: { dashboard: dashboard as unknown as Prisma.InputJsonValue },
      select: { id: true, dashboard: true, updatedAt: true },
    });
    // Others with it open reload it
    this.collabSync.announcePagesChanged(page.workspaceId, [id]);
    return updated;
  }

  async updatePageContent(id: string, content: Prisma.InputJsonValue, user?: { userId?: string; userName?: string }) {
    await this.access.requirePageAccess(id, user, { requireWrite: true });
    const lock = this.claimLock(id, user?.userId, user?.userName);
    const now = Date.now();
    if (lock.userId !== (user?.userId || 'unknown') && lock.expires > now) {
      throw new ConflictException(`Page is currently being edited by ${lock.userName}`);
    }
    // refresh lock to extend editing session
    this.claimLock(id, user?.userId, user?.userName);
    // Into the live document too, if the page has one: written only to the stored copy, it was
    // lost the next time the live document was saved
    const normalized = normalizeEditorContent(content);
    await this.pageContent.replaceContent(id, normalized.content, user ?? {});
    return this.prisma.page.findUniqueOrThrow({ where: { id } });
  }

  // Deletes pages for good, with their blocks, databases and live-editing documents.
  // Pass whole subtrees: a page whose children survive can't be deleted. Callers check permissions.
  async removePages(tx: Prisma.TransactionClient, ids: string[]) {
    if (!ids.length) return { count: 0 };
    const pages = await tx.page.findMany({ where: { id: { in: ids } }, select: { id: true, workspaceId: true } });
    const docNames = pages.flatMap((page) => [`ws:${page.workspaceId}:${page.id}`, `ws:${page.workspaceId}:db:${page.id}`]);
    if (docNames.length) {
      await tx.collabDoc.deleteMany({ where: { documentName: { in: docNames } } });
    }
    const databases = await tx.database.findMany({ where: { pageId: { in: ids } }, select: { id: true } });
    await deleteDatabasesWithContents(tx, databases.map((db) => db.id));
    // Rows elsewhere (row pages, wiki rows) that open one of these pages lose the link.
    await tx.databaseRow.updateMany({ where: { pageId: { in: ids } }, data: { pageId: null } });
    await tx.block.deleteMany({ where: { pageId: { in: ids } } });
    return tx.page.deleteMany({ where: { id: { in: ids } } });
  }

  // rename: a rename made from outside the page (the sidebar), put into its live document so everyone
  // with it open sees it, and their next title edit builds on it rather than putting the old one back.
  // Not for the page's own title saves: those come from its live document, typed there.
  async updatePage(id: string, data: { title?: string; icon?: string; fullWidth?: boolean; rename?: boolean }, user?: { userId?: string; userName?: string }) {
    const { page } = await this.access.requirePageAccess(id, user, { requireWrite: true });
    if (data.rename && typeof data.title === 'string' && page.kind === PageKind.DOC) {
      // Best done, but the rename stands without it (the stored title, below, is the page's title)
      await this.pageContent.replaceTitle(id, data.title, user ?? {}).catch((err) => {
        console.warn('Rename: live title not updated', { pageId: id, error: err });
      });
    }
    const updateData: Prisma.PageUpdateInput = {};
    if (typeof data.title === 'string') {
      updateData.title = data.title;
    }
    if (typeof data.icon === 'string') {
      updateData.icon = data.icon;
    }
    if (typeof data.fullWidth === 'boolean') {
      updateData.fullWidth = data.fullWidth;
    }
    const updated = await this.prisma.page.update({
      where: { id },
      data: updateData,
    });
    if (typeof data.title === 'string') {
      const row = await this.prisma.databaseRow.findFirst({
        where: { pageId: id },
        select: { id: true, databaseId: true, data: true },
      });
      if (row) {
        const titleFieldId = await this.databaseSetup.resolveDatabaseTitleFieldId(row.databaseId);
        if (titleFieldId) {
          const rowData = row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? { ...(row.data as any) } : {};
          rowData[titleFieldId] = normalizePageTitle(data.title);
          await this.prisma.databaseRow.update({
            where: { id: row.id },
            data: { data: rowData },
          });
        }
      }
      await this.collabSync.updateCollabTitleForPage(
        { id: updated.id, workspaceId: updated.workspaceId, kind: updated.kind },
        updated.title
      );
    }
    this.collabSync.announcePagesChanged(updated.workspaceId, [id]);
    return updated;
  }

  /** A page among these that isn't this person's: someone else's, or one with no author. */
  private notOwnPage(ids: string[], userId: string | undefined, where: Prisma.PageWhereInput = {}) {
    return this.prisma.page.findFirst({
      where: { id: { in: ids }, ...where, OR: [{ authorId: null }, { NOT: { authorId: userId || '' } }] },
      select: { id: true },
    });
  }

  async updatePageVisibility(id: string, visibility: PageVisibility, user?: { userId?: string; userName?: string }) {
    const target =
      visibility && Object.values(PageVisibility).includes(visibility) ? (visibility as PageVisibility) : null;
    if (!target) {
      throw new BadRequestException('visibility is required');
    }
    const { page, membership } = await this.access.requirePageAccess(id, user, { requireWrite: true });
    const descendantIds = await this.access.collectDescendantIds(id);
    const idsToUpdate = [id, ...descendantIds];
    // Making pages private takes them away from everyone else: an editor only their own pages (the
    // page and every page under it); the workspace's owner any of them
    if (
      target === PageVisibility.PRIVATE &&
      membership.role !== WorkspaceRole.OWNER &&
      (await this.notOwnPage(idsToUpdate, user?.userId, { visibility: { not: PageVisibility.PRIVATE } }))
    ) {
      throw new ForbiddenException("Only a page's author or the workspace's owner can make it private");
    }
    const forbiddenPrivate = await this.notOwnPage(idsToUpdate, user?.userId, { visibility: PageVisibility.PRIVATE });
    if (forbiddenPrivate) {
      throw new ForbiddenException('Cannot move private pages you do not own');
    }
    const updateData: Prisma.PageUncheckedUpdateManyInput = { visibility: target };
    if (target === PageVisibility.PRIVATE) {
      if (!user?.userId) {
        throw new BadRequestException('userId is required');
      }
      updateData.authorId = user.userId;
    }
    await this.prisma.page.updateMany({
      where: { id: { in: idsToUpdate } },
      data: updateData,
    });
    let updatedPage = await this.prisma.page.findUnique({
      where: { id },
      select: { id: true, parentId: true, position: true, visibility: true, authorId: true },
    });
    if (page.parentId) {
      const parent = await this.prisma.page.findUnique({
        where: { id: page.parentId },
        select: { id: true, visibility: true, isDeleted: true },
      });
      if (parent && !parent.isDeleted && parent.visibility !== target) {
        const position = await this.nextPosition(page.workspaceId, null);
        updatedPage = await this.prisma.page.update({
          where: { id },
          data: { parentId: null, position },
          select: { id: true, parentId: true, position: true, visibility: true, authorId: true },
        });
      }
    }
    this.collabSync.announcePagesChanged(page.workspaceId, idsToUpdate, undefined, { everyone: true });
    return { page: updatedPage, updatedIds: idsToUpdate };
  }

  async movePageToWorkspace(
    pageId: string,
    targetWorkspaceId: string,
    user?: { userId?: string; userName?: string },
  ) {
    if (!isUuid(targetWorkspaceId)) throw new BadRequestException('Invalid targetWorkspaceId');
    const { page, membership } = await this.access.requirePageAccess(pageId, user, { requireWrite: true });
    if (page.workspaceId === targetWorkspaceId) {
      throw new BadRequestException('Page is already in that workspace');
    }
    const userId = user?.userId!;
    const targetMembership = await this.access.requireMembership(userId, targetWorkspaceId);
    if (!canEdit(targetMembership.role)) {
      throw new ForbiddenException('Editor access required in the target workspace');
    }
    const descendantIds = await this.access.collectDescendantIds(pageId);
    const idsToMove = [pageId, ...descendantIds];
    // Someone else's private page under it stays where it is (as when deleting)
    if (await this.notOwnPage(idsToMove, userId, { visibility: PageVisibility.PRIVATE })) {
      throw new ForbiddenException('Cannot move private pages you do not own');
    }
    // Taking pages out of the workspace: an editor only their own (the page and every page under
    // it); the workspace's owner any of them
    if (membership.role !== WorkspaceRole.OWNER && (await this.notOwnPage(idsToMove, userId))) {
      throw new ForbiddenException("Only a page's author or the workspace's owner can move it to another workspace");
    }
    const newPosition = await this.nextPosition(targetWorkspaceId, null);
    await this.pageContent.moveLiveDocuments(idsToMove, page.workspaceId, targetWorkspaceId);
    await this.prisma.page.updateMany({
      where: { id: { in: idsToMove } },
      data: { workspaceId: targetWorkspaceId },
    });
    const updatedPage = await this.prisma.page.update({
      where: { id: pageId },
      data: { parentId: null, position: newPosition },
      select: {
        id: true, workspaceId: true, parentId: true, position: true,
        title: true, visibility: true, kind: true, icon: true, isDeleted: true, isHidden: true,
        setupStatus: true, wikiHomeId: true, wikiConfig: true,
      },
    });
    this.collabSync.announcePagesChanged(page.workspaceId, idsToMove);
    this.collabSync.announcePagesChanged(targetWorkspaceId, idsToMove);
    return { page: updatedPage, movedIds: idsToMove };
  }

  async listBlocksForPage(pageId: string, user?: { userId?: string; userName?: string }) {
    await this.access.requirePageAccess(pageId, user);
    return this.prisma.block.findMany({
      where: { pageId },
      orderBy: { position: 'asc' },
    });
  }

  async createBlock(
    pageId: string,
    payload: { type?: BlockType; content?: string; props?: Prisma.InputJsonValue; position?: Prisma.Decimal },
    user?: { userId?: string; userName?: string }
  ) {
    await this.access.requirePageAccess(pageId, user, { requireWrite: true });
    // place new block at the end if no position provided
    let position = payload.position;
    if (!position) {
      const last = await this.prisma.block.findFirst({
        where: { pageId },
        orderBy: { position: 'desc' },
        select: { position: true },
      });
      position = last?.position ? last.position.plus(new Prisma.Decimal(1)) : new Prisma.Decimal(1);
    }

    return this.prisma.block.create({
      data: {
        pageId,
        type: payload.type ?? BlockType.TEXT,
        content: payload.content ?? '',
        props: payload.props ?? {},
        position,
      },
    });
  }

  async updateBlock(id: string, data: Partial<Prisma.BlockUpdateInput>, user?: { userId?: string; userName?: string }) {
    const block = await this.prisma.block.findUnique({ where: { id }, select: { pageId: true } });
    if (!block) throw new NotFoundException('Block not found');
    await this.access.requirePageAccess(block.pageId, user, { requireWrite: true });
    return this.prisma.block.update({
      where: { id },
      data,
    });
  }

  async createPage(body: {
    workspaceId?: string;
    title?: string;
    userId?: string;
    userName?: string;
    parentId?: string;
    kind?: PageKind;
    visibility?: PageVisibility;
    setupStatus?: PageSetupStatus;
    complianceMode?: boolean;
    database?: {
      fields?: Array<{ name?: string; type?: DatabaseFieldType; options?: Prisma.JsonValue; position?: number | string }>;
      workflow?: Prisma.InputJsonValue;
      template?: string;
    };
    // Set by page templates: the page made whole at once, so it never shows half-made
    isTemplate?: boolean;
    icon?: string | null;
    content?: unknown;
    fullWidth?: boolean;
    // A dashboard's layout (checked); a dashboard without one starts empty
    dashboard?: unknown;
  }) {
    if (!body.workspaceId) {
      throw new BadRequestException('workspaceId is required');
    }
    if (!body.userId) {
      throw new BadRequestException('userId is required');
    }
    const workspace = await this.access.resolveWorkspaceByKeyOrId(body.workspaceId, body.userId, body.userName);
    const membership = await this.access.requireMembership(body.userId, workspace.id);
    if (!canEdit(membership.role)) {
      throw new ForbiddenException('Forbidden: editor access required');
    }
    // (Before anything's made: an alpha feature, the admin's to turn on. Only when a compliance
    // database is being made, not a page that ignores the flag)
    if (body.complianceMode === true && body.kind === PageKind.DATABASE && (body.setupStatus ?? PageSetupStatus.COMPLETE) === PageSetupStatus.COMPLETE) {
      await this.settings.assertComplianceAvailable();
    }
    const parentId = body.parentId ?? null;
    const position = await this.nextPosition(workspace.id, parentId);
    const kind: PageKind = body.kind && Object.values(PageKind).includes(body.kind) ? body.kind : PageKind.DOC;
    const dashboard = kind === PageKind.DASHBOARD ? normalizeDashboardLayout(body.dashboard ?? { tiles: [] }) : undefined;
    let visibility: PageVisibility = body.visibility && Object.values(PageVisibility).includes(body.visibility) ? body.visibility : PageVisibility.PUBLIC;
    const setupStatus: PageSetupStatus =
      body.setupStatus && Object.values(PageSetupStatus).includes(body.setupStatus) ? body.setupStatus : PageSetupStatus.COMPLETE;
    let wikiHomeId: string | null = null;
    if (parentId) {
      const parent = await this.access.requirePageAccess(parentId, { userId: body.userId, userName: body.userName }, { requireWrite: true });
      if (parent.page.workspaceId !== workspace.id) {
        throw new BadRequestException('parent does not exist in workspace');
      }
      visibility = parent.page.visibility;
      wikiHomeId = parent.page.wikiHomeId ?? null;
      // A subpage of a template is part of it
      if (parent.page.isTemplate) body = { ...body, isTemplate: true };
    }
    if (visibility === PageVisibility.PRIVATE && !body.userId) {
      throw new BadRequestException('Private pages require an author');
    }
    const page = await this.prisma.page.create({
      data: {
        workspaceId: workspace.id,
        title: body.title || '',
        content: normalizeEditorContent(body.content ?? null),
        icon: body.icon ?? null,
        isTemplate: body.isTemplate === true,
        fullWidth: body.fullWidth === true,
        ...(dashboard ? { dashboard: dashboard as unknown as Prisma.InputJsonValue } : {}),
        parentId,
        position,
        kind,
        visibility,
        setupStatus,
        authorId: body.userId,
        wikiHomeId,
      },
    });
    const complianceMode = typeof body.complianceMode === 'boolean' ? body.complianceMode : undefined;
    if (kind === PageKind.DATABASE && setupStatus === PageSetupStatus.COMPLETE) {
      const setupConfig = this.databaseSetup.resolveDatabaseSetupConfig(body.database);
      await this.databaseSetup.createDatabaseForPage(
        page.id,
        workspace.id,
        { complianceMode, fields: setupConfig.fields, workflowConfig: setupConfig.workflowConfig },
        { userId: body.userId, userName: body.userName }
      );
    }
    if (page.wikiHomeId) {
      await this.wiki.ensureWikiRowForPage(page);
    }
    this.collabSync.announcePagesChanged(workspace.id, [page.id, parentId]);
    if (page.kind === PageKind.DATABASE) {
      return { ...page, databaseComplianceMode: typeof complianceMode === 'boolean' ? complianceMode : false };
    }
    return page;
  }

  /**
   * A new page that hasn't chosen its type yet, made a document page from a template at once:
   * its title, icon and content. Its subpages are made by the caller.
   */
  async fillNewPage(id: string, data: { title: string; icon: string | null; content: unknown; fullWidth?: boolean }, user?: { userId?: string; userName?: string }) {
    const { page } = await this.access.requirePageAccess(id, user, { requireWrite: true });
    if (page.setupStatus !== PageSetupStatus.PENDING || page.isTemplate) {
      throw new ConflictException('Only a new page can be made from a template');
    }
    const updated = await this.prisma.page.update({
      where: { id },
      data: {
        title: data.title,
        icon: data.icon,
        content: normalizeEditorContent(data.content ?? null),
        fullWidth: data.fullWidth === true,
        kind: PageKind.DOC,
        setupStatus: PageSetupStatus.COMPLETE,
      },
    });
    this.collabSync.announcePagesChanged(updated.workspaceId, [id]);
    return updated;
  }

  async updatePageSetup(
    id: string,
    payload: {
      kind?: PageKind;
      setupStatus?: PageSetupStatus;
      // The title as typed: while setup was pending it went into the page's live document, which a
      // database or dashboard doesn't keep, so it comes with the choice
      title?: string;
      complianceMode?: boolean;
      database?: {
        fields?: Array<{ name?: string; type?: DatabaseFieldType; options?: Prisma.JsonValue; position?: number | string }>;
        workflow?: Prisma.InputJsonValue;
        template?: string;
      };
    },
    user?: { userId?: string; userName?: string }
  ) {
    const { page } = await this.access.requirePageAccess(id, user, { requireWrite: true });
    const nextKind = payload.kind && Object.values(PageKind).includes(payload.kind) ? payload.kind : undefined;
    const nextStatus =
      payload.setupStatus && Object.values(PageSetupStatus).includes(payload.setupStatus) ? payload.setupStatus : undefined;
    const nextComplianceMode = typeof payload.complianceMode === 'boolean' ? payload.complianceMode : undefined;
    const setupConfig = this.databaseSetup.resolveDatabaseSetupConfig(payload.database);

    if (!nextKind && !nextStatus && nextComplianceMode === undefined) {
      throw new BadRequestException('kind, setupStatus, or complianceMode is required');
    }
    // Into compliance mode only while the admin has it on (a database already in it stays so), when
    // it leaves a database
    if (nextComplianceMode === true && (nextKind ?? page.kind) === PageKind.DATABASE) {
      const existing = await this.prisma.database.findUnique({ where: { pageId: page.id }, select: { complianceMode: true } });
      if (!existing?.complianceMode) await this.settings.assertComplianceAvailable();
    }

    if (page.setupStatus === PageSetupStatus.COMPLETE) {
      if ((nextStatus && nextStatus !== PageSetupStatus.COMPLETE) || (nextKind && nextKind !== page.kind)) {
        throw new ConflictException('Setup already completed');
      }
    }

    const updateData: Prisma.PageUpdateInput = {};
    if (nextStatus) {
      updateData.setupStatus = nextStatus;
    }
    if (typeof payload.title === 'string' && page.setupStatus === PageSetupStatus.PENDING) {
      updateData.title = normalizePageTitle(payload.title);
    }
    if (nextKind) {
      updateData.kind = nextKind;
    }

    if (nextKind && nextKind !== page.kind) {
      if (page.setupStatus !== PageSetupStatus.PENDING) {
        throw new ConflictException('Page type can only be changed while setup is pending');
      }
      if (nextKind === PageKind.DATABASE) {
        const existing = await this.prisma.database.findUnique({ where: { pageId: page.id }, select: { id: true } });
        if (!existing) {
          await this.databaseSetup.createDatabaseForPage(page.id, page.workspaceId, {
            complianceMode: nextComplianceMode ?? false,
            fields: setupConfig.fields,
            workflowConfig: setupConfig.workflowConfig,
          }, user);
        } else if (nextComplianceMode !== undefined) {
          await this.prisma.database.update({
            where: { id: existing.id },
            data: { complianceMode: nextComplianceMode },
          });
        }
      } else if (page.kind === PageKind.DATABASE) {
        // Leaving a database (for a page or a dashboard): its table goes
        const database = await this.prisma.database.findUnique({ where: { pageId: page.id }, select: { id: true } });
        if (database) {
          await this.prisma.$transaction((tx) => deleteDatabasesWithContents(tx, [database.id]));
        }
      }
    }

    const completing = nextStatus === PageSetupStatus.COMPLETE && page.setupStatus !== PageSetupStatus.COMPLETE;
    const finalKind = nextKind || page.kind;
    // A page made a dashboard starts with no tiles
    if (nextKind === PageKind.DASHBOARD && page.kind !== PageKind.DASHBOARD) updateData.dashboard = { tiles: [] };
    if (completing && finalKind === PageKind.DATABASE) {
      const existing = await this.prisma.database.findUnique({ where: { pageId: page.id }, select: { id: true } });
      if (!existing) {
        await this.databaseSetup.createDatabaseForPage(page.id, page.workspaceId, {
          complianceMode: nextComplianceMode ?? false,
          fields: setupConfig.fields,
          workflowConfig: setupConfig.workflowConfig,
        }, user);
      } else if (nextComplianceMode !== undefined) {
        await this.prisma.database.update({
          where: { id: existing.id },
          data: { complianceMode: nextComplianceMode },
        });
      }
    }

    if (nextComplianceMode !== undefined && finalKind === PageKind.DATABASE && !completing && !nextKind) {
      const existing = await this.prisma.database.findUnique({ where: { pageId: page.id }, select: { id: true } });
      if (existing) {
        await this.prisma.database.update({
          where: { id: existing.id },
          data: { complianceMode: nextComplianceMode },
        });
      }
    }

    const updated = await this.prisma.page.update({
      where: { id },
      data: updateData,
    });
    this.collabSync.announcePagesChanged(updated.workspaceId, [id]);
    if (updated.kind === PageKind.DATABASE) {
      const database = await this.prisma.database.findUnique({
        where: { pageId: updated.id },
        select: { complianceMode: true },
      });
      return { ...updated, databaseComplianceMode: database?.complianceMode ?? false };
    }
    return updated;
  }

  /**
   * A copy of a page next to it: what it has now (its live document, not the stored copy, which can
   * be minutes behind), its icon and width, and its subpages (those this person can see), each with
   * block ids of its own. A database in it is copied with its columns, views and forms and, unless
   * options.rows is false, its rows (each with its page). A compliance database is copied without
   * its records either way.
   */
  async duplicatePage(id: string, user?: { userId?: string; userName?: string }, options: { rows?: boolean } = {}) {
    await this.access.requirePageAccess(id, user, { requireWrite: true });
    const page = await this.prisma.page.findUniqueOrThrow({ where: { id } });
    // Only the subpages this person can see (not someone else's private ones)
    const subpagesOf = async (parentId: string, hidden = false) =>
      (
        await this.prisma.page.findMany({
          where: { parentId, isDeleted: false, ...(hidden ? {} : { isHidden: false }) },
          orderBy: { position: 'asc' },
        })
      ).filter((subpage) => subpage.visibility !== PageVisibility.PRIVATE || subpage.authorId === user?.userId);
    // A compliance database in what's copied can only be copied while they can be made: refused
    // before anything's copied, saying why. (What's copied: the pages seen, and their rows' pages)
    const inCopy: string[] = [];
    for (const queue = [page]; queue.length; ) {
      const next = queue.pop()!;
      inCopy.push(next.id);
      queue.push(...(await subpagesOf(next.id, true)));
    }
    const compliance = await this.prisma.database.count({ where: { pageId: { in: inCopy }, complianceMode: true } });
    if (compliance) await this.settings.assertComplianceAvailable();
    const made: string[] = [];
    // Each page copied (the original's id, and its copy's), and the databases among them
    const copies = new Map<string, string>();
    let databases: Array<{ sourcePageId: string; targetPageId: string }> = [];
    const copyTree = async (source: Page, parentId: string | null, title?: string) => {
      const content = source.kind === PageKind.DOC ? { type: 'doc', content: withoutBlockIds(await this.pageContent.readContent(source.id, user ?? {})) } : null;
      const sourceDatabase =
        source.kind === PageKind.DATABASE ? await this.prisma.database.findUnique({ where: { pageId: source.id }, select: { complianceMode: true } }) : null;
      const created = await this.createPage({
        workspaceId: source.workspaceId,
        title: title ?? source.title,
        userId: user?.userId,
        userName: user?.userName,
        parentId: parentId ?? undefined,
        kind: source.kind,
        visibility: source.visibility,
        icon: source.icon,
        content,
        fullWidth: source.fullWidth,
        ...(source.kind === PageKind.DASHBOARD ? { dashboard: source.dashboard ?? undefined } : {}),
        ...(sourceDatabase
          ? {
              complianceMode: sourceDatabase.complianceMode,
              ...(sourceDatabase.complianceMode ? { database: { workflow: (await this.databaseCopy.workflowOf(source.id)) ?? undefined } } : {}),
            }
          : {}),
      });
      made.push(created.id);
      copies.set(source.id, created.id);
      if (sourceDatabase) databases.push({ sourcePageId: source.id, targetPageId: created.id });
      for (const subpage of await subpagesOf(source.id)) await copyTree(subpage, created.id);
      return created;
    };
    let copy: Page;
    try {
      copy = await copyTree(page, page.parentId ?? null, `${page.title || 'Untitled'} copy`);
      // Then the databases' columns, views, forms and (as chosen) rows, once every page they could
      // point at has its copy; and what's under the rows' pages, which can have databases too
      while (databases.length) {
        const batch = databases;
        databases = [];
        const rowPages = await this.databaseCopy.copyAll(batch, copies, { rows: options.rows !== false, user });
        made.push(...rowPages.map((rowPage) => rowPage.copyId));
        this.collabSync.announcePagesChanged(page.workspaceId, rowPages.map((rowPage) => rowPage.copyId));
        for (const rowPage of rowPages) {
          copies.set(rowPage.sourceId, rowPage.copyId);
          for (const subpage of await subpagesOf(rowPage.sourceId)) await copyTree(subpage, rowPage.copyId);
        }
      }
      // A dashboard copied with databases shows their copies, not the originals
      const dashboards = await this.prisma.page.findMany({ where: { id: { in: made }, kind: PageKind.DASHBOARD }, select: { id: true, dashboard: true } });
      for (const copied of dashboards) {
        if (!copied.dashboard) continue;
        const layout = remapDashboardDatabases(normalizeDashboardLayout(copied.dashboard), copies);
        await this.prisma.page.update({ where: { id: copied.id }, data: { dashboard: layout as unknown as Prisma.InputJsonValue } });
      }
    } catch (err) {
      // Not half a copy: what was made goes again
      // (Who was told of each, from before they go)
      const madePages = made.length
        ? await this.prisma.page.findMany({ where: { id: { in: made } }, select: { id: true, visibility: true, authorId: true } }).catch(() => [])
        : [];
      if (made.length) await this.prisma.$transaction((tx) => this.removePages(tx, made)).catch(() => undefined);
      this.collabSync.announcePagesChanged(page.workspaceId, made, undefined, { pages: madePages });
      throw err;
    }
    // Right after the original, rather than at the end
    const next = await this.prisma.page.findFirst({
      where: { workspaceId: page.workspaceId, parentId: page.parentId ?? null, isDeleted: false, position: { gt: page.position }, id: { not: copy.id } },
      orderBy: { position: 'asc' },
      select: { position: true },
    });
    const position = next ? page.position.add(next.position).div(2) : page.position.add(1);
    const placed = await this.prisma.page.update({ where: { id: copy.id }, data: { position } });
    this.collabSync.announcePagesChanged(page.workspaceId, [placed.id]);
    return placed;
  }

  async deletePage(id: string, user?: { userId?: string; userName?: string }) {
    const { page } = await this.access.requirePageAccess(id, user, { requireWrite: true });
    const descendantIds = await this.access.collectDescendantIds(id);
    const idsToDelete = [id, ...descendantIds];
    const forbiddenPrivate = await this.notOwnPage(idsToDelete, user?.userId, { visibility: PageVisibility.PRIVATE });
    if (forbiddenPrivate) {
      throw new ForbiddenException('Cannot delete private pages you do not own');
    }
    const deletedAt = new Date();
    await this.prisma.block.deleteMany({ where: { pageId: { in: idsToDelete } } });
    const result = await this.prisma.page.updateMany({
      where: { id: { in: idsToDelete } },
      data: { isDeleted: true, deletedAt },
    });
    this.collabSync.announcePagesChanged(page.workspaceId, idsToDelete, {
      deleted: { pageId: id, byUserId: user?.userId, byName: user?.userName },
    });
    return result;
  }

  async destroyPages(ids: string[], user?: { userId?: string; userName?: string }) {
    if (!ids?.length) return { count: 0 };
    const access = await Promise.all(ids.map((pageId) => this.access.requirePageAccess(pageId, user, { requireWrite: true, allowDeleted: true })));
    // For good only by a workspace's owner: an editor binning and restoring is undoable, this isn't
    if (access.some(({ membership }) => membership.role !== WorkspaceRole.OWNER)) {
      throw new ForbiddenException("Only the workspace's owner can delete pages for good");
    }
    // For good only from the Bin: a page in use goes there first. One restored meanwhile (someone
    // else's Bin list was out of date) is left alone; the rest still go.
    const pages = await this.prisma.page.findMany({
      where: { id: { in: ids }, isDeleted: true },
      select: { id: true, workspaceId: true, visibility: true, authorId: true },
    });
    if (!pages.length) {
      throw new BadRequestException('Only pages in the Bin can be deleted for good');
    }
    const binned = pages.map((p) => p.id);
    const result = await this.prisma.$transaction((tx) => this.removePages(tx, binned));
    for (const workspaceId of new Set(pages.map((p) => p.workspaceId))) {
      this.collabSync.announcePagesChanged(workspaceId, pages.filter((p) => p.workspaceId === workspaceId).map((p) => p.id), undefined, { pages });
    }
    return result;
  }

  /**
   * Restores a page and its sub-pages from the Bin. If a page above it is still in the Bin, the page
   * would come back under a parent nobody can see, so the caller has to choose a placement:
   * 'withParents' also restores those pages (just them, not their other sub-pages), 'topLevel' moves
   * the page to the top of the workspace. Without one, this refuses with code PARENT_IN_BIN and the
   * pages in the way, nearest first.
   */
  async restorePage(
    id: string,
    user?: { userId?: string; userName?: string },
    options: { placement?: 'withParents' | 'topLevel' } = {}
  ) {
    const { page } = await this.access.requirePageAccess(id, user, { requireWrite: true, allowDeleted: true });
    const binnedAncestors = await this.binnedAncestors(page.parentId);
    const placement = options.placement;
    if (binnedAncestors.length && placement !== 'withParents' && placement !== 'topLevel') {
      throw new ConflictException({
        message: 'A page above this one is still in the Bin',
        code: 'PARENT_IN_BIN',
        parents: binnedAncestors.map(({ id: parentId, title }) => ({ id: parentId, title })),
      });
    }
    const restoreParents = binnedAncestors.length > 0 && placement === 'withParents';
    const moveToTop = binnedAncestors.length > 0 && placement === 'topLevel';
    if (restoreParents) {
      for (const ancestor of binnedAncestors) {
        await this.access.requirePageAccess(ancestor.id, user, { requireWrite: true, allowDeleted: true });
      }
    }
    const descendantIds = await this.access.collectDescendantIds(id);
    const idsToRestore = [id, ...descendantIds, ...(restoreParents ? binnedAncestors.map((a) => a.id) : [])];
    const result = await this.prisma.$transaction(async (tx) => {
      if (moveToTop) {
        await tx.page.update({
          where: { id },
          data: { parentId: null, position: await this.nextPosition(page.workspaceId, null) },
        });
      }
      return tx.page.updateMany({
        where: { id: { in: idsToRestore } },
        data: { isDeleted: false, deletedAt: null },
      });
    });
    this.collabSync.announcePagesChanged(page.workspaceId, idsToRestore, { restored: true });
    return { ...result, restoredIds: idsToRestore, movedToTopLevel: moveToTop };
  }

  /** The pages above this one that are in the Bin, nearest first. */
  private async binnedAncestors(parentId: string | null) {
    const binned: { id: string; title: string }[] = [];
    const seen = new Set<string>();
    let nextId = parentId;
    while (nextId && !seen.has(nextId)) {
      seen.add(nextId);
      const ancestor = await this.prisma.page.findUnique({
        where: { id: nextId },
        select: { id: true, title: true, isDeleted: true, parentId: true },
      });
      if (!ancestor) break;
      if (ancestor.isDeleted) binned.push({ id: ancestor.id, title: ancestor.title });
      nextId = ancestor.parentId;
    }
    return binned;
  }

  async reorderSiblings(payload: { parentId: string | null; orderedIds: string[] }, user?: { userId?: string; userName?: string }) {
    const rawParentId = payload.parentId ?? null;
    const parentId = isUuid(rawParentId || undefined) ? rawParentId : null;
    const { orderedIds } = payload;
    if (!Array.isArray(orderedIds) || !orderedIds.length) {
      throw new BadRequestException('orderedIds required');
    }

    await this.access.requirePageAccess(orderedIds[0], user, { requireWrite: true });
    const anchor = await this.prisma.page.findUnique({
      where: { id: orderedIds[0] },
      select: { workspaceId: true, isDeleted: true },
    });
    if (!anchor) {
      throw new BadRequestException('first orderedId not found');
    }
    if (anchor.isDeleted) {
      throw new BadRequestException('cannot reorder deleted pages');
    }

    const workspaceId = anchor.workspaceId;
    if (parentId) {
      const parent = await this.prisma.page.findUnique({ where: { id: parentId }, select: { workspaceId: true, isDeleted: true } });
      if (!parent || parent.isDeleted || parent.workspaceId !== workspaceId) {
        throw new BadRequestException('parent does not exist in workspace');
      }
      // Not under a page the mover can't see (someone else's private page)
      await this.access.requirePageAccess(parentId, user);
    }

    const siblings = await this.prisma.page.findMany({
      where: { parentId: parentId ?? null, workspaceId, isDeleted: false, isTemplate: false },
      orderBy: { position: 'asc' },
      select: { id: true, position: true, workspaceId: true },
    });
    const siblingIds = siblings.map((s) => s.id);
    const siblingIdSet = new Set(siblingIds);

    // Allow incoming pages from other parents, but ensure all target siblings are represented
    const uniqueOrdered = Array.from(new Set(orderedIds));
    if (uniqueOrdered.length !== orderedIds.length) {
      throw new BadRequestException('orderedIds must be unique');
    }

    const orderedPages = await this.prisma.page.findMany({
      where: { id: { in: uniqueOrdered }, workspaceId, isDeleted: false },
      select: { id: true, position: true, workspaceId: true, visibility: true, authorId: true, wikiHomeId: true },
    });
    if (orderedPages.length !== uniqueOrdered.length) {
      throw new BadRequestException('orderedIds must all exist and be active in the workspace');
    }
    const forbiddenPrivate = orderedPages.find(
      (page) => page.visibility === PageVisibility.PRIVATE && page.authorId !== user?.userId
    );
    if (forbiddenPrivate) {
      throw new ForbiddenException('Cannot reorder private pages you do not own');
    }

    // If the client omitted some existing siblings (stale state), keep them in their current order after the provided IDs.
    const missingSiblings = siblingIds.filter((id) => !uniqueOrdered.includes(id));
    const fullOrder = [...uniqueOrdered, ...missingSiblings];

    const currentPos = new Map(siblings.map((s) => [s.id, s.position]));
    const newPos = new Map<string, Prisma.Decimal>();
    let normalize = false;

    for (let i = 0; i < fullOrder.length; i += 1) {
      const id = fullOrder[i];
      const prevId = i > 0 ? fullOrder[i - 1] : null;
      const nextId = i < fullOrder.length - 1 ? fullOrder[i + 1] : null;
      const prev = prevId ? newPos.get(prevId) ?? currentPos.get(prevId) : null;
      const next = nextId ? currentPos.get(nextId) : null;

      if (prev && next) {
        const gap = next.minus(prev);
        if (gap.lte(this.MIN_GAP)) {
          normalize = true;
          break;
        }
        newPos.set(id, prev.plus(gap.dividedBy(2)));
      } else if (prev && !next) {
        newPos.set(id, prev.plus(POSITION_INCREMENT));
      } else if (!prev && next) {
        newPos.set(id, next.minus(POSITION_INCREMENT));
      } else {
        newPos.set(id, POSITION_INCREMENT);
      }
    }

    if (normalize) {
      fullOrder.forEach((id, index) => {
        newPos.set(id, new Prisma.Decimal(index + 1));
      });
    }

    const updates = fullOrder.map((id) =>
      this.prisma.page.update({
        where: { id },
        data: {
          parentId: parentId ?? null,
          position: newPos.get(id) ?? POSITION_INCREMENT,
        },
      })
    );
    await this.prisma.$transaction(updates);
    const targetWikiHomeId = parentId
      ? (await this.prisma.page.findUnique({ where: { id: parentId }, select: { wikiHomeId: true } }))?.wikiHomeId ?? null
      : null;
    // Every page written here is announced, siblings renumbered and pages moved into or out of a
    // wiki with all under them: others' page lists fetch only the pages announced
    const changedIds = new Set<string>(fullOrder);
    if (orderedPages.length) {
      for (const page of orderedPages) {
        if (!page) continue;
        if (page.wikiHomeId === page.id) {
          continue;
        }
        if (page.wikiHomeId === targetWikiHomeId) {
          continue;
        }
        const descendantIds = await this.access.collectDescendantIds(page.id);
        await this.prisma.page.updateMany({
          where: {
            id: { in: [page.id, ...descendantIds] },
            wikiHomeId: page.wikiHomeId ?? null,
          },
          data: { wikiHomeId: targetWikiHomeId },
        });
        descendantIds.forEach((id) => changedIds.add(id));
      }
    }
    if (targetWikiHomeId) {
      await this.wiki.ensureWikiRowsForHome(targetWikiHomeId);
    }
    this.collabSync.announcePagesChanged(workspaceId, [...changedIds, parentId]);
    return { count: orderedIds.length, normalized: normalize };
  }
}
