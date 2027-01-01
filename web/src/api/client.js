import { beginWrite } from '../utils/pendingWrites';
const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3000';
const API_STATUS_EVENT = 'wikid:api-status';
export const AUTH_EXPIRED_EVENT = 'wikid:auth-expired';
// The API refused a request because an admin set this user's password: they must choose their own.
export const PASSWORD_CHANGE_REQUIRED_EVENT = 'wikid:password-change-required';

const notifyApiStatus = (status) => {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(API_STATUS_EVENT, { detail: { status } }));
  } catch {
    // ignore event dispatch errors in non-browser contexts
  }
};

const notifyAuthExpired = () => {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
};

// The readable message from an error response: the API's JSON `message`, or the raw text
function errorMessageFrom(raw, res) {
  let message = raw;
  try {
    const body = JSON.parse(raw);
    if (body?.message) message = Array.isArray(body.message) ? body.message.join(', ') : body.message;
  } catch {
    // not JSON; use the text as is
  }
  return message || res.statusText;
}

// All API calls go through here so the session cookie is always sent
async function apiFetch(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const finishWrite = method === 'GET' || method === 'HEAD' ? null : beginWrite();
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, { credentials: 'include', ...options });
  } finally {
    finishWrite?.();
  }
  if (res.status === 401 && path !== '/auth/login') notifyAuthExpired();
  if (res.status === 403) {
    res
      .clone()
      .json()
      .then((body) => {
        if (body?.code === 'PASSWORD_CHANGE_REQUIRED' && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(PASSWORD_CHANGE_REQUIRED_EVENT));
        }
      })
      .catch(() => {});
  }
  return res;
}

async function request(path, options = {}) {
  let res;
  try {
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    const headers = isFormData
      ? { ...(options.headers || {}) }
      : { 'Content-Type': 'application/json', ...(options.headers || {}) };
    res = await apiFetch(path, {
      ...options,
      headers,
    });
  } catch (err) {
    notifyApiStatus('offline');
    throw err;
  }
  notifyApiStatus('online');
  const raw = await res.text(); // read once
  if (!res.ok) {
    const error = new Error(errorMessageFrom(raw, res));
    // Callers that handle a specific refusal (e.g. code PARENT_IN_BIN) read these
    error.status = res.status;
    try {
      error.body = JSON.parse(raw);
    } catch {
      error.body = null;
    }
    throw error;
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.error('Failed to parse JSON from', path, res.status, res.headers.get('content-type'), raw.slice(0, 200));
    throw err;
  }
}

