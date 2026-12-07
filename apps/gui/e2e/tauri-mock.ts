/**
 * Tauri v2 IPC mock for E2E tests.
 *
 * Generates a self-contained JS string that, when injected into a page via
 * Playwright's `page.addInitScript()`, fakes the `window.__TAURI_INTERNALS__`
 * bridge so the SolidStart SPA thinks it is running inside a Tauri webview
 * with a fully loaded archive.
 *
 * Usage in a spec file:
 *
 *   import { tauriMockScript } from "./tauri-mock";
 *
 *   test.beforeEach(async ({ page }) => {
 *     await page.addInitScript(tauriMockScript({
 *       process: "Name,PID,...\n...",
 *       report_json: '{ "config_name":"test", "sources":[...] }',
 *     }));
 *   });
 */

export interface MockCsvData {
  process?: string;
  driver?: string;
  network?: string;
  /** Serialised Report JSON — returned by peek_report / get_report */
  report_json?: string;
}

export function tauriMockScript(data: MockCsvData): string {
  // Serialize data to JSON so it survives serialisation into the browser context.
  const csvJson = JSON.stringify(data);

  return `
// ── E2E Tauri v2 mock ──────────────────────────────────────────────
window.__MOCK_CSV_DATA__ = ${csvJson};

window.__TAURI_INTERNALS__ = {
  _cbId: 0,
  _cbs: {},

  transformCallback: function (fn, once) {
    var id = ++this._cbId;
    this._cbs[id] = { fn: fn, once: once };
    return id;
  },

  unregisterCallback: function (id) {
    delete this._cbs[id];
  },

  convertFileSrc: function (fp) { return 'https://asset.localhost/' + fp; },

  invoke: function (cmd, args) {
    var csv = window.__MOCK_CSV_DATA__ || {};
    var enc = new TextEncoder();

    // ── custom backend commands ──────────────────────────────────
    if (cmd === 'take_startup_archive_path') return '/mock/test.zip';
    if (cmd === 'sumsha1_from_file')       return 'e2etest00000000000000000';
    if (cmd === 'get_app_config')          return {
      root: '/mock/root',
      map: [
        { name: 'process',      kind: 'file', path: 'system/process.csv' },
        { name: 'drivers',      kind: 'file', path: 'system/drvlist.csv' },
        { name: 'driver',       kind: 'file', path: 'system/drvlist.csv' },
        { name: 'network',      kind: 'file', path: 'system/netports.csv' },
        { name: 'netports',     kind: 'file', path: 'system/netports.csv' },
        { name: 'esendpoint20', kind: 'folder', parent: '$esendpoint20', path: 'proc' }
      ],
      process_filter: { center_corp: [], client_corp: [] }
    };
    if (cmd === 'decompress_file') return;

    // ── path plugin ──────────────────────────────────────────────
    if (cmd === 'plugin:path|resolve_directory') return '/mock/cache';
    if (cmd === 'plugin:path|join')              return (args.paths || []).join('/');

    // ── fs plugin ────────────────────────────────────────────────
    if (cmd === 'plugin:fs|exists')   return true;
    if (cmd === 'plugin:fs|read_dir') return [];

    if (cmd === 'plugin:fs|read_file' || cmd === 'plugin:fs|read_text_file') {
      var p = (args.path || '').toLowerCase();
      var content = '';
      if (p.indexOf('process.csv') >= 0)    content = csv.process || '';
      else if (p.indexOf('drvlist.csv') >= 0 || p.indexOf('driver') >= 0) content = csv.driver || '';
      else if (p.indexOf('netports.csv') >= 0 || p.indexOf('network') >= 0) content = csv.network || '';
      return Array.from(enc.encode(content));
    }

    // ── sort_rows (js fallback) ──────────────────────────────────
    if (cmd === 'sort_rows') {
      var rows = args.rows, col = args.col, dir = args.dir;
      if (!rows || !rows.length) return { rows: [], total: 0 };
      var sorted = rows.slice().sort(function (a, b) {
        var va = (a[col] || '').toString(), vb = (b[col] || '').toString();
        var na = parseFloat(va.replace(/,/g, ''));
        var nb = parseFloat(vb.replace(/,/g, ''));
        var fa = Number.isFinite(na), fb = Number.isFinite(nb);
        var cmp;
        if (fa && fb) cmp = na - nb;
        else if (fa !== fb) cmp = fa ? -1 : 1;
        else cmp = va.localeCompare(vb, undefined, { numeric: true, sensitivity: 'base' });
        return dir === 'asc' ? cmp : -cmp;
      });
      return { rows: sorted, total: sorted.length };
    }

    // ── new data-page commands ───────────────────────────────────
    if (cmd === 'peek_report' || cmd === 'get_report') {
      if (csv.report_json) return JSON.parse(csv.report_json);
      // Fallback: build a minimal report from the "process" CSV (if any)
      var fallback = {
        config_name: "e2e-test",
        time: new Date().toISOString(),
        total_seconds: 0.5,
        summary: { total: 1, passed: 1, failed: 0, skipped: 0 },
        sources: [],
        variables: {},
      };
      if (csv.process) {
        fallback.sources.push({
          path: 'system/process.csv',
          module: 'process-tree',
          label: '进程列表',
          render: 'csv-table',
          badge: 0,
          duration: 0.1,
          summary: (csv.process.split('\\n').length - 1) + ' entries',
        });
      }
      return fallback;
    }

    if (cmd === 'read_source_file') {
      // read_source_file(reportRoot, sourcePath) — return Uint8Array of CSV content
      var pathLower = ((args.sourcePath || '') + (args.path || '')).toLowerCase();
      var content = '';
      if (pathLower.indexOf('process') >= 0) content = csv.process || '';
      else if (pathLower.indexOf('drv') >= 0)  content = csv.driver || '';
      else if (pathLower.indexOf('net') >= 0)  content = csv.network || '';
      return Array.from(enc.encode(content));
    }

    // ── load_csv / query_csv (used by CsvPage) ───────────────────
    // Helper: normalize CSV content (strip BOM, normalize line endings)
    function normalizeCsv(s) {
      if (!s) return '';
      return s.replace(/^﻿/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    }
    function splitCsvLines(s) {
      return normalizeCsv(s).split('\n').filter(function(l){ return l.trim(); });
    }

    if (cmd === 'load_csv') {
      // load_csv({ table_name, path }) → { header: string[], total: number }
      var tName = (args.table_name || '').toLowerCase();
      var content = '';
      if (tName.indexOf('proclist') >= 0)       content = csv.process || '';
      else if (tName.indexOf('drvlist') >= 0)   content = csv.driver || '';
      else if (tName.indexOf('netports') >= 0)  content = csv.network || '';
      var lines = splitCsvLines(content);
      if (lines.length === 0) return { header: [], total: 0 };
      return {
        header: lines[0].split(','),
        total: lines.length - 1,
      };
    }

    if (cmd === 'query_csv') {
      // query_csv({ table_name, payload }) → { rows, total, offset, limit }
      var tName = (args.table_name || '').toLowerCase();
      var payload = args.payload || {};
      var content = '';
      if (tName.indexOf('proclist') >= 0)       content = csv.process || '';
      else if (tName.indexOf('drvlist') >= 0)   content = csv.driver || '';
      else if (tName.indexOf('netports') >= 0)  content = csv.network || '';
      var lines = splitCsvLines(content);
      if (lines.length <= 1) return { rows: [], total: 0, offset: 0, limit: payload.limit || 200 };
      var header = lines[0].split(',');
      // Parse data rows (skip header)
      var allRows = [];
      for (var i = 1; i < lines.length; i++) {
        allRows.push(lines[i].split(','));
      }
      var offset = payload.offset || 0;
      var limit = payload.limit || 200;
      var paged = allRows.slice(offset, offset + limit);
      return { rows: paged, total: allRows.length, offset: offset, limit: limit };
    }

    console.warn('[TauriMock] unhandled IPC:', cmd, args);
    return;
  }
};
`;
}
