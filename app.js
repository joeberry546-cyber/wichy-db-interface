(function () {
  'use strict';

  var cfg = window.EDITOR_CONFIG;
  var bootError = document.getElementById('boot-error');
  if (!window.supabase || !cfg) {
    bootError.textContent = 'Could not load the Supabase library or config.js. Check your connection and reload.';
    bootError.hidden = false;
    return;
  }

  var client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true }
  });

  var loginView = document.getElementById('login-view');
  var appView = document.getElementById('app-view');
  var viewEl = document.getElementById('view');
  var tabbar = document.getElementById('tabbar');
  var headerActions = document.getElementById('header-actions');
  var loginForm = document.getElementById('login-form');
  var loginButton = document.getElementById('login-button');
  var loginError = document.getElementById('login-error');

  var S = null;
  var loadedFor = null;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /* ---------- helpers ---------- */

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function norm(v) {
    return String(v == null ? '' : v).toLowerCase().normalize('NFD')
      .replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
  }

  function human(k) {
    var s = String(k).replace(/_/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function byName(a, b) { return a._n < b._n ? -1 : a._n > b._n ? 1 : 0; }

  function isEmpty(v) {
    if (v == null) return true;
    if (Array.isArray(v)) return v.length === 0;
    return String(v).trim() === '';
  }

  function typeLabel(t) { return (t.symbol ? t.symbol + ' ' : '') + t.name; }
  function typePlural(t) { return (t.symbol ? t.symbol + ' ' : '') + t.plural; }

  function draftTag(sourceId) {
    return sourceId && sourceId === S.draftSourceId
      ? '<span class="tag-draft">Claude draft</span>' : '';
  }

  /* ---------- data ---------- */

  async function fetchAll(table, orderCol) {
    var out = [];
    var size = 1000;
    var from = 0;
    while (true) {
      var res = await client.from(table).select('*').order(orderCol).range(from, from + size - 1);
      if (res.error) throw new Error(table + ': ' + res.error.message);
      out = out.concat(res.data);
      if (res.data.length < size) break;
      from += size;
    }
    return out;
  }

  async function loadData() {
    var r = await Promise.all([
      fetchAll('types', 'id'), fetchAll('relations', 'id'), fetchAll('sources', 'id'),
      fetchAll('items', 'id'), fetchAll('aliases', 'id'), fetchAll('links', 'id'),
      fetchAll('festival_dates', 'item_id'), fetchAll('type_relations', 'type_id')
    ]);
    var d = {
      types: r[0], relations: r[1], sources: r[2], items: r[3],
      aliases: r[4], links: r[5], festivals: r[6], typeRelations: r[7], allowedRel: {},
      typeById: {}, typeByKey: {}, relById: {}, sourceById: {}, itemById: {},
      aliasesByItem: {}, linksByItem: {}, festivalByItem: {}, itemsByType: {},
      draftSourceId: null
    };
    d.types.forEach(function (t) { d.typeById[t.id] = t; d.typeByKey[t.key] = t; d.itemsByType[t.id] = []; });
    d.relations.forEach(function (x) { d.relById[x.id] = x; });
    d.typeRelations.forEach(function (tr) { d.allowedRel[tr.type_id + ':' + tr.relation_id] = true; });
    d.sources.forEach(function (s) {
      d.sourceById[s.id] = s;
      if (norm(s.title) === 'claude draft') d.draftSourceId = s.id;
    });
    d.items.forEach(function (it) {
      it._n = norm(it.name);
      it._sci = norm(it.scientific_name);
      it.details = it.details || {};
      d.itemById[it.id] = it;
      if (d.itemsByType[it.type_id]) d.itemsByType[it.type_id].push(it);
    });
    d.aliases.forEach(function (a) {
      a._n = norm(a.alias);
      (d.aliasesByItem[a.item_id] = d.aliasesByItem[a.item_id] || []).push(a);
    });
    d.links.forEach(function (l) {
      (d.linksByItem[l.from_id] = d.linksByItem[l.from_id] || []).push(l);
      (d.linksByItem[l.to_id] = d.linksByItem[l.to_id] || []).push(l);
    });
    d.festivals.forEach(function (f) { d.festivalByItem[f.item_id] = f; });
    d.types.forEach(function (t) { d.itemsByType[t.id].sort(byName); });
    return d;
  }

  function related(id) {
    return (S.linksByItem[id] || []).map(function (l) {
      var rel = S.relById[l.relation_id];
      var otherId = l.from_id === id ? l.to_id : l.from_id;
      var label = rel.is_symmetric ? rel.label : (l.from_id === id ? rel.label : rel.reverse_label);
      return { item: S.itemById[otherId], label: label, link: l };
    }).filter(function (x) { return x.item; });
  }

  /* ---------- search ---------- */

  function variants(q) {
    var v = [q];
    if (q.length > 3 && q.slice(-2) === 'es') v.push(q.slice(0, -2));
    if (q.length > 3 && q.slice(-1) === 's') v.push(q.slice(0, -1));
    return v;
  }

  function score(text, qs) {
    if (!text) return 0;
    var best = 0;
    qs.forEach(function (q) {
      var s = 0;
      if (text === q) s = 100;
      else if (text.indexOf(q) === 0) s = 80;
      else if ((' ' + text).indexOf(' ' + q) > -1) s = 60;
      else if (text.indexOf(q) > -1) s = 40;
      else {
        var words = q.split(' ');
        if (words.length > 1 && words.every(function (w) { return text.indexOf(w) > -1; })) s = 30;
      }
      if (s > best) best = s;
    });
    return best;
  }

  function searchItems(rawQuery) {
    var q = norm(rawQuery);
    if (!q) return [];
    var qs = variants(q);
    var out = [];
    S.items.forEach(function (it) {
      var nameScore = score(it._n, qs);
      var sciScore = score(it._sci, qs) * 0.8;
      var aliasScore = 0;
      var aliasHit = null;
      (S.aliasesByItem[it.id] || []).forEach(function (a) {
        var s = score(a._n, qs) * 0.95;
        if (s > aliasScore) { aliasScore = s; aliasHit = a.alias; }
      });
      var total = Math.max(nameScore, sciScore, aliasScore);
      if (total > 0) {
        out.push({
          item: it, score: total,
          alias: aliasScore > nameScore && aliasScore >= sciScore ? aliasHit : null
        });
      }
    });
    out.sort(function (a, b) { return b.score - a.score || byName(a.item, b.item); });
    return out;
  }

  /* ---------- shared renderers ---------- */

  function itemRow(it, sub, showBadge) {
    var t = S.typeById[it.type_id];
    return '<a class="row" href="#/item/' + it.id + '">' +
      '<span class="row-top"><span class="row-name">' + esc(it.name) + '</span>' + draftTag(it.source_id) + '</span>' +
      '<span class="row-sub">' + (showBadge ? '<span class="badge">' + esc(typeLabel(t)) + '</span> ' : '') +
      esc(sub || '') + '</span></a>';
  }

  function groupedLinks(id, showEmpty, editable) {
    var rel = related(id);
    var html = '';
    S.types.forEach(function (t) {
      var list = rel.filter(function (x) { return x.item.type_id === t.id; })
        .sort(function (a, b) { return byName(a.item, b.item); });
      if (!list.length && !showEmpty) return;
      html += '<section class="group"><h3>' + esc(typePlural(t)) + ' <span class="count">' + list.length + '</span></h3>';
      if (!list.length) {
        html += '<p class="none">None yet</p>';
      } else {
        list.forEach(function (x) {
          var src = x.link.source_id && x.link.source_id !== S.draftSourceId && S.sourceById[x.link.source_id]
            ? ' · ' + esc(S.sourceById[x.link.source_id].title) : '';
          var rowHtml = '<a class="row" href="#/item/' + x.item.id + '">' +
            '<span class="row-top"><span class="row-name">' + esc(x.item.name) + '</span>' + draftTag(x.link.source_id) + '</span>' +
            '<span class="row-sub">' + esc(x.label) + src + '</span></a>';
          html += editable
            ? '<div class="row-wrap">' + rowHtml + '<button type="button" class="btn-unlink" data-unlink="' + x.link.id + '">Remove</button></div>'
            : rowHtml;
        });
      }
      html += '</section>';
    });
    return html;
  }

  /* ---------- views ---------- */

  function viewSearch(initial) {
    viewEl.innerHTML =
      '<div class="searchbar"><input id="q" type="search" placeholder="Search by name or alias" ' +
      'autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search"></div>' +
      '<div id="results"></div>';
    var input = document.getElementById('q');
    input.value = initial || '';
    input.addEventListener('input', function () {
      runSearch(input.value);
      window.history.replaceState(null, '', '#/search/' + encodeURIComponent(input.value));
    });
    runSearch(input.value);
  }

  function runSearch(raw) {
    var box = document.getElementById('results');
    if (!norm(raw)) {
      box.innerHTML = '<p class="muted">Search herbs, crystals, colors, intentions and more by name or alias. ' +
        'Searching an intention shows everything linked to it. ' + S.items.length + ' items in the database.</p>';
      return;
    }
    var hits = searchItems(raw);
    if (!hits.length) {
      box.innerHTML = '<p class="muted">No matches for "' + esc(raw.trim()) + '".</p>';
      return;
    }
    var html = '';
    var intentions = hits.filter(function (h) {
      return S.typeById[h.item.type_id].key === 'intention' && h.score >= 60;
    }).slice(0, 3);
    intentions.forEach(function (h) {
      html += '<div class="card block"><p class="eyebrow">Intention</p>' +
        '<h2><a href="#/item/' + h.item.id + '">' + esc(h.item.name) + '</a></h2>' +
        (h.alias ? '<p class="row-sub">matched alias: ' + esc(h.alias) + '</p>' : '') +
        (groupedLinks(h.item.id, false) || '<p class="none">Nothing linked yet</p>') + '</div>';
    });
    html += '<h3 class="list-title">All matches <span class="count">' + hits.length + '</span></h3>';
    hits.slice(0, 60).forEach(function (h) {
      html += itemRow(h.item, h.alias ? 'matched alias: ' + h.alias : '', true);
    });
    if (hits.length > 60) html += '<p class="muted">Showing the first 60. Narrow the search to see the rest.</p>';
    box.innerHTML = html;
  }

  function viewBrowse() {
    var html = '<h2 class="page-title">Browse</h2>';
    S.types.forEach(function (t) {
      html += '<a class="row" href="#/type/' + encodeURIComponent(t.key) + '">' +
        '<span class="row-top"><span class="row-name">' + esc(typePlural(t)) + '</span>' +
        '<span class="count">' + S.itemsByType[t.id].length + '</span></span></a>';
    });
    viewEl.innerHTML = html;
  }

  function viewType(key) {
    var t = S.typeByKey[key];
    if (!t) { viewEl.innerHTML = '<p class="muted">That type was not found.</p>'; return; }
    var list = S.itemsByType[t.id];
    var html = '<a class="back" href="#/browse">‹ Browse</a>' +
      '<h2 class="page-title">' + esc(typePlural(t)) + ' <span class="count">' + list.length + '</span></h2>';
    if (!list.length) html += '<p class="none">None yet</p>';
    list.forEach(function (it) {
      var n = (S.linksByItem[it.id] || []).length;
      var sub = [it.scientific_name, n + (n === 1 ? ' link' : ' links')].filter(Boolean).join(' · ');
      html += itemRow(it, sub, false);
    });
    viewEl.innerHTML = html;
  }

  function fmtFestival(f) {
    if (f.date_rule === 'calculated') return 'Calculated' + (f.rule_note ? ': ' + f.rule_note : '');
    if (f.start_month == null) return 'No date set';
    var s = MONTHS[f.start_month - 1] + ' ' + f.start_day;
    if (f.end_month != null) s += ' to ' + MONTHS[f.end_month - 1] + ' ' + f.end_day;
    return 'Fixed: ' + s + (f.rule_note ? ' (' + f.rule_note + ')' : '');
  }

  function detailRows(it, t) {
    var rows = '';
    var seen = {};
    function add(name, val) {
      seen[name] = true;
      if (isEmpty(val)) return;
      var text = Array.isArray(val) ? val.join(', ') : String(val);
      var shown = esc(text);
      if (name === 'hex' && /^#[0-9a-f]{3,8}$/i.test(text)) {
        shown = '<span class="swatch" style="background:' + esc(text) + '"></span>' + shown;
      }
      rows += '<div class="detail"><span class="dl">' + esc(human(name)) + '</span><span class="dv">' + shown + '</span></div>';
    }
    (t.fields || []).forEach(function (f) { add(f.name, it.details[f.name]); });
    Object.keys(it.details).forEach(function (k) { if (!seen[k]) add(k, it.details[k]); });
    return rows;
  }

  function viewItem(id) {
    var it = S.itemById[id];
    if (!it) { viewEl.innerHTML = '<p class="muted">That item was not found.</p>'; return; }
    var t = S.typeById[it.type_id];
    var html = '<button class="back" type="button" data-back>‹ Back</button>' + flashHtml() +
      '<div class="card block">' +
      '<a class="btn-edit" href="#/item/' + it.id + '/edit" data-edit-link="' + it.id + '">Edit</a>' +
      '<p class="eyebrow">' + esc(typeLabel(t)) + '</p>' +
      '<h2 class="item-name">' + esc(it.name) + ' ' + draftTag(it.source_id) + '</h2>';
    if (it.scientific_name) html += '<p class="sci">' + esc(it.scientific_name) + '</p>';
    if (it.description) {
      html += '<p class="desc">' + esc(it.description) + '</p>';
      if (it.text_origin) html += '<p class="row-sub">' + (it.text_origin === 'own' ? 'In my own words' : 'Cited text') + '</p>';
    } else {
      html += '<p class="none">No description yet</p>';
    }
    html += detailRows(it, t);
    var f = S.festivalByItem[it.id];
    if (f) html += '<div class="detail"><span class="dl">Date</span><span class="dv">' + esc(fmtFestival(f)) + '</span></div>';
    var als = S.aliasesByItem[it.id] || [];
    if (als.length) {
      html += '<div class="detail"><span class="dl">Aliases</span><span class="dv">' +
        als.map(function (a) { return esc(a.alias) + (a.context ? ' <span class="row-sub">(' + esc(a.context) + ')</span>' : ''); }).join(', ') +
        '</span></div>';
    }
    var src = it.source_id ? S.sourceById[it.source_id] : null;
    if (src) {
      var title = src.url ? '<a href="' + esc(src.url) + '" target="_blank" rel="noopener noreferrer">' + esc(src.title) + '</a>' : esc(src.title);
      html += '<div class="detail"><span class="dl">Source</span><span class="dv">' + title +
        (src.author ? ' <span class="row-sub">by ' + esc(src.author) + '</span>' : '') + '</span></div>';
    }
    html += '</div>';
    html += '<div class="linked-head"><h3 class="list-title">Linked</h3>' +
      '<button type="button" class="btn-small" data-add-link>+ Add link</button></div>' +
      '<div id="link-panel"></div>' + groupedLinks(it.id, true, true);
    viewEl.innerHTML = html;
  }

  function gapChecks() {
    var herb = S.typeByKey.herb;
    return [
      {
        key: 'nodesc', title: 'No description',
        note: 'Items with no description text.',
        items: S.items.filter(function (it) { return isEmpty(it.description); }).sort(byName)
      },
      {
        key: 'part', title: 'Herbs missing part of plant',
        note: 'Herbs with nothing in part of plant. Salt is not a plant, so blank is fine there.',
        items: herb ? S.itemsByType[herb.id].filter(function (it) { return isEmpty(it.details.part_of_plant); }) : []
      },
      {
        key: 'draft', title: 'Still tagged "Claude draft"',
        note: 'Items to cross-reference before treating them as your own.',
        items: S.draftSourceId ? S.items.filter(function (it) { return it.source_id === S.draftSourceId; }).sort(byName) : []
      }
    ];
  }

  function viewGaps(key) {
    var checks = gapChecks();
    if (!key) {
      var html = '<h2 class="page-title">Gaps</h2>';
      checks.forEach(function (c) {
        html += '<a class="row" href="#/gaps/' + c.key + '"><span class="row-top"><span class="row-name">' +
          esc(c.title) + '</span><span class="count">' + c.items.length + '</span></span>' +
          '<span class="row-sub">' + esc(c.note) + '</span></a>';
      });
      if (!S.draftSourceId) html += '<p class="muted">No source titled "Claude draft" was found.</p>';
      viewEl.innerHTML = html;
      return;
    }
    var check = checks.filter(function (c) { return c.key === key; })[0];
    if (!check) { viewEl.innerHTML = '<p class="muted">That check was not found.</p>'; return; }
    var out = '<a class="back" href="#/gaps">‹ Gaps</a><h2 class="page-title">' + esc(check.title) +
      ' <span class="count">' + check.items.length + '</span></h2><p class="muted">' + esc(check.note) + '</p>';
    if (key === 'draft' && S.draftSourceId) {
      var n = S.links.filter(function (l) { return l.source_id === S.draftSourceId; }).length;
      out += '<p class="muted">' + n + ' links are also tagged "Claude draft".</p>';
    }
    if (!check.items.length) out += '<p class="none">Nothing here. All clear.</p>';
    check.items.forEach(function (it) { out += itemRow(it, '', true); });
    viewEl.innerHTML = out;
  }

  /* ---------- routing ---------- */

  /* ---------- editing an existing item ---------- */

  var editSnapshot = null;

  function flashHtml() {
    if (!window.__flash) return '';
    var m = window.__flash;
    window.__flash = null;
    return '<p class="status-ok" role="status">' + esc(m) + '</p>';
  }

  function detailControl(f, v) {
    var id = 'd-' + f.name;
    var kind = f.kind || 'text';
    var attrs = ' id="' + id + '" data-detail="' + esc(f.name) + '" data-kind="' + esc(kind) + '"';
    var lab = '<label for="' + id + '">' + esc(human(f.name)) + '</label>';
    var i;
    if (kind === 'choice') {
      var opts = (f.options || []).slice();
      if (!isEmpty(v) && opts.indexOf(v) < 0) opts.push(v);
      var h = lab + '<select' + attrs + '><option value="">(none)</option>';
      for (i = 0; i < opts.length; i++) {
        h += '<option value="' + esc(opts[i]) + '"' + (opts[i] === v ? ' selected' : '') + '>' + esc(opts[i]) + '</option>';
      }
      return h + '</select>';
    }
    if (kind === 'multi_choice') {
      var cur = Array.isArray(v) ? v : (isEmpty(v) ? [] : [v]);
      var all = (f.options || []).slice();
      cur.forEach(function (c) { if (all.indexOf(c) < 0) all.push(c); });
      var g = '<fieldset class="checks" data-detail="' + esc(f.name) + '" data-kind="multi_choice"><legend>' + esc(human(f.name)) + '</legend>';
      all.forEach(function (o) {
        g += '<label class="check"><input type="checkbox" value="' + esc(o) + '"' + (cur.indexOf(o) > -1 ? ' checked' : '') + '> ' + esc(o) + '</label>';
      });
      return g + '</fieldset>';
    }
    if (kind === 'list') {
      var txt = Array.isArray(v) ? v.join(', ') : (v == null ? '' : v);
      return lab + '<input type="text"' + attrs + ' value="' + esc(txt) + '"><p class="hint">Separate items with commas.</p>';
    }
    var val = Array.isArray(v) ? v.join(', ') : (v == null ? '' : v);
    if (f.name === 'hex' || f.name === 'symbol') {
      return lab + '<input type="text"' + attrs + ' value="' + esc(val) + '">';
    }
    return lab + '<textarea rows="3"' + attrs + '>' + esc(val) + '</textarea>';
  }

  function aliasRow(a) {
    return '<div class="alias-row"' + (a.id ? ' data-id="' + a.id + '"' : '') + '>' +
      '<input type="text" class="al-alias" placeholder="Alias" aria-label="Alias" value="' + esc(a.alias) + '">' +
      '<input type="text" class="al-context" placeholder="Context (optional)" aria-label="Alias context" value="' + esc(a.context) + '">' +
      '<button type="button" class="btn-remove" data-remove-alias>Remove</button></div>';
  }

  function viewEdit(id) {
    var it = S.itemById[id];
    if (!it) { viewEl.innerHTML = '<p class="muted">That item was not found.</p>'; return; }
    var t = S.typeById[it.type_id];
    var html = '<form id="edit-form" class="card block" novalidate>' +
      '<p class="eyebrow">Editing · ' + esc(typeLabel(t)) + '</p>' +
      '<label for="e-name">Name</label><input type="text" id="e-name" value="' + esc(it.name) + '" required>' +
      '<label for="e-sci">Scientific name</label><input type="text" id="e-sci" value="' + esc(it.scientific_name) + '">' +
      '<label for="e-desc">Description</label><textarea id="e-desc" rows="7">' + esc(it.description) + '</textarea>' +
      '<label for="e-origin">Text origin</label><select id="e-origin">' +
      '<option value="">(not set)</option>' +
      '<option value="own"' + (it.text_origin === 'own' ? ' selected' : '') + '>In my own words</option>' +
      '<option value="cited"' + (it.text_origin === 'cited' ? ' selected' : '') + '>Cited text</option></select>' +
      '<label for="e-source">Source</label><select id="e-source"><option value="">(none)</option>';
    S.sources.slice().sort(function (a, b) { return norm(a.title) < norm(b.title) ? -1 : 1; }).forEach(function (s) {
      html += '<option value="' + s.id + '"' + (s.id === it.source_id ? ' selected' : '') + '>' + esc(s.title) + '</option>';
    });
    html += '</select>';
    if (it.source_id && it.source_id === S.draftSourceId) {
      html += '<p class="hint">This entry is still marked as a Claude draft. Choose a different source when it becomes yours.</p>';
    }
    (t.fields || []).forEach(function (f) { html += detailControl(f, it.details[f.name]); });
    html += '<h3 class="list-title">Aliases</h3><div id="alias-list">';
    (S.aliasesByItem[id] || []).slice().sort(byName).forEach(function (a) { html += aliasRow(a); });
    html += '</div><button type="button" class="btn-quiet" data-add-alias>+ Add alias</button>';
    html += '<p id="edit-error" class="error" role="alert" hidden></p>' +
      '<div class="edit-actions"><button type="submit" class="btn-primary" id="save-button">Save</button>' +
      '<button type="button" class="btn-quiet" id="cancel-button">Cancel</button></div></form>';
    viewEl.innerHTML = html;
    editSnapshot = JSON.stringify(collectEdit(document.getElementById('edit-form')));
  }

  function collectEdit(form) {
    var details = {};
    Array.prototype.forEach.call(form.querySelectorAll('[data-detail]'), function (el) {
      var k = el.getAttribute('data-detail');
      var kind = el.getAttribute('data-kind');
      if (kind === 'multi_choice') {
        details[k] = Array.prototype.map.call(el.querySelectorAll('input:checked'), function (c) { return c.value; });
      } else if (kind === 'list') {
        details[k] = el.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      } else {
        details[k] = el.value.trim();
      }
    });
    var aliases = Array.prototype.map.call(form.querySelectorAll('.alias-row'), function (row) {
      return {
        id: row.getAttribute('data-id') ? parseInt(row.getAttribute('data-id'), 10) : null,
        removed: row.getAttribute('data-removed') === '1',
        alias: row.querySelector('.al-alias').value.trim(),
        context: row.querySelector('.al-context').value.trim()
      };
    });
    return {
      name: form.querySelector('#e-name').value.trim(),
      sci: form.querySelector('#e-sci').value.trim(),
      description: form.querySelector('#e-desc').value.trim(),
      origin: form.querySelector('#e-origin').value,
      source: form.querySelector('#e-source').value,
      details: details,
      aliases: aliases
    };
  }

  function finishEdit(id) {
    if (window.__cameFromItem === id && window.history.length > 1) {
      window.__cameFromItem = null;
      window.history.back();
    } else {
      window.location.replace('#/item/' + id);
    }
  }

  async function saveEdit(id, form) {
    var it = S.itemById[id];
    var errEl = document.getElementById('edit-error');
    var btn = document.getElementById('save-button');
    function fail(msg) { errEl.textContent = msg; errEl.hidden = false; btn.disabled = false; btn.textContent = 'Save'; }
    errEl.hidden = true;
    var c = collectEdit(form);
    if (!c.name) { fail('The name cannot be empty.'); document.getElementById('e-name').focus(); return; }
    btn.disabled = true;
    btn.textContent = 'Saving...';

    var details = Object.assign({}, it.details);
    Object.keys(c.details).forEach(function (k) {
      if (isEmpty(c.details[k])) delete details[k]; else details[k] = c.details[k];
    });

    var res = await client.from('items').update({
      name: c.name,
      scientific_name: c.sci || null,
      description: c.description || null,
      text_origin: c.description ? (c.origin || null) : null,
      source_id: c.source ? parseInt(c.source, 10) : null,
      details: details
    }).eq('id', id).select().single();
    if (res.error) { fail('Could not save the item. ' + res.error.message); return; }

    var origById = {};
    (S.aliasesByItem[id] || []).forEach(function (a) { origById[a.id] = a; });
    var del = [], upd = [], ins = [];
    c.aliases.forEach(function (a) {
      if (a.id) {
        if (a.removed || !a.alias) del.push(a.id);
        else {
          var o = origById[a.id];
          if (o && (o.alias !== a.alias || (o.context || '') !== a.context)) upd.push(a);
        }
      } else if (!a.removed && a.alias) {
        ins.push({ item_id: id, alias: a.alias, context: a.context || null });
      }
    });

    var aliasError = null;
    if (del.length) { var r1 = await client.from('aliases').delete().in('id', del); if (r1.error) aliasError = r1.error; }
    for (var i = 0; i < upd.length && !aliasError; i++) {
      var r2 = await client.from('aliases').update({ alias: upd[i].alias, context: upd[i].context || null }).eq('id', upd[i].id);
      if (r2.error) aliasError = r2.error;
    }
    if (ins.length && !aliasError) { var r3 = await client.from('aliases').insert(ins); if (r3.error) aliasError = r3.error; }

    Object.assign(it, res.data);
    it._n = norm(it.name);
    it._sci = norm(it.scientific_name);
    it.details = it.details || {};
    S.itemsByType[it.type_id].sort(byName);
    var fresh = await client.from('aliases').select('*').eq('item_id', id);
    if (!fresh.error) {
      fresh.data.forEach(function (a) { a._n = norm(a.alias); });
      S.aliasesByItem[id] = fresh.data;
      S.aliases = S.aliases.filter(function (a) { return a.item_id !== id; }).concat(fresh.data);
    }

    if (aliasError) {
      fail('The item was saved, but the aliases were not fully saved. ' + aliasError.message + ' Check the aliases below, then save again.');
      viewEdit(id);
      var again = document.getElementById('edit-error');
      again.textContent = 'The item was saved, but the aliases were not fully saved: ' + aliasError.message;
      again.hidden = false;
      return;
    }
    window.__flash = 'Saved.';
    finishEdit(id);
  }

  viewEl.addEventListener('submit', function (e) {
    if (e.target.id !== 'edit-form') return;
    e.preventDefault();
    var m = window.location.hash.match(/^#\/item\/(\d+)\/edit/);
    if (m) saveEdit(parseInt(m[1], 10), e.target);
  });

  viewEl.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.closest) return;
    var edit = t.closest('[data-edit-link]');
    if (edit) { window.__cameFromItem = parseInt(edit.getAttribute('data-edit-link'), 10); return; }
    if (t.closest('[data-add-alias]')) {
      document.getElementById('alias-list').insertAdjacentHTML('beforeend', aliasRow({ id: null, alias: '', context: '' }));
      var rows = document.querySelectorAll('#alias-list .al-alias');
      rows[rows.length - 1].focus();
      return;
    }
    var rem = t.closest('[data-remove-alias]');
    if (rem) {
      var row = rem.closest('.alias-row');
      if (row.getAttribute('data-id')) { row.setAttribute('data-removed', '1'); row.hidden = true; }
      else row.parentNode.removeChild(row);
      return;
    }
    if (t.closest('#cancel-button')) {
      var m = window.location.hash.match(/^#\/item\/(\d+)\/edit/);
      if (!m) return;
      var form = document.getElementById('edit-form');
      if (JSON.stringify(collectEdit(form)) !== editSnapshot && !window.confirm('Discard your changes?')) return;
      finishEdit(parseInt(m[1], 10));
    }
  });

  /* ---------- adding and removing links ---------- */

  var linkDraft = null;

  function relAllowed(relId, typeId) {
    if (!S.typeRelations.length) return true;
    return !!S.allowedRel[typeId + ':' + relId];
  }

  function linkExists(aId, bId, relId) {
    return (S.linksByItem[aId] || []).some(function (l) {
      return l.relation_id === relId &&
        ((l.from_id === aId && l.to_id === bId) || (l.from_id === bId && l.to_id === aId));
    });
  }

  function currentItemId() {
    var m = window.location.hash.match(/^#\/item\/(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  }

  function selectedRelation() {
    var sel = document.getElementById('lp-rel');
    if (!sel || !sel.value) return null;
    var p = sel.value.split(':');
    return { rel: S.relById[parseInt(p[0], 10)], dir: p[1] };
  }

  function openLinkPanel(id) {
    var it = S.itemById[id];
    var opts = '';
    S.relations.forEach(function (r) {
      if (!relAllowed(r.id, it.type_id)) return;
      if (r.is_symmetric) {
        opts += '<option value="' + r.id + ':f">' + esc(r.label) + '</option>';
      } else {
        opts += '<option value="' + r.id + ':f">' + esc(r.label) + '</option>' +
          '<option value="' + r.id + ':r">' + esc(r.reverse_label) + '</option>';
      }
    });
    if (!opts) { document.getElementById('link-panel').innerHTML = '<p class="none">No relationships are allowed for this type.</p>'; return; }
    var srcOpts = '<option value="">(none)</option>';
    S.sources.slice().sort(function (a, b) { return norm(a.title) < norm(b.title) ? -1 : 1; }).forEach(function (s) {
      srcOpts += '<option value="' + s.id + '">' + esc(s.title) + '</option>';
    });
    linkDraft = { itemId: id, otherId: null };
    document.getElementById('link-panel').innerHTML =
      '<div class="card block">' +
      '<p class="eyebrow">Add a link</p>' +
      '<p class="muted"><strong>' + esc(it.name) + '</strong> is...</p>' +
      '<label for="lp-rel">Relationship</label><select id="lp-rel">' + opts + '</select>' +
      '<label for="lp-search">Linked item</label>' +
      '<input type="search" id="lp-search" placeholder="Search by name or alias" autocomplete="off">' +
      '<div id="lp-results"></div><div id="lp-chosen"></div>' +
      '<label for="lp-source">Source (optional)</label><select id="lp-source">' + srcOpts + '</select>' +
      '<p id="lp-error" class="error" role="alert" hidden></p>' +
      '<div class="edit-actions"><button type="button" class="btn-primary" id="lp-add" disabled>Add link</button>' +
      '<button type="button" class="btn-quiet" data-cancel-link>Cancel</button></div></div>';
    document.getElementById('lp-search').focus();
  }

  function renderLinkResults() {
    var box = document.getElementById('lp-results');
    if (!box || !linkDraft) return;
    var sr = selectedRelation();
    var q = document.getElementById('lp-search').value;
    if (!sr || !norm(q)) { box.innerHTML = ''; return; }
    var hits = searchItems(q).filter(function (h) {
      return h.item.id !== linkDraft.itemId && relAllowed(sr.rel.id, h.item.type_id);
    }).slice(0, 8);
    if (!hits.length) { box.innerHTML = '<p class="none">No matches</p>'; return; }
    box.innerHTML = hits.map(function (h) {
      var t = S.typeById[h.item.type_id];
      var dup = linkExists(linkDraft.itemId, h.item.id, sr.rel.id);
      return '<button type="button" class="row lp-hit" data-pick="' + h.item.id + '"' + (dup ? ' disabled' : '') + '>' +
        '<span class="row-top"><span class="row-name">' + esc(h.item.name) + '</span>' +
        '<span class="badge">' + esc(typeLabel(t)) + '</span></span>' +
        '<span class="row-sub">' + (dup ? 'Already linked this way' : (h.alias ? 'Also called ' + esc(h.alias) : '')) + '</span></button>';
    }).join('');
  }

  function showChosen() {
    var chosen = document.getElementById('lp-chosen');
    var add = document.getElementById('lp-add');
    if (!linkDraft.otherId) { chosen.innerHTML = ''; add.disabled = true; return; }
    var other = S.itemById[linkDraft.otherId];
    chosen.innerHTML = '<p class="chosen">Linking to <strong>' + esc(other.name) + '</strong> (' + esc(typeLabel(S.typeById[other.type_id])) +
      ') <button type="button" class="btn-small" data-change-pick>Change</button></p>';
    add.disabled = false;
  }

  async function addLink(id) {
    var errEl = document.getElementById('lp-error');
    var btn = document.getElementById('lp-add');
    function fail(msg) { errEl.textContent = msg; errEl.hidden = false; btn.disabled = false; btn.textContent = 'Add link'; }
    errEl.hidden = true;
    var sr = selectedRelation();
    if (!sr || !linkDraft || !linkDraft.otherId) { fail('Choose an item to link to.'); return; }
    if (linkExists(id, linkDraft.otherId, sr.rel.id)) { fail('Those two are already linked that way.'); return; }
    btn.disabled = true;
    btn.textContent = 'Adding...';
    var src = document.getElementById('lp-source').value;
    var res = await client.from('links').insert({
      from_id: sr.dir === 'f' ? id : linkDraft.otherId,
      to_id: sr.dir === 'f' ? linkDraft.otherId : id,
      relation_id: sr.rel.id,
      source_id: src ? parseInt(src, 10) : null
    }).select().single();
    if (res.error) {
      fail(res.error.code === '23505' ? 'Those two are already linked that way.' : 'Could not add the link. ' + res.error.message);
      return;
    }
    var l = res.data;
    S.links.push(l);
    (S.linksByItem[l.from_id] = S.linksByItem[l.from_id] || []).push(l);
    (S.linksByItem[l.to_id] = S.linksByItem[l.to_id] || []).push(l);
    linkDraft = null;
    window.__flash = 'Link added.';
    viewItem(id);
  }

  async function removeLink(linkId, id) {
    var l = S.links.filter(function (x) { return x.id === linkId; })[0];
    if (!l) return;
    var it = S.itemById[id];
    var other = S.itemById[l.from_id === id ? l.to_id : l.from_id];
    if (!window.confirm('Remove the link between "' + it.name + '" and "' + other.name + '"?')) return;
    var res = await client.from('links').delete().eq('id', linkId).select();
    if (res.error) { window.alert('Could not remove the link. ' + res.error.message); return; }
    if (!res.data || !res.data.length) { window.alert('Nothing was removed. The link may already be gone; try Reload.'); return; }
    S.links = S.links.filter(function (x) { return x.id !== linkId; });
    [l.from_id, l.to_id].forEach(function (k) {
      S.linksByItem[k] = (S.linksByItem[k] || []).filter(function (x) { return x.id !== linkId; });
    });
    window.__flash = 'Link removed.';
    viewItem(id);
  }

  viewEl.addEventListener('input', function (e) {
    if (e.target.id === 'lp-search') renderLinkResults();
  });

  viewEl.addEventListener('change', function (e) {
    if (e.target.id !== 'lp-rel' || !linkDraft) return;
    var sr = selectedRelation();
    if (linkDraft.otherId && sr && !relAllowed(sr.rel.id, S.itemById[linkDraft.otherId].type_id)) {
      linkDraft.otherId = null;
      showChosen();
    }
    renderLinkResults();
  });

  viewEl.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.closest) return;
    var id = currentItemId();
    if (!id) return;
    if (t.closest('[data-add-link]')) { openLinkPanel(id); return; }
    if (t.closest('[data-cancel-link]')) { linkDraft = null; document.getElementById('link-panel').innerHTML = ''; return; }
    var pick = t.closest('[data-pick]');
    if (pick && linkDraft) {
      linkDraft.otherId = parseInt(pick.getAttribute('data-pick'), 10);
      document.getElementById('lp-results').innerHTML = '';
      document.getElementById('lp-search').value = '';
      showChosen();
      return;
    }
    if (t.closest('[data-change-pick]') && linkDraft) {
      linkDraft.otherId = null;
      showChosen();
      document.getElementById('lp-search').focus();
      return;
    }
    if (t.closest('#lp-add')) { addLink(id); return; }
    var un = t.closest('[data-unlink]');
    if (un) removeLink(parseInt(un.getAttribute('data-unlink'), 10), id);
  });

  function route() {
    if (!S) return;
    var h = window.location.hash || '#/search';
    var parts = h.replace(/^#\/?/, '').split('/');
    var name = parts[0] || 'search';
    var arg = parts[1] ? decodeURIComponent(parts.slice(1).join('/')) : '';
    var root = name === 'item' || name === 'type' ? (name === 'type' ? 'browse' : (window.__lastRoot || 'search')) : name;
    if (name !== 'item') window.__lastRoot = root;

    if (name === 'search') viewSearch(arg);
    else if (name === 'browse') viewBrowse();
    else if (name === 'type') viewType(arg);
    else if (name === 'item') {
      var ip = arg.split('/');
      if (ip[1] === 'edit') viewEdit(parseInt(ip[0], 10)); else viewItem(parseInt(ip[0], 10));
    }
    else if (name === 'gaps') viewGaps(arg);
    else viewSearch('');

    Array.prototype.forEach.call(tabbar.querySelectorAll('a'), function (a) {
      a.classList.toggle('active', a.getAttribute('data-tab') === root);
    });
    if (name !== 'search') window.scrollTo(0, 0);
  }

  window.addEventListener('hashchange', route);

  viewEl.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-back]') : null;
    if (!b) return;
    if (window.history.length > 1) window.history.back();
    else window.location.hash = '#/search';
  });

  /* ---------- auth and boot ---------- */

  function showLogin() {
    appView.hidden = true;
    tabbar.hidden = true;
    headerActions.hidden = true;
    loginView.hidden = false;
  }

  function showApp() {
    loginView.hidden = true;
    appView.hidden = false;
    tabbar.hidden = false;
    headerActions.hidden = false;
  }

  async function start() {
    viewEl.innerHTML = '<p class="muted">Loading your database...</p>';
    try {
      S = await loadData();
      route();
    } catch (err) {
      S = null;
      loadedFor = null;
      viewEl.innerHTML = '<p class="error" role="alert">Could not load the data. ' + esc(err.message) +
        '</p><button class="btn-quiet" type="button" id="retry">Try again</button>';
      document.getElementById('retry').addEventListener('click', function () { onSession(window.__session); });
    }
  }

  function onSession(session) {
    window.__session = session;
    if (!session) { S = null; loadedFor = null; showLogin(); return; }
    if (loadedFor === session.user.id) return;
    loadedFor = session.user.id;
    showApp();
    start();
  }

  loginForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    loginError.hidden = true;
    loginButton.disabled = true;
    loginButton.textContent = 'Signing in...';
    var res = await client.auth.signInWithPassword({
      email: document.getElementById('email').value.trim(),
      password: document.getElementById('password').value
    });
    loginButton.disabled = false;
    loginButton.textContent = 'Sign in';
    if (res.error) {
      loginError.textContent = res.error.message === 'Invalid login credentials'
        ? 'That email and password do not match.' : res.error.message;
      loginError.hidden = false;
      return;
    }
    loginForm.reset();
  });

  document.getElementById('logout-button').addEventListener('click', function () { client.auth.signOut(); });
  document.getElementById('reload-button').addEventListener('click', function () { start(); });

  client.auth.onAuthStateChange(function (event, session) { onSession(session); });
  client.auth.getSession().then(function (res) { onSession(res.data.session); });
})();
