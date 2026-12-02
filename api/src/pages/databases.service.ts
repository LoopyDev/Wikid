import { SettingsService } from '../settings/settings.service';
import { Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma, WorkspaceRole, DatabaseFieldType, PageKind, PageVisibility, PageSetupStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeEditorContent } from './editor-doc.util';
import { isUuid } from '../utils/uuid.util';
import { ComplianceService } from '../compliance/compliance.service';
import { PageAccessService } from './page-access.service';
import { DatabaseSetupService } from './database-setup.service';
import { CollabSyncService } from './collab-sync.service';
import { DatabaseValuesService } from './database-values.service';
import { WikiService } from './wiki.service';
import { PagesService } from './pages.service';
import { CollabMaterializerService } from '../collab/collab-materializer.service';
import { databaseRecordsUpdate } from '../collab/collab-database.util';
import * as Y from 'yjs';
import { KEPT_VALUE_PREFIX, keptValueKey, normalizeKeptValue } from '../utils/cell-values.util';
import { optionsForTypeChange, planChoiceChange, planTypeChange, type CellChange } from '../utils/column-change.util';
import { POSITION_INCREMENT, COMPLIANCE_RECORD_KEY, DEFAULT_COMPLIANCE_WORKFLOW, ROW_COLOR_KEY, normalizePageTitle, normalizeRowColor, getFieldSource } from './pages.shared';

// Databases: reading a database, its fields and rows, row pages, relations between
// databases with their history, and compliance records.
// Whether two cell values are the same (a missing one and null alike)
const sameCell = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// The cells that differ between two versions of a row's data: the new value, or null where it's gone
const changedCells = (before: Record<string, any>, after: Record<string, any>) => {
  const changes: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!sameCell(before[key], after[key])) changes[key] = after[key] ?? null;
  }
  return changes;
};