// As request(), for a form, by XMLHttpRequest: fetch can't say how much of an upload has gone
function postWithProgress(path, form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}${path}`);
    xhr.withCredentials = true;
    xhr.addEventListener('loadend', beginWrite());
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    };
    xhr.onerror = () => {
      notifyApiStatus('offline');
      reject(new Error('Network error'));
    };
    xhr.onload = () => {
      notifyApiStatus('online');
      const raw = xhr.responseText;
      if (xhr.status < 200 || xhr.status >= 300) {
        const error = new Error(errorMessageFrom(raw, { statusText: xhr.statusText }));
        error.status = xhr.status;
        try {
          error.body = JSON.parse(raw);
        } catch {
          error.body = null;
        }
        if (xhr.status === 401) notifyAuthExpired();
        if (xhr.status === 403 && error.body?.code === 'PASSWORD_CHANGE_REQUIRED') {
          window.dispatchEvent(new CustomEvent(PASSWORD_CHANGE_REQUIRED_EVENT));
        }
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    };
    xhr.send(form);
  });
}

function buildQs(params) {
  const p = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val != null && val !== false && val !== '') p.append(key, String(val));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

export const api = {
  // `ids`: only these pages (catching up with a live change, not the whole list again)
  async listPages({ workspaceId, userId, userName, includeDeleted, state, includeTemplates, ids } = {}) {
    const only = Array.isArray(ids) && ids.length ? ids.join(',') : undefined;
    return request(`/pages${buildQs({ workspaceId, userId, userName, includeDeleted, state, includeTemplates, ids: only })}`);
  },
  async getPage(pageId, { userId, userName, priority } = {}) {
    return request(`/pages/${pageId}${buildQs({ userId, userName })}`, priority ? { priority } : {});
  },
  // The page's content as it is now, with what's being typed on it (getPage has the stored copy)
  async getPageContent(pageId, { userId, userName } = {}) {
    return request(`/pages/${pageId}/content${buildQs({ userId, userName })}`);
  },
  // A dashboard page's layout, { tiles: [...] }, all of it
  async updateDashboard(pageId, layout) {
    return request(`/pages/${pageId}/dashboard`, { method: 'PUT', body: JSON.stringify({ layout }) });
  },
  async updatePageContent(pageId, content, { userId, userName } = {}) {
    return request(`/pages/${pageId}/content${buildQs({ userId, userName })}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    });
  },
  // onProgress(fraction) is called as the file goes up, from 0 to 1
  async uploadImage(file, { pageId, userId, userName, onProgress } = {}) {
    if (!file) {
      throw new Error('file is required');
    }
    const form = new FormData();
    form.append('image', file);
    if (pageId) form.append('pageId', pageId);
    return postWithProgress(`/uploads${buildQs({ userId, userName })}`, form, onProgress);
  },
  async movePageToWorkspace(pageId, targetWorkspaceId, { userId, userName } = {}) {
    return request(`/pages/${pageId}/workspace${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify({ targetWorkspaceId }),
    });
  },
  // rename: a rename from outside the page (the sidebar), so it goes to everyone with it open too
  async updatePageTitle(pageId, title, { userId, userName, rename = false } = {}) {
    return request(`/pages/${pageId}${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify({ title, ...(rename ? { rename: true } : {}) }),
    });
  },
  async updatePageIcon(pageId, icon, { userId, userName } = {}) {
    return request(`/pages/${pageId}${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify({ icon }),
    });
  },
  async updatePageFullWidth(pageId, fullWidth) {
    return request(`/pages/${pageId}`, { method: 'PATCH', body: JSON.stringify({ fullWidth }) });
  },
  async updatePageVisibility(pageId, visibility, { userId, userName } = {}) {
    return request(`/pages/${pageId}/visibility${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify({ visibility }),
    });
  },
  async updatePageSetup(pageId, payload, { userId, userName } = {}) {
    return request(`/pages/${pageId}/setup${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async convertPageToWiki(pageId, { userId, userName } = {}) {
    return request(`/pages/${pageId}/wiki${buildQs({ userId, userName })}`, {
      method: 'POST',
    });
  },
  async getBlocks(pageId, { userId, userName } = {}) {
    return request(`/pages/${pageId}/blocks${buildQs({ userId, userName })}`);
  },
  async createBlock(pageId, payload, { userId, userName } = {}) {
    return request(`/pages/${pageId}/blocks${buildQs({ userId, userName })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateBlock(blockId, payload, { userId, userName } = {}) {
    return request(`/blocks/${blockId}${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async createPage(payload) {
    return request(`/pages`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  // Page templates: those offered in a workspace ({ workspace, personal, builtIn }), a new one
  // (blank, from a page, or a copy of another; answers with notes on what changed), a page from one
  async listTemplates(workspaceId) {
    return request(`/templates${buildQs({ workspaceId })}`);
  },
  async createTemplate(payload) {
    return request(`/templates`, { method: 'POST', body: JSON.stringify(payload) });
  },
  // A built-in template hidden in a workspace (for everyone there), or shown again: owners only
  async setTemplateHidden(templateId, workspaceId, hidden) {
    return request(`/templates/${encodeURIComponent(templateId)}/${hidden ? 'hide' : 'show'}`, { method: 'POST', body: JSON.stringify({ workspaceId }) });
  },
  async useTemplate(templateId, payload) {
    return request(`/templates/${encodeURIComponent(templateId)}/use`, { method: 'POST', body: JSON.stringify(payload) });
  },
  // Page history: versions newest first (without their content), one version, restoring one
  async listPageVersions(pageId) {
    return request(`/pages/${pageId}/versions`);
  },
  async getPageVersion(pageId, versionId) {
    return request(`/pages/${pageId}/versions/${versionId}`);
  },
  async restorePageVersion(pageId, versionId) {
    return request(`/pages/${pageId}/versions/${versionId}/restore`, { method: 'POST', body: '{}' });
  },
  async getDatabase(pageId, { userId, userName } = {}) {
    return request(`/pages/${pageId}/database${buildQs({ userId, userName })}`);
  },
  async createDatabaseField(pageId, payload, { userId, userName } = {}) {
    return request(`/pages/${pageId}/database/fields${buildQs({ userId, userName })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateDatabaseField(fieldId, payload, { userId, userName } = {}) {
    return request(`/database-fields/${fieldId}${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async deleteDatabaseField(fieldId, { userId, userName } = {}) {
    return request(`/database-fields/${fieldId}${buildQs({ userId, userName })}`, {
      method: 'DELETE',
    });
  },
  async createDatabaseRow(pageId, payload, { userId, userName } = {}) {
    return request(`/pages/${pageId}/database/rows${buildQs({ userId, userName })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async createDatabaseForm(pageId, payload, { userId, userName } = {}) {
    return request(`/pages/${pageId}/database/forms${buildQs({ userId, userName })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateDatabaseForm(formId, payload, { userId, userName } = {}) {
    return request(`/database-forms/${formId}${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async deleteDatabaseForm(formId, { userId, userName } = {}) {
    return request(`/database-forms/${formId}${buildQs({ userId, userName })}`, {
      method: 'DELETE',
    });
  },
  async getDatabaseForm(formId, { userId, userName } = {}) {
    return request(`/database-forms/${formId}${buildQs({ userId, userName })}`);
  },
  async submitDatabaseForm(formId, payload, { userId, userName } = {}) {
    return request(`/database-forms/${formId}/submit${buildQs({ userId, userName })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async createDatabaseView(pageId, payload, { userId, userName } = {}) {
    return request(`/pages/${pageId}/database/views${buildQs({ userId, userName })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  // keepalive: sent as the page closes, and finished though it's gone
  async updateDatabaseView(viewId, payload, { userId, userName, keepalive = false } = {}) {
    return request(`/database-views/${viewId}${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      ...(keepalive ? { keepalive: true } : {}),
    });
  },
  async deleteDatabaseView(viewId, { userId, userName } = {}) {
    return request(`/database-views/${viewId}${buildQs({ userId, userName })}`, {
      method: 'DELETE',
    });
  },
  async updateDatabaseRow(rowId, payload, { userId, userName } = {}) {
    return request(`/database-rows/${rowId}${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  /** Each row's current title and page, for relations pointing at this database. */
  async getRowTitles(pageId, { userId, userName } = {}) {
    return request(`/pages/${pageId}/database/row-titles${buildQs({ userId, userName })}`);
  },
  /** Relation columns elsewhere that point at this database (for a "Linked from" column). */
  async listIncomingRelations(pageId, { userId, userName } = {}) {
    return request(`/pages/${pageId}/database/incoming-relations${buildQs({ userId, userName })}`);
  },
  /** For each row of this database, the rows of `sourcePageId` whose relation `fieldId` links to it. */
  async getLinkedRows(pageId, { sourcePageId, fieldId, userId, userName } = {}) {
    return request(`/pages/${pageId}/database/linked-rows${buildQs({ sourcePageId, fieldId, userId, userName })}`);
  },
  async getDatabaseRowBacklinks(rowId, { userId, userName } = {}) {
    return request(`/database-rows/${rowId}/backlinks${buildQs({ userId, userName })}`);
  },
  async ensureDatabaseRowPage(rowId, payload, { userId, userName } = {}) {
    return request(`/database-rows/${rowId}/page${buildQs({ userId, userName })}`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  },
  // reason: why a compliance record is archived (required for those)
  async deleteDatabaseRow(rowId, { userId, userName, reason } = {}) {
    return request(`/database-rows/${rowId}${buildQs({ userId, userName })}`, {
      method: 'DELETE',
      ...(reason ? { body: JSON.stringify({ reason }) } : {}),
    });
  },
  // A page as plain Markdown for an export file, from what it has now (see markdownExport.js)
  async getPageExportMarkdown(pageId, { userId, userName } = {}) {
    return request(`/pages/${pageId}/markdown${buildQs({ userId, userName, for: 'export' })}`);
  },
  // A copy of a page and its subpages, next to it (made on the server, from what the page has now)
  async duplicatePage(pageId, { userId, userName, rows = true } = {}) {
    return request(`/pages/${pageId}/duplicate${buildQs({ userId, userName })}`, { method: 'POST', body: JSON.stringify({ rows }) });
  },
  async deletePage(pageId, { userId, userName } = {}) {
    return request(`/pages/${pageId}${buildQs({ userId, userName })}`, {
      method: 'DELETE',
    });
  },
  async restorePage(pageId, { userId, userName } = {}, { placement } = {}) {
    return request(`/pages/${pageId}/restore${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify(placement ? { placement } : {}),
    });
  },
  async destroyPages(ids, { userId, userName } = {}) {
    return request(`/pages${buildQs({ userId, userName })}`, {
      method: 'DELETE',
      body: JSON.stringify({ ids }),
    });
  },
  async reorderPages(parentId, orderedIds, { userId, userName } = {}) {
    return request(`/pages/reorder${buildQs({ userId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify({ parentId: parentId ?? null, orderedIds }),
    });
  },
  // Pages and database rows matching `q` that this user can see, best first.
  async search(q, { limit, workspaceId } = {}) {
    const params = new URLSearchParams({ q });
    if (limit) params.set('limit', String(limit));
    if (workspaceId) params.set('workspaceId', workspaceId);
    return request(`/search?${params.toString()}`);
  },
  // What this server offers (e.g. whether AI is available).
  async getConfig() {
    return request(`/config`);
  },
  async getAdminSettings() {
    return request(`/admin/settings`);
  },
  async updateAdminSettings(payload) {
    return request(`/admin/settings`, { method: 'PATCH', body: JSON.stringify(payload) });
  },
  async login(payload) {
    return request(`/auth/login`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async logout() {
    return request(`/auth/logout`, { method: 'POST' });
  },
  isApiUrl(url) {
    return typeof url === 'string' && url.startsWith(API_BASE);
  },
  async fetchUpload(url) {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(errorMessageFrom(await res.text(), res));
    return res.arrayBuffer();
  },
  async getUser(userId, { userId: requesterId, userName } = {}) {
    if (!userId) throw new Error('userId is required');
    return request(`/users/${userId}${buildQs({ userId: requesterId, userName })}`);
  },
  async updateUserPreferences(userId, preferences, { userId: requesterId, userName } = {}) {
    if (!userId) throw new Error('userId is required');
    return request(`/users/${userId}/preferences${buildQs({ userId: requesterId, userName })}`, {
      method: 'PATCH',
      body: JSON.stringify({ preferences }),
    });
  },
  async changePassword(userId, currentPassword, newPassword) {
    return request(`/users/${userId}/password`, {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },
  async listUsers(adminId) {
    return request(`/admin/users?adminId=${encodeURIComponent(adminId)}`);
  },
  async createUser(adminId, { displayName, email, username, password, mustChangePassword = true }) {
    return request(`/admin/users`, {
      method: 'POST',
      body: JSON.stringify({ adminId, displayName, email, username, password, mustChangePassword }),
    });
  },
  async updateUser(adminId, userId, { displayName, email, username } = {}) {
    return request(`/admin/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ adminId, displayName, email, username }),
    });
  },
  async resetUserPassword(adminId, userId, newPassword, { mustChangePassword = true } = {}) {
    return request(`/admin/users/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ adminId, newPassword, mustChangePassword }),
    });
  },
  async deleteUser(adminId, userId) {
    return request(`/admin/users/${userId}?adminId=${encodeURIComponent(adminId)}`, {
      method: 'DELETE',
    });
  },
  async collabToken(payload) {
    return request(`/collab/token`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async listWorkspaces({ userId, userName, adminId } = {}) {
    return request(`/workspaces${buildQs({ userId, userName, adminId })}`);
  },
  async createWorkspace({ name, userId, userName } = {}) {
    return request(`/workspaces`, {
      method: 'POST',
      body: JSON.stringify({ name, userId, userName }),
    });
  },
  async updateWorkspace(workspaceId, data, { userId } = {}) {
    return request(`/workspaces/${workspaceId}${buildQs({ userId })}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
  async deleteWorkspace(workspaceId, { userId } = {}) {
    return request(`/workspaces/${workspaceId}${buildQs({ userId })}`, { method: 'DELETE' });
  },
  async listWorkspaceMembers(workspaceId, { userId, adminId } = {}) {
    return request(`/workspaces/${workspaceId}/members${buildQs({ userId, adminId })}`);
  },
  async addWorkspaceMember(workspaceId, payload, { userId, adminId } = {}) {
    return request(`/workspaces/${workspaceId}/members${buildQs({ userId, adminId })}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateWorkspaceMember(workspaceId, memberId, payload, { userId, adminId } = {}) {
    return request(`/workspaces/${workspaceId}/members/${memberId}${buildQs({ userId, adminId })}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  // Invitations to join a workspace: yours to answer, and (for its owners) a workspace's waiting ones
  async listInvitations() {
    return request('/invitations');
  },
  async answerInvitation(invitationId, accept) {
    return request(`/invitations/${invitationId}/${accept ? 'accept' : 'decline'}`, { method: 'POST' });
  },
  async listWorkspaceInvitations(workspaceId) {
    return request(`/workspaces/${workspaceId}/invitations`);
  },
  async cancelWorkspaceInvitation(workspaceId, invitationId) {
    return request(`/workspaces/${workspaceId}/invitations/${invitationId}`, { method: 'DELETE' });
  },
  // What the system admin has changed in a workspace (set an owner, removed a member), newest first
  async listWorkspaceAdminActions(workspaceId) {
    return request(`/workspaces/${workspaceId}/admin-actions`);
  },
  async removeWorkspaceMember(workspaceId, memberId, { userId, adminId } = {}) {
    return request(`/workspaces/${workspaceId}/members/${memberId}${buildQs({ userId, adminId })}`, {
      method: 'DELETE',
    });
  },
  async listCollabDocs({ adminId } = {}) {
    return request(`/collab/admin/docs${buildQs({ adminId })}`);
  },
  async requestCollabMaterialize(documentName, { adminId } = {}) {
    return request(`/collab/admin/materialize${buildQs({ adminId })}`, {
      method: 'POST',
      body: JSON.stringify({ documentName }),
    });
  },
  async purgeCollabDocs({ adminId, confirm } = {}) {
    return request(`/collab/admin/purge${buildQs({ adminId })}`, {
      method: 'POST',
      body: JSON.stringify({ confirm }),
    });
  },
  async resetWorkspaces({ adminId, confirm } = {}) {
    return request(`/workspaces/admin/reset${buildQs({ adminId })}`, {
      method: 'POST',
      body: JSON.stringify({ confirm }),
    });
  },
  async gcUploads({ adminId } = {}) {
    return request(`/uploads/admin/gc${buildQs({ adminId })}`, {
      method: 'POST',
    });
  },
  async summarizeBlocks(blocks) {
    return request('/ai/summarize-blocks', {
      method: 'POST',
      body: JSON.stringify({ blocks }),
    });
  },
  async suggestAiEdits({ prompt, blocks }) {
    const res = await apiFetch('/ai/suggest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, blocks }),
    });
    if (!res.ok) {
      throw new Error(errorMessageFrom(await res.text(), res));
    }
    return res.json();
  },
  exportPagePdfUrl(pageId, params = {}) {
    return `${API_BASE}/pages/${pageId}/export/pdf${buildQs(params)}`;
  },
  async exportHtml({ rootPageId, workspaceId, mode, excludeIds } = {}) {
    const res = await apiFetch('/export/html', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootPageId, workspaceId, mode, excludeIds }),
    });
    if (!res.ok) throw new Error(errorMessageFrom(await res.text(), res));
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') || '';
    const match = disposition.match(/filename="?([^"]+)"?/);
    const filename = match ? decodeURIComponent(match[1]) : 'export.html';
    return { blob, filename };
  },
  // AI generation — returns an EventSource-like async iterator via fetch SSE
  async *streamAiChat({ messages, workspaceId, pageContext, currentPageOnly } = {}) {
    const res = await apiFetch('/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, workspaceId, pageContext, currentPageOnly }),
    });
    if (!res.ok) {
      throw new Error(errorMessageFrom(await res.text(), res));
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6);
        if (data === '[DONE]') return;
        try {
          const parsed = JSON.parse(data);
          if (parsed.type === 'error') throw new Error(parsed.error);
          yield parsed;
        } catch (e) {
          if (e.message && !e.message.includes('JSON')) throw e;
        }
      }
    }
  },
  async *streamAiGenerate({ prompt, context, mode } = {}) {
    const res = await apiFetch('/ai/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, context, mode }),
    });
    if (!res.ok) {
      throw new Error(errorMessageFrom(await res.text(), res));
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop(); // keep incomplete line
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6);
        if (data === '[DONE]') return;
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) throw new Error(parsed.error);
          if (parsed.text) yield parsed.text;
        } catch (e) {
          if (e.message && !e.message.includes('JSON')) throw e;
        }
      }
    }
  },
};
