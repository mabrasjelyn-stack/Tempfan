/**
 * views/archive.js - Archived Logs View
 * Holds the logs archived from History (by hand, or automatically after 7 days); they can be restored or permanently deleted here.
 */

import { Icons } from '../icons.js';
import { appStore } from '../state.js';
import { showAlert, showConfirm } from '../dialog.js';
import { renderAppShell, attachShellEvents } from './shell.js';

export function renderArchive(container, router) {
  let currentPage = 1;
  const pageSize = 10;
  // IDs of the archived logs ticked for a bulk Restore / Delete (kept across pages)
  const selectedIds = new Set();

  function getArchivedRecords() {
    return appStore.get().archive || [];
  }

  function formatArchivedDate(value) {
    // MySQL sends "YYYY-MM-DD HH:MM:SS"
    const date = new Date(typeof value === 'string' ? value.replace(' ', 'T') : value);
    if (isNaN(date.getTime())) return '—';
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function pluralLogs(count) {
    return `${count} archived ${count === 1 ? 'log' : 'logs'}`;
  }

  function getPageRecords(records) {
    const startIndex = (currentPage - 1) * pageSize;
    return records.slice(startIndex, startIndex + pageSize);
  }

  function renderTableRows(records) {
    const paginated = getPageRecords(records);

    if (paginated.length === 0) {
      return `
        <tr>
          <td colspan="9" class="cell-empty">
            The archive is empty. Logs are moved here automatically once they are 7 days old, or when you archive them from History.
          </td>
        </tr>
      `;
    }

    return paginated.map(row => `
      <tr class="${selectedIds.has(row.id) ? 'is-selected' : ''}">
        <td class="cell-select" data-label="Select">
          <input type="checkbox" class="archive-checkbox archive-row-check" data-id="${row.id}" aria-label="Select log ${row.id}" ${selectedIds.has(row.id) ? 'checked' : ''}>
        </td>
        <td class="cell-id" data-label="ID">${row.id}</td>
        <td class="cell-time" data-label="Timestamp">${row.timestamp}</td>
        <td class="cell-strong" data-label="Temperature (°C)">${Number(row.temperature).toFixed(1)}</td>
        <td class="cell-strong" data-label="Fan Speed (%)">${row.fanSpeed}</td>
        <td data-label="Fan Status">
          <span class="${row.fanStatus === 'ON' ? 'badge-pill-on' : 'badge-pill-off'}">
            ${row.fanStatus}
          </span>
        </td>
        <td data-label="Control Mode">${row.controlMode}</td>
        <td class="cell-time" data-label="Archived On">${formatArchivedDate(row.archivedAt)}</td>
        <td class="cell-actions" data-label="Actions">
          <div class="archive-row-actions">
            <button type="button" class="archive-row-btn" data-action="restore" data-id="${row.id}" title="Restore to History" aria-label="Restore log ${row.id} to History">
              ${Icons.restore}<span>Restore</span>
            </button>
            <button type="button" class="archive-row-btn is-danger" data-action="delete" data-id="${row.id}" title="Delete permanently" aria-label="Delete log ${row.id} permanently">
              ${Icons.trash}<span>Delete</span>
            </button>
          </div>
        </td>
      </tr>
    `).join('');
  }

  function renderPagination(totalCount) {
    const totalPages = Math.ceil(totalCount / pageSize) || 1;
    const pageItems = [];
    if (totalPages <= 7) {
      for (let p = 1; p <= totalPages; p++) pageItems.push(p);
    } else {
      const visible = new Set([1, totalPages, currentPage - 1, currentPage, currentPage + 1]);
      [...visible]
        .filter(p => p >= 1 && p <= totalPages)
        .sort((a, b) => a - b)
        .forEach((p, index, pages) => {
          if (index > 0 && p - pages[index - 1] > 1) pageItems.push('ellipsis');
          pageItems.push(p);
        });
    }

    const pagesHtml = pageItems.map(item => item === 'ellipsis'
      ? '<span class="page-ellipsis" aria-hidden="true">…</span>'
      : `<button class="page-num-btn ${item === currentPage ? 'active' : ''}" data-page="${item}">${item}</button>`
    ).join('');

    return `
      <div class="pagination-summary">Showing ${Math.min((currentPage - 1) * pageSize + 1, totalCount)}–${Math.min(currentPage * pageSize, totalCount)} of ${totalCount} records</div>
      <div class="pagination-controls">
        <button class="page-num-btn page-nav-btn" id="btnPagePrev" aria-label="Previous page" ${currentPage === 1 ? 'disabled' : ''}>${Icons.chevronLeft}</button>
        ${pagesHtml}
        <button class="page-num-btn page-nav-btn" id="btnPageNext" aria-label="Next page" ${currentPage === totalPages ? 'disabled' : ''}>${Icons.chevronRight}</button>
      </div>
    `;
  }

  function updateView() {
    const records = getArchivedRecords();
    // Step back when the last record of a page was restored or deleted
    const totalPages = Math.ceil(records.length / pageSize) || 1;
    if (currentPage > totalPages) currentPage = totalPages;

    // Forget ticked logs that are no longer in the archive
    const archivedIds = new Set(records.map(log => log.id));
    for (const id of [...selectedIds]) if (!archivedIds.has(id)) selectedIds.delete(id);

    const tbody = container.querySelector('#archiveTableBody');
    const footer = container.querySelector('#archivePaginationFooter');
    const countText = container.querySelector('#archiveCountText');

    if (tbody) tbody.innerHTML = renderTableRows(records);
    if (footer) {
      footer.innerHTML = renderPagination(records.length);
      attachPaginationEvents(records.length);
    }
    if (countText) countText.textContent = pluralLogs(records.length);
    syncSelectionControls();
  }

  // Keeps the checkboxes, the selected count, and the Restore / Delete buttons in step with the selection
  function syncSelectionControls() {
    const records = getArchivedRecords();
    const selectedCount = selectedIds.size;

    container.querySelectorAll('.archive-row-check').forEach(box => {
      const isSelected = selectedIds.has(Number(box.getAttribute('data-id')));
      box.checked = isSelected;
      box.closest('tr').classList.toggle('is-selected', isSelected);
    });

    const allBox = container.querySelector('#archiveSelectAll');
    if (allBox) {
      allBox.disabled = records.length === 0;
      allBox.checked = records.length > 0 && selectedCount === records.length;
      allBox.indeterminate = selectedCount > 0 && selectedCount < records.length;
    }

    const selectedText = container.querySelector('#archiveSelectedText');
    if (selectedText) selectedText.textContent = selectedCount > 0 ? `${selectedCount} selected` : '';

    const btnRestore = container.querySelector('#btnRestoreSelected');
    const btnDelete = container.querySelector('#btnDeleteSelected');
    if (btnRestore) {
      btnRestore.disabled = selectedCount === 0;
      btnRestore.querySelector('span').textContent = selectedCount > 0 ? `Restore (${selectedCount})` : 'Restore';
    }
    if (btnDelete) {
      btnDelete.disabled = selectedCount === 0;
      btnDelete.querySelector('span').textContent = selectedCount > 0 ? `Delete (${selectedCount})` : 'Delete';
    }
  }

  function attachPaginationEvents(totalCount) {
    const totalPages = Math.ceil(totalCount / pageSize) || 1;

    container.querySelectorAll('.page-num-btn[data-page]').forEach(btn => {
      btn.addEventListener('click', () => {
        currentPage = parseInt(btn.getAttribute('data-page'), 10);
        updateView();
      });
    });

    const btnPrev = container.querySelector('#btnPagePrev');
    if (btnPrev && currentPage > 1) {
      btnPrev.addEventListener('click', () => {
        currentPage--;
        updateView();
      });
    }

    const btnNext = container.querySelector('#btnPageNext');
    if (btnNext && currentPage < totalPages) {
      btnNext.addEventListener('click', () => {
        currentPage++;
        updateView();
      });
    }
  }

  function setStatus(message) {
    const statusEl = container.querySelector('#archiveStatusText');
    if (statusEl) statusEl.textContent = message;
  }

  const initialRecords = getArchivedRecords();

  const contentHTML = `
    <div class="history-view archive-view">
    <!-- Archive Summary Card -->
    <div class="history-filter-card archive-summary-card">
      <div class="archive-summary-info">
        <span class="archive-summary-icon" aria-hidden="true">${Icons.archive}</span>
        <div class="archive-summary-text">
          <div class="archive-summary-title" id="archiveCountText">${pluralLogs(initialRecords.length)}</div>
          <p class="archive-summary-sub">Logs are moved here automatically once they are 7 days old, or when you archive them from History. Tick the logs you want, then restore them to History or delete them permanently.</p>
          <p class="archive-status-text" id="archiveStatusText" role="status" aria-live="polite"></p>
        </div>
      </div>
      <div class="filter-buttons-wrap">
        <label class="archive-select-all">
          <input type="checkbox" class="archive-checkbox" id="archiveSelectAll" ${initialRecords.length === 0 ? 'disabled' : ''}>
          <span>Select all</span>
          <span class="archive-selected-text" id="archiveSelectedText" aria-live="polite"></span>
        </label>
        <button type="button" class="btn-filter-primary" id="btnRestoreSelected" title="Restore the selected logs to History" disabled>${Icons.restore}<span>Restore</span></button>
        <button type="button" class="btn-filter-outline archive-btn-danger" id="btnDeleteSelected" title="Permanently delete the selected logs" disabled>${Icons.trash}<span>Delete</span></button>
      </div>
    </div>

    <!-- Archived Logs Table Card -->
    <div class="history-table-card">
      <div class="table-responsive-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th class="cell-select" aria-label="Select"></th>
              <th style="width: 60px;">ID</th>
              <th>Timestamp</th>
              <th>Temperature (°C)</th>
              <th>Fan Speed (%)</th>
              <th>Fan Status</th>
              <th>Control Mode</th>
              <th>Archived On</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="archiveTableBody">
            ${renderTableRows(initialRecords)}
          </tbody>
        </table>
      </div>

      <div class="table-footer-pagination" id="archivePaginationFooter">
        ${renderPagination(initialRecords.length)}
      </div>
    </div>
    </div>
  `;

  container.innerHTML = renderAppShell(
    '/archive',
    'Archive',
    'Logs archived from History, kept for safekeeping',
    contentHTML,
    router
  );

  const cleanupShell = attachShellEvents(container, router);
  attachPaginationEvents(initialRecords.length);

  // Restores or deletes in MySQL, then reports the result; the table refreshes from the 'logs' event
  let isBusy = false;
  async function runArchiveAction(action, ids, describe) {
    if (isBusy) return;
    isBusy = true;
    try {
      const count = action === 'restore'
        ? await appStore.restoreArchivedLogs(ids)
        : await appStore.deleteArchivedLogs(ids);
      setStatus(describe(count));
    } catch (err) {
      showAlert({
        type: 'error',
        title: action === 'restore' ? 'Restore Failed' : 'Delete Failed',
        message: 'The database could not be reached, so nothing was changed. Please try again.'
      });
    } finally {
      isBusy = false;
    }
  }

  const describeMany = (count, verb) => `${count} ${count === 1 ? 'log was' : 'logs were'} ${verb}.`;

  // Row actions: Restore / Delete a single archived log
  container.querySelector('#archiveTableBody').addEventListener('click', async (e) => {
    const btn = e.target.closest('.archive-row-btn');
    if (!btn) return;
    const id = Number(btn.getAttribute('data-id'));

    if (btn.getAttribute('data-action') === 'restore') {
      runArchiveAction('restore', [id], count => count > 0 ? `Log #${id} was restored to History.` : '');
      return;
    }

    const confirmed = await showConfirm({
      title: 'Delete archived log?',
      message: `Log #${id} will be permanently deleted. This cannot be undone.`,
      confirmText: 'Delete'
    });
    if (confirmed) runArchiveAction('delete', [id], count => count > 0 ? `Log #${id} was permanently deleted.` : '');
  });

  // Selection: a row checkbox, and Select all
  container.querySelector('#archiveTableBody').addEventListener('change', (e) => {
    if (!e.target.classList.contains('archive-row-check')) return;
    const id = Number(e.target.getAttribute('data-id'));
    if (e.target.checked) selectedIds.add(id);
    else selectedIds.delete(id);
    syncSelectionControls();
  });

  container.querySelector('#archiveSelectAll').addEventListener('change', (e) => {
    selectedIds.clear();
    if (e.target.checked) getArchivedRecords().forEach(log => selectedIds.add(log.id));
    syncSelectionControls();
  });

  const describeSelection = (ids) => ids.length === 1 ? `Log #${ids[0]}` : `${ids.length} selected logs`;

  // Restore the selected logs
  container.querySelector('#btnRestoreSelected').addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    if (ids.length > 1) {
      const confirmed = await showConfirm({
        type: 'info',
        title: 'Restore selected logs?',
        message: `${describeSelection(ids)} will be returned to History.`,
        confirmText: 'Restore'
      });
      if (!confirmed) return;
    }
    runArchiveAction('restore', ids, count => describeMany(count, 'restored to History'));
  });

  // Delete the selected logs
  container.querySelector('#btnDeleteSelected').addEventListener('click', async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const confirmed = await showConfirm({
      title: ids.length === 1 ? 'Delete archived log?' : 'Delete selected logs?',
      message: `${describeSelection(ids)} will be permanently deleted. This cannot be undone.`,
      confirmText: 'Delete'
    });
    if (confirmed) runArchiveAction('delete', ids, count => describeMany(count, 'permanently deleted'));
  });

  // Re-render when the logs loaded from MySQL change (archived, restored, or deleted)
  const unsubscribe = appStore.subscribe((newState, event) => {
    if (event === 'logs') {
      updateView();
    }
  });

  return () => {
    unsubscribe();
    cleanupShell();
  };
}