@Injectable()
export class DatabasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly compliance: ComplianceService,
    private readonly access: PageAccessService,
    private readonly databaseSetup: DatabaseSetupService,
    private readonly collabSync: CollabSyncService,
    private readonly databaseValues: DatabaseValuesService,
    private readonly wiki: WikiService,
    private readonly pages: PagesService,
    private readonly materializer: CollabMaterializerService,
    private readonly settings: SettingsService,
  ) {}

  private readonly RELATION_HISTORY_FIELDS = {
    title: 'Change Summary',
    source: 'Source Record',
    target: 'Target Record',
    action: 'Action',
    changedAt: 'Changed At',
    changedBy: 'Changed By',
  };
  private readonly RELATION_HISTORY_ACTIONS = {
    added: 'Added',
    removed: 'Removed',
  };

  getAssetTagFieldIds(fields: Array<{ id: string; options?: Prisma.JsonValue | null }>) {
    return fields
      .filter((field) => getFieldSource(field.options) === 'assetTag')
      .map((field) => field.id);
  }

  applyAssetTagValues(data: Record<string, any>, fieldIds: string[], value: string) {
    if (!fieldIds.length) return data;
    const next = { ...data };
    fieldIds.forEach((fieldId) => {
      next[fieldId] = value;
    });
    return next;
  }

  applyAssetTagValuesFromExisting(
    data: Record<string, any>,
    fieldIds: string[],
    existing: Record<string, any> | null,
    fallbackValue: string
  ) {
    if (!fieldIds.length) return data;
    const next = { ...data };
    fieldIds.forEach((fieldId) => {
      const existingValue = existing ? existing[fieldId] : undefined;
      if (typeof existingValue === 'string' && existingValue.trim()) {
        next[fieldId] = existingValue.trim();
      } else {
        next[fieldId] = fallbackValue;
      }
    });
    return next;
  }

  private async createDatabaseRowPage(
    databasePage: { id: string; workspaceId: string; visibility: PageVisibility; wikiHomeId: string | null },
    title: string,
    user?: { userId?: string }
  ) {
    const wikiHomeId = databasePage.wikiHomeId || null;
    const parentId = wikiHomeId || databasePage.id;
    const pageTitle = title || 'Untitled page';
    const authorId = isUuid(user?.userId) ? user?.userId : null;
    const page = await this.prisma.page.create({
      data: {
        workspaceId: databasePage.workspaceId,
        parentId,
        wikiHomeId,
        title: pageTitle,
        content: normalizeEditorContent(null),
        kind: PageKind.DOC,
        visibility: databasePage.visibility,
        setupStatus: PageSetupStatus.COMPLETE,
        authorId,
        isHidden: !wikiHomeId,
      },
    });
    // Others' page lists fetch only the pages announced
    this.collabSync.announcePagesChanged(page.workspaceId, [page.id]);
    return page;
  }

  async getDatabaseForPage(
    pageId: string,
    user?: { userId?: string; userName?: string },
    options: { requireWrite?: boolean } = {}
  ) {
    const { page } = await this.access.requirePageAccess(pageId, user, { requireWrite: options.requireWrite });
    if (page.kind !== PageKind.DATABASE) {
      throw new BadRequestException('Page is not a database');
    }
    const wikiHomeId = await this.wiki.resolveWikiHomeIdForDatabasePage(page);
    if (wikiHomeId) {
      await this.wiki.ensureWikiRowsForHome(wikiHomeId);
    }
    // Not its rows: a database can have thousands, and only reading the whole database needs them
    // (getDatabase); every row added or changed loaded them all, slowing as the database grew
    const include = {
      fields: { orderBy: { position: 'asc' } },
      forms: { orderBy: { position: 'asc' } },
      views: { orderBy: { position: 'asc' } },
    } satisfies Prisma.DatabaseInclude;
    let database = await this.prisma.database.findUnique({ where: { pageId }, include });
    if (!database) {
      await this.databaseSetup.createDatabaseForPage(pageId, page.workspaceId);
      database = await this.prisma.database.findUniqueOrThrow({ where: { pageId }, include });
    }
    if (!wikiHomeId) {
      const { field, updated } = await this.databaseSetup.ensureDatabaseTitleField(database.id);
      if (updated && field) {
        database.fields = database.fields.map((existing) => (existing.id === field.id ? { ...existing, ...field } : existing));
      }
    }
    return database;
  }

  private async nextDatabaseFieldPosition(databaseId: string) {
    const last = await this.prisma.databaseField.findFirst({
      where: { databaseId },
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    return last?.position ? last.position.plus(POSITION_INCREMENT) : POSITION_INCREMENT;
  }

  private normalizeRelationEntry(value: any) {
    if (typeof value === 'string') {
      const id = value.trim();
      if (!isUuid(id)) return null;
      return { id, label: '' };
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const rawId = typeof (value as any).id === 'string' ? (value as any).id.trim() : '';
    if (!rawId || !isUuid(rawId)) return null;
    const rawLabel = typeof (value as any).label === 'string' ? (value as any).label.trim() : '';
    return { id: rawId, label: rawLabel };
  }

  private collectRelationEntries(value: any) {
    if (!value) return [];
    const list = Array.isArray(value) ? value : [value];
    return list.map((entry) => this.normalizeRelationEntry(entry)).filter(Boolean) as Array<{ id: string; label: string }>;
  }

  private resolveTitleFromData(data: Record<string, any> | null, titleFieldId: string | null, fallbackId: string) {
    if (!data || !titleFieldId) return fallbackId;
    const raw = data[titleFieldId];
    if (Array.isArray(raw)) {
      const joined = raw.map((item) => String(item ?? '')).filter(Boolean).join(', ');
      return joined || fallbackId;
    }
    if (raw !== null && raw !== undefined) {
      const value = String(raw).trim();
      if (value) return value;
    }
    return fallbackId;
  }

  private async ensureRelationHistoryDatabase(
    database: { pageId: string; workspaceId: string; complianceMode: boolean },
    relation: { pageId: string },
    fieldName: string,
    user?: { userId?: string; userName?: string }
  ) {
    const sourcePage = await this.prisma.page.findUnique({
      where: { id: database.pageId },
      select: { id: true, title: true, parentId: true, visibility: true },
    });
    const targetPage = await this.prisma.page.findUnique({
      where: { id: relation.pageId },
      select: { title: true },
    });
    const sourceTitle = sourcePage?.title?.trim() || 'Database';
    const targetTitle = targetPage?.title?.trim() || 'Database';
    const fieldLabel = fieldName?.trim() || 'Relation';
    const title = `${sourceTitle} - ${fieldLabel} History`;
    const fields = [
      { name: this.RELATION_HISTORY_FIELDS.title, type: DatabaseFieldType.TEXT, options: { source: 'page' }, position: 1 },
      {
        name: this.RELATION_HISTORY_FIELDS.source,
        type: DatabaseFieldType.RELATION,
        options: { relation: { pageId: database.pageId, allowMultiple: false } },
        position: 2,
      },
      {
        name: `${this.RELATION_HISTORY_FIELDS.target} (${targetTitle})`,
        type: DatabaseFieldType.RELATION,
        options: { relation: { pageId: relation.pageId, allowMultiple: false } },
        position: 3,
      },
      {
        name: this.RELATION_HISTORY_FIELDS.action,
        type: DatabaseFieldType.SELECT,
        options: { choices: [this.RELATION_HISTORY_ACTIONS.added, this.RELATION_HISTORY_ACTIONS.removed] },
        position: 4,
      },
      { name: this.RELATION_HISTORY_FIELDS.changedAt, type: DatabaseFieldType.DATE, options: {}, position: 5 },
      { name: this.RELATION_HISTORY_FIELDS.changedBy, type: DatabaseFieldType.TEXT, options: {}, position: 6 },
    ];
    const created = await this.pages.createPage({
      workspaceId: database.workspaceId,
      title,
      parentId: sourcePage?.id || undefined,
      kind: PageKind.DATABASE,
      visibility: sourcePage?.visibility || PageVisibility.PUBLIC,
      setupStatus: PageSetupStatus.COMPLETE,
      complianceMode: database.complianceMode,
      userId: user?.userId,
      userName: user?.userName,
      database: { fields },
    });
    if (!created?.id) {
      throw new Error('Failed to create relation history database.');
    }
    return created.id as string;
  }

  private async ensureRelationHistoryOptions(
    database: { pageId: string; workspaceId: string; complianceMode: boolean },
    fieldName: string,
    options: Prisma.InputJsonValue,
    user?: { userId?: string; userName?: string }
  ) {
    const relation = this.databaseSetup.normalizeRelationOptions(options as Prisma.JsonValue);
    if (!relation?.history?.enabled) return options;
    if (relation.history.pageId && relation.history.pageId === database.pageId) {
      throw new BadRequestException('Relation history database must be different from the source database.');
    }
    if (relation.history.pageId) return options;
    const logPageId = await this.ensureRelationHistoryDatabase(database, relation, fieldName, user);
    return {
      ...(options && typeof options === 'object' && !Array.isArray(options) ? (options as Record<string, any>) : {}),
      relation: {
        pageId: relation.pageId,
        allowMultiple: relation.allowMultiple,
        history: { enabled: true, pageId: logPageId },
      },
    };
  }

  private async resolveRelationHistoryFieldIds(
    logDatabaseId: string,
    sourcePageId: string,
    targetPageId: string
  ) {
    const fields = await this.prisma.databaseField.findMany({
      where: { databaseId: logDatabaseId },
      select: { id: true, name: true, type: true, options: true },
    });
    const titleFieldId = fields.find((field) => getFieldSource(field.options) === 'page')?.id || null;
    const actionFieldId = fields.find((field) => field.name === this.RELATION_HISTORY_FIELDS.action)?.id || null;
    const changedAtFieldId = fields.find((field) => field.name === this.RELATION_HISTORY_FIELDS.changedAt)?.id || null;
    const changedByFieldId = fields.find((field) => field.name === this.RELATION_HISTORY_FIELDS.changedBy)?.id || null;
    const sourceFieldId =
      fields.find((field) => {
        if (field.type !== DatabaseFieldType.RELATION) return false;
        const relation = this.databaseSetup.normalizeRelationOptions(field.options ?? null);
        return relation?.pageId === sourcePageId;
      })?.id || null;
    const targetFieldId =
      fields.find((field) => {
        if (field.type !== DatabaseFieldType.RELATION) return false;
        const relation = this.databaseSetup.normalizeRelationOptions(field.options ?? null);
        return relation?.pageId === targetPageId;
      })?.id || null;
    return { titleFieldId, actionFieldId, changedAtFieldId, changedByFieldId, sourceFieldId, targetFieldId };
  }

  private async logRelationHistoryChanges(params: {
    database: { id: string; pageId: string; workspaceId: string; complianceMode: boolean };
    fields: Array<{ id: string; name: string; type: DatabaseFieldType; options?: Prisma.JsonValue | null }>;
    rowId: string;
    previousData: Record<string, any> | null;
    nextData: Record<string, any> | null;
    user?: { userId?: string; userName?: string };
  }) {
    const { database, fields, rowId, previousData, nextData, user } = params;
    const historyFields = fields
      .filter((field) => field.type === DatabaseFieldType.RELATION)
      .map((field) => {
        const relation = this.databaseSetup.normalizeRelationOptions(field.options ?? null);
        if (!relation?.history?.enabled || !relation.history.pageId) return null;
        if (relation.history.pageId === database.pageId) return null;
        return {
          fieldId: field.id,
          fieldName: field.name,
          relationPageId: relation.pageId,
          logPageId: relation.history.pageId,
        };
      })
      .filter(Boolean) as Array<{ fieldId: string; fieldName: string; relationPageId: string; logPageId: string }>;
    if (!historyFields.length) return;

    const titleFieldId = await this.databaseSetup.resolveDatabaseTitleFieldId(database.id);
    const sourceLabel = this.resolveTitleFromData(nextData || previousData || null, titleFieldId, rowId);
    const now = new Date().toISOString();
    const changedBy = user?.userName || user?.userId || '';
    const logEntries: Array<{ logPageId: string; data: Record<string, any> }> = [];
    const logFieldCache = new Map<string, Awaited<ReturnType<typeof this.resolveRelationHistoryFieldIds>>>();

    for (const field of historyFields) {
      const beforeEntries = this.collectRelationEntries(previousData?.[field.fieldId]);
      const afterEntries = this.collectRelationEntries(nextData?.[field.fieldId]);
      const beforeMap = new Map(beforeEntries.map((entry) => [entry.id, entry]));
      const afterMap = new Map(afterEntries.map((entry) => [entry.id, entry]));
      const addedIds = [...afterMap.keys()].filter((id) => !beforeMap.has(id));
      const removedIds = [...beforeMap.keys()].filter((id) => !afterMap.has(id));
      if (!addedIds.length && !removedIds.length) continue;

      let logFields = logFieldCache.get(field.logPageId);
      if (!logFields) {
        const logDb = await this.prisma.database.findUnique({
          where: { pageId: field.logPageId },
          select: { id: true },
        });
        if (!logDb) continue;
        logFields = await this.resolveRelationHistoryFieldIds(logDb.id, database.pageId, field.relationPageId);
        logFieldCache.set(field.logPageId, logFields);
      }
      const { sourceFieldId, targetFieldId } = logFields;
      if (!sourceFieldId || !targetFieldId) continue;

      const pushEntry = (action: string, entry: { id: string; label: string }) => {
        const data: Record<string, any> = {};
        if (logFields.titleFieldId) {
          data[logFields.titleFieldId] = `${action}: ${entry.label || entry.id}`;
        }
        data[sourceFieldId] = { id: rowId, label: sourceLabel };
        data[targetFieldId] = { id: entry.id, label: entry.label || entry.id };
        if (logFields.actionFieldId) data[logFields.actionFieldId] = action;
        if (logFields.changedAtFieldId) data[logFields.changedAtFieldId] = now;
        if (logFields.changedByFieldId && changedBy) data[logFields.changedByFieldId] = changedBy;
        logEntries.push({ logPageId: field.logPageId, data });
      };

      addedIds.forEach((id) => {
        const entry = afterMap.get(id);
        if (entry) pushEntry(this.RELATION_HISTORY_ACTIONS.added, entry);
      });
      removedIds.forEach((id) => {
        const entry = beforeMap.get(id);
        if (entry) pushEntry(this.RELATION_HISTORY_ACTIONS.removed, entry);
      });
    }

    for (const entry of logEntries) {
      try {
        await this.createDatabaseRow(entry.logPageId, { data: entry.data }, user);
      } catch (err) {
        console.warn('Failed to log relation history', { logPageId: entry.logPageId, error: err });
      }
    }
  }

  async ensureComplianceVersions(
    database: { id: string; workspaceId: string },
    fields: Array<{ id: string; name: string; type: DatabaseFieldType; options?: Prisma.JsonValue | null; position?: Prisma.Decimal }>,
    user?: { userId?: string; userName?: string }
  ) {
    let workflow = await this.compliance.getLatestWorkflowVersion(database.workspaceId, database.id);
    if (!workflow) {
      workflow = await this.compliance.createWorkflowVersion(
        { workspaceId: database.workspaceId, databaseId: database.id, config: DEFAULT_COMPLIANCE_WORKFLOW },
        user
      );
    }
    let schema = await this.compliance.getLatestSchemaVersion(database.workspaceId, database.id);
    if (!schema) {
      schema = await this.compliance.createSchemaVersion(
        { workspaceId: database.workspaceId, databaseId: database.id, schema: this.databaseSetup.buildComplianceSchema(fields) },
        user
      );
    }
    return {
      workflowVersionId: workflow?.id || '',
      schemaVersionId: schema?.id || '',
    };
  }

  // existing: the row's cells before this change, if it has any (see the end)
  private async sanitizeDatabaseRowData(databaseId: string, rawData: Prisma.InputJsonValue, existing?: Record<string, any> | null) {
    if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return {};
    const data = rawData as Record<string, any>;
    const fields = await this.prisma.databaseField.findMany({
      where: { databaseId },
      select: { id: true, type: true, options: true },
    });
    const fieldMap = new Map(fields.map((field) => [field.id, field]));
    const relationTargetCache = new Map<string, { databaseId: string; titleFieldId: string | null } | null>();
    const resolveRelationTarget = async (pageId: string) => {
      if (relationTargetCache.has(pageId)) return relationTargetCache.get(pageId) || null;
      const targetDatabase = await this.prisma.database.findUnique({
        where: { pageId },
        select: { id: true },
      });
      if (!targetDatabase) {
        relationTargetCache.set(pageId, null);
        return null;
      }
      const titleFieldId = await this.databaseSetup.resolveDatabaseTitleFieldId(targetDatabase.id);
      const target = { databaseId: targetDatabase.id, titleFieldId };
      relationTargetCache.set(pageId, target);
      return target;
    };
    const resolveRelationLabel = (
      rowData: Record<string, any> | null,
      titleFieldId: string | null,
      fallbackLabel: string,
      fallbackId: string
    ) => {
      let label = '';
      if (titleFieldId && rowData && typeof rowData === 'object' && !Array.isArray(rowData)) {
        const raw = rowData[titleFieldId];
        if (Array.isArray(raw)) {
          label = raw.map((item) => String(item ?? '')).filter(Boolean).join(', ');
        } else if (raw !== null && raw !== undefined) {
          label = String(raw);
        }
      }
      if (!label && fallbackLabel) label = fallbackLabel;
      if (!label && fallbackId) label = fallbackId;
      return label.trim();
    };
    const resolveRelationEntry = async (
      entry: { id: string; label: string },
      target: { databaseId: string; titleFieldId: string | null }
    ) => {
      const row = await this.prisma.databaseRow.findUnique({
        where: { id: entry.id },
        select: { id: true, databaseId: true, data: true },
      });
      if (!row || row.databaseId !== target.databaseId) return null;
      const rowData =
        row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? (row.data as Record<string, any>) : null;
      const label = resolveRelationLabel(rowData, target.titleFieldId, entry.label, row.id);
      return { id: row.id, label };
    };
    const sanitized: Record<string, any> = {};
    for (const [key, value] of Object.entries(data)) {
      if (key === '__pageId') {
        const trimmed = typeof value === 'string' ? value.trim() : '';
        if (isUuid(trimmed)) {
          sanitized[key] = trimmed;
        }
        continue;
      }
      if (key === COMPLIANCE_RECORD_KEY) {
        const trimmed = typeof value === 'string' ? value.trim() : '';
        if (isUuid(trimmed)) {
          sanitized[key] = trimmed;
        }
        continue;
      }
      if (key === ROW_COLOR_KEY) {
        const color = normalizeRowColor(value);
        if (color) sanitized[key] = color;
        continue;
      }
      if (key.startsWith(KEPT_VALUE_PREFIX)) {
        const kept = fieldMap.has(key.slice(KEPT_VALUE_PREFIX.length)) ? normalizeKeptValue(value) : undefined;
        if (kept !== undefined) sanitized[key] = kept;
        continue;
      }
      const field = fieldMap.get(key);
      if (!field) continue;
      if (field.type === DatabaseFieldType.RELATION) {
        const relation = this.databaseSetup.normalizeRelationOptions(field.options ?? null);
        if (!relation) continue;
        const target = await resolveRelationTarget(relation.pageId);
        if (!target) continue;
        const coerced = this.databaseValues.coerceRelationValue(value, relation.allowMultiple);
        if (coerced === undefined) continue;
        if (relation.allowMultiple) {
          const entries = Array.isArray(coerced) ? coerced : [];
          const resolved = await Promise.all(entries.map((entry) => resolveRelationEntry(entry, target)));
          const filtered = resolved.filter(Boolean);
          if (filtered.length) {
            sanitized[key] = filtered;
          }
        } else {
          const entry = Array.isArray(coerced) ? null : coerced;
          if (entry) {
            const resolved = await resolveRelationEntry(entry, target);
            if (resolved) {
              sanitized[key] = resolved;
            }
          }
        }
        continue;
      }
      const next = this.databaseValues.coerceDatabaseFieldValue(field, value);
      if (next !== undefined) {
        sanitized[key] = next;
      }
    }
    // A cell given a new value no longer needs what was kept from before (its column's type changed,
    // or a choice was removed), as editing it in the app does. Not when what's kept changed with it:
    // a multi-select's removed choice is kept beside its other tags.
    fieldMap.forEach((_field, fieldId) => {
      if (sanitized[fieldId] === undefined) return;
      const keptKey = keptValueKey(fieldId);
      const edited = !existing || !sameCell(existing[fieldId], sanitized[fieldId]);
      if (edited && (!existing || sameCell(existing[keptKey], sanitized[keptKey]))) delete sanitized[keptKey];
    });
    return sanitized;
  }

  async getDatabase(pageId: string, user?: { userId?: string; userName?: string }) {
    // As the live document has it, for whoever reads it here (a form's relation options, say)
    const { page: accessible } = await this.access.requirePageAccess(pageId, user);
    if (accessible.kind === PageKind.DATABASE) await this.materializer.catchUpDatabase(accessible.id, accessible.workspaceId);
    // Include the database page's current title: inline views only store a copy from when
    // they were inserted, so exports would otherwise show a stale name
    const found = await this.getDatabaseForPage(pageId, user);
    const [page, rows] = await Promise.all([
      this.prisma.page.findUnique({ where: { id: pageId }, select: { title: true } }),
      this.prisma.databaseRow.findMany({ where: { databaseId: found.id }, orderBy: { position: 'asc' } }),
    ]);
    const database = { ...found, rows, title: page?.title ?? '' };
    if (!database.complianceMode || !database.rows?.length) {
      return database;
    }
    const recordIds = new Set<string>();
    const recordIdByRowId = new Map<string, string>();
    database.rows.forEach((row) => {
      const data =
        row?.data && typeof row.data === 'object' && !Array.isArray(row.data)
          ? (row.data as Record<string, any>)
          : null;
      if (!data) return;
      const rawRecordId = data[COMPLIANCE_RECORD_KEY];
      const recordId = typeof rawRecordId === 'string' ? rawRecordId.trim() : '';
      if (!isUuid(recordId)) return;
      recordIds.add(recordId);
      if (row?.id) {
        recordIdByRowId.set(row.id, recordId);
      }
    });
    if (!recordIds.size) {
      return database;
    }
    const statusMap = await this.compliance.getRecordStatuses([...recordIds], user, {
      workspaceId: database.workspaceId,
      databaseId: database.id,
    });
    database.rows = database.rows.map((row) => {
      const recordId = row?.id ? recordIdByRowId.get(row.id) : null;
      const status = recordId ? statusMap.get(recordId) ?? null : null;
      return { ...row, complianceStatus: status };
    });
    return database;
  }

  async getDatabaseRowBacklinks(rowId: string, user?: { userId?: string; userName?: string }) {
    const targetId = typeof rowId === 'string' ? rowId.trim() : '';
    if (!targetId || !isUuid(targetId)) {
      throw new NotFoundException('Row not found');
    }
    const row = await this.prisma.databaseRow.findUnique({
      where: { id: targetId },
      select: { id: true, databaseId: true },
    });
    if (!row) {
      throw new NotFoundException('Row not found');
    }
    const database = await this.prisma.database.findUnique({
      where: { id: row.databaseId },
      select: { id: true, pageId: true, workspaceId: true },
    });
    if (!database) {
      throw new NotFoundException('Database not found');
    }
    const { membership } = await this.access.requirePageAccess(database.pageId, user);
    const userId = user?.userId || '';

    const relationFields = await this.prisma.databaseField.findMany({
      where: {
        type: DatabaseFieldType.RELATION,
        database: { workspaceId: database.workspaceId },
      },
      select: { id: true, name: true, databaseId: true, options: true },
    });
    const matchingFields = relationFields
      .map((field) => {
        const relation = this.databaseSetup.normalizeRelationOptions(field.options ?? null);
        if (!relation || relation.pageId !== database.pageId) return null;
        return { id: field.id, name: field.name, databaseId: field.databaseId };
      })
      .filter(Boolean) as Array<{ id: string; name: string; databaseId: string }>;

    if (!matchingFields.length) {
      return { rowId: row.id, backlinks: [] };
    }

    const sourceDatabaseIds = [...new Set(matchingFields.map((field) => field.databaseId))];
    const sourceDatabases = await this.prisma.database.findMany({
      where: { id: { in: sourceDatabaseIds } },
      select: { id: true, pageId: true },
    });
    const sourceDatabaseById = new Map(sourceDatabases.map((db) => [db.id, db]));
    const sourcePageIds = sourceDatabases.map((db) => db.pageId);
    const sourcePages = await this.prisma.page.findMany({
      where: { id: { in: sourcePageIds }, isDeleted: false },
      select: { id: true, title: true, visibility: true, authorId: true, isHidden: true },
    });
    const pageById = new Map(sourcePages.map((page) => [page.id, page]));

    const canSeePrivate = membership.role !== WorkspaceRole.VIEWER;
    const allowedPageIds = new Set(
      sourcePages
        .filter((page) => {
          if (page.isHidden) return false;
          if (page.visibility === PageVisibility.PUBLIC) return true;
          return canSeePrivate && page.authorId === userId;
        })
        .map((page) => page.id)
    );
    const allowedDatabaseIds = new Set(
      sourceDatabases.filter((db) => allowedPageIds.has(db.pageId)).map((db) => db.id)
    );
    if (!allowedDatabaseIds.size) {
      return { rowId: row.id, backlinks: [] };
    }

    const fieldsByDatabase = new Map<string, Array<{ id: string; name: string }>>();
    matchingFields.forEach((field) => {
      if (!allowedDatabaseIds.has(field.databaseId)) return;
      const list = fieldsByDatabase.get(field.databaseId) || [];
      list.push({ id: field.id, name: field.name });
      fieldsByDatabase.set(field.databaseId, list);
    });
    if (!fieldsByDatabase.size) {
      return { rowId: row.id, backlinks: [] };
    }

    const rows = await this.prisma.databaseRow.findMany({
      where: { databaseId: { in: [...fieldsByDatabase.keys()] } },
      select: { id: true, pageId: true, databaseId: true, data: true },
    });
    const titleFieldByDatabase = new Map<string, string | null>();
    await Promise.all(
      [...fieldsByDatabase.keys()].map(async (databaseId) => {
        const titleFieldId = await this.databaseSetup.resolveDatabaseTitleFieldId(databaseId);
        titleFieldByDatabase.set(databaseId, titleFieldId);
      })
    );

    const backlinks: Array<{
      databaseId: string;
      databasePageId: string;
      databaseTitle: string;
      fieldId: string;
      fieldName: string;
      rowId: string;
      rowPageId: string | null;
      rowTitle: string;
    }> = [];

    rows.forEach((sourceRow) => {
      const data =
        sourceRow.data && typeof sourceRow.data === 'object' && !Array.isArray(sourceRow.data)
          ? (sourceRow.data as Record<string, any>)
          : null;
      if (!data) return;
      const fields = fieldsByDatabase.get(sourceRow.databaseId);
      if (!fields?.length) return;
      const titleFieldId = titleFieldByDatabase.get(sourceRow.databaseId) || null;
      const rowTitle = this.resolveTitleFromData(data, titleFieldId, sourceRow.id);
      const sourceDatabase = sourceDatabaseById.get(sourceRow.databaseId);
      const pageId = sourceDatabase?.pageId || '';
      const page = pageById.get(pageId);
      const databaseTitle = page?.title?.trim() || 'Database';

      fields.forEach((field) => {
        const entries = this.collectRelationEntries(data[field.id]);
        if (!entries.some((entry) => entry.id === targetId)) return;
        backlinks.push({
          databaseId: sourceRow.databaseId,
          databasePageId: pageId,
          databaseTitle,
          fieldId: field.id,
          fieldName: field.name,
          rowId: sourceRow.id,
          rowPageId: sourceRow.pageId ?? null,
          rowTitle,
        });
      });
    });

    backlinks.sort((a, b) => {
      const dbCompare = a.databaseTitle.localeCompare(b.databaseTitle);
      if (dbCompare !== 0) return dbCompare;
      const fieldCompare = a.fieldName.localeCompare(b.fieldName);
      if (fieldCompare !== 0) return fieldCompare;
      return a.rowTitle.localeCompare(b.rowTitle);
    });

    return { rowId: row.id, backlinks };
  }

  async updateDatabaseSettings(
    pageId: string,
    payload: { complianceMode?: boolean },
    user?: { userId?: string; userName?: string }
  ) {
    const database = await this.getDatabaseForPage(pageId, user, { requireWrite: true });
    if (typeof payload.complianceMode !== 'boolean') {
      return database;
    }
    // Into compliance mode only while the admin has it on; out of it, always
    if (payload.complianceMode && !database.complianceMode) await this.settings.assertComplianceAvailable();
    // Into it: the table's latest edits into the records first (they reach them only at the next
    // periodic save, and in compliance mode the table's live copy is set aside: an edit made just
    // before was lost)
    if (payload.complianceMode && !database.complianceMode) await this.materializer.catchUpDatabase(database.pageId, database.workspaceId);
    // Out of it: the live copy made the records again (see syncLiveCopyToRecords). First, while
    // compliance mode still keeps the live copy from being saved over the records: if it can't be
    // done, the database stays in compliance mode, to try again
    if (!payload.complianceMode && database.complianceMode) await this.syncLiveCopyToRecords(database);
    return this.prisma.database.update({
      where: { id: database.id },
      data: { complianceMode: payload.complianceMode },
    });
  }

  /**
   * A database's live copy (the table's live document) made to match its records. Compliance mode
   * changes only the records (each change an amendment), so coming out of it the live copy held the
   * table as compliance mode found it, and its next save put that back over every amendment since.
   * Pushed through the collab server, so anyone with the table open sees it; with no collab server,
   * nobody has it open, and the stored copy is changed.
   */
  private async syncLiveCopyToRecords(database: { id: string; pageId: string; workspaceId: string }) {
    const documentName = `ws:${database.workspaceId}:db:${database.pageId}`;
    await this.materializer.flushLiveDocuments([documentName]);
    // (None, or never filled: the app fills it from the records when it's first opened)
    if (!(await this.prisma.collabDoc.findUnique({ where: { documentName }, select: { documentName: true } }))) return;
    const [fields, rows] = await Promise.all([
      this.prisma.databaseField.findMany({
        where: { databaseId: database.id },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, type: true, options: true },
      }),
      this.prisma.databaseRow.findMany({
        where: { databaseId: database.id },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: { id: true, data: true, pageId: true },
      }),
    ]);
    const asFields = fields.map((field) => ({
      id: field.id,
      name: field.name,
      type: field.type,
      options: field.options && typeof field.options === 'object' && !Array.isArray(field.options) ? (field.options as Record<string, any>) : {},
    }));
    const asRows = rows.map((row) => ({
      id: row.id,
      data: row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? (row.data as Record<string, any>) : {},
      pageId: row.pageId,
    }));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const record = await this.prisma.collabDoc.findUnique({ where: { documentName }, select: { state: true, updatedAt: true } });
      if (!record?.state) return;
      const update = databaseRecordsUpdate(new Uint8Array(record.state), asFields, asRows);
      if (!update) return;
      if (this.collabSync.hasCollabServer) {
        if (await this.collabSync.pushContentUpdate(documentName, update)) return;
        // (It may have the table open: a copy written here would be saved over by its own)
        throw new ServiceUnavailableException("Couldn't bring the table's live copy up to date; try again");
      }
      // No collab server, so nobody has it open: the stored copy, if it's still the one read
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(record.state));
      Y.applyUpdate(doc, update);
      const saved = await this.prisma.collabDoc.updateMany({
        where: { documentName, updatedAt: record.updatedAt },
        data: { state: new Uint8Array(Y.encodeStateAsUpdate(doc)) },
      });
      if (saved.count) return;
    }
    throw new ConflictException('The table changed while this was being done; try again');
  }

  // A column's name, if no other column in the database has it (whatever the case): which column a
  // filter, form or export meant would be anyone's guess
  private async freeColumnName(databaseId: string, name: string, exceptFieldId?: string) {
    const others = await this.prisma.databaseField.findMany({
      where: { databaseId, ...(exceptFieldId ? { id: { not: exceptFieldId } } : {}) },
      select: { name: true },
    });
    if (others.some((other) => other.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new BadRequestException(`Another column is already called "${name}"`);
    }
    return name;
  }

  // "Field", or "Field 2" and so on if a column has that
  private async nextColumnName(databaseId: string, base: string) {
    const taken = new Set(
      (await this.prisma.databaseField.findMany({ where: { databaseId }, select: { name: true } })).map((field) => field.name.trim().toLowerCase())
    );
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${base} ${n}`;
    return name;
  }

  async createDatabaseField(
    pageId: string,
    payload: { name?: string; type?: DatabaseFieldType; options?: Prisma.InputJsonValue; position?: Prisma.Decimal },
    user?: { userId?: string; userName?: string }
  ) {
    const database = await this.getDatabaseForPage(pageId, user, { requireWrite: true });
    const given = typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : '';
    const name = given ? await this.freeColumnName(database.id, given) : await this.nextColumnName(database.id, 'Field');
    const type: DatabaseFieldType =
      payload.type && Object.values(DatabaseFieldType).includes(payload.type) ? payload.type : DatabaseFieldType.TEXT;
    const position = payload.position ?? (await this.nextDatabaseFieldPosition(database.id));
    let options: Prisma.InputJsonValue = await this.databaseSetup.sanitizeDatabaseFieldOptions(database, type, payload.options);
    if (type === DatabaseFieldType.RELATION) {
      options = await this.ensureRelationHistoryOptions(database, name, options, user);
    }
    const created = await this.prisma.databaseField.create({
      data: {
        databaseId: database.id,
        name,
        type,
        options,
        position,
      },
    });
    // Into the live document too, or its next save deletes the field (compliance databases have none)
    if (!database.complianceMode) {
      await this.collabSync.syncCollabDatabaseField({ pageId: database.pageId, workspaceId: database.workspaceId }, created);
    }
    return created;
  }

  async updateDatabaseField(
    id: string,
    data: { name?: string; type?: DatabaseFieldType; options?: Prisma.InputJsonValue; position?: Prisma.Decimal },
    user?: { userId?: string; userName?: string }
  ) {
    const field = await this.prisma.databaseField.findUnique({
      where: { id },
      select: { databaseId: true, name: true, type: true, options: true },
    });
    if (!field) throw new NotFoundException('Field not found');
    const database = await this.prisma.database.findUnique({
      where: { id: field.databaseId },
      select: { pageId: true, workspaceId: true, complianceMode: true },
    });
    if (!database) throw new NotFoundException('Database not found');
    await this.access.requirePageAccess(database.pageId, user, { requireWrite: true });
    // As changeDatabaseColumn: a column Wikid keeps (each row's title, say) keeps its type
    if (data.type && data.type !== field.type && (await this.isKeptColumn(field.databaseId, id, field.options))) {
      throw new BadRequestException(`"${field.name}" is kept by Wikid (each row's title, say); its type can't be changed`);
    }
    const updateData: Prisma.DatabaseFieldUpdateInput = {};
    if (typeof data.name === 'string' && data.name.trim() && data.name.trim() !== field.name) {
      updateData.name = await this.freeColumnName(field.databaseId, data.name.trim(), id);
    }
    const nextType =
      data.type && Object.values(DatabaseFieldType).includes(data.type) ? data.type : field.type || DatabaseFieldType.TEXT;
    if (data.type && Object.values(DatabaseFieldType).includes(data.type)) {
      updateData.type = nextType;
    }
    if (nextType === DatabaseFieldType.RELATION) {
      if (data.options === undefined && field.type !== DatabaseFieldType.RELATION) {
        throw new BadRequestException('Relation target is required.');
      }
      const nextOptions = data.options !== undefined ? data.options : field.options ?? {};
      const sanitizedOptions = await this.databaseSetup.sanitizeDatabaseFieldOptions(
        { workspaceId: database.workspaceId, complianceMode: database.complianceMode },
        nextType,
        nextOptions
      );
      if (data.options !== undefined || field.type !== DatabaseFieldType.RELATION) {
        const fieldName = (updateData.name as string | undefined) || field.name || 'Relation';
        const ensuredOptions = await this.ensureRelationHistoryOptions(database, fieldName, sanitizedOptions, user);
        updateData.options = ensuredOptions;
      }
    } else if (data.options !== undefined) {
      updateData.options = data.options;
    }
    if (data.position !== undefined) updateData.position = data.position;
    const updated = await this.prisma.databaseField.update({
      where: { id },
      data: updateData,
    });
    // Into the live document too, or its next save puts the field back as it was
    if (!database.complianceMode) {
      await this.collabSync.syncCollabDatabaseField({ pageId: database.pageId, workspaceId: database.workspaceId }, updated);
    }
    return updated;
  }

  /**
   * Changes a column and moves its cells with it, as the app does in the live document: to a new
   * type, each cell converted and what doesn't fit kept beside it (and brought back when the type
   * changes back); with choices renamed (`renames`, old name to new) or removed, each cell following
   * its choice or keeping it aside. The column and its cells change together.
   */
  async changeDatabaseField(
    id: string,
    payload: { name?: unknown; type?: unknown; options?: unknown; renames?: unknown },
    user?: { userId?: string; userName?: string }
  ) {
    const field = await this.prisma.databaseField.findUnique({
      where: { id },
      select: { id: true, databaseId: true, name: true, type: true, options: true },
    });
    if (!field) throw new NotFoundException('Field not found');
    const database = await this.prisma.database.findUnique({
      where: { id: field.databaseId },
      select: { id: true, pageId: true, workspaceId: true, complianceMode: true },
    });
    if (!database) throw new NotFoundException('Database not found');
    await this.access.requirePageAccess(database.pageId, user, { requireWrite: true });
    if (database.complianceMode) {
      throw new BadRequestException("In a compliance database, each record changed needs a reason: change this column's type or choices in Wikid");
    }
    const fieldOptions = field.options && typeof field.options === 'object' && !Array.isArray(field.options) ? (field.options as Record<string, any>) : {};
    const type = payload.type === undefined ? field.type : (payload.type as DatabaseFieldType);
    if (!Object.values(DatabaseFieldType).includes(type)) throw new BadRequestException(`Not a column type: ${String(payload.type)}`);
    const typeChanged = type !== field.type;
    if (typeChanged && (type === DatabaseFieldType.LINKED_FROM || field.type === DatabaseFieldType.LINKED_FROM)) {
      throw new BadRequestException('A Linked from column shows the rows linking here; it is made and removed in Wikid');
    }
    if (typeChanged && (await this.isKeptColumn(database.id, field.id, field.options))) {
      throw new BadRequestException(`"${field.name}" is kept by Wikid (each row's title, say); its type can't be changed`);
    }
    if (payload.options !== undefined && (!payload.options || typeof payload.options !== 'object' || Array.isArray(payload.options))) {
      throw new BadRequestException('options must be an object');
    }
    const renames = new Map<string, string>();
    if (payload.renames !== undefined) {
      if (!payload.renames || typeof payload.renames !== 'object' || Array.isArray(payload.renames)) throw new BadRequestException('renames must map old choice names to new');
      for (const [from, to] of Object.entries(payload.renames as Record<string, unknown>)) {
        if (typeof to !== 'string' || !to.trim()) throw new BadRequestException(`renames: "${from}" needs a new name`);
        renames.set(from, to.trim());
      }
    }
    // A select's choices (their colours too) stay unless others are given: from select to
    // multi-select and back, or when other options change. Changed to a type that doesn't use them,
    // they're kept aside (as a person column's "several" is), and come back when it changes back.
    const isSelect = (value: string) => value === DatabaseFieldType.SELECT || value === DatabaseFieldType.MULTI_SELECT;
    const keptChoices = isSelect(type) && isSelect(field.type) && Array.isArray(fieldOptions.choices) ? { choices: fieldOptions.choices } : {};
    let options: Record<string, any> =
      (payload.options as Record<string, any> | undefined) ?? (typeChanged ? optionsForTypeChange(field.type, fieldOptions, type) : fieldOptions);
    if (!Array.isArray((payload.options as Record<string, any> | undefined)?.choices) && keptChoices.choices) {
      // Renamed choices, with nothing else given: the choices there, renamed
      const renamed = renames.size ? keptChoices.choices.map((choice: any) => {
        const value = typeof choice === 'string' ? choice : choice?.value;
        if (!renames.has(value)) return choice;
        return typeof choice === 'string' ? renames.get(value) : { ...choice, value: renames.get(value) };
      }) : keptChoices.choices;
      options = { ...options, choices: renamed };
    }
    const name =
      typeof payload.name === 'string' && payload.name.trim() && payload.name.trim() !== field.name
        ? await this.freeColumnName(database.id, payload.name.trim(), field.id)
        : field.name;

    let people: Array<{ id: string; name: string }> = [];
    if (typeChanged) {
      const members = await this.prisma.userWorkspace.findMany({ where: { workspaceId: database.workspaceId }, select: { user: { select: { id: true, displayName: true } } } });
      people = members.map((member) => ({ id: member.user.id, name: member.user.displayName }));
    }
    // What a select becomes is known before the cells are (it gets a choice for each value), so
    // the options are checked after
    const planFor = (rows: Array<{ id: string; data: Record<string, any> }>) => {
      if (typeChanged) return planTypeChange(rows, field, type, options, { people });
      if (isSelect(type) && Array.isArray(options.choices)) return { ...planChoiceChange(rows, field, options.choices, renames), options };
      return { cells: [] as CellChange[], keptCount: 0, options };
    };
    // The live document's rows saved first, so the cells are worked out from them as they are now
    await this.materializer.catchUpDatabase(database.pageId, database.workspaceId);
    const keptKey = keptValueKey(field.id);
    const plainData = (data: Prisma.JsonValue) => (data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, any>) : {});
    const preview = planFor(
      (await this.prisma.databaseRow.findMany({ where: { databaseId: database.id }, orderBy: { position: 'asc' }, select: { id: true, data: true } })).map((row) => ({
        id: row.id,
        data: plainData(row.data),
      }))
    );
    let sanitized: Prisma.InputJsonValue = await this.databaseSetup.sanitizeDatabaseFieldOptions(database, type, preview.options as Prisma.InputJsonValue);
    if (type === DatabaseFieldType.RELATION) sanitized = await this.ensureRelationHistoryOptions(database, name, sanitized, user);

    // The rows locked, read again and changed with the column: only this column's cells change, so
    // an edit to another cell in the meantime stays
    const { updated, plan, before } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "DatabaseRow" WHERE "databaseId" = ${database.id}::uuid FOR UPDATE`;
      const rows = (await tx.databaseRow.findMany({ where: { databaseId: database.id }, orderBy: { position: 'asc' }, select: { id: true, data: true } })).map((row) => ({
        id: row.id,
        data: plainData(row.data),
      }));
      const plan = planFor(rows);
      const dataById = new Map(rows.map((row) => [row.id, row.data]));
      const before = new Map(plan.cells.map((cell) => [cell.rowId, dataById.get(cell.rowId) ?? {}]));
      for (const cell of plan.cells) {
        const data = { ...(dataById.get(cell.rowId) ?? {}) };
        if (cell.value === undefined) delete data[field.id];
        else data[field.id] = cell.value;
        if (cell.kept === undefined) delete data[keptKey];
        else data[keptKey] = cell.kept;
        await tx.databaseRow.update({ where: { id: cell.rowId }, data: { data } });
      }
      // A select's choices from the rows as read now (one may have come in since the preview)
      const finalOptions = typeChanged && isSelect(type) ? ({ ...(sanitized as Record<string, any>), choices: plan.options.choices } as Prisma.InputJsonValue) : sanitized;
      const updated = await tx.databaseField.update({ where: { id }, data: { name, type, options: finalOptions } });
      return { updated, plan, before };
    }, { timeout: 60_000 });
    // Into the live document too, the column and its cells in one change
    await this.collabSync.syncCollabColumnChange(
      { pageId: database.pageId, workspaceId: database.workspaceId },
      updated as { id: string; name: string; type: string; options: Prisma.JsonValue },
      plan.cells.map((cell) => ({
        rowId: cell.rowId,
        values: { [field.id]: cell.value ?? null, [keptKey]: cell.kept ?? null },
        // Choices renamed or removed: a cell picked meanwhile in the live document is left as picked.
        // (Not on a type change, whose cells the live document may hold in another form)
        ...(typeChanged ? {} : { was: { [field.id]: [before.get(cell.rowId)?.[field.id] ?? null, before.get(cell.rowId)?.[keptKey] ?? null] } }),
      }))
    );
    if (renames.size && !typeChanged) await this.renameViewGroups(database.id, field.id, renames);
    return { field: updated, changed: plan.cells.length, kept: plan.keptCount };
  }

  // A column's choices renamed: the groups (a board's columns, by choice) hidden or folded up in the
  // views grouped by it follow, two that became one kept once
  private async renameViewGroups(databaseId: string, fieldId: string, renames: Map<string, string>) {
    const views = await this.prisma.databaseView.findMany({ where: { databaseId }, select: { id: true, config: true } });
    for (const view of views) {
      const config = view.config && typeof view.config === 'object' && !Array.isArray(view.config) ? (view.config as Record<string, any>) : null;
      if (!config || config.groupFieldId !== fieldId) continue;
      const follow = (keys: unknown) => (Array.isArray(keys) ? [...new Set(keys.map((key) => (typeof key === 'string' ? (renames.get(key) ?? key) : key)))] : keys);
      const next = { ...config, hiddenGroups: follow(config.hiddenGroups), collapsedGroups: follow(config.collapsedGroups) };
      if (JSON.stringify(next) !== JSON.stringify(config)) await this.prisma.databaseView.update({ where: { id: view.id }, data: { config: next as Prisma.InputJsonValue } });
    }
  }

  // A column Wikid keeps: each row's title, or one it set up (options.source)
  private async isKeptColumn(databaseId: string, fieldId: string, options: Prisma.JsonValue | null) {
    const source = options && typeof options === 'object' && !Array.isArray(options) ? (options as Record<string, any>).source : null;
    return !!source || fieldId === (await this.databaseSetup.resolveDatabaseTitleFieldId(databaseId));
  }

  async deleteDatabaseField(id: string, user?: { userId?: string; userName?: string }) {
    const field = await this.prisma.databaseField.findUnique({ where: { id }, select: { id: true, databaseId: true, name: true } });
    if (!field) throw new NotFoundException('Field not found');
    const database = await this.prisma.database.findUnique({
      where: { id: field.databaseId },
      select: { pageId: true, workspaceId: true, complianceMode: true },
    });
    if (!database) throw new NotFoundException('Database not found');
    await this.access.requirePageAccess(database.pageId, user, { requireWrite: true });
    // Each row's title: without it, the next column would be made the title (and forced to Text)
    if (id === (await this.databaseSetup.resolveDatabaseTitleFieldId(field.databaseId))) {
      throw new BadRequestException(`"${field.name}" is each row's title; it can't be deleted`);
    }
    const rows = await this.prisma.databaseRow.findMany({ where: { databaseId: field.databaseId }, select: { id: true, data: true } });
    const updates = rows.map((row) => {
      const data = typeof row.data === 'object' && row.data !== null ? { ...(row.data as any) } : {};
      if (field.id in data) {
        delete data[field.id];
      }
      return this.prisma.databaseRow.update({ where: { id: row.id }, data: { data } });
    });
    if (updates.length) {
      await this.prisma.$transaction(updates);
    }
    const deleted = await this.prisma.databaseField.delete({ where: { id } });
    // Out of the live document too, or its next save brings the field back
    if (!database.complianceMode) {
      await this.collabSync.deleteCollabDatabaseField({ pageId: database.pageId, workspaceId: database.workspaceId }, id);
    }
    const forms = await this.prisma.databaseForm.findMany({
      where: { databaseId: field.databaseId },
      select: { id: true, fields: true },
    });
    // Clean every form first, then apply the updates in one transaction
    const cleanedForms = await Promise.all(
      forms.map(async (form) => {
        if (!Array.isArray(form.fields)) return null;
        const cleaned = await this.databaseValues.sanitizeDatabaseFormFields(field.databaseId, form.fields);
        return cleaned.length === form.fields.length ? null : { id: form.id, fields: cleaned };
      })
    );
    const toApply = cleanedForms
      .filter((form): form is NonNullable<typeof form> => !!form)
      .map((form) => this.prisma.databaseForm.update({ where: { id: form.id }, data: { fields: form.fields } }));
    if (toApply.length) {
      await this.prisma.$transaction(toApply);
    }
    return deleted;
  }

  async createDatabaseRow(
    pageId: string,
    payload: { data?: Prisma.InputJsonValue; position?: Prisma.Decimal; strict?: boolean },
    user?: { userId?: string; userName?: string },
    options: { rowId?: string } = {}
  ) {
    const database = await this.getDatabaseForPage(pageId, user, { requireWrite: true });
    if (payload.strict === true && payload.data !== undefined) {
      payload = { ...payload, data: await this.databaseValues.checkCells(database.id, database.workspaceId, payload.data, null) };
    }
    const databasePage = await this.prisma.page.findUnique({
      where: { id: database.pageId },
      select: { id: true, workspaceId: true, visibility: true, wikiHomeId: true },
    });
    const fields = await this.prisma.databaseField.findMany({
      where: { databaseId: database.id },
      select: { id: true, name: true, type: true, options: true, position: true },
    });
    const assetTagFieldIds = this.getAssetTagFieldIds(fields);
    const requestedRowId = typeof options.rowId === 'string' && isUuid(options.rowId) ? options.rowId : null;
    const rowId = requestedRowId || (assetTagFieldIds.length ? randomUUID() : null);
    const position = payload.position ?? (await this.databaseSetup.nextDatabaseRowPosition(database.id));
    const data = payload.data ? await this.sanitizeDatabaseRowData(database.id, payload.data) : {};
    let dataWithAssetTags = rowId
      ? this.applyAssetTagValues(data as Record<string, any>, assetTagFieldIds, rowId)
      : (data as Record<string, any>);
    let complianceStatus: string | null = null;
    if (database.complianceMode) {
      const existingRecordId =
        dataWithAssetTags &&
        typeof dataWithAssetTags === 'object' &&
        !Array.isArray(dataWithAssetTags) &&
        typeof (dataWithAssetTags as Record<string, any>)[COMPLIANCE_RECORD_KEY] === 'string'
          ? (dataWithAssetTags as Record<string, any>)[COMPLIANCE_RECORD_KEY].trim()
          : '';
      if (isUuid(existingRecordId)) {
        const statusMap = await this.compliance.getRecordStatuses([existingRecordId], user, {
          workspaceId: database.workspaceId,
          databaseId: database.id,
        });
        complianceStatus = statusMap.get(existingRecordId) ?? null;
      } else {
        const { workflowVersionId, schemaVersionId } = await this.ensureComplianceVersions(database, fields, user);
        if (!workflowVersionId || !schemaVersionId) {
          throw new Error('Compliance workflow or schema is not configured.');
        }
        const complianceData =
          dataWithAssetTags && typeof dataWithAssetTags === 'object' && !Array.isArray(dataWithAssetTags)
            ? { ...(dataWithAssetTags as Record<string, any>) }
            : {};
        delete complianceData.__pageId;
        delete complianceData[COMPLIANCE_RECORD_KEY];
        const result = await this.compliance.submitRecord(
          {
            workspaceId: database.workspaceId,
            databaseId: database.id,
            workflowVersionId,
            schemaVersionId,
            data: complianceData,
          },
          user
        );
        const recordId = result?.record?.id;
        if (recordId) {
          dataWithAssetTags = { ...(dataWithAssetTags as Record<string, any>), [COMPLIANCE_RECORD_KEY]: recordId };
          complianceStatus = result?.record?.status ?? null;
        }
      }
    }
    const rawData =
      payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
        ? (payload.data as Record<string, any>)
        : null;
    const { field: titleField } = await this.databaseSetup.ensureDatabaseTitleField(database.id);
    const hasTitleUpdate = !!(titleField?.id && rawData && Object.prototype.hasOwnProperty.call(rawData, titleField.id));
    const titleValue = hasTitleUpdate ? normalizePageTitle(rawData?.[titleField?.id as string]) : '';
    let pageRecord: { id: string } | null = null;
    if (hasTitleUpdate && databasePage) {
      pageRecord = await this.createDatabaseRowPage(databasePage, titleValue, user);
    }
    const dataWithPageId =
      pageRecord && dataWithAssetTags && typeof dataWithAssetTags === 'object' && !Array.isArray(dataWithAssetTags)
        ? { ...(dataWithAssetTags as Record<string, any>), __pageId: pageRecord.id }
        : dataWithAssetTags;
    const created = await this.prisma.databaseRow.create({
      data: {
        ...(rowId ? { id: rowId } : {}),
        databaseId: database.id,
        data: dataWithPageId,
        position,
        ...(pageRecord ? { pageId: pageRecord.id } : {}),
        ...(isUuid(user?.userId) ? { createdById: user?.userId } : {}),
      },
    });
    if (!database.complianceMode) {
      await this.collabSync.updateCollabDatabaseRowForPage({ pageId: database.pageId, workspaceId: database.workspaceId }, created);
      await this.collabSync.pushCollabDatabaseRowUpdate({ pageId: database.pageId, workspaceId: database.workspaceId }, created);
    }
    await this.logRelationHistoryChanges({
      database: {
        id: database.id,
        pageId: database.pageId,
        workspaceId: database.workspaceId,
        complianceMode: database.complianceMode,
      },
      fields,
      rowId: created.id,
      previousData: null,
      nextData:
        created.data && typeof created.data === 'object' && !Array.isArray(created.data)
          ? (created.data as Record<string, any>)
          : null,
      user,
    });
    if (complianceStatus) {
      return { ...created, complianceStatus };
    }
    return created;
  }

  async updateDatabaseRow(
    id: string,
    // data: the row's cells, all of them (a cell left out is cleared); cells: only the cells given
    // change (null clears one), so a change made meanwhile to another cell stays
    data: { data?: Prisma.InputJsonValue; cells?: Record<string, unknown>; position?: Prisma.Decimal; strict?: boolean; reason?: string },
    user?: { userId?: string; userName?: string },
    // amended: the change is already in the compliance record (a form's amendment)
    options: { amended?: boolean } = {},
    // How many times a `cells` change found the row changed under it, and started again
    attempt = 0
  ): Promise<any> {
    const given = data;
    if (data.data !== undefined && data.cells !== undefined) throw new BadRequestException("Give a row's cells as data (all of them) or cells (only those that change), not both");
    const updateData: Prisma.DatabaseRowUncheckedUpdateInput = {};
    const row = await this.prisma.databaseRow.findUnique({
      where: { id },
      select: { id: true, databaseId: true, pageId: true, data: true, updatedAt: true },
    });
    if (!row) throw new NotFoundException('Row not found');
    const database = await this.prisma.database.findUnique({
      where: { id: row.databaseId },
      select: { id: true, pageId: true, workspaceId: true, complianceMode: true },
    });
    if (!database) throw new NotFoundException('Database not found');
    await this.access.requirePageAccess(database.pageId, user, { requireWrite: true });
    const partial = data.data === undefined && !!data.cells && typeof data.cells === 'object' && !Array.isArray(data.cells);
    if (partial) {
      const stored: Record<string, any> = row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? (row.data as Record<string, any>) : {};
      const merged = { ...stored };
      for (const [key, value] of Object.entries(data.cells as Record<string, unknown>)) {
        if (value === null || value === undefined) delete merged[key];
        else merged[key] = value;
        // A cell changed: what was kept beside it goes, as editing it in the app does
        if (!sameCell(stored[key], value)) delete merged[keptValueKey(key)];
      }
      data = { ...data, data: merged };
    }
    // Something done that starting again would do twice (a row page made)
    let doneOnce = false;
    if (data.strict === true && data.data !== undefined) {
      data = { ...data, data: await this.databaseValues.checkCells(database.id, database.workspaceId, data.data, row.data) };
    }
    const databasePage = await this.prisma.page.findUnique({
      where: { id: database.pageId },
      select: { id: true, workspaceId: true, visibility: true, wikiHomeId: true },
    });
    let fieldsForHistory: Array<{ id: string; name: string; type: DatabaseFieldType; options: Prisma.JsonValue | null }> | null = null;
    let previousData: Record<string, any> | null = null;
    let nextData: Record<string, any> | null = null;
    const { field: titleField } = await this.databaseSetup.ensureDatabaseTitleField(row.databaseId);
    const rawData =
      data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? (data.data as Record<string, any>) : null;
    // (With `cells`, only when the title is one of them: the rest of the row is as stored, and the
    // stored title may be older than the page's)
    const titleSource = partial ? (data.cells as Record<string, unknown>) : rawData;
    const hasTitleUpdate = !!(titleField?.id && titleSource && Object.prototype.hasOwnProperty.call(titleSource, titleField.id));
    const titleValue = hasTitleUpdate ? normalizePageTitle(rawData?.[titleField?.id as string]) : '';
    let pageRecord: any = null;
    if (data.data !== undefined) {
      const existingCells = row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? (row.data as Record<string, any>) : null;
      const sanitized = await this.sanitizeDatabaseRowData(row.databaseId, data.data, existingCells);
      const fields = await this.prisma.databaseField.findMany({
        where: { databaseId: row.databaseId },
        select: { id: true, name: true, type: true, options: true },
      });
      fieldsForHistory = fields;
      const assetTagFieldIds = this.getAssetTagFieldIds(fields);
      const existingData =
        row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? (row.data as Record<string, any>) : null;
      const updatedData = assetTagFieldIds.length
        ? this.applyAssetTagValuesFromExisting(sanitized as Record<string, any>, assetTagFieldIds, existingData, row.id)
        : (sanitized as Record<string, any>);
      if (database.complianceMode && existingData) {
        const recordId = typeof existingData[COMPLIANCE_RECORD_KEY] === 'string' ? existingData[COMPLIANCE_RECORD_KEY] : '';
        if (isUuid(recordId) && !Object.prototype.hasOwnProperty.call(updatedData, COMPLIANCE_RECORD_KEY)) {
          updatedData[COMPLIANCE_RECORD_KEY] = recordId;
        }
        // A change to the record's cells is an amendment, with a reason, kept in its history
        const cells = (source: Record<string, any>) =>
          Object.fromEntries(fields.filter((field) => source[field.id] !== undefined).map((field) => [field.id, source[field.id]]));
        const changed = JSON.stringify(cells(existingData)) !== JSON.stringify(cells(updatedData));
        if (changed && isUuid(recordId) && !options.amended) {
          const reason = typeof data.reason === 'string' ? data.reason.trim() : '';
          if (!reason) throw new BadRequestException('A reason is required to change a compliance record');
          const { schemaVersionId } = await this.ensureComplianceVersions(database, fields, user);
          await this.compliance.amendRecord(recordId, { data: cells(updatedData), reason, schemaVersionId }, user);
        }
      }
      updateData.data = updatedData;
      previousData = existingData;
      nextData = updateData.data && typeof updateData.data === 'object' && !Array.isArray(updateData.data) ? (updateData.data as Record<string, any>) : null;
    }
    if (data.position !== undefined) updateData.position = data.position;
    if (hasTitleUpdate && databasePage) {
      if (!row.pageId) {
        pageRecord = await this.createDatabaseRowPage(databasePage, titleValue, user);
        updateData.pageId = pageRecord.id;
        doneOnce = true;
      }
      const pageId = row.pageId || pageRecord?.id || null;
      if (pageId) {
        pageRecord = await this.prisma.page.update({
          where: { id: pageId },
          data: { title: titleValue },
        });
        await this.collabSync.updateCollabTitleForPage(
          { id: pageRecord.id, workspaceId: pageRecord.workspaceId, kind: pageRecord.kind },
          pageRecord.title
        );
        this.collabSync.announcePagesChanged(pageRecord.workspaceId, [pageRecord.id]);
        if (updateData.data && typeof updateData.data === 'object' && !Array.isArray(updateData.data)) {
          (updateData.data as Record<string, any>).__pageId = pageId;
        }
      }
    }
    // With `cells`, only onto the row as it was read: changed since (another cell, say), it starts
    // again from the row as it is now. (Not a compliance database's: its amendment is recorded by now)
    const checked = partial && !database.complianceMode;
    if (checked) {
      const written = await this.prisma.databaseRow.updateMany({ where: { id, updatedAt: row.updatedAt }, data: updateData as Prisma.DatabaseRowUncheckedUpdateManyInput });
      if (!written.count) {
        if (!doneOnce && attempt < 3) return this.updateDatabaseRow(id, given, user, options, attempt + 1);
        throw new ConflictException('The row changed while this was being saved; try again');
      }
    }
    const updatedRow = checked
      ? await this.prisma.databaseRow.findUniqueOrThrow({ where: { id } })
      : await this.prisma.databaseRow.update({
          where: { id },
          data: updateData,
        });
    if (!database.complianceMode && (updateData.data !== undefined || updateData.pageId !== undefined)) {
      // Only the cells given changed: just those into the live document, which may have newer ones
      const values = partial ? changedCells(previousData ?? {}, (updatedRow.data as Record<string, any>) ?? {}) : null;
      await this.collabSync.updateCollabDatabaseRowForPage({ pageId: database.pageId, workspaceId: database.workspaceId }, updatedRow, values);
      await this.collabSync.pushCollabDatabaseRowUpdate({ pageId: database.pageId, workspaceId: database.workspaceId }, updatedRow, values);
    }
    if (fieldsForHistory && updateData.data !== undefined) {
      await this.logRelationHistoryChanges({
        database,
        fields: fieldsForHistory,
        rowId: updatedRow.id,
        previousData,
        nextData:
          updatedRow.data && typeof updatedRow.data === 'object' && !Array.isArray(updatedRow.data)
            ? (updatedRow.data as Record<string, any>)
            : nextData,
        user,
      });
    }
    if (pageRecord) {
      return { row: updatedRow, page: pageRecord };
    }
    return updatedRow;
  }

  async ensureDatabaseRowPage(
    id: string,
    payload: { title?: string; pageId?: string; data?: Prisma.InputJsonValue; position?: Prisma.Decimal },
    user?: { userId?: string; userName?: string }
  ) {
    let row = await this.prisma.databaseRow.findUnique({
      where: { id },
      select: { id: true, databaseId: true, pageId: true, data: true },
    });
    if (!row) {
      const pageId = isUuid(payload.pageId) ? payload.pageId : null;
      if (!pageId) throw new NotFoundException('Row not found');
      const database = await this.getDatabaseForPage(pageId, user, { requireWrite: true });
      const position = payload.position ?? (await this.databaseSetup.nextDatabaseRowPosition(database.id));
      const data = payload.data ? await this.sanitizeDatabaseRowData(database.id, payload.data) : {};
      try {
        row = await this.prisma.databaseRow.create({
          data: {
            id,
            databaseId: database.id,
            data,
            position,
            ...(isUuid(user?.userId) ? { createdById: user?.userId } : {}),
          },
          select: { id: true, databaseId: true, pageId: true, data: true },
        });
      } catch (err) {
        // Saved from the live document meanwhile (a row added in the table is): carry on with that
        if ((err as { code?: string })?.code !== 'P2002') throw err;
        row = await this.prisma.databaseRow.findUnique({
          where: { id },
          select: { id: true, databaseId: true, pageId: true, data: true },
        });
        if (!row) throw err;
      }
    }
    const database = await this.prisma.database.findUnique({
      where: { id: row.databaseId },
      select: { pageId: true },
    });
    if (!database) throw new NotFoundException('Database not found');
    await this.access.requirePageAccess(database.pageId, user, { requireWrite: true });
    if (row.pageId) {
      const page = await this.prisma.page.findUnique({ where: { id: row.pageId } });
      // The row's page is a page like any other: only one this person may open (and edit, to rename)
      if (page) await this.access.requirePageAccess(row.pageId, user, { requireWrite: typeof payload.title === 'string', allowDeleted: true });
      if (page && typeof payload.title === 'string') {
        const nextTitle = normalizePageTitle(payload.title);
        const updatedPage = await this.prisma.page.update({
          where: { id: row.pageId },
          data: { title: nextTitle },
        });
        await this.collabSync.updateCollabTitleForPage(
          { id: updatedPage.id, workspaceId: updatedPage.workspaceId, kind: updatedPage.kind },
          updatedPage.title
        );
        this.collabSync.announcePagesChanged(updatedPage.workspaceId, [updatedPage.id]);
        return { row, page: updatedPage };
      }
      return { row, page };
    }
    const databasePage = await this.prisma.page.findUnique({
      where: { id: database.pageId },
      select: { id: true, workspaceId: true, visibility: true, wikiHomeId: true },
    });
    if (!databasePage) throw new NotFoundException('Database page not found');
    const titleFieldId = await this.databaseSetup.resolveDatabaseTitleFieldId(row.databaseId);
    const fallbackTitle =
      titleFieldId && row.data && typeof row.data === 'object' && !Array.isArray(row.data)
        ? (row.data as Record<string, any>)[titleFieldId]
        : undefined;
    const nextTitle = normalizePageTitle(payload.title ?? fallbackTitle);
    const page = await this.createDatabaseRowPage(databasePage, nextTitle, user);
    const nextData = row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? { ...row.data } : {};
    nextData.__pageId = page.id;
    let updatedRow;
    try {
      updatedRow = await this.prisma.databaseRow.update({
        where: { id },
        data: { pageId: page.id, data: nextData },
      });
    } catch (err) {
      updatedRow = await this.prisma.databaseRow.update({
        where: { id },
        data: { data: nextData },
      });
    }
    return { row: updatedRow, page };
  }

  /**
   * Deletes a row. Its page goes to the Bin with it (out of search and the wiki's page list), and
   * rows elsewhere linking to it stop linking to it, rather than showing it as "Untitled page".
   */
  async deleteDatabaseRow(id: string, user?: { userId?: string; userName?: string }, reason?: string) {
    const row = await this.prisma.databaseRow.findUnique({ where: { id }, select: { databaseId: true, pageId: true, data: true } });
    if (!row) throw new NotFoundException('Row not found');
    const database = await this.prisma.database.findUnique({
      where: { id: row.databaseId },
      select: { pageId: true, workspaceId: true, complianceMode: true },
    });
    if (!database) throw new NotFoundException('Database not found');
    await this.access.requirePageAccess(database.pageId, user, { requireWrite: true });
    // A compliance record isn't deleted: it's archived, with a reason, and stays in the audit trail
    const recordId = database.complianceMode ? (row.data as Record<string, any> | null)?.[COMPLIANCE_RECORD_KEY] : null;
    if (isUuid(recordId)) {
      const why = typeof reason === 'string' ? reason.trim() : '';
      if (!why) throw new BadRequestException('A reason is required to delete a compliance record');
      await this.compliance.archiveRecord(recordId, user, why);
    }
    if (row.pageId) {
      const page = await this.prisma.page.findUnique({ where: { id: row.pageId }, select: { isDeleted: true } });
      // A page this person can't delete (someone else's private one) stays; the row still goes
      if (page && !page.isDeleted) await this.pages.deletePage(row.pageId, user).catch((err) => {
        if (!(err instanceof ForbiddenException)) throw err;
      });
    }
    const deleted = await this.prisma.databaseRow.delete({ where: { id } });
    if (!database.complianceMode) {
      await this.collabSync.deleteCollabDatabaseRowForPage({ pageId: database.pageId, workspaceId: database.workspaceId }, id);
      await this.collabSync.pushCollabDatabaseRowDelete({ pageId: database.pageId, workspaceId: database.workspaceId }, id);
    }
    await this.unlinkRow(database.pageId, database.workspaceId, id, user);
    return deleted;
  }

  // Takes a deleted row out of the relation cells pointing at its database. Each linking row is
  // changed under a lock (two deletes at once would otherwise each put back the other's link); in a
  // compliance database the change is an amendment, so the record's history shows it.
  private async unlinkRow(databasePageId: string, workspaceId: string, rowId: string, user?: { userId?: string; userName?: string }) {
    const fields = (
      await this.prisma.databaseField.findMany({
        where: { type: DatabaseFieldType.RELATION, database: { workspaceId } },
        select: { id: true, options: true, databaseId: true },
      })
    ).filter((field) => this.databaseSetup.normalizeRelationOptions(field.options ?? null)?.pageId === databasePageId);
    if (!fields.length) return;
    const linksTo = (value: unknown) => [value].flat().some((entry: any) => entry === rowId || entry?.id === rowId);
    const databaseIds = [...new Set(fields.map((field) => field.databaseId))];
    // Only rows that mention the id at all, rather than every row of every linking database
    const candidates = await this.prisma.$queryRaw<{ id: string; databaseId: string }[]>(Prisma.sql`
      SELECT id, "databaseId" FROM "DatabaseRow"
      WHERE "databaseId" IN (${Prisma.join(databaseIds.map((id) => Prisma.sql`${id}::uuid`))})
        AND data::text LIKE ${`%${rowId}%`}
    `);
    for (const candidate of candidates) {
      const fieldIds = fields.filter((field) => field.databaseId === candidate.databaseId).map((field) => field.id);
      const updated = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "DatabaseRow" WHERE id = ${candidate.id}::uuid FOR UPDATE`;
        const other = await tx.databaseRow.findUnique({ where: { id: candidate.id } });
        const data = other?.data && typeof other.data === 'object' && !Array.isArray(other.data) ? { ...(other.data as Record<string, any>) } : null;
        if (!data || !fieldIds.some((fieldId) => linksTo(data[fieldId]))) return null;
        for (const fieldId of fieldIds) {
          if (!linksTo(data[fieldId])) continue;
          const rest = Array.isArray(data[fieldId]) ? data[fieldId].filter((entry: any) => !linksTo(entry)) : [];
          if (rest.length) data[fieldId] = rest;
          else delete data[fieldId];
        }
        return tx.databaseRow.update({ where: { id: candidate.id }, data: { data } });
      });
      if (!updated) continue;
      const linking = await this.prisma.database.findUnique({
        where: { id: candidate.databaseId },
        select: { id: true, pageId: true, workspaceId: true, complianceMode: true },
      });
      if (!linking) continue;
      if (linking.complianceMode) {
        const recordId = (updated.data as Record<string, any>)?.[COMPLIANCE_RECORD_KEY];
        if (isUuid(recordId)) {
          const linkingFields = await this.prisma.databaseField.findMany({
            where: { databaseId: linking.id },
            select: { id: true, name: true, type: true, options: true },
          });
          const { schemaVersionId } = await this.ensureComplianceVersions(linking, linkingFields, user);
          const cells = Object.fromEntries(
            linkingFields.filter((field) => (updated.data as Record<string, any>)[field.id] !== undefined).map((field) => [field.id, (updated.data as Record<string, any>)[field.id]])
          );
          await this.compliance.amendRecord(recordId, { data: cells, reason: 'A linked row was deleted', schemaVersionId }, user);
        }
        continue;
      }
      const target = { pageId: linking.pageId, workspaceId };
      await this.collabSync.updateCollabDatabaseRowForPage(target, updated);
      await this.collabSync.pushCollabDatabaseRowUpdate(target, updated);
    }
  }
}
