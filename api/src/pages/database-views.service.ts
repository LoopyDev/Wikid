import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { databaseStateFromYjsState } from '../collab/collab-database.util';
import { PageAccessService } from './page-access.service';
import { DatabasesService } from './databases.service';
import { POSITION_INCREMENT, normalizeFormIcon } from './pages.shared';

// Database views (table, gallery, board): their type, filters, sorts and grouping.
@Injectable()
export class DatabaseViewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PageAccessService,
    private readonly databases: DatabasesService,
  ) {}

  // A view's icon unless it's given one: its type's (a board's a kanban, not every view a table)
  private readonly DEFAULT_VIEW_ICONS: Record<string, string> = { TABLE: 'icon:table', GALLERY: 'icon:grid-3x3-gap', BOARD: 'icon:kanban', LIST: 'icon:list-ul' };
  private defaultViewIcon(type: string) {
    return this.DEFAULT_VIEW_ICONS[type] ?? this.DEFAULT_VIEW_ICONS.TABLE;
  }

  private readonly VIEW_TYPES = ['TABLE', 'GALLERY', 'BOARD', 'LIST'];
  private readonly VIEW_FILTER_OPERATORS = [
    'is',
    'is_not',
    // A select that's any of, or none of, several choices (the value a list of them)
    'is_any_of',
    'is_none_of',
    'contains',
    'not_contains',
    'is_empty',
    'is_not_empty',
    'gt',
    'gte',
    'lt',
    'lte',
    'before',
    'after',
    'on_or_before',
    'on_or_after',
    'is_checked',
    'is_unchecked',
    'is_me',
    'is_not_me',
  ];

  private readonly LIST_OPERATORS = ['is_any_of', 'is_none_of'];

  private choiceList(value: unknown) {
    const items = Array.isArray(value) ? value : [value];
    return items.filter((item): item is string => typeof item === 'string' && item.trim() !== '').slice(0, 200);
  }

  private normalizeViewType(value: unknown) {
    const upper = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return this.VIEW_TYPES.includes(upper) ? upper : 'TABLE';
  }

  private async nextDatabaseViewPosition(databaseId: string) {
    const last = await this.prisma.databaseView.findFirst({
      where: { databaseId },
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    return last?.position ? last.position.plus(POSITION_INCREMENT) : POSITION_INCREMENT;
  }

  /**
   * A database's column ids: saved ones, and those in its live document not yet saved (columns
   * reach the database tables only every few minutes, and a view may already use a new one).
   */
  private async databaseFieldIds(databaseId: string) {
    const fields = await this.prisma.databaseField.findMany({
      where: { databaseId },
      select: { id: true, type: true },
    });
    const fieldIds = new Set(fields.map((f) => f.id));
    const urlFieldIds = new Set(fields.filter((f) => f.type === 'URL').map((f) => f.id));
    const selectFieldIds = new Set(fields.filter((f) => f.type === 'SELECT' || f.type === 'MULTI_SELECT').map((f) => f.id));
    const database = await this.prisma.database.findUnique({ where: { id: databaseId }, select: { pageId: true, workspaceId: true } });
    if (database) {
      const doc = await this.prisma.collabDoc.findUnique({
        where: { documentName: `ws:${database.workspaceId}:db:${database.pageId}` },
        select: { state: true },
      });
      if (doc?.state) {
        try {
          databaseStateFromYjsState(Buffer.from(doc.state)).fields.forEach((field) => {
            fieldIds.add(field.id);
            if (field.type === 'URL') urlFieldIds.add(field.id);
            if (field.type === 'SELECT' || field.type === 'MULTI_SELECT') selectFieldIds.add(field.id);
          });
        } catch {
          // Saved columns only
        }
      }
    }
    return { fieldIds, urlFieldIds, selectFieldIds };
  }

  private async sanitizeDatabaseViewConfig(databaseId: string, config: unknown) {
    const { fieldIds, urlFieldIds, selectFieldIds } = await this.databaseFieldIds(databaseId);
    const source = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, any>) : {};

    const rawFilters = source.filters && typeof source.filters === 'object' ? source.filters : {};
    const match = rawFilters.match === 'OR' ? 'OR' : 'AND';
    const rules = Array.isArray(rawFilters.rules)
      ? rawFilters.rules
          .filter((rule: any) => rule && typeof rule === 'object' && fieldIds.has(rule.fieldId))
          .filter((rule: any) => this.VIEW_FILTER_OPERATORS.includes(rule.operator))
          .map((rule: any) => ({
            fieldId: rule.fieldId as string,
            operator: rule.operator as string,
            // "Any of"/"none of": a list of choices (one on its own made a list of one; anything else
            // dropped). Otherwise arbitrary JSON (string/number/boolean/array); default to null.
            value: this.LIST_OPERATORS.includes(rule.operator) ? this.choiceList(rule.value) : rule.value === undefined ? null : rule.value,
          }))
          .slice(0, 50)
      : [];

    const sorts = Array.isArray(source.sorts)
      ? source.sorts
          .filter((sort: any) => sort && typeof sort === 'object' && fieldIds.has(sort.fieldId))
          .map((sort: any) => ({
            fieldId: sort.fieldId as string,
            direction: sort.direction === 'desc' ? 'desc' : 'asc',
          }))
          .slice(0, 20)
      : [];

    const hiddenFieldIds = Array.isArray(source.hiddenFieldIds)
      ? source.hiddenFieldIds.filter((id: any) => typeof id === 'string' && fieldIds.has(id))
      : [];

    const groupFieldId = fieldIds.has(source.groupFieldId) ? (source.groupFieldId as string) : null;
    // The groups (a board's columns: a choice's value, or __none__ for "No value") the view hides,
    // and those shown folded up
    const groupKeys = (value: unknown) =>
      Array.isArray(value) ? [...new Set(value.filter((key): key is string => typeof key === 'string' && key !== '' && key.length <= 500))].slice(0, 500) : [];
    const hiddenGroups = groupFieldId ? groupKeys(source.hiddenGroups) : [];
    const collapsedGroups = groupFieldId ? groupKeys(source.collapsedGroups) : [];
    const cardFieldId = fieldIds.has(source.cardFieldId) ? (source.cardFieldId as string) : null;
    // A board's or gallery's cards in the colour of their value in this (select) column
    const cardColorFieldId = selectFieldIds.has(source.cardColorFieldId) ? (source.cardColorFieldId as string) : null;
    // How cards (and a board's columns) show their colour: a stripe, or a soft tint
    const cardColorStyle = source.cardColorStyle === 'tint' ? 'tint' : 'stripe';
    // Gallery cards: which columns they show (null: every column the view shows), and how many of
    // a cover's linked rows before "Show more"
    const cardFieldIds = Array.isArray(source.cardFieldIds)
      ? [...new Set(source.cardFieldIds.filter((id: any) => typeof id === 'string' && fieldIds.has(id)))]
      : null;
    const rawMax = Number(source.coverMaxItems);
    const coverMaxItems = Number.isInteger(rawMax) && rawMax >= 1 ? Math.min(rawMax, 50) : null;
    // Gallery cards in their colours: select options, linked rows' and their own row's
    const showColors = source.showColors === true;
    // A list view: the (URL) column whose link a row opens, rather than its page
    const openFieldId = urlFieldIds.has(source.openFieldId) ? (source.openFieldId as string) : null;

    return {
      filters: { match, rules },
      sorts,
      hiddenFieldIds,
      groupFieldId,
      hiddenGroups,
      collapsedGroups,
      cardFieldId,
      cardColorFieldId,
      cardColorStyle,
      cardFieldIds,
      coverMaxItems,
      showColors,
      openFieldId,
    };
  }

  async createDatabaseView(
    pageId: string,
    payload: { name?: string; type?: string; icon?: string; config?: unknown; position?: Prisma.Decimal; isDefault?: boolean },
    user?: { userId?: string; userName?: string }
  ) {
    const database = await this.databases.getDatabaseForPage(pageId, user, { requireWrite: true });
    const rawName = typeof payload.name === 'string' ? payload.name.trim() : '';
    const name = rawName || 'View';
    const type = this.normalizeViewType(payload.type);
    const icon = normalizeFormIcon(payload.icon) || this.defaultViewIcon(type);
    const position = payload.position ?? (await this.nextDatabaseViewPosition(database.id));
    const config = await this.sanitizeDatabaseViewConfig(database.id, payload.config);
    const data = { databaseId: database.id, name, type, icon, config, position };
    if (payload.isDefault !== true) return this.prisma.databaseView.create({ data });
    // Made, and the database opens on it, together
    return this.prisma.$transaction(async (tx) => {
      const view = await tx.databaseView.create({ data });
      await tx.database.update({ where: { id: database.id }, data: { defaultViewId: view.id } });
      return view;
    });
  }

  async updateDatabaseView(
    id: string,
    // config: all of the view's settings; configPatch: only these change (null takes one back to
    // none), onto the settings as they are when saved, so changes made meanwhile to others stay
    // isDefault: whether the database opens on this view (false: on the table of all its rows again)
    payload: { name?: string; type?: string; icon?: string; config?: unknown; configPatch?: unknown; position?: Prisma.Decimal; isDefault?: boolean },
    user?: { userId?: string; userName?: string }
  ) {
    if (payload.config !== undefined && payload.configPatch !== undefined) {
      throw new BadRequestException("Give a view's settings as config (all of them) or configPatch (only those that change), not both");
    }
    const view = await this.prisma.databaseView.findUnique({
      where: { id },
      select: { id: true, databaseId: true, type: true, icon: true },
    });
    if (!view) throw new NotFoundException('View not found');
    const database = await this.prisma.database.findUnique({
      where: { id: view.databaseId },
      select: { pageId: true },
    });
    if (!database) throw new NotFoundException('Database not found');
    await this.access.requirePageAccess(database.pageId, user, { requireWrite: true });
    // Its other changes first: one refused leaves which view the database opens on as it was
    const updated = await this.saveViewChanges(id, view, payload);
    if (payload.isDefault !== undefined) await this.setOpeningView(view.databaseId, id, payload.isDefault);
    return updated;
  }

  // Whether the database opens on this view (false: on the table of all its rows again, if it was
  // this one: another made it meanwhile stays)
  private async setOpeningView(databaseId: string, viewId: string, opensOn: boolean) {
    if (!opensOn) {
      await this.prisma.database.updateMany({ where: { id: databaseId, defaultViewId: viewId }, data: { defaultViewId: null } });
      return;
    }
    try {
      await this.prisma.database.update({ where: { id: databaseId }, data: { defaultViewId: viewId } });
    } catch (err) {
      // (Deleted meanwhile)
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') throw new NotFoundException('View not found');
      throw err;
    }
  }

  private async saveViewChanges(
    id: string,
    { databaseId, type: currentType, icon: currentIcon }: { databaseId: string; type: string; icon: string | null },
    payload: { name?: string; type?: string; icon?: string; config?: unknown; configPatch?: unknown; position?: Prisma.Decimal },
  ) {
    const updateData: Prisma.DatabaseViewUpdateInput = {};
    if (typeof payload.name === 'string') {
      updateData.name = payload.name.trim() || 'View';
    }
    if (payload.type !== undefined) {
      updateData.type = this.normalizeViewType(payload.type);
      // Its new type's icon comes with it, if it had its old type's (or the table's, as every view
      // was given): not one chosen for it
      if (payload.icon === undefined && (!currentIcon || currentIcon === this.defaultViewIcon(currentType) || currentIcon === this.defaultViewIcon('TABLE'))) {
        updateData.icon = this.defaultViewIcon(updateData.type);
      }
    }
    if (payload.icon !== undefined) {
      updateData.icon = normalizeFormIcon(payload.icon) || this.defaultViewIcon(typeof updateData.type === 'string' ? updateData.type : currentType);
    }
    if (payload.position !== undefined) {
      updateData.position = payload.position;
    }
    if (payload.config !== undefined) {
      updateData.config = await this.sanitizeDatabaseViewConfig(databaseId, payload.config);
    }
    const patch = payload.configPatch;
    if (patch === undefined) {
      return this.prisma.databaseView.update({
        where: { id },
        data: updateData,
      });
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new BadRequestException('configPatch must be an object');
    // Onto the settings as they are, written only if no one changed them since they were read (else
    // read again): two at once both count
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await this.prisma.databaseView.findUniqueOrThrow({ where: { id }, select: { config: true, updatedAt: true } });
      const merged: Record<string, unknown> =
        current.config && typeof current.config === 'object' && !Array.isArray(current.config) ? { ...(current.config as Record<string, unknown>) } : {};
      for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
        // (Settings by name only: not an object's own machinery)
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        if (value === null) delete merged[key];
        else merged[key] = value;
      }
      // Grouped by another column: the groups hidden or folded up were the last one's ('No value'
      // and any choice the two share would otherwise carry over), unless given with it
      const previous = (current.config as Record<string, unknown> | null)?.groupFieldId ?? null;
      if ((merged.groupFieldId ?? null) !== previous) {
        if (!('hiddenGroups' in (patch as object))) delete merged.hiddenGroups;
        if (!('collapsedGroups' in (patch as object))) delete merged.collapsedGroups;
      }
      const config = await this.sanitizeDatabaseViewConfig(databaseId, merged);
      // (Its settings compared too: two saves in the same millisecond have the same time)
      const unchanged: Prisma.DatabaseViewWhereInput = {
        id,
        updatedAt: current.updatedAt,
        config: current.config === null ? { equals: Prisma.AnyNull } : { equals: current.config as Prisma.InputJsonValue },
      };
      const written = await this.prisma.databaseView.updateMany({ where: unchanged, data: { ...updateData, config } as Prisma.DatabaseViewUpdateManyMutationInput });
      if (written.count) return this.prisma.databaseView.findUniqueOrThrow({ where: { id } });
    }
    throw new ConflictException('The view changed while this was being saved; try again');
  }

  async deleteDatabaseView(id: string, user?: { userId?: string; userName?: string }) {
    const view = await this.prisma.databaseView.findUnique({
      where: { id },
      select: { id: true, databaseId: true },
    });
    if (!view) throw new NotFoundException('View not found');
    const database = await this.prisma.database.findUnique({
      where: { id: view.databaseId },
      select: { pageId: true },
    });
    if (!database) throw new NotFoundException('Database not found');
    await this.access.requirePageAccess(database.pageId, user, { requireWrite: true });
    return this.prisma.databaseView.delete({ where: { id: view.id } });
  }
}
