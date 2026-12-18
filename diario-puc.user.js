// ==UserScript==
// @name         PUC Campinas - Gerenciador do Diário Eletrônico
// @namespace    local.diario.puc
// @version      0.3.0
// @description  Descoberta, importação CSV, revisão e preenchimento assistido do diário Ext JS.
// @match        https://educacional.puc-campinas.edu.br/*
// @grant        none
// @inject-into  page
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  const VERSION = '0.3.0';
  const MAIN = 'grdDiarioEletronico';
  const EDIT = 'grdDiarioEletr';

  const clean = v => String(v ?? '').replace(/\u00a0/g, ' ').trim();
  const clone = x => JSON.parse(JSON.stringify(x));
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));

  const cmp = (a, b) =>
    String(a).localeCompare(String(b), 'pt-BR', { numeric: true });

  const pause = ms => new Promise(r => setTimeout(r, ms));

  function assert(ok, msg) {
    if (!ok) throw new Error(msg);
  }

  function dateKey(v) {
    if (
      v instanceof Date ||
      Object.prototype.toString.call(v) === '[object Date]'
    ) {
      assert(!isNaN(v.getTime()), 'Data inválida');

      const p = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(v);

      const get = k => p.find(x => x.type === k).value;

      return `${get('year')}-${get('month')}-${get('day')}`;
    }

    const s = clean(v);
    let m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/), k;

    if (m) {
      k = `${m[3]}-${m[2]}-${m[1]}`;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      k = s;
    } else if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
      return dateKey(new Date(s));
    } else {
      throw new Error(`Data inválida: ${s}`);
    }

    const d = new Date(k + 'T12:00:00Z');

    assert(
      !isNaN(d) && d.toISOString().slice(0, 10) === k,
      `Data inválida: ${s}`
    );

    return k;
  }

  const br = k =>
    /^\d{4}-\d{2}-\d{2}$/.test(k)
      ? k.split('-').reverse().join('/')
      : k;

  const norm = list => list.map(x => ({
    id: clean(x.id),
    comment: clean(x.comment)
  })).sort((a, b) =>
    cmp(a.id, b.id) || cmp(a.comment, b.comment)
  );

  const same = (a, b) =>
    JSON.stringify(norm(a)) === JSON.stringify(norm(b));

  // ============================================================
  // CSV
  // ============================================================

  function parseCSV(text) {
    text = String(text).replace(/^\uFEFF/, '');

    const header = text.split(/\r?\n/, 1)[0];
    const delim = header.includes(';') ? ';' : ',';

    const rows = [];
    let row = [], field = '', quoted = false, closed = false;

    function push() {
      row.push(field);
      field = '';
      closed = false;
    }

    function finish() {
      push();
      if (row.some(x => clean(x))) rows.push(row);
      row = [];
    }

    for (let i = 0; i < text.length; i++) {
      const c = text[i];

      if (quoted) {
        if (c === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            quoted = false;
            closed = true;
          }
        } else {
          field += c;
        }
        continue;
      }

      if (c === delim) {
        push();
        continue;
      }

      if (c === '\r' || c === '\n') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        finish();
        continue;
      }

      if (closed) {
        if (c === ' ' || c === '\t') continue;
        throw new Error('Texto após aspas de fechamento no CSV.');
      }

      if (c === '"') {
        assert(field === '', 'Aspas inesperadas no CSV.');
        quoted = true;
      } else {
        field += c;
      }
    }

    assert(!quoted, 'CSV contém aspas não fechadas.');

    if (field || row.length || closed) finish();

    assert(rows.length, 'CSV vazio.');

    const h = rows.shift().map(x =>
      clean(x)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
    );

    assert(
      new Set(h).size === h.length,
      'Cabeçalho com colunas duplicadas.'
    );

    for (const k of ['data', 'assunto', 'comentario']) {
      assert(h.includes(k), `Coluna obrigatória: ${k}`);
    }

    assert(
      h.every(x =>
        ['data', 'assunto', 'comentario', 'aula', 'acao'].includes(x)
      ),
      'Coluna desconhecida. Use data;assunto;comentario[;aula;acao].'
    );

    return rows.map((r, i) => {
      assert(
        r.length === h.length,
        `Registro CSV ${i + 2}: número incorreto de colunas.`
      );

      const o = Object.fromEntries(
        h.map((k, j) => [k, clean(r[j])])
      );

      return { ...o, line: i + 2 };
    });
  }

  function csv(rows) {
    return '\uFEFF' + rows.map(r =>
      r.map(v => {
        let s = String(v ?? '');
        return /[;"\r\n]/.test(s)
          ? '"' + s.replace(/"/g, '""') + '"'
          : s;
      }).join(';')
    ).join('\r\n');
  }

  const pending = () => ({
    mode: 'pending',
    topics: [],
    overrides: {}
  });

  const item = (mode = 'pending', topics = []) => ({
    mode,
    topics
  });

  // ============================================================
  // Main diary discovery
  // ============================================================

  function readMain(w) {
    const grid = w.Ext?.getCmp?.(MAIN);

    assert(grid, 'Grade principal não encontrada.');

    const s = grid.getStore();

    assert(
      s.getCount() > 0,
      'A grade está vazia ou carregando.'
    );

    assert(
      s.getCount() === s.getTotalCount(),
      'A grade está paginada; importação parcial bloqueada.'
    );

    const p =
      s.lastOptions?.params ||
      grid.lastQueryOptions?.params ||
      {};

    const scope = ['_p_0', '_p_1', '_p_2', '_p_3']
      .map(k => clean(p[k]));

    assert(
      scope.every(Boolean),
      'Não foi possível identificar disciplina/turma/ano/período.'
    );

    const map = {};

    for (const r of s.getRange()) {
      const d = r.data;
      const id = clean(d.agenda);
      const date = dateKey(d.data);
      const period = clean(d.aula) || 'Sem numeração';

      assert(id, 'Agenda sem identificador.');

      assert(id && period, 'Agenda sem identificador ou aula.');

      const x = map[id] ??= {
        id,
        date,
        period,
        rows: [],
        known: false,
        before: []
      };

      assert(
        x.date === date && x.period === period,
        `Agenda ${id} tem dados inconsistentes.`
      );

      x.rows.push({
        id: clean(d.item),
        title: clean(d.assuntoAtividades),
        comment: clean(d.comentarios)
      });
    }

    const agendas = Object.values(map).sort((a, b) =>
      cmp(a.date, b.date) ||
      cmp(a.period, b.period) ||
      cmp(a.id, b.id)
    );

    const days = {};

    for (const a of agendas) {
      (days[a.date] ??= []).push(a);
    }

    return { scope, agendas, days };
  }

  function baseline(a, topics) {
    const selected = [];
    const seen = new Set();

    for (const r of a.rows) {
      if (!r.id && !r.title && !r.comment) continue;

      if (
        !topics.some(t =>
          t.id === r.id && t.title === r.title
        ) ||
        seen.has(r.id)
      ) {
        return { known: false, before: [] };
      }

      seen.add(r.id);

      selected.push({
        id: r.id,
        comment: r.comment
      });
    }

    return {
      known: true,
      before: norm(selected)
    };
  }

  // ============================================================
  // CSV reconciliation
  // ============================================================

  function makeImport(rows, days, old, replace) {
    const draft = replace ? {} : clone(old);
    const orphans = [], groups = {}, warnings = [];

    if (replace) {
      for (const d of Object.keys(days)) {
        draft[d] = pending();
      }
    }

    for (const r of rows) {
      let date;

      try {
        date = dateKey(r.data);
      } catch (e) {
        orphans.push({ ...r, reason: e.message });
        continue;
      }

      if (!days[date]) {
        orphans.push({
          ...r,
          reason: 'Data não existe no diário'
        });
        continue;
      }

      const matches = r.aula
        ? days[date].filter(a => a.period === r.aula)
        : [];

      if (r.aula && matches.length !== 1) {
        orphans.push({
          ...r,
          reason: 'Aula inexistente ou ambígua nesta data'
        });
        continue;
      }

      const key = matches[0]?.id || '*';

      (groups[date] ??= {})[key] ??= [];
      groups[date][key].push(r);
    }

    function convert(rr) {
      const modes = rr.map(r => ({
        '': 'apply',
        preencher: 'apply',
        apply: 'apply',
        ignorar: 'skip',
        skip: 'skip',
        manter: 'keep',
        keep: 'keep'
      }[r.acao?.toLowerCase() || ''] || 'invalid'));

      if (
        modes.includes('invalid') ||
        new Set(modes).size > 1 ||
        (
          modes[0] !== 'apply' &&
          rr.some(r => r.assunto || r.comentario)
        )
      ) {
        for (const r of rr) {
          orphans.push({
            ...r,
            reason: 'Ação inválida ou conflitante'
          });
        }

        return item();
      }

      return item(
        modes[0],
        modes[0] === 'apply'
          ? rr.map(r => ({
              id: r.assunto,
              comment: r.comentario
            }))
          : []
      );
    }

    for (const [date, g] of Object.entries(groups)) {
      let d = draft[date] || pending();

      if (g['*']) {
        d = {
          ...convert(g['*']),
          overrides: {}
        };
      } else if (replace) {
        d = pending();
      }

      for (const [id, rr] of Object.entries(g)) {
        if (id !== '*') {
          d.overrides[id] = convert(rr);
        }
      }

      draft[date] = d;

      if (
        !g['*'] &&
        days[date].some(a => !d.overrides[a.id]) &&
        d.mode === 'pending'
      ) {
        warnings.push(`${br(date)}: há aulas sem proposta.`);
      }
    }

    return {
      draft,
      orphans,
      warnings,
      dates: Object.keys(groups).sort()
    };
  }

  // ============================================================
  // Validation and execution plan
  // ============================================================

  function dateConflict(agendas, d) {
  const proposals = agendas.map(
    a => d.overrides?.[a.id] || d
  );

  const first = proposals.find(p => p.mode === 'apply');

  if (!first) return false;

  return proposals.some(p =>
    p.mode !== 'apply' ||
    !same(p.topics || [], first.topics || [])
  );
}

function plan(days, draft, topics, orphans) {
    const result = {
      rows: [],
      errors: [],
      changes: [],
      counts: {
        fill: 0,
        update: 0,
        unchanged: 0,
        skip: 0,
        keep: 0,
        pending: 0
      }
    };

    if (orphans.length) {
      result.errors.push(
        `${orphans.length} linha(s) CSV sem conciliação.`
      );
    }

    const valid = new Set(topics.map(t => t.id));

    for (const [date, agendas] of Object.entries(days)) {
      const d = draft[date] || pending();

      for (const a of agendas) {
        const p = d.overrides?.[a.id] || d;
        const desired = norm(p.topics || []);

        let status = p.mode;
        let errors = [];

        if (p.mode === 'pending') {
          errors.push('Sem proposta; preencher, manter ou ignorar.');
        } else if (p.mode === 'apply') {
          if (!a.known) {
            errors.push('Conteúdo atual ambíguo; consultar agenda.');
          }

          if (!desired.length) {
            errors.push('Selecione ao menos um assunto.');
          }

          if (
            new Set(desired.map(x => x.id)).size !== desired.length
          ) {
            errors.push('Assuntos duplicados.');
          }

          if (desired.some(x => !valid.has(x.id))) {
            errors.push('Assunto inválido.');
          }

          if (desired.some(x => !x.comment)) {
            errors.push('Comentário vazio.');
          }

          status = errors.length
            ? 'pending'
            : same(desired, a.before)
              ? 'unchanged'
              : a.before.length
                ? 'update'
                : 'fill';

        } else if (!['skip', 'keep'].includes(p.mode)) {
          errors.push('Ação inválida.');
        }

        if (dateConflict(agendas, d)) {
          errors.push(
            'Propostas incompatíveis na mesma data: ' +
            'o diário propaga alterações. Unifique os conteúdos.'
          );
        }

        if (errors.length) status = 'pending';

        const entry = {
          id: a.id,
          date,
          period: a.period,
          status,
          before: clone(a.before),
          desired,
          errors,
          known: a.known
        };

        result.rows.push(entry);
        result.counts[status]++;

        if (errors.length) {
          result.errors.push(
            `${br(date)} / aula ${a.period}: ${errors.join(' ')}`
          );
        }

        if (status === 'fill' || status === 'update') {
          result.changes.push(entry);
        }
      }
    }

    return result;
  }

  // Allows pure logic to be tested using Node.js.

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      dateKey,
      parseCSV,
      csv,
      baseline,
      makeImport,
      plan,
      pending,
      same,
      norm,
      readMain
    };

    return;
  }

  // ============================================================
  // Ext JS integration
  // ============================================================

  const waitFor = async (fn, msg, ms = 12000) => {
    const end = Date.now() + ms;

    while (Date.now() < end) {
      const x = fn();

      if (x) return x;

      await pause(120);
    }

    throw new Error(msg);
  };

  function fire(el) {
    assert(el, 'Controle não encontrado.');

    const w = el.ownerDocument.defaultView;

    el.scrollIntoView({ block: 'nearest' });

    for (const t of ['mousedown', 'mouseup', 'click']) {
      el.dispatchEvent(new w.MouseEvent(t, {
        bubbles: true,
        cancelable: true,
        button: 0,
        view: w
      }));
    }
  }

  function editFrame() {
    for (const f of document.querySelectorAll('iframe')) {
      try {
        const w = f.contentWindow;
        const g = w.Ext?.getCmp?.(EDIT);

        if (
          g &&
          g.getStore().getCount() > 0 &&
          f.getClientRects().length &&
          f.getBoundingClientRect().width > 0 &&
          getComputedStyle(f).visibility !== 'hidden' &&
          !f.closest('.x-hide-display')
        ) {
          return { f, w, g };
        }
      } catch {}
    }

    return null;
  }

  // A page is not a complete agenda. Keep page validation separate
  // from the full snapshot used by discovery, backups and verification.
  function snapshotRows(rows) {
    assert(rows.length, 'Agenda sem assuntos.');

    const first = rows[0];
    const ids = new Set(rows.map(r => clean(r.aula)));

    assert(
      ids.size === rows.length &&
      rows.every(r =>
        clean(r.aula) &&
        clean(r.assuntoAtividades) &&
        ['S', 'N'].includes(r.selecionado)
      ),
      'Formato inesperado da grade de edição.'
    );

    assert(
      rows.every(r =>
        ['codAgenda', 'codDisciplina', 'codTurma', 'ano', 'periodo']
          .every(k => clean(r[k]) === clean(first[k]))
      ),
      'Identidade inconsistente na edição.'
    );

    return {
      id: clean(first.codAgenda),

      scope: ['codDisciplina', 'codTurma', 'ano', 'periodo']
        .map(k => clean(first[k])),

      topics: rows.map(r => ({
        id: clean(r.aula),
        title: clean(r.assuntoAtividades)
      })).sort((a, b) => cmp(a.id, b.id)),

      selected: norm(
        rows.filter(r => r.selecionado === 'S').map(r => ({
          id: r.aula,
          comment: r.comentarios
        }))
      ),

      rows
    };
  }

  function snapshotPage(e) {
    return snapshotRows(e.g.getStore().getRange().map(r => clone(r.data)));
  }

  function assertAgenda(snap, id, scope) {
    assert(
      snap.id === id && JSON.stringify(snap.scope) === JSON.stringify(scope),
      `Agenda ou turma incorreta na janela de edição (${snap.id}).`
    );
  }

  function assertCleanStore(s) {
    assert(
      !s.getModifiedRecords().length && !(s.deletedRecords || []).length,
      'Grade com alterações não salvas; paginação bloqueada.'
    );
  }

  async function loadTopicPage(e, start, total) {
    const s = e.g.getStore();
    assertCleanStore(s);

    // Use only the read query captured when the window was opened.
    // Never reuse lastOptions after a save (it can contain update parameters).
    const params = e.readParams;
    assert(params && clean(params._id) === EDIT &&
      clean(params._p_0) === e.id, 'Consulta da agenda não identificada.');
    assert(!Object.keys(params).some(k =>
      k === '_count' || k === 'reload' || /^_(?:op|o)_/.test(k) ||
      /^_p_\d+_\d+$/.test(k)), 'Consulta contém parâmetros de gravação.');

    let completed = false;
    let success = false;
    s.load({
      params: {...params, start},
      callback: (_records, _options, ok) => {
        success = ok === true;
        completed = true;
      }
    });
    await waitFor(() => completed, `Página de assuntos ${start} não carregou.`, 25000);
    assert(success, `Falha ao carregar página de assuntos ${start}.`);
    assert(Number(s.lastOptions?.params?.start) === start,
      'Deslocamento da página de assuntos incorreto.');
    assert(Number(s.getTotalCount()) === total &&
      s.getCount() > 0 && start + s.getCount() <= total,
      'Quantidade de assuntos mudou ou página incompleta.');
    assertCleanStore(s);

    const snap = snapshotPage(e);
    assertAgenda(snap, e.id, e.scope);
    return snap;
  }

  async function snapshot(e) {
    const s = e.g.getStore();
    assertCleanStore(s);
    const total = Number(s.getTotalCount());
    assert(Number.isSafeInteger(total) && total > 0, 'Total de assuntos inválido.');

    const offset = Number(s.lastOptions?.params?.start ?? 0);
    let page = offset === 0 ? snapshotPage(e) : await loadTopicPage(e, 0, total);
    const rows = [];
    const pages = [];
    const seen = new Set();

    for (let start = 0; start < total;) {
      assertAgenda(page, e.id, e.scope);
      assert(page.rows.length && start + page.rows.length <= total,
        'Página de assuntos incompleta.');

      for (const r of page.rows) {
        const id = clean(r.aula);
        assert(!seen.has(id), `Assunto repetido durante paginação: ${id}.`);
        seen.add(id);
        rows.push(r);
      }

      pages.push({start, ids: page.rows.map(r => clean(r.aula))});
      start += page.rows.length;
      if (start < total) page = await loadTopicPage(e, start, total);
    }

    assert(rows.length === total && Number(s.getTotalCount()) === total,
      'Grade de edição incompleta após paginação.');
    return {...snapshotRows(rows), pages};
  }

  function mismatchedTopics(snap, desired) {
    const wanted = new Map(desired.map(t => [t.id, clean(t.comment)]));
    return snap.rows.filter(r => {
      const id = clean(r.aula);
      return (r.selecionado === 'S') !== wanted.has(id) ||
        (wanted.has(id) && clean(r.comentarios) !== wanted.get(id));
    }).map(r => clean(r.aula));
  }

  // Find the current page of an outstanding topic, not its old page:
  // saving can change the server's sort order.
  async function prepareTopicPage(e, before, desired) {
    const missing = new Set(mismatchedTopics(before, desired));
    const target = before.pages.find(p => p.ids.some(id => missing.has(id)));
    assert(target, 'Nenhuma alteração pendente na agenda.');

    const s = e.g.getStore();
    const page = Number(s.lastOptions?.params?.start ?? 0) === target.start
      ? snapshotPage(e)
      : await loadTopicPage(e, target.start, before.rows.length);
    assertAgenda(page, e.id, e.scope);
    assert(JSON.stringify(page.rows.map(r => clean(r.aula))) === JSON.stringify(target.ids),
      'Ordem dos assuntos mudou; revise novamente.');
    const expected = snapshotRows(before.rows.filter(r => target.ids.includes(clean(r.aula))));
    assert(same(page.selected, expected.selected) &&
      JSON.stringify(page.topics) === JSON.stringify(expected.topics),
      'Conteúdo da página mudou; revise novamente.');
    assertCleanStore(s);
    return target.ids;
  }

  async function openAgendaOnce(id, scope) {
    assert(
      !editFrame(),
      'Feche a janela de alteração aberta antes de continuar.'
    );

    const grid = window.Ext.getCmp(MAIN);
    const s = grid.getStore();

    const r = s.getRange().find(
      x => clean(x.data.agenda) === id
    );

    assert(r, `Agenda ${id} não está mais na listagem.`);

    const view = grid.getView();
    const row = view.getRow(s.indexOf(r));

    assert(row, 'Linha da agenda não renderizada.');

    assert(
      clean(
        row.querySelector('.x-grid3-col-gpfHiddenAgenda')?.textContent
      ) === id,
      'A linha renderizada não corresponde à agenda.'
    );

    const link = row.querySelector(
      '.x-grid3-col-fldAlterar .t-linkw'
    );

    fire(link);

    const e = await waitFor(
      editFrame,
      `Janela de alteração da agenda ${id} não abriu.`
    );

    const snap = snapshotPage(e);
    assertAgenda(snap, id, scope);

    e.id = id;
    e.scope = scope;
    e.readParams = clone(e.g.getStore().lastOptions?.params || {});
    return e;
  }

  async function openAgenda(id, scope) {
    try {
        return await openAgendaOnce(id, scope);
    } catch (err) {
        if (!err.message.includes('não abriu')) {
            throw err;
        }

        console.warn(`Retrying agenda ${id}`);

        const frame = editFrame();

        if (frame) {
            await closeAgenda(frame);
        } else {
            const iframe = [...document.querySelectorAll('iframe')]
                .find(f => f.src.includes('TDOL108D.tp')
                    && f.getBoundingClientRect().width > 0);

            if (iframe) {
                const close = iframe.closest('.x-window')
                    ?.querySelector('.x-tool-close');

                if (close) fire(close);
            }
        }

        await pause(1000);

        return await openAgendaOnce(id, scope);
    }
}

  async function closeAgenda(e) {
    if (!editFrame()) return;

    const win = e.f.closest('.x-window');
    const btn = win?.querySelector('.x-tool-close');

    assert(
      btn,
      'Não encontrei o botão de fechar da janela de alteração; feche manualmente.'
    );

    fire(btn);

    await waitFor(
      () => !editFrame(),
      'A janela de alteração não fechou.'
    );
  }

  function applyDesired(e, desired, pageIds) {
    const wanted = new Map(
      desired.map(x => [x.id, x.comment])
    );

    const g = e.g;

    for (const r of g.getStore().getRange()) {
      const id = clean(r.data.aula);
      const select = wanted.has(id);

      if ((r.data.selecionado === 'S') !== select) {
        g.changeCheckBoxValue(r.id, 'selecionado');
      }

      if (
        select &&
        clean(r.data.comentarios) !== wanted.get(id)
      ) {
        r.set('comentarios', wanted.get(id));
      }
    }

    assert(
      same(snapshotPage(e).selected, desired.filter(t => pageIds.includes(t.id))),
      'O estado da grade não corresponde ao plano após edição.'
    );

    assert(
      g.getStore().getModifiedRecords().length > 0,
      'A grade não registrou modificações.'
    );
  }

  async function nativeSave(e) {
    const ext = e.w.Ext;

    const buttons = ext.ComponentMgr.all.items.filter(c =>
      clean(c.text) === 'Salvar' &&
      typeof c.scope?.save === 'function'
    );

    assert(
      buttons.length === 1,
      'Não foi possível identificar unicamente o botão Salvar.'
    );

    const scope = buttons[0].scope;

    assert(
      scope === e.g || scope.store === e.g.getStore(),
      'Salvar não pertence à grade de edição.'
    );

    // The callback is not considered evidence of persistence.
    // Persistence is verified by reopening the agenda.

    let completed = false;

    scope.save({
      callback: () => {
        completed = true;
      }
    });

    await waitFor(
      () => completed || !editFrame(),
      'Sem confirmação do ciclo de salvamento. Não repita antes de conferir o diário.',
      25000
    );

    await pause(250);
  }

  // ============================================================
  // Application state
  // ============================================================

  let model = null;
  let state = null;
  let storageKey = '';
  let selected = '';
  let filter = 'all';
  let screen = 'discover';
  let busy = false;
  let stopped = false;
  let message = '';
  let importPreview = null;
  let approval = null;
  let inputCSV = '';

  let panel, root, launcher;

  const labels = {
    pending: 'Pendente',
    apply: 'Preencher / atualizar',
    skip: 'Ignorar (sem alteração)',
    keep: 'Manter registro atual',
    fill: 'Preencher',
    update: 'Atualizar',
    unchanged: 'Sem alteração'
  };

  function persist() {
    localStorage.setItem(storageKey, JSON.stringify(state));
  }

  function persistSafe() {
    try {
      persist();
    } catch (e) {
      message = 'Falha ao salvar rascunho local: ' + e.message;
      throw e;
    }
  }

  function report(msg) {
    message = msg;
    render();
  }

  function setBusy(v) {
    busy = v;
    render();
  }

  function freshDraft() {
    return Object.fromEntries(
      Object.keys(model.days).map(d => [d, pending()])
    );
  }

  function currentPlan() {
    return plan(
      model.days,
      state.draft,
      model.topics,
      state.orphans
    );
  }

  function touch() {
    approval = null;
    persistSafe();
  }

  function day(d = selected) {
    return state.draft[d] ??= pending();
  }

  function desc(list) {
    return list.length
      ? list.map(t =>
          `${t.id} — ${
            model.topics.find(x => x.id === t.id)?.title ||
            'Assunto desconhecido'
          }: ${t.comment}`
        ).join('\n')
      : '(vazio)';
  }

  function countText(p) {
    return `${p.counts.fill} a preencher · ` +
      `${p.counts.update} a atualizar · ` +
      `${p.counts.unchanged} iguais · ` +
      `${p.counts.keep + p.counts.skip} preservadas · ` +
      `${p.counts.pending} pendentes`;
  }

  function dateStatus(d, p) {
    const rows = p.rows.filter(r => r.date === d);

    if (rows.some(r => r.errors.length)) return 'pending';

    if (rows.some(r => ['fill', 'update'].includes(r.status))) {
      return 'change';
    }

    return 'done';
  }

  function topicOptions(id) {
    return '<option value="">— Selecione —</option>' +
      (
        !model.topics.some(t => t.id === id) && id
          ? `<option selected value="${esc(id)}">Inválido: ${esc(id)}</option>`
          : ''
      ) +
      model.topics.map(t => `
        <option value="${esc(t.id)}"
          ${t.id === id ? 'selected' : ''}>
          ${esc(t.id + ' — ' + t.title)}
        </option>
      `).join('');
  }

  function options(m) {
    return ['pending', 'apply', 'keep', 'skip'].map(x => `
      <option value="${x}" ${x === m ? 'selected' : ''}>
        ${labels[x]}
      </option>
    `).join('');
  }

  function button(action, label, extra = '') {
    return `<button data-action="${action}" ${extra}>
      ${esc(label)}
    </button>`;
  }

  function editor(p, id) {
    const key = esc(id);

    return `
      <label>
        Ação
        <select data-field="mode" data-key="${key}">
          ${options(p.mode)}
        </select>
      </label>

      ${p.mode === 'apply' ? `
        <div class="topics">
          ${p.topics.map((t, i) => `
            <div class="topic">
              <div class="line">
                <select
                  data-field="topic"
                  data-key="${key}"
                  data-index="${i}">
                  ${topicOptions(t.id)}
                </select>

                ${button(
                  'remove-topic',
                  'Remover',
                  `data-key="${key}" data-index="${i}"`
                )}
              </div>

              <textarea
                placeholder="Comentário"
                rows="3"
                data-field="comment"
                data-key="${key}"
                data-index="${i}"
              >${esc(t.comment)}</textarea>
            </div>
          `).join('')}

          ${button(
            'add-topic',
            '+ Assunto',
            `data-key="${key}"`
          )}
        </div>
      ` : ''}
    `;
  }

  // ============================================================
  // Export and clipboard
  // ============================================================

  function backupDownload() {
    download(
      'diario-backup.json',
      JSON.stringify({
        version: VERSION,
        scope: model.scope,
        discovery: state.original,
        exact: state.backups,
        log: state.log
      }, null, 2),
      'application/json'
    );
  }

  function download(
    name,
    text,
    type = 'text/csv;charset=utf-8'
  ) {
    const url = URL.createObjectURL(
      new Blob([text], { type })
    );

    const a = document.createElement('a');

    a.href = url;
    a.download = name;

    document.body.append(a);

    a.click();
    a.remove();

    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const t = document.createElement('textarea');

      t.value = text;
      document.body.append(t);
      t.select();

      const ok = document.execCommand('copy');

      t.remove();

      assert(ok, 'Não foi possível copiar.');
    }

    report('Copiado.');
  }

  function promptText() {
    return `Normalize meus registros de aulas usando EXCLUSIVAMENTE os assuntos oficiais abaixo.

Use português acadêmico conciso. Não invente conteúdo, não desloque datas e não transforme faltas/feriados em aulas ministradas.

Use IDs dos assuntos.

Retorne CSV UTF-8 com separador ponto e vírgula, cabeçalho:

data;assunto;comentario;acao

Datas DD/MM/AAAA.

Para vários assuntos na mesma data, use uma linha por assunto.

Todos os períodos de uma mesma data devem receber os mesmos assuntos e comentários, pois o Diário Eletrônico propaga alterações entre períodos.

Quando houver atividades diferentes na mesma data associadas ao mesmo assunto, consolide-as em um único comentário.

Para assuntos distintos, utilize uma linha por assunto.

Não utilize a coluna aula.
Ação: preencher (ou vazia), manter ou ignorar.

Para manter/ignorar, deixe assunto e comentário vazios.

Se houver ambiguidades ou divergências, informe-as separadamente e não invente solução; omita linhas sem solução.

Coloque campos com ponto e vírgula, aspas ou quebras de linha entre aspas, duplicando aspas internas.

ASSUNTOS OFICIAIS

${model.topics.map(t => `${t.id} — ${t.title}`).join('\n')}

CALENDÁRIO DO DIÁRIO (${model.scope[2]}/${model.scope[3]})

${Object.entries(model.days).map(([d, a]) =>
  `${br(d)} — aulas ${a.map(x => x.period).join(', ')}`
).join('\n')}

MEUS REGISTROS ORIGINAIS:

`;
  }

  function exportDraft() {
    const rows = [
      ['data', 'assunto', 'comentario', 'aula', 'acao']
    ];

    function add(d, p, aula) {
      if (p.mode === 'apply') {
        for (const t of p.topics) {
          rows.push([
            br(d),
            t.id,
            t.comment,
            aula,
            'preencher'
          ]);
        }
      } else if (p.mode === 'keep' || p.mode === 'skip') {
        rows.push([
          br(d),
          '',
          '',
          aula,
          p.mode === 'keep' ? 'manter' : 'ignorar'
        ]);
      }
    }

    for (const [d, a] of Object.entries(model.days)) {
      const v = day(d);

      add(d, v, '');

      for (const x of a) {
        if (v.overrides[x.id]) {
          add(d, v.overrides[x.id], x.period);
        }
      }
    }

    // Unmatched records remain in the exported CSV.

    for (const r of state.orphans) {
      rows.push([
        r.data,
        r.assunto,
        r.comentario,
        r.aula || '',
        r.acao || ''
      ]);
    }

    download('diario-rascunho.csv', csv(rows));
  }

  // ============================================================
  // Discovery
  // ============================================================

  async function discover() {
    assert(
      !editFrame(),
      'Feche a janela Alterar antes de abrir o gerenciador.'
    );

    model = readMain(window);

    storageKey = 'puc-diario-v1:' + JSON.stringify(model.scope);

    const e = await openAgenda(
      model.agendas[0].id,
      model.scope
    );

    const snap = await snapshot(e);

    model.topics = snap.topics;

    await closeAgenda(e);

    for (const a of model.agendas) {
      Object.assign(a, baseline(a, model.topics));
    }

    const raw = localStorage.getItem(storageKey);

    state = raw ? JSON.parse(raw) : {
      draft: freshDraft(),
      orphans: [],
      original: null,
      backups: {},
      log: [],
      test: null
    };

    assert(
      state &&
      state.draft &&
      Array.isArray(state.orphans) &&
      state.backups &&
      Array.isArray(state.log),
      'Rascunho local incompatível.'
    );

    state.original ??= clone({
      scope: model.scope,
      topics: model.topics,
      agendas: model.agendas
    });

    // Preserve records whose dates have disappeared from the diary.

    const obsolete = Object.keys(state.draft)
      .filter(d => !model.days[d]);

    for (const d of obsolete) {
      const v = state.draft[d];

      const append = (p, aula) => {
        if (p.mode === 'apply') {
          for (const t of p.topics) {
            state.orphans.push({
              data: br(d),
              assunto: t.id,
              comentario: t.comment,
              aula,
              acao: 'preencher',
              reason: 'Data removida do diário desde o rascunho'
            });
          }
        } else if (p.mode !== 'pending') {
          state.orphans.push({
            data: br(d),
            assunto: '',
            comentario: '',
            aula,
            acao: p.mode === 'keep' ? 'manter' : 'ignorar',
            reason: 'Data removida do diário desde o rascunho'
          });
        }
      };

      append(v, '');

      for (const [id, p] of Object.entries(v.overrides || {})) {
        append(
          p,
          state.original.agendas.find(a => a.id === id)?.period || id
        );
      }

      delete state.draft[d];
    }

    // Detect individual agendas removed since the draft was created.

    for (const [d, agendas] of Object.entries(model.days)) {
      const v = state.draft[d] ??= pending();

      v.overrides ??= {};

      for (const [id, p] of Object.entries(v.overrides)) {
        if (!agendas.some(a => a.id === id)) {
          const rows = p.mode === 'apply'
            ? p.topics
            : [{ id: '', comment: '' }];

          for (const t of rows) {
            state.orphans.push({
              data: br(d),
              assunto: t.id,
              comentario: t.comment,
              aula: state.original.agendas
                .find(a => a.id === id)?.period || id,
              acao: p.mode === 'keep'
                ? 'manter'
                : p.mode === 'skip'
                  ? 'ignorar'
                  : 'preencher',
              reason: 'Agenda individual não existe mais'
            });
          }

          delete v.overrides[id];
        }
      }
    }

    selected = Object.keys(model.days)[0];
    screen = 'discover';

    persistSafe();
  }

  async function scanAgenda(id) {
    const a = model.agendas.find(x => x.id === id);

    assert(a, 'Agenda desconhecida.');

    const e = await openAgenda(id, model.scope);
    const s = await snapshot(e);

    assert(
      JSON.stringify(s.topics) === JSON.stringify(model.topics),
      'Plano de ensino mudou. Reabra o gerenciador.'
    );

    a.before = s.selected;
    a.known = true;

    a.rows = s.rows
      .filter(r => r.selecionado === 'S')
      .map(r => ({
        id: r.aula,
        title: r.assuntoAtividades,
        comment: r.comentarios
      }));

    await closeAgenda(e);

    approval = null;
  }

  // ============================================================
  // UI: review
  // ============================================================

  const batch = new Set();

  function setMode(target, mode) {
    target.mode = mode;
    if (mode === 'apply' && !target.topics.length) {
      target.topics = [{ id: '', comment: '' }];
    }
  }

  function syncBatch() {
    const apply = panel.querySelector('[data-action="batch-apply"]');
    if (!apply) return;

    for (const box of panel.querySelectorAll('[data-batch-date]')) {
      const agendas = model.days[box.dataset.batchDate];
      const count = agendas.filter(a => batch.has(a.id)).length;
      box.checked = count === agendas.length;
      box.indeterminate = count > 0 && !box.checked;
    }
    for (const box of panel.querySelectorAll('[data-batch-id]')) {
      box.checked = batch.has(box.dataset.batchId);
    }
    apply.textContent = `Aplicar a ${batch.size} aula(s)`;
    apply.disabled = !batch.size || !panel.querySelector('#batch-mode').value;
  }

  function applyBatch(mode) {
    for (const [date, agendas] of Object.entries(model.days)) {
      const chosen = agendas.filter(a => batch.has(a.id));
      if (!chosen.length) continue;

      const d = day(date);
      const wholeDay = chosen.length === agendas.length;
      if (wholeDay) setMode(d, mode);
      for (const { id } of chosen) {
        if (!wholeDay) d.overrides[id] ??= item(d.mode, clone(d.topics));
        if (d.overrides[id]) setMode(d.overrides[id], mode);
      }
    }
  }

  function reviewHtml(p) {
    const dates = Object.keys(model.days).filter(d =>
      filter === 'all' || dateStatus(d, p) === filter
    );

    const visible = new Set(dates.flatMap(k => model.days[k].map(a => a.id)));
    for (const id of batch) {
      if (!visible.has(id)) batch.delete(id);
    }

    const d = day();
    const a = model.days[selected];
    const rr = p.rows.filter(r => r.date === selected);

    return `
      <div class="line toolbar">
        <label>
          Filtro
          <select data-field="filter">
            <option value="all" ${filter === 'all' ? 'selected' : ''}>
              Todas
            </option>
            <option value="pending" ${filter === 'pending' ? 'selected' : ''}>
              Pendentes
            </option>
            <option value="change" ${filter === 'change' ? 'selected' : ''}>
              Com alterações
            </option>
            <option value="done" ${filter === 'done' ? 'selected' : ''}>
              Sem alterações / preservadas
            </option>
          </select>
        </label>

        ${button('bulk-keep', 'Manter datas sem proposta')}
        ${button('export', 'Exportar CSV')}
      </div>

      <div class="line toolbar">
        ${button('batch-all', 'Selecionar todas do filtro')}
        ${button('batch-clear', 'Limpar seleção')}
        <label>Ação em lote
          <select id="batch-mode">
            <option value="">Escolha uma ação</option>
            ${options('')}
          </select>
        </label>
        ${button('batch-apply', 'Aplicar', 'disabled')}
      </div>

      <div class="review">
        <aside>
          ${dates.map(k => {
            const status = dateStatus(k, p);

            return `
              <div class="batch-date">
                <input type="checkbox" data-batch-date="${k}"
                  aria-label="Selecionar todas as aulas de ${br(k)}">
                <button
                  class="date ${status} ${k === selected ? 'active' : ''}"
                  data-action="date"
                  data-key="${k}">
                  ${status === 'pending' ? '○' : status === 'change' ? '●' : '✓'}
                  ${br(k)}
                  <small>${model.days[k].length} aulas</small>
                </button>
              </div>
            `;
          }).join('') || '<p>Nenhuma data neste filtro.</p>'}
        </aside>

        <section>
          <div class="line">
            <h3>${br(selected)}</h3>
            ${button('prev', '‹ Anterior')}
            ${button('next', 'Próxima ›')}
          </div>

          <p>
            ${a.length} aulas · ${a.map(x => esc(x.period)).join(', ')}
            ${a.length !== 2
              ? ' · <strong>Quantidade fora do padrão: confira.</strong>'
              : ''}
          </p>

          ${dates.includes(selected) ? `
            <div class="line">Selecionar para o lote
              ${a.map(x => `
                <label class="check">
                  <input type="checkbox" data-batch-id="${esc(x.id)}">
                  Aula ${esc(x.period)}
                </label>
              `).join('')}
            </div>
          ` : ''}

          <div class="baseline">
            <strong>Registros atuais</strong>

            ${a.map(x => `
              <details ${x.known ? '' : 'open'}>
                <summary>
                  Aula ${esc(x.period)} · agenda ${esc(x.id)}
                  ${x.known ? '' : ' · conteúdo ambíguo'}
                </summary>

                <pre>${esc(
                  x.known
                    ? desc(x.before)
                    : JSON.stringify(x.rows, null, 2)
                )}</pre>

                ${button(
                  'scan',
                  'Consultar registro real',
                  `data-key="${esc(x.id)}"`
                )}
              </details>
            `).join('')}
          </div>

          <h4>Proposta para todas as aulas da data</h4>

          ${editor(d, '*')}

          <div class="line">
            ${button('use-existing', 'Copiar conteúdo atual da 1ª aula')}
            ${Object.keys(d.overrides).length
              ? button(
                  'unify',
                  'Usar proposta da data em todas as aulas'
                )
              : ''}
          </div>

          ${Object.keys(d.overrides).length ? `
            <h4>Exceções por aula</h4>

            ${a.map(x => d.overrides[x.id] ? `
              <div class="override">
                <div class="line">
                  <strong>Aula ${esc(x.period)}</strong>

                  ${button(
                    'inherit',
                    'Usar proposta da data',
                    `data-key="${esc(x.id)}"`
                  )}
                </div>

                <pre>${esc(
                  labels[d.overrides[x.id].mode] + '\n' +
                  desc(d.overrides[x.id].topics || [])
                )}</pre>
              </div>
            ` : `
              <p>
                Aula ${esc(x.period)} usa a proposta da data.
              </p>
            `).join('')}
          ` : ''}

          <div id="day-errors">
            ${rr.filter(x => x.errors.length).map(x => `
              <p class="warn">
                Aula ${esc(x.period)}: ${esc(x.errors.join(' '))}
              </p>
            `).join('')}
          </div>
        </section>
      </div>
    `;
  }

  // ============================================================
  // UI: discrepancies
  // ============================================================

  function orphansHtml() {
    return `
      <h3>Divergências de importação (${state.orphans.length})</h3>

      <p>
        Corrija cada linha ou importe um CSV revisado.
        Ignorar uma linha aqui não altera nenhum registro no servidor.
      </p>

      ${state.orphans.map((r, i) => `
        <div class="topic">
          <strong>
            Linha ${esc(r.line || '—')} · ${esc(r.reason)}
          </strong>

          <p>
            ${esc(r.data)} · ${esc(r.assunto)} ·
            ${esc(r.comentario)} · aula ${esc(r.aula || '—')}
          </p>

          <div class="line">
            <select id="orphan-date-${i}">
              <option value="">Selecione a data correta</option>

              ${Object.keys(model.days).map(d => `
                <option value="${d}">${br(d)}</option>
              `).join('')}
            </select>

            ${button('orphan-map', 'Mover para data', `data-index="${i}"`)}
            ${button('orphan-drop', 'Descartar linha', `data-index="${i}"`)}
          </div>
        </div>
      `).join('') || '<p>Nenhuma divergência de linhas importadas.</p>'}

      <h4>Datas sem proposta ou com campos inválidos</h4>

      ${currentPlan().rows.filter(x => x.errors.length).map(x => `
        <div class="issue line">
          ${button('issue-date', br(x.date), `data-key="${esc(x.date)}"`)}
          <span>Aula ${esc(x.period)}: ${esc(x.errors.join(' '))}</span>
        </div>
      `).join('') || '<p>Nenhuma.</p>'}
    `;
  }

  // ============================================================
  // UI: dry run and execution
  // ============================================================

  function previewHtml() {
    const p = currentPlan();

    const testTarget =
      p.changes.find(x => x.status === 'fill') ||
      p.changes[0];

    return `
      <h3>Prévia de execução</h3>

      <p>${esc(countText(p))}</p>

      ${p.errors.length ? `
        <div class="warn">
          ${p.errors.length} pendência(s). Resolva antes de enviar.
        </div>

        <div class="scroll">
          ${p.errors.map(x => `<div>${esc(x)}</div>`).join('')}
        </div>
      ` : ''}

      <p>
        O diário pode propagar alterações para todas as aulas da data. Todas serão conferidas antes e depois de salvar.
        Os recursos e observações não serão editados.
        A remoção de um assunto selecionado aparecerá na comparação.
      </p>

      <div class="line">
        ${button('backup', 'Exportar backup')}
        ${button('log', 'Exportar log')}
        ${button('scan-unknown', 'Consultar agendas ambíguas')}
      </div>

      ${p.changes.map(x => `
        <details class="diff" ${x.status === 'update' ? 'open' : ''}>
          <summary>
            ${br(x.date)} · aula ${esc(x.period)} ·
            ${labels[x.status]} · ${esc(x.id)}
          </summary>

          <div class="compare">
            <div>
              <strong>Antes</strong>
              <pre>${esc(desc(x.before))}</pre>
            </div>

            <div>
              <strong>Depois</strong>
              <pre>${esc(desc(x.desired))}</pre>
            </div>
          </div>
        </details>
      `).join('') || '<p>Nenhuma alteração proposta.</p>'}

      <h4>Autorização</h4>

      <p>
        ${state.test?.version === VERSION && state.test?.confirmed
          ? 'Teste individual confirmado para esta turma.'
          : 'O teste individual é opcional. Revise os registros antes de executar o lote.'}
      </p>

      ${testTarget ? `
        <p>
          Data escolhida para o teste:
          <strong>
            ${br(testTarget.date)} ·
            aula ${esc(testTarget.period)} ·
            ${esc(testTarget.id)}
          </strong>.
        </p>
      ` : ''}

      ${state.test && !state.test.confirmed ? `
        <p>
          Teste registrado: agenda ${esc(state.test.id)}.
          Confira o resultado também na listagem da universidade
          antes de confirmar.
        </p>

        ${button('confirm-test', 'Conferi o teste no diário')}
      ` : ''}

      <label class="check">
        <input
          type="checkbox"
          id="approve"
          ${p.errors.length || !p.changes.length ? 'disabled' : ''}
        >
        Revisei todas as alterações acima, inclusive substituições
        de registros existentes.
      </label>

      <div class="line">
        ${button(
          'test',
          'Executar teste de uma data',
          'id="test-btn" disabled'
        )}

        ${button(
          'run',
          'Executar lote',
          'id="run-btn" disabled'
        )}
      </div>
    `;
  }

  // ============================================================
  // UI: CSV import
  // ============================================================

  function importHtml() {
    return `
      <h3>Importar CSV</h3>

      <p>
        Formato:
        <code>data;assunto;comentario;aula;acao</code>.
        As duas últimas colunas são opcionais.
        Uma linha por assunto; aula vazia aplica à data inteira.
      </p>

      <input
        type="file"
        id="csv-file"
        accept=".csv,.txt,text/csv,text/plain"
      >

      <textarea
        id="csv-text"
        rows="9"
        placeholder="Cole o CSV aqui"
      >${esc(inputCSV)}</textarea>

      <label class="check">
        <input type="checkbox" id="replace">
        Substituir todo o rascunho (datas ausentes voltam a pendentes).
        Por padrão, substituir apenas datas presentes no CSV e manter as demais.
      </label>

      ${button('preview-import', 'Pré-visualizar importação')}

      ${importPreview ? `
        <div class="warn">
          ${importPreview.dates.length} data(s) importadas;
          ${importPreview.orphans.length} linha(s) divergentes.

          ${importPreview.replace
            ? 'Substituição integral.'
            : 'Mesclagem por data; as divergências anteriores serão preservadas, exceto linhas idênticas.'}
        </div>

        <div class="scroll">
          ${importPreview.changed.map(d => `
            <details>
              <summary>${br(d)}</summary>

              <div class="compare">
                <pre>${esc(JSON.stringify(
                  state.draft[d] || pending(), null, 2
                ))}</pre>

                <pre>${esc(JSON.stringify(
                  importPreview.draft[d] || pending(), null, 2
                ))}</pre>
              </div>
            </details>
          `).join('')}

          ${importPreview.orphans.map(r => `
            <p>${esc(r.data)} — ${esc(r.reason)}</p>
          `).join('')}

          ${importPreview.warnings.map(x => `<p>${esc(x)}</p>`).join('')}
        </div>

        ${button('commit-import', 'Aplicar ao rascunho', 'class="primary"')}
      ` : ''}
    `;
  }

  // ============================================================
  // UI: discovery
  // ============================================================

  function discoveryHtml() {
    return `
      <h3>Assuntos oficiais extraídos</h3>

      <p>
        Disciplina ${esc(model.scope[0])} ·
        turma ${esc(model.scope[1])} ·
        ${esc(model.scope[2])}/${esc(model.scope[3])}
      </p>

      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Assunto</th>
          </tr>
        </thead>

        <tbody>
          ${model.topics.map(t => `
            <tr>
              <td>${esc(t.id)}</td>
              <td>${esc(t.title)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <div class="line">
        ${button('copy-topics', 'Copiar assuntos')}
        ${button('copy-prompt', 'Copiar prompt para IA', 'class="primary"')}
        ${button('calendar', 'Exportar calendário CSV')}
        ${button('backup', 'Exportar backup')}
      </div>

      <h3>Calendário do diário</h3>

      <div class="calendar">
        ${Object.entries(model.days).map(([d, a]) => `
          <div>
            ${br(d)}
            <small>${a.length} aulas</small>
            ${a.length !== 2 ? ' ⚠' : ''}
          </div>
        `).join('')}
      </div>

      <p>
        Após normalizar os registros, importe o CSV na próxima etapa.
      </p>

      ${button(
        'tab',
        'Importar CSV →',
        'data-key="import" class="primary"'
      )}
    `;
  }

  // ============================================================
  // Main UI renderer
  // ============================================================

  function render() {
    if (!panel) return;

    const p = model && state ? currentPlan() : null;

    panel.innerHTML = `
      <header>
        <div>
          <h2>Gerenciador do Diário Eletrônico</h2>
          <small>PUC Campinas · v${VERSION} · rascunho local</small>
        </div>

        ${button('close', 'Fechar', busy ? 'disabled' : '')}
      </header>

      ${message ? `
        <div class="notice" role="status">
          ${esc(message)}
        </div>
      ` : ''}

      ${busy ? `
        <div class="busy">
          Operação em andamento…
          ${button('stop', 'Parar após data atual')}
        </div>
      ` : ''}

      ${p ? `
        <div class="summary">
          <strong>
            ${Object.keys(model.days).length} datas ·
            ${model.agendas.length} aulas
          </strong>

          <span id="counts">${esc(countText(p))}</span>

          <span>${state.orphans.length} divergências CSV</span>
        </div>

        <nav>
          ${[
            ['discover', '1. Descoberta'],
            ['import', '2. Importação'],
            ['issues', '3. Divergências'],
            ['review', '4. Revisão'],
            ['preview', '5. Prévia / execução']
          ].map(([k, v]) =>
            button(
              'tab',
              v,
              `data-key="${k}"
               class="${screen === k ? 'active' : ''}"
               ${busy ? 'disabled' : ''}`
            )
          ).join('')}
        </nav>

        <main ${busy ? 'inert' : ''}>
          ${
            screen === 'discover' ? discoveryHtml() :
            screen === 'import' ? importHtml() :
            screen === 'issues' ? orphansHtml() :
            screen === 'review' ? reviewHtml(p) :
            previewHtml()
          }
        </main>
      ` : `
        <main>
          <p>Descobrindo o plano de ensino e o calendário…</p>
        </main>
      `}
    `;
    if (screen === 'review') syncBatch();
    else batch.clear();
  }

  function editorTarget(key) {
    const d = day();
    return key === '*' ? d : d.overrides[key];
  }

  // ============================================================
  // Submission engine
  // ============================================================


  async function execute(single) {
    const p = currentPlan();

    assert(
      !p.errors.length && p.changes.length,
      'Prévia não está pronta.'
    );

    assert(
      root.querySelector('#approve')?.checked,
      'Aprovação obrigatória.'
    );

    const first =
      p.changes.find(x => x.status === 'fill') ||
      p.changes[0];

    const dates = single
      ? [first.date]
      : [...new Set(p.changes.map(x => x.date))];

    approval = clone(dates.map(date => ({
      date,
      rows: p.rows.filter(x => x.date === date)
    })));

    stopped = false;
    setBusy(true);

    let count = 0;

    async function readExact(job) {
      const e = await openAgenda(job.id, model.scope);

      try {
        const snap = await snapshot(e);

        assert(
          JSON.stringify(snap.topics) ===
          JSON.stringify(model.topics),
          'Assuntos oficiais mudaram; execução interrompida.'
        );

        const a = model.agendas.find(x => x.id === job.id);

        a.before = snap.selected;
        a.known = true;

        return snap;

      } finally {
        await closeAgenda(e);
      }
    }

    try {
      const live = readMain(window);

      assert(
        JSON.stringify(live.scope) ===
        JSON.stringify(model.scope),
        'Disciplina ou turma mudou.'
      );

      assert(
        JSON.stringify(
          live.agendas.map(a => [a.id, a.date, a.period])
        ) ===
        JSON.stringify(
          model.agendas.map(a => [a.id, a.date, a.period])
        ),
        'Calendário mudou; reabra o gerenciador.'
      );

      for (const group of approval) {
        if (stopped) break;

        const rows = group.rows;
        const desired = rows[0].desired;

        assert(
          rows.every(r =>
            ['fill', 'update', 'unchanged'].includes(r.status) &&
            same(r.desired, desired)
          ),
          'Propostas incompatíveis na mesma data.'
        );

        message =
          `${count + 1}/${dates.length} — ` +
          `${br(group.date)} (${rows.length} aulas)`;

        render();

        // Read and back up every potentially affected period.

        const current = new Map();
        let changed = false;

        for (const job of rows) {
          const snap = await readExact(job);

          current.set(job.id, snap);

          if (
            !same(snap.selected, job.before) &&
            !same(snap.selected, desired)
          ) {
            changed = true;
          }

          state.backups[job.id] ??= snap;
        }

        persistSafe();

        assert(
          !changed,
          `Conteúdo da data ${br(group.date)} diverge da prévia. ` +
          'Nova revisão obrigatória.'
        );

        if (stopped) break;

        // Save only periods that still need modification.
        // Native propagation may satisfy the entire date
        // with a single save.

        for (const job of rows) {
          while (!same(current.get(job.id).selected, desired)) {
            const e = await openAgenda(job.id, model.scope);
            const before = await snapshot(e);

            if (
              !same(before.selected, current.get(job.id).selected) ||
              JSON.stringify(before.topics) !==
              JSON.stringify(model.topics)
            ) {
              await closeAgenda(e);

              throw new Error(
                `Agenda ${job.id} mudou durante a execução. ` +
                'Revise novamente.'
              );
            }

            const outstanding = new Set(mismatchedTopics(before, desired));
            const pageIds = await prepareTopicPage(e, before, desired);

            state.log.push({
              id: job.id,
              date: job.date,
              period: job.period,
              at: new Date().toISOString(),
              status: 'attempt',
              pageIds,
              before: before.selected,
              desired
            });

            persistSafe();

            applyDesired(e, desired, pageIds);

            await nativeSave(e);
            await closeAgenda(e);

            // Re-read ALL periods after each save.

            for (const sibling of rows) {
              const snap = await readExact(sibling);

              current.set(sibling.id, snap);

              state.log.push({
                id: sibling.id,
                date: sibling.date,
                period: sibling.period,
                at: new Date().toISOString(),
                status: 'observed-after-save',
                after: snap.selected
              });
            }

            persistSafe();

            const remaining = mismatchedTopics(current.get(job.id), desired);
            assert(
              remaining.length < outstanding.size &&
              remaining.every(id => outstanding.has(id)) &&
              !remaining.some(id => pageIds.includes(id)),
              `Verificação da página falhou na agenda ${job.id}. Confira manualmente.`
            );
            // Every save must resolve at least one mismatch without introducing
            // new ones. This bounds the loop even if the server reorders topics.
          }
        }

        // Verify the entire date, not just the last agenda.

        assert(
          rows.every(r =>
            same(current.get(r.id).selected, desired)
          ),
          `Propagação incompatível na data ${br(group.date)}. ` +
          'Confira manualmente.'
        );

        for (const job of rows) {
          state.log.push({
            id: job.id,
            date: job.date,
            period: job.period,
            at: new Date().toISOString(),
            status: 'verified',
            after: current.get(job.id).selected
          });
        }

        if (single) {
          state.test = {
            version: VERSION,
            id: rows[0].id,
            date: group.date,
            confirmed: false,
            at: new Date().toISOString()
          };
        }

        persistSafe();

        count++;
      }

      message = stopped
        ? `Interrompido após ${count} data(s).`
        : `${count} data(s) verificadas. ` +
          (
            single
              ? 'Confira todas as aulas da data de teste.'
              : 'Execução concluída.'
          );

    } catch (e) {
      state.log.push({
        at: new Date().toISOString(),
        status: 'error',
        message: e.message
      });

      try {
        persistSafe();
      } catch {}

      message =
        'INTERROMPIDO: ' + e.message +
        ' Se a janela Alterar ficou aberta, feche o gerenciador e ' +
        'confira o diário antes de retomar. ' +
        'Nenhum salvamento será repetido automaticamente.';

    } finally {
      busy = false;
      approval = null;
      render();
    }
  }

  // ============================================================
  // UI event handlers
  // ============================================================

  function actionError(e) {
    message = e.message || String(e);
    busy = false;

    render();
  }

  async function act(el) {
    const action = el.dataset.action;
    const key = el.dataset.key;
    const i = Number(el.dataset.index);

    if (busy && action !== 'stop') return;

    if (action === 'stop') {
      stopped = true;

      message =
        'Parada solicitada; a agenda atual será verificada.';

      render();
      return;
    }

    if (action === 'close') {
      panel.hidden = true;
      return;
    }

    if (action === 'tab') {
      screen = key;
      approval = null;

      render();
      return;
    }

    if (action === 'copy-topics') {
      return copyText(
        model.topics.map(t => `${t.id};${t.title}`).join('\n')
      );
    }

    if (action === 'copy-prompt') {
      return copyText(promptText());
    }

    if (action === 'calendar') {
      return download(
        'diario-calendario.csv',
        csv([
          ['data', 'aula', 'agenda'],
          ...model.agendas.map(a => [
            br(a.date), a.period, a.id
          ])
        ])
      );
    }

    if (action === 'backup') return backupDownload();

    if (action === 'log') {
      return download(
        'diario-log.json',
        JSON.stringify(state.log, null, 2),
        'application/json'
      );
    }

    if (action === 'export') return exportDraft();

    if (action === 'preview-import') {
      inputCSV = root.querySelector('#csv-text').value;

      const replace = root.querySelector('#replace').checked;

      const q = makeImport(
        parseCSV(inputCSV),
        model.days,
        state.draft,
        replace
      );

      if (!replace) {
        const sig = r => JSON.stringify([
          r.data,
          r.assunto,
          r.comentario,
          r.aula || '',
          r.acao || ''
        ]);

        const seen = new Set(q.orphans.map(sig));

        for (const r of state.orphans) {
          if (!seen.has(sig(r))) q.orphans.push(r);
        }
      }

      q.replace = replace;

      q.changed = Object.keys(model.days).filter(d =>
        JSON.stringify(q.draft[d] || pending()) !==
        JSON.stringify(state.draft[d] || pending())
      );

      importPreview = q;

      render();
      return;
    }

    if (action === 'commit-import') {
      assert(importPreview, 'Gere a prévia do CSV.');

      state.draft = importPreview.draft;
      state.orphans = importPreview.orphans;

      importPreview = null;

      touch();

      screen = state.orphans.length ? 'issues' : 'review';

      render();
      return;
    }

    if (action === 'orphan-drop') {
      if (!confirm('Descartar somente esta linha do rascunho?')) {
        return;
      }

      state.orphans.splice(i, 1);

      touch();
      render();
      return;
    }

    if (action === 'orphan-map') {
      const target = root.querySelector(
        '#orphan-date-' + i
      ).value;

      assert(target, 'Selecione uma data.');

      const r = state.orphans[i];
      const v = day(target);

      const mode = {
        '': 'apply',
        preencher: 'apply',
        apply: 'apply',
        manter: 'keep',
        keep: 'keep',
        ignorar: 'skip',
        skip: 'skip'
      }[r.acao?.toLowerCase() || ''];

      assert(
        mode,
        'Ação inválida: corrija via novo CSV ou edição manual.'
      );

      assert(
        !r.aula ||
        model.days[target].filter(a => a.period === r.aula).length === 1,
        'Aula não corresponde à data. Corrija via CSV ou manualmente.'
      );

      const id = r.aula
        ? model.days[target].find(a => a.period === r.aula).id
        : '*';

      const p = id === '*'
        ? v
        : (v.overrides[id] ??= item());

      assert(
        p.mode === 'pending' || p.mode === mode,
        'Ação conflita com a proposta da data. Corrija manualmente.'
      );

      p.mode = mode;

      if (mode === 'apply') {
        p.topics.push({
          id: r.assunto,
          comment: r.comentario
        });
      }

      state.orphans.splice(i, 1);

      touch();

      selected = target;
      screen = 'review';

      render();
      return;
    }

    if (action === 'issue-date') {
      selected = key;
      filter = 'all';
      screen = 'review';

      render();
      return;
    }

    if (action === 'date') {
      selected = key;

      render();
      return;
    }

    if (action === 'prev' || action === 'next') {
      const ds = Object.keys(model.days).filter(d =>
        filter === 'all' ||
        dateStatus(d, currentPlan()) === filter
      );

      const at = ds.indexOf(selected);

      selected = ds[
        Math.max(
          0,
          Math.min(
            ds.length - 1,
            at + (action === 'prev' ? -1 : 1)
          )
        )
      ] || selected;

      render();
      return;
    }

    if (action === 'batch-all' || action === 'batch-clear') {
      batch.clear();
      if (action === 'batch-all') {
        for (const box of panel.querySelectorAll('[data-batch-date]')) {
          for (const a of model.days[box.dataset.batchDate]) batch.add(a.id);
        }
      }
      syncBatch();
      return;
    }

    if (action === 'batch-apply') {
      const mode = panel.querySelector('#batch-mode').value;
      if (!mode || !batch.size || !confirm(
        `Aplicar “${labels[mode]}” a ${batch.size} aula(s) no rascunho? ` +
        'Os assuntos e comentários de cada aula serão preservados.'
      )) return;

      applyBatch(mode);
      batch.clear();
      touch();
      render();
      return;
    }

    if (action === 'bulk-keep') {
      if (!confirm(
        'Manter sem alteração todas as aulas sem proposta? ' +
        'Campos inválidos já importados não serão descartados.'
      )) return;

      for (const d of Object.values(state.draft)) {
        if (d.mode === 'pending') d.mode = 'keep';

        for (const p of Object.values(d.overrides)) {
          if (p.mode === 'pending') p.mode = 'keep';
        }
      }

      touch();
      render();
      return;
    }

    if (action === 'scan' || action === 'scan-unknown') {
      setBusy(true);
      stopped = false;

      try {
        const agendas = action === 'scan'
          ? [model.agendas.find(a => a.id === key)]
          : model.agendas.filter(a => !a.known);

        for (const a of agendas) {
          if (stopped) break;
          await scanAgenda(a.id);
        }

        message = 'Consulta concluída; nenhuma alteração enviada.';

      } finally {
        busy = false;
        render();
      }

      return;
    }

    if (action === 'use-existing') {
      const a = model.days[selected][0];

      assert(a.known, 'Consulte a primeira aula antes.');

      const d = day();

      d.mode = a.before.length ? 'apply' : 'keep';
      d.topics = clone(a.before);

      touch();
      render();
      return;
    }

    if (action === 'unify') {
      if (!confirm(
        'Descartar as exceções individuais desta data e ' +
        'aplicar a proposta comum a todas as aulas? ' +
        'Confira se combinou os conteúdos necessários.'
      )) return;

      day().overrides = {};

      touch();
      render();
      return;
    }

    if (action === 'individual') {
      const d = day();

      for (const a of model.days[selected]) {
        d.overrides[a.id] ??= item(
          d.mode,
          clone(d.topics)
        );
      }

      touch();
      render();
      return;
    }

    if (action === 'override') {
      const d = day();

      d.overrides[key] = item(
        d.mode,
        clone(d.topics)
      );

      touch();
      render();
      return;
    }

    if (action === 'inherit') {
      delete day().overrides[key];

      touch();
      render();
      return;
    }

    if (action === 'add-topic') {
      editorTarget(key).topics.push({
        id: '',
        comment: ''
      });

      touch();
      render();
      return;
    }

    if (action === 'remove-topic') {
      editorTarget(key).topics.splice(i, 1);

      touch();
      render();
      return;
    }

    if (action === 'confirm-test') {
      assert(
        state.test?.version === VERSION &&
        !state.test.confirmed,
        'Teste inválido.'
      );

      if (confirm(
        'Você verificou a agenda de teste no Diário Eletrônico ' +
        'e confirma que os dados persistiram corretamente?'
      )) {
        state.test.confirmed = true;

        touch();
        render();
      }

      return;
    }

    if (action === 'test' || action === 'run') {
      if (!confirm(
        action === 'test'
          ? 'Enviar a proposta de uma data ao servidor?'
          : 'Enviar todas as alterações aprovadas ao servidor?'
      )) return;

      return execute(action === 'test');
    }
  }

  // ============================================================
  // UI mount and styling
  // ============================================================

  function mount() {
    const host = document.createElement('div');

    host.style.cssText = `
      position: fixed;
      inset: 0;
      z-index: 2147483000;
      pointer-events: none;
    `;

    document.body.append(host);

    root = host.attachShadow({ mode: 'open' });

    root.innerHTML = `
      <style>
        :host {
          all: initial;
        }

        * {
          box-sizing: border-box;
        }

        button, input, select, textarea {
          font: inherit;
          color: inherit;
        }

        button {
          cursor: pointer;
          background: #fff;
          border: 1px solid #9aafc0;
          border-radius: 6px;
          padding: 7px 11px;
        }

        button:disabled {
          opacity: .45;
          cursor: not-allowed;
        }

        button:hover:not(:disabled) {
          background: #e7f1fa;
        }

        button.primary, .active {
          background: #d6e9f9 !important;
          border-color: #32658b !important;
        }

        #launch {
          position: fixed;
          bottom: 18px;
          right: 18px;
          pointer-events: auto;
          background: #164e78;
          color: white;
          border: 0;
          box-shadow: 0 3px 15px #0004;
          font: 600 14px system-ui;
          padding: 12px 18px;
        }

        #panel {
          position: fixed;
          inset: 4vh max(2vw, calc((100vw - 1200px) / 2));
          background: #f7f9fb;
          color: #182b3b;
          border: 1px solid #7893a7;
          border-radius: 12px;
          box-shadow: 0 10px 45px #0005;
          display: flex;
          flex-direction: column;
          pointer-events: auto;
          font: 14px/1.45 system-ui, sans-serif;
          overflow: hidden;
        }

        #panel[hidden] {
          display: none;
        }

        header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          background: #164e78;
          color: white;
          padding: 12px 20px;
        }

        header button {
          color: #182b3b;
        }

        h2, h3, h4 {
          margin: 0 0 8px;
        }

        h2 { font-size: 20px; }
        h3 { font-size: 18px; }
        h4 { font-size: 15px; margin-top: 12px; }

        p {
          margin: 7px 0;
        }

        small {
          font-size: 12px;
          opacity: .8;
        }

        main {
          overflow: auto;
          padding: 16px 20px;
          flex: 1;
          min-height: 0;
        }

        nav, .line, .summary {
          display: flex;
          gap: 8px;
          align-items: center;
          flex-wrap: wrap;
        }

        nav {
          padding: 8px 16px;
          border-bottom: 1px solid #c8d5df;
          background: #fff;
        }

        .summary {
          padding: 9px 16px;
          justify-content: space-between;
        }

        .notice, .busy, .warn {
          background: #fff3d6;
          color: #704600;
          padding: 8px 14px;
          white-space: pre-wrap;
        }

        .busy {
          display: flex;
          justify-content: space-between;
        }

        .warn {
          border-radius: 5px;
          margin: 7px 0;
        }

        .review {
          display: grid;
          grid-template-columns: 240px minmax(0, 1fr);
          gap: 14px;
          margin-top: 12px;
        }

        .review aside {
          max-height: 61vh;
          overflow: auto;
          display: flex;
          flex-direction: column;
          gap: 4px;
          align-self: start;
          position: sticky;
          top: 0;
        }

        .batch-date {
          display: flex;
          align-items: center;
          gap: 4px;
        }

        .date {
          flex: 1;
          text-align: left;
          white-space: nowrap;
        }

        .date small {
          float: right;
        }

        .date.pending {
          border-left: 4px solid #d39734;
        }

        .date.change {
          border-left: 4px solid #32658b;
        }

        .date.done {
          border-left: 4px solid #60936c;
        }

        .review section {
          min-width: 0;
        }

        .topic, .override, .baseline, .diff {
          border: 1px solid #c8d5df;
          border-radius: 7px;
          background: white;
          padding: 10px;
          margin: 8px 0;
        }

        .topic select {
          flex: 1;
          min-width: 0;
        }

        select, textarea {
          border: 1px solid #9aafc0;
          border-radius: 5px;
          background: white;
          padding: 7px;
          max-width: 100%;
        }

        textarea {
          width: 100%;
          display: block;
          margin: 7px 0;
          resize: vertical;
          min-height: 56px;
        }

        label {
          display: block;
          margin: 5px 0;
        }

        label.check {
          display: flex;
          align-items: center;
          gap: 8px;
        }

        input[type=checkbox] {
          width: 16px;
          height: 16px;
        }

        pre {
          font: 13px/1.5 system-ui;
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          margin: 6px 0;
        }

        table {
          border-collapse: collapse;
          width: 100%;
          background: white;
          margin-bottom: 10px;
        }

        td, th {
          padding: 7px;
          text-align: left;
          border-bottom: 1px solid #d7e0e8;
        }

        td:first-child {
          width: 60px;
        }

        summary {
          cursor: pointer;
          font-weight: 600;
        }

        .compare {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 12px;
        }

        .compare > div, .compare > pre {
          min-width: 0;
          background: #f3f6f8;
          padding: 8px;
          border-radius: 5px;
        }

        .calendar {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(145px, 1fr));
          gap: 5px;
        }

        .calendar div {
          padding: 7px;
          border: 1px solid #d4dfe6;
          background: white;
          border-radius: 4px;
        }

        .scroll {
          max-height: 300px;
          overflow: auto;
          padding: 8px;
          background: #fff;
        }

        .issue {
          border-bottom: 1px solid #d4dfe6;
          padding: 5px;
        }

        .toolbar {
          justify-content: space-between;
        }

        @media (max-width: 700px) {
          #panel {
            inset: 1vh 1vw;
          }

          .review {
            grid-template-columns: 105px minmax(0, 1fr);
          }

          .date small {
            display: none;
          }

          .compare {
            grid-template-columns: 1fr;
          }

          main {
            padding: 10px;
          }
        }
      </style>

      <button id="launch">Gerenciar diário</button>

      <div id="panel" hidden></div>
    `;

    panel = root.querySelector('#panel');
    launcher = root.querySelector('#launch');

    launcher.onclick = async () => {
      if (busy) return;

      panel.hidden = false;

      if (model && state) {
        try {
          const live = readMain(window);

          if (
            JSON.stringify(live.scope) === JSON.stringify(model.scope) &&
            JSON.stringify(
              live.agendas.map(a => [a.id, a.date, a.period])
            ) === JSON.stringify(
              model.agendas.map(a => [a.id, a.date, a.period])
            )
          ) {
            render();
            return;
          }
        } catch {}

        model = null;
        state = null;
        importPreview = null;
        inputCSV = '';
        filter = 'all';
      }

      busy = true;

      render();

      try {
        await discover();

        message =
          'Assuntos e calendário extraídos. Nenhuma alteração enviada.';

      } catch (e) {
        model = null;
        state = null;
        message = e.message;

      } finally {
        busy = false;
        render();
      }
    };

    panel.addEventListener('click', e => {
      const b = e.target.closest('[data-action]');

      if (b && !b.disabled) {
        Promise.resolve(act(b)).catch(actionError);
      }
    });

    panel.addEventListener('input', e => {
      const el = e.target;

      try {
        if (el.id === 'csv-text') {
          inputCSV = el.value;
          importPreview = null;

          const b = root.querySelector(
            '[data-action=commit-import]'
          );

          if (b) b.disabled = true;

          return;
        }

        if (el.dataset.field === 'comment') {
          editorTarget(el.dataset.key)
            .topics[Number(el.dataset.index)]
            .comment = el.value;

          touch();

          const p = currentPlan();

          root.querySelector('#counts').textContent = countText(p);

          const errs = root.querySelector('#day-errors');

          if (errs) {
            errs.innerHTML = p.rows
              .filter(r => r.date === selected && r.errors.length)
              .map(r => `
                <p class="warn">
                  Aula ${esc(r.period)}: ${esc(r.errors.join(' '))}
                </p>
              `).join('');
          }
        }

      } catch (err) {
        actionError(err);
      }
    });

    panel.addEventListener('change', async e => {
      const el = e.target;

      try {
        if (el.id === 'csv-file') {
          const f = el.files[0];

          if (f) {
            inputCSV = await f.text();
            importPreview = null;

            render();
          }

          return;
        }

        if (el.id === 'replace') {
          importPreview = null;

          const b = root.querySelector(
            '[data-action=commit-import]'
          );

          if (b) b.disabled = true;

          return;
        }

        if (el.id === 'approve') {
          const yes = el.checked;

          root.querySelector('#test-btn').disabled = !yes;

          root.querySelector('#run-btn').disabled = !yes;

          return;
        }

        const field = el.dataset.field;

        if (el.dataset.batchDate || el.dataset.batchId || el.id === 'batch-mode') {
          const agendas = el.dataset.batchDate
            ? model.days[el.dataset.batchDate]
            : el.dataset.batchId ? [{ id: el.dataset.batchId }] : [];
          for (const { id } of agendas) {
            if (el.checked) batch.add(id);
            else batch.delete(id);
          }
          syncBatch();
        } else if (field === 'filter') {
          batch.clear();
          filter = el.value;

          const p = currentPlan();

          selected = Object.keys(model.days).find(d =>
            filter === 'all' ||
            dateStatus(d, p) === filter
          ) || selected;

          render();

        } else if (field === 'mode') {
          const t = editorTarget(el.dataset.key);

          setMode(t, el.value);

          touch();
          render();

        } else if (field === 'topic') {
          editorTarget(el.dataset.key)
            .topics[Number(el.dataset.index)]
            .id = el.value;

          touch();
          render();
        }

      } catch (err) {
        actionError(err);
      }
    });
  }

  // Only mount in the document that owns the main diary grid.
  // This also accommodates a diary embedded inside another iframe.

  const boot = setInterval(() => {
    try {
      if (window.Ext?.getCmp?.(MAIN) && document.body) {
        clearInterval(boot);
        mount();
      }
    } catch {}
  }, 500);

})();
