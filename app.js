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
      fetchAll('festival_dates', 'item_id'), fetchAll('type_relations', 'type_id'),
      fetchAll('item_notes', 'id')
    ]);
    var d = {
      types: r[0], relations: r[1], sources: r[2], items: r[3],
      aliases: r[4], links: r[5], festivals: r[6], typeRelations: r[7], allowedRel: {},
      notes: r[8],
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
            ? '<div class="row-wrap">' + rowHtml + '<button type="button" class="btn-link-edit" data-link-edit="' + x.link.id + '" aria-label="Edit link">&#9998;</button></div>'
            : rowHtml;
        });
      }
      html += '</section>';
    });
    return html;
  }

  /* ---------- views ---------- */

  function viewBrowse(initial, el) {
    var html = flashHtml() +
      '<div class="searchbar"><input id="q" type="search" placeholder="Search by name or alias" ' +
      'autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search"></div>' +
      '<div id="results"></div><div id="types"><h2 class="page-title">Browse</h2>';
    S.types.forEach(function (t) {
      html += '<a class="row" href="#/type/' + encodeURIComponent(t.key) + '">' +
        '<span class="row-top"><span class="row-name">' + esc(typePlural(t)) + '</span>' +
        '<span class="count">' + S.itemsByType[t.id].length + '</span></span></a>';
    });
    html += '<p class="muted">Search by name or alias. Searching an intention shows everything linked to it. ' +
      S.items.length + ' items in the database.</p></div>';
    el.innerHTML = html;
    var input = document.getElementById('q');
    input.value = initial || '';
    input.addEventListener('input', function () {
      runSearch(input.value);
      listHash = '#/browse/' + encodeURIComponent(input.value);
      // Leave the address alone while an item is open beside the list.
      if (/^(#\/?(browse|search)(\/|$)|$)/.test(window.location.hash)) window.history.replaceState(null, '', listHash);
    });
    runSearch(input.value);
  }

  function runSearch(raw) {
    var box = document.getElementById('results');
    var typesEl = document.getElementById('types');
    if (typesEl) typesEl.hidden = !!norm(raw);
    if (!norm(raw)) { box.innerHTML = ''; return; }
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

  function viewType(key, el) {
    var t = S.typeByKey[key];
    if (!t) { el.innerHTML = '<p class="muted">That type was not found.</p>'; return; }
    var list = S.itemsByType[t.id];
    var html = '<a class="back" href="#/browse">‹ Browse</a>' +
      '<div class="linked-head"><h2 class="page-title">' + esc(typePlural(t)) + ' <span class="count">' + list.length + '</span></h2>' +
      '<a class="btn-small" href="#/manage/new-item/' + encodeURIComponent(t.key) + '">+ Add</a></div>';
    if (!list.length) html += '<p class="none">None yet</p>';
    list.forEach(function (it) {
      var n = (S.linksByItem[it.id] || []).length;
      var sub = [it.scientific_name, n + (n === 1 ? ' link' : ' links')].filter(Boolean).join(' · ');
      html += itemRow(it, sub, false);
    });
    el.innerHTML = html;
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
    // A half-typed note survives the redraw that follows a link change.
    var openNote = document.getElementById('note-form');
    if (openNote && !(openNote.getAttribute('data-item') === String(id) && isDirty())) openNote = null;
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
    html += notesHtml(id);

    html += '<div class="linked-head"><h3 class="list-title">Linked</h3>' +
      '<button type="button" class="btn-small" data-add-link>+ Add link</button></div>' +
      '<div id="link-panel"></div>' + groupedLinks(it.id, true, true);
    viewEl.innerHTML = html;
    if (openNote) document.getElementById('note-panel').appendChild(openNote);
  }

  /* ---------- review ---------- */

  var RECENT_LIMIT = 30;
  var SOURCE_LIMIT = 200;

  function sortedSources() {
    return S.sources.slice().sort(function (a, b) { return norm(a.title) < norm(b.title) ? -1 : 1; });
  }

  function noteRow(n) {
    var it = S.itemById[n.item_id];
    if (!it) return '';
    return '<a class="row" href="#/item/' + it.id + '"><span class="row-top"><span class="row-name">' + esc(it.name) + '</span>' + draftTag(n.source_id) + '</span>' +
      '<span class="row-sub"><span class="badge">Note</span> ' + esc(n.heading) + '</span></a>';
  }

  function linkRow(l) {
    var from = S.itemById[l.from_id], to = S.itemById[l.to_id], rel = S.relById[l.relation_id];
    if (!from || !to || !rel) return '';
    return '<a class="row" href="#/item/' + from.id + '"><span class="row-top"><span class="row-name">' + esc(from.name) + '</span>' + draftTag(l.source_id) + '</span>' +
      '<span class="row-sub">' + esc(rel.label) + ' ' + esc(to.name) + '</span></a>';
  }

  // Alphabetical by the name of the item a link or note belongs to.
  function byItemName(key) {
    return function (a, b) { return byName(S.itemById[a[key]] || { _n: '' }, S.itemById[b[key]] || { _n: '' }); };
  }

  function itemsByName(list) { return list.slice().sort(byName).map(function (it) { return itemRow(it, '', true); }); }

  // Each check returns ready-made rows, so a list can mix items, notes and sources.
  function reviewChecks() {
    var herb = S.typeByKey.herb;
    var herbs = herb ? S.itemsByType[herb.id] : [];
    var festival = S.typeByKey.festival;
    function unattributed(origin, sourceId) { return !origin || (origin === 'cited' && !sourceId); }
    return [
      { key: 'nodesc', title: 'No description', note: 'Items with no description text.',
        rows: itemsByName(S.items.filter(function (it) { return isEmpty(it.description); })) },
      { key: 'part', title: 'Herbs missing part of plant', note: 'Salt is not a plant, so blank is fine there.',
        rows: itemsByName(herbs.filter(function (it) { return isEmpty(it.details.part_of_plant); })) },
      { key: 'element', title: 'Herbs missing element', note: 'Herbs with no element chosen.',
        rows: itemsByName(herbs.filter(function (it) { return isEmpty(it.details.element); })) },
      { key: 'nolinks', title: 'No links', note: 'Items that are not connected to anything.',
        rows: itemsByName(S.items.filter(function (it) { return !(S.linksByItem[it.id] || []).length; })) },
      { key: 'attribution', title: 'Missing attribution', note: 'Descriptions and notes marked cited with no source, or not marked own words or cited.',
        rows: itemsByName(S.items.filter(function (it) { return !isEmpty(it.description) && unattributed(it.text_origin, it.source_id); }))
          .concat(S.notes.filter(function (n) { return unattributed(n.text_origin, n.source_id); }).map(noteRow)) },
      { key: 'nodate', title: 'Festivals with no date', note: 'Open one and choose Edit to set its date.',
        rows: itemsByName(festival ? S.itemsByType[festival.id].filter(function (it) { return !S.festivalByItem[it.id]; }) : []) },
      { key: 'unused', title: 'Unused sources', note: 'Sources that no item, link or note uses.',
        rows: sortedSources().filter(function (s) { var u = usageOfSource(s.id); return !(u.items || u.links || u.notes); })
          .map(function (s) {
            return '<a class="row" href="#/manage/source/' + s.id + '"><span class="row-top"><span class="row-name">' + esc(s.title) + '</span></span>' +
              '<span class="row-sub">' + esc(s.author || '') + '</span></a>';
          }) }
    ];
  }

  function recentRows() {
    return S.items.map(function (it) { return { at: it.updated_at || it.created_at, item: it }; })
      .concat(S.notes.map(function (n) { return { at: n.updated_at || n.created_at, note: n }; }))
      .sort(function (a, b) { return new Date(b.at) - new Date(a.at); })
      .slice(0, RECENT_LIMIT)
      .map(function (x) {
        var when = new Date(x.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        return x.item ? itemRow(x.item, when, true)
          : noteRow(x.note).replace('</span></a>', ' · ' + esc(when) + '</span></a>');
      });
  }

  function sourcePicker(current) {
    var html = '<label for="rv-source">By source</label><select id="rv-source" class="rv-source"><option value="">Choose a source…</option>' +
      '<option value="none"' + (current === 'none' ? ' selected' : '') + '>No source</option>';
    sortedSources().forEach(function (s) {
      html += '<option value="' + s.id + '"' + (String(s.id) === current ? ' selected' : '') + '>' + esc(s.title) + '</option>';
    });
    return html + '</select>';
  }

  function sourceView(which) {
    var id = which === 'none' ? null : parseInt(which, 10);
    if (id !== null && !S.sourceById[id]) return '<p class="muted">That source was not found.</p>';
    function matches(x) { return id === null ? !x.source_id : x.source_id === id; }
    var groups = [
      ['Items', itemsByName(S.items.filter(matches))],
      ['Links', S.links.filter(matches).sort(byItemName('from_id')).map(linkRow)],
      ['Notes', S.notes.filter(matches).sort(byItemName('item_id')).map(noteRow)]
    ];
    var html = sourcePicker(which);
    groups.forEach(function (g) {
      html += '<h3 class="list-title">' + g[0] + ' <span class="count">' + g[1].length + '</span></h3>';
      if (!g[1].length) html += '<p class="none">None</p>';
      html += g[1].slice(0, SOURCE_LIMIT).join('');
      if (g[1].length > SOURCE_LIMIT) html += '<p class="muted">Showing the first ' + SOURCE_LIMIT + '.</p>';
    });
    return html;
  }

  function viewReview(key, el) {
    var back = '<a class="back" href="#/review">‹ Review</a>';
    if (!key) {
      var html = '<h2 class="page-title">Review</h2>' + sourcePicker('') + '<h3 class="list-title">Needs attention</h3>';
      reviewChecks().forEach(function (c) {
        html += '<a class="row" href="#/review/' + c.key + '"><span class="row-top"><span class="row-name">' +
          esc(c.title) + '</span><span class="count">' + c.rows.length + '</span></span>' +
          '<span class="row-sub">' + esc(c.note) + '</span></a>';
      });
      el.innerHTML = html + '<h3 class="list-title">Lately</h3><a class="row" href="#/review/recent"><span class="row-top"><span class="row-name">Recently changed</span></span>' +
        '<span class="row-sub">The last ' + RECENT_LIMIT + ' items and notes you edited.</span></a>';
      return;
    }
    if (key.indexOf('source-') === 0) { el.innerHTML = back + sourceView(key.slice(7)); return; }
    var check = key === 'recent'
      ? { title: 'Recently changed', note: 'Newest first.', rows: recentRows() }
      : reviewChecks().filter(function (c) { return c.key === key; })[0];
    if (!check) { el.innerHTML = back + '<p class="muted">That check was not found.</p>'; return; }
    el.innerHTML = back + '<h2 class="page-title">' + esc(check.title) + ' <span class="count">' + check.rows.length + '</span></h2>' +
      '<p class="muted">' + esc(check.note) + '</p>' +
      (check.rows.join('') || '<p class="none">Nothing here. All clear.</p>');
  }

  // The picker can be in the main pane or the side list, so listen on the whole page.
  document.addEventListener('change', function (e) {
    if (e.target.id !== 'rv-source') return;
    var v = e.target.value;
    if (isDirty() && !window.confirm('Discard your changes?')) { renderSide(); return; }
    window.location.hash = v ? '#/review/source-' + v : '#/review';
  });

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

  function detailFieldsHtml(it, t) {
    return (t.fields || []).map(function (f) {
      var c = detailControl(f, it.details[f.name]);
      return '<div class="f' + (c.indexOf('<textarea') > -1 || c.indexOf('<fieldset') > -1 ? ' full' : '') + '">' + c + '</div>';
    }).join('');
  }

  /* ---------- festival date ---------- */

  function monthOptions(sel) {
    return '<option value="">Month</option>' + MONTHS.map(function (m, i) {
      return '<option value="' + (i + 1) + '"' + (sel === i + 1 ? ' selected' : '') + '>' + m + '</option>';
    }).join('');
  }

  function monthDay(prefix, legend, m, d) {
    return '<fieldset class="month-day"><legend>' + legend + '</legend>' +
      '<select id="e-' + prefix + 'm" aria-label="' + legend + ', month">' + monthOptions(m) + '</select>' +
      '<input type="number" id="e-' + prefix + 'd" min="1" max="31" inputmode="numeric" placeholder="Day" aria-label="' + legend + ', day" value="' + (d == null ? '' : d) + '"></fieldset>';
  }

  function dateFieldsHtml(it, t) {
    if (t.key !== 'festival') return '';
    var f = (it.id && S.festivalByItem[it.id]) || {};
    var rule = f.date_rule || '';
    function opt(v, text) { return '<option value="' + v + '"' + (v === rule ? ' selected' : '') + '>' + text + '</option>'; }
    return '<label for="e-rule">Date</label><select id="e-rule">' + opt('', 'No date') + opt('fixed', 'Fixed: the same days every year') + opt('calculated', 'Calculated: moves from year to year') + '</select>' +
      '<div data-rule="fixed"' + (rule === 'fixed' ? '' : ' hidden') + '><div class="date-row">' +
      monthDay('s', 'Starts', f.start_month, f.start_day) + monthDay('e', 'Ends (optional)', f.end_month, f.end_day) + '</div></div>' +
      '<div data-rule="any"' + (rule ? '' : ' hidden') + '><label for="e-rnote" id="rnote-label">' + noteLabel(rule) + '</label>' +
      '<textarea id="e-rnote" rows="3">' + esc(f.rule_note) + '</textarea></div>';
  }

  function noteLabel(rule) { return rule === 'calculated' ? 'How the date is worked out' : 'Date note (optional)'; }

  // null when the form has no date section (not a festival).
  function collectDate(form) {
    var rule = form.querySelector('#e-rule');
    if (!rule) return null;
    function val(id) { return form.querySelector(id).value.trim(); }
    return {
      rule: rule.value, sm: val('#e-sm'), sd: val('#e-sd'), em: val('#e-em'), ed: val('#e-ed'), note: val('#e-rnote'),
      bad: form.querySelector('#e-sd').validity.badInput || form.querySelector('#e-ed').validity.badInput
    };
  }

  // The same checks the database makes, worded for a person.
  function dateError(d) {
    if (!d || !d.rule) return '';
    if (d.rule === 'calculated') return d.note ? '' : 'Add a note saying how the date is worked out.';
    if (d.bad) return 'The day should be a number.';
    function check(m, day, word, needed) {
      if (!m && !day) return needed ? 'A fixed date needs a start month and day.' : '';
      if (!m || !day) return 'Fill in both the month and the day for the ' + word + ' date.';
      var month = parseInt(m, 10);
      var max = month === 2 ? 29 : ([4, 6, 9, 11].indexOf(month) > -1 ? 30 : 31);
      if (!/^\d+$/.test(day) || +day < 1 || +day > max) return MONTHS[month - 1] + ' has days 1 to ' + max + '. Check the ' + word + ' date.';
      return '';
    }
    return check(d.sm, d.sd, 'start', true) || check(d.em, d.ed, 'end', false);
  }

  // Writes (or removes) the one date rule a festival can have. Returns an error message, or ''.
  async function saveDate(itemId, d) {
    if (!d) return '';
    var old = S.festivalByItem[itemId];
    if (!d.rule) {
      if (!old) return '';
      var del = await client.from('festival_dates').delete().eq('item_id', itemId).select();
      if (del.error) return del.error.message;
      S.festivals = S.festivals.filter(function (f) { return f.item_id !== itemId; });
      delete S.festivalByItem[itemId];
      return '';
    }
    var fixed = d.rule === 'fixed';
    function num(v) { return fixed && v ? parseInt(v, 10) : null; }
    var row = { date_rule: d.rule, start_month: num(d.sm), start_day: num(d.sd), end_month: num(d.em), end_day: num(d.ed), rule_note: d.note || null };
    if (old && Object.keys(row).every(function (k) { return (old[k] == null ? null : old[k]) === row[k]; })) return '';
    var res = old
      ? await client.from('festival_dates').update(row).eq('item_id', itemId).select()
      : await client.from('festival_dates').insert(Object.assign({ item_id: itemId }, row)).select();
    if (res.error) return res.error.message;
    if (!res.data || !res.data.length) return 'Nothing was saved. Try Reload.';
    S.festivals = S.festivals.filter(function (f) { return f.item_id !== itemId; }).concat(res.data[0]);
    S.festivalByItem[itemId] = res.data[0];
    return '';
  }

  function itemFieldsHtml(it, t, withSlug) {
    var html = '<div class="fields"><div class="f"><label for="e-name">Name</label><input type="text" id="e-name" value="' + esc(it.name) + '" required></div>';
    if (withSlug) {
      html += '<div class="f"><label for="e-slug">Slug</label><input type="text" id="e-slug" autocapitalize="off" value="">' +
        '<p class="hint">Used in the web address. Lowercase letters, numbers and hyphens, filled in from the name. Must be unique within the type.</p></div>';
    }
    html += '<div class="f"><label for="e-sci">Scientific name</label><input type="text" id="e-sci" value="' + esc(it.scientific_name) + '"></div>' +
      '<div class="f full" id="date-fields">' + dateFieldsHtml(it, t) + '</div>' +
      '<div class="f full"><label for="e-desc">Description</label><textarea id="e-desc" rows="7">' + esc(it.description) + '</textarea></div>' +
      '<div class="f"><label for="e-origin">Text origin</label><select id="e-origin">' +
      '<option value="">(not set)</option>' +
      '<option value="own"' + (it.text_origin === 'own' ? ' selected' : '') + '>In my own words</option>' +
      '<option value="cited"' + (it.text_origin === 'cited' ? ' selected' : '') + '>Cited text</option></select></div>' +
      '<div class="f"><label for="e-source">Source</label><select id="e-source"><option value="">(none)</option>';
    S.sources.slice().sort(function (a, b) { return norm(a.title) < norm(b.title) ? -1 : 1; }).forEach(function (src) {
      html += '<option value="' + src.id + '"' + (src.id === it.source_id ? ' selected' : '') + '>' + esc(src.title) + '</option>';
    });
    html += '</select>';
    if (it.source_id && it.source_id === S.draftSourceId) {
      html += '<p class="hint">This entry is still marked as a Claude draft. Choose a different source when it becomes yours.</p>';
    }
    html += '</div>';
    html += '<div id="detail-fields">' + detailFieldsHtml(it, t) + '</div></div>';
    html += '<h3 class="list-title">Aliases</h3><div id="alias-list">';
    (S.aliasesByItem[it.id] || []).slice().sort(byName).forEach(function (a) { html += aliasRow(a); });
    html += '</div><button type="button" class="btn-quiet" data-add-alias>+ Add alias</button>';
    return html;
  }

  function viewEdit(id) {
    var it = S.itemById[id];
    if (!it) { viewEl.innerHTML = '<p class="muted">That item was not found.</p>'; return; }
    var t = S.typeById[it.type_id];
    viewEl.innerHTML = '<form id="edit-form" class="card block" novalidate>' +
      '<p class="eyebrow">Editing · ' + esc(typeLabel(t)) + '</p>' + itemFieldsHtml(it, t, false) +
      '<p id="edit-error" class="error" role="alert" hidden></p>' +
      '<div class="edit-actions"><button type="submit" class="btn-primary" id="save-button">Save</button>' +
      '<button type="button" class="btn-quiet" id="cancel-button">Cancel</button>' +
      '<button type="button" class="btn-danger" data-delete-item>Delete this item</button></div></form>';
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
      aliases: aliases,
      date: collectDate(form)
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
    function fail(msg) { errEl.textContent = msg; errEl.hidden = false; btn.disabled = false; btn.textContent = 'Save'; if (wide.matches) errEl.scrollIntoView({ block: 'center' }); }
    errEl.hidden = true;
    var c = collectEdit(form);
    if (!c.name) { fail('The name cannot be empty.'); document.getElementById('e-name').focus(); return; }
    var badDate = dateError(c.date);
    if (badDate) { fail(badDate); return; }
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

    var dateProblem = await saveDate(id, c.date);
    if (dateProblem) {
      // Keep what was typed in the date section so it can be saved again.
      fail('The item was saved, but its date was not: ' + dateProblem + (aliasError ? ' The aliases were not fully saved either.' : ''));
      return;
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

  /* ---------- notes on an item ---------- */

  var NOTE_HEADINGS = ['Growing', 'Harvesting', 'Drying', 'Preparing'];
  var noteSnap = null;

  function notesFor(itemId) {
    return S.notes.filter(function (n) { return n.item_id === itemId; })
      .sort(function (a, b) { return a.sort_order - b.sort_order || a.id - b.id; });
  }

  function notesHtml(itemId) {
    var html = '<div class="linked-head"><h3 class="list-title">Notes</h3>' +
      '<button type="button" class="btn-small" data-add-note>+ Add note</button></div>' +
      '<div id="note-panel"></div>';
    var list = notesFor(itemId);
    if (!list.length) return html + '<p class="none">None yet</p>';
    list.forEach(function (n) {
      var src = n.source_id ? S.sourceById[n.source_id] : null;
      var meta = [];
      if (src) meta.push(esc(src.title) + (src.author ? ' by ' + esc(src.author) : ''));
      if (n.text_origin) meta.push(n.text_origin === 'own' ? 'In my own words' : 'Cited text');
      var added = new Date(n.created_at), changed = new Date(n.updated_at);
      var edited = changed - added > 1000;
      meta.push((edited ? 'Updated ' : 'Added ') + (edited ? changed : added).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }));
      html += '<article class="note" data-note="' + n.id + '"><div class="linked-head"><h4>' + esc(n.heading) + '</h4>' +
        '<button type="button" class="btn-note-edit" data-note-edit="' + n.id + '" aria-label="Edit note: ' + esc(n.heading) + '">&#9998;</button></div>' +
        '<p class="desc">' + esc(n.body) + '</p><p class="row-sub">' + meta.join(' · ') + '</p></article>';
    });
    return html;
  }

  function openNoteForm(itemId, note) {
    if (document.getElementById('note-form') && isDirty() && !window.confirm('Discard your changes?')) return;
    var old = document.getElementById('note-form');
    if (old) old.parentNode.removeChild(old);
    var n = note || { heading: '', body: '', source_id: null, text_origin: null, sort_order: 0 };
    var headings = NOTE_HEADINGS.slice();
    S.notes.forEach(function (x) {
      if (!headings.some(function (h) { return norm(h) === norm(x.heading); })) headings.push(x.heading);
    });
    var html = '<form id="note-form" class="card block" novalidate data-item="' + itemId + '"' + (note ? ' data-id="' + note.id + '"' : '') + '>' +
      '<p class="eyebrow">' + (note ? 'Edit note' : 'New note') + '</p>' +
      '<label for="nt-heading">Heading</label><input type="text" id="nt-heading" value="' + esc(n.heading) + '">' +
      '<div class="chips" aria-label="Suggested headings">' + headings.map(function (h) {
        return '<button type="button" class="chip" data-chip="' + esc(h) + '">' + esc(h) + '</button>';
      }).join('') + '</div>' +
      '<label for="nt-body">Note</label><textarea id="nt-body" rows="7">' + esc(n.body) + '</textarea>' +
      '<div class="fields"><div class="f"><label for="nt-source">Source</label><select id="nt-source"><option value="">(none)</option>';
    S.sources.slice().sort(function (a, b) { return norm(a.title) < norm(b.title) ? -1 : 1; }).forEach(function (s) {
      html += '<option value="' + s.id + '"' + (s.id === n.source_id ? ' selected' : '') + '>' + esc(s.title) + '</option>';
    });
    html += '</select></div><div class="f"><label for="nt-origin">Text origin</label><select id="nt-origin">' +
      '<option value="">(not set)</option>' +
      '<option value="own"' + (n.text_origin === 'own' ? ' selected' : '') + '>In my own words</option>' +
      '<option value="cited"' + (n.text_origin === 'cited' ? ' selected' : '') + '>Cited text</option></select></div>' +
      '<div class="f"><label for="nt-order">Order</label><input type="text" inputmode="numeric" id="nt-order" value="' + n.sort_order + '">' +
      '<p class="hint">Lower numbers show first. Notes with the same number show oldest first.</p></div></div>' +
      '<p class="error form-error" role="alert" hidden></p>' +
      '<div class="edit-actions"><button type="submit" class="btn-primary" data-label="Save note">Save note</button>' +
      '<button type="button" class="btn-quiet" data-note-cancel>Cancel</button>' +
      (note ? '<button type="button" class="btn-danger" data-note-delete>Delete this note</button>' : '') +
      '</div></form>';
    document.getElementById('note-panel').innerHTML = html;
    var form = document.getElementById('note-form');
    noteSnap = formState(form);
    form.scrollIntoView({ block: 'nearest' });
  }

  function closeNoteForm() {
    var f = document.getElementById('note-form');
    if (f) f.parentNode.removeChild(f);
  }

  async function saveNote(form) {
    var itemId = parseInt(form.getAttribute('data-item'), 10);
    var noteId = form.getAttribute('data-id') ? parseInt(form.getAttribute('data-id'), 10) : null;
    var heading = form.querySelector('#nt-heading').value.trim();
    var body = form.querySelector('#nt-body').value.trim();
    var order = form.querySelector('#nt-order').value.trim() || '0';
    if (!heading) { formFail(form, 'Give the note a heading.'); return; }
    if (!body) { formFail(form, 'The note is empty.'); return; }
    if (!/^-?\d{1,6}$/.test(order)) { formFail(form, 'The order needs to be a whole number.'); return; }
    var src = form.querySelector('#nt-source').value;
    var row = {
      heading: heading, body: body,
      source_id: src ? parseInt(src, 10) : null,
      text_origin: form.querySelector('#nt-origin').value || null,
      sort_order: parseInt(order, 10)
    };
    formBusy(form, 'Saving...');
    if (!noteId) row.item_id = itemId;
    var res = noteId ? await client.from('item_notes').update(row).eq('id', noteId).select()
                     : await client.from('item_notes').insert(row).select();
    if (res.error) { formFail(form, 'Could not save the note. ' + res.error.message); return; }
    if (!res.data || !res.data.length) { formFail(form, 'Nothing was saved. Try Reload.'); return; }
    var saved = res.data[0];
    S.notes = S.notes.filter(function (x) { return x.id !== saved.id; }).concat([saved]);
    // Redraw only if this form is still the one on screen.
    if (!form.isConnected) return;
    closeNoteForm();
    window.__flash = noteId ? 'Note saved.' : 'Note added.';
    viewItem(itemId);
    renderSide();
  }

  async function deleteNote(noteId, itemId) {
    var n = S.notes.filter(function (x) { return x.id === noteId; })[0];
    if (!n) return;
    if (!window.confirm('Delete the note "' + n.heading + '"? This cannot be undone.')) return;
    var res = await client.from('item_notes').delete().eq('id', noteId).select();
    if (res.error) { window.alert('Could not delete the note. ' + res.error.message); return; }
    if (!res.data || !res.data.length) { window.alert('Nothing was deleted. Try Reload.'); return; }
    S.notes = S.notes.filter(function (x) { return x.id !== noteId; });
    closeNoteForm();
    window.__flash = 'Note deleted.';
    viewItem(itemId);
    renderSide();
  }

  viewEl.addEventListener('submit', function (e) {
    if (e.target.id !== 'note-form') return;
    e.preventDefault();
    saveNote(e.target);
  });

  viewEl.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.closest) return;
    var id = currentItemId();
    if (!id) return;
    if (t.closest('[data-add-note]')) { openNoteForm(id, null); return; }
    var edit = t.closest('[data-note-edit]');
    if (edit) {
      var noteId = parseInt(edit.getAttribute('data-note-edit'), 10);
      openNoteForm(id, S.notes.filter(function (x) { return x.id === noteId; })[0]);
      return;
    }
    var chip = t.closest('[data-chip]');
    if (chip) { document.getElementById('nt-heading').value = chip.getAttribute('data-chip'); return; }
    if (t.closest('[data-note-cancel]')) {
      if (isDirty() && !window.confirm('Discard your changes?')) return;
      closeNoteForm();
      return;
    }
    if (t.closest('[data-note-delete]')) {
      deleteNote(parseInt(document.getElementById('note-form').getAttribute('data-id'), 10), id);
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
    renderSide();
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
    renderSide();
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
    var le = t.closest('[data-link-edit]');
    if (le) { openLinkEdit(parseInt(le.getAttribute('data-link-edit'), 10), id, le.closest('.row-wrap')); return; }
    var form = t.closest('#le-form');
    if (form) {
      var linkId = parseInt(form.getAttribute('data-link-id'), 10);
      if (t.closest('[data-link-save]')) saveLinkEdit(linkId, id);
      else if (t.closest('[data-link-cancel]')) closeLinkEdit();
      else if (t.closest('[data-link-delete]')) removeLink(linkId, id);
    }
  });

  /* ---------- editing an existing link ---------- */

  function closeLinkEdit() {
    var f = document.getElementById('le-form');
    if (f && f.parentNode) f.parentNode.removeChild(f);
  }

  function openLinkEdit(linkId, id, wrap) {
    var existing = document.getElementById('le-form');
    var same = existing && existing.getAttribute('data-link-id') === String(linkId);
    closeLinkEdit();
    if (same) return;
    var l = S.links.filter(function (x) { return x.id === linkId; })[0];
    if (!l) return;
    var it = S.itemById[id];
    var other = S.itemById[l.from_id === id ? l.to_id : l.from_id];
    var curDir = l.from_id === id ? 'f' : 'r';
    var cur = l.relation_id + ':' + (S.relById[l.relation_id].is_symmetric ? 'f' : curDir);
    var opts = '';
    S.relations.forEach(function (r) {
      if (r.id !== l.relation_id && (!relAllowed(r.id, it.type_id) || !relAllowed(r.id, other.type_id))) return;
      var vals = r.is_symmetric ? [[r.id + ':f', r.label]] : [[r.id + ':f', r.label], [r.id + ':r', r.reverse_label]];
      vals.forEach(function (v) {
        opts += '<option value="' + v[0] + '"' + (v[0] === cur ? ' selected' : '') + '>' + esc(v[1]) + '</option>';
      });
    });
    var srcOpts = '<option value="">(none)</option>';
    S.sources.slice().sort(function (a, b) { return norm(a.title) < norm(b.title) ? -1 : 1; }).forEach(function (s) {
      srcOpts += '<option value="' + s.id + '"' + (s.id === l.source_id ? ' selected' : '') + '>' + esc(s.title) + '</option>';
    });
    var html = '<div class="card block link-edit" id="le-form" data-link-id="' + linkId + '">' +
      '<p class="muted"><strong>' + esc(it.name) + '</strong> is...</p>' +
      '<label for="le-rel">Relationship</label><select id="le-rel">' + opts + '</select>' +
      '<p class="hint">...<strong>' + esc(other.name) + '</strong></p>' +
      '<label for="le-source">Source</label><select id="le-source">' + srcOpts + '</select>' +
      '<p id="le-error" class="error" role="alert" hidden></p>' +
      '<div class="edit-actions"><button type="button" class="btn-primary" data-link-save>Save</button>' +
      '<button type="button" class="btn-quiet" data-link-cancel>Cancel</button>' +
      '<button type="button" class="btn-danger" data-link-delete>Delete this link</button></div></div>';
    wrap.insertAdjacentHTML('afterend', html);
  }

  async function saveLinkEdit(linkId, id) {
    var form = document.getElementById('le-form');
    var errEl = document.getElementById('le-error');
    var btn = form.querySelector('[data-link-save]');
    function fail(msg) { errEl.textContent = msg; errEl.hidden = false; btn.disabled = false; btn.textContent = 'Save'; }
    errEl.hidden = true;
    var l = S.links.filter(function (x) { return x.id === linkId; })[0];
    if (!l) return;
    var otherId = l.from_id === id ? l.to_id : l.from_id;
    var p = document.getElementById('le-rel').value.split(':');
    var relId = parseInt(p[0], 10);
    var dir = p[1];
    var srcVal = document.getElementById('le-source').value;
    var srcId = srcVal ? parseInt(srcVal, 10) : null;
    var dupe = (S.linksByItem[id] || []).some(function (x) {
      return x.id !== linkId && x.relation_id === relId &&
        ((x.from_id === id && x.to_id === otherId) || (x.from_id === otherId && x.to_id === id));
    });
    if (dupe) { fail('Those two are already linked that way.'); return; }
    btn.disabled = true;
    btn.textContent = 'Saving...';
    var res = await client.from('links').update({
      from_id: dir === 'f' ? id : otherId,
      to_id: dir === 'f' ? otherId : id,
      relation_id: relId,
      source_id: srcId
    }).eq('id', linkId).select();
    if (res.error) {
      fail(res.error.code === '23505' ? 'Those two are already linked that way.' : 'Could not save the link. ' + res.error.message);
      return;
    }
    if (!res.data || !res.data.length) { fail('Nothing was saved. Try Reload and edit again.'); return; }
    var nl = res.data[0];
    S.links = S.links.map(function (x) { return x.id === linkId ? nl : x; });
    [l.from_id, l.to_id].forEach(function (k) {
      S.linksByItem[k] = (S.linksByItem[k] || []).map(function (x) { return x.id === linkId ? nl : x; });
    });
    window.__flash = 'Link updated.';
    viewItem(id);
    renderSide();
  }

  /* ---------- manage: shared helpers ---------- */

  var formSnap = null;

  function slugify(v, sep) {
    return norm(v).replace(/[^a-z0-9]+/g, sep).replace(new RegExp('^' + sep + '+|' + sep + '+$', 'g'), '');
  }

  function formState(form) {
    return Array.prototype.map.call(form.querySelectorAll('input,select,textarea'), function (e) {
      return e.type === 'checkbox' ? (e.checked ? '1' : '0') : e.value;
    }).join('\u0001');
  }

  function formFail(form, msg) {
    var el = form.querySelector('.form-error');
    el.textContent = msg;
    el.hidden = false;
    var b = form.querySelector('[type="submit"]');
    b.disabled = false;
    b.textContent = b.getAttribute('data-label');
    if (wide.matches) el.scrollIntoView({ block: 'center' });
  }

  function formBusy(form, text) {
    form.querySelector('.form-error').hidden = true;
    var b = form.querySelector('[type="submit"]');
    b.disabled = true;
    b.textContent = text;
  }

  function refreshDraftId() {
    S.draftSourceId = null;
    S.sources.forEach(function (s) { if (norm(s.title) === 'claude draft') S.draftSourceId = s.id; });
  }

  function usageOfSource(id) {
    return {
      items: S.items.filter(function (i) { return i.source_id === id; }).length,
      links: S.links.filter(function (l) { return l.source_id === id; }).length,
      notes: S.notes.filter(function (n) { return n.source_id === id; }).length
    };
  }

  function usageText(u) {
    function count(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
    return count(u.items, 'item') + ', ' + count(u.links, 'link') + ' and ' + count(u.notes, 'note');
  }

  function addItemToState(row, aliasRows) {
    row._n = norm(row.name);
    row._sci = norm(row.scientific_name);
    row.details = row.details || {};
    S.items.push(row);
    S.itemById[row.id] = row;
    S.itemsByType[row.type_id].push(row);
    S.itemsByType[row.type_id].sort(byName);
    S.aliasesByItem[row.id] = aliasRows || [];
    (aliasRows || []).forEach(function (a) { a._n = norm(a.alias); S.aliases.push(a); });
  }

  /* ---------- manage: hub ---------- */

  function viewManageForm(arg) {
    var p = (arg || '').split('/');
    if (p[0] === 'new-item') return viewNewItem(p[1]);
    if (p[0] === 'new-source') return viewSourceForm(null);
    if (p[0] === 'source' && p[1]) return viewSourceForm(parseInt(p[1], 10));
    if (p[0] === 'new-relation') return viewRelationForm(null);
    if (p[0] === 'relation' && p[1]) return viewRelationForm(parseInt(p[1], 10));
    if (p[0] === 'new-type') return viewTypeForm(null);
    if (p[0] === 'type' && p[1]) return viewTypeForm(parseInt(p[1], 10));
    viewManageHub(viewEl);
  }

  function viewManageHub(el) {
    var html = flashHtml() + '<h2 class="page-title">Manage</h2>' +
      '<a class="row" href="#/manage/new-item"><span class="row-top"><span class="row-name">+ Add an item</span></span><span class="row-sub">A herb, crystal, intention or anything else</span></a>' +
      '<a class="row" href="#/manage/new-source"><span class="row-top"><span class="row-name">+ Add a source</span></span><span class="row-sub">A book, site or other place an entry comes from</span></a>' +
      '<a class="row" href="#/manage/new-type"><span class="row-top"><span class="row-name">+ Add a type</span></span><span class="row-sub">A new kind of item, with its own fields</span></a>' +
      '<a class="row" href="#/manage/new-relation"><span class="row-top"><span class="row-name">+ Add a relationship type</span></span><span class="row-sub">A new way to link two items</span></a>';
    html += '<h3 class="list-title">Sources <span class="count">' + S.sources.length + '</span></h3>';
    S.sources.slice().sort(function (a, b) { return norm(a.title) < norm(b.title) ? -1 : 1; }).forEach(function (s) {
      var u = usageOfSource(s.id);
      html += '<a class="row" href="#/manage/source/' + s.id + '"><span class="row-top"><span class="row-name">' + esc(s.title) + '</span></span>' +
        '<span class="row-sub">' + esc([s.author, u.items + ' items, ' + u.links + ' links, ' + u.notes + ' notes'].filter(Boolean).join(' · ')) + '</span></a>';
    });
    html += '<h3 class="list-title">Types <span class="count">' + S.types.length + '</span></h3>';
    S.types.forEach(function (t) {
      html += '<a class="row" href="#/manage/type/' + t.id + '"><span class="row-top"><span class="row-name">' + esc(typeLabel(t)) + '</span></span>' +
        '<span class="row-sub">' + S.itemsByType[t.id].length + ' items · ' + (t.fields || []).length + ' fields</span></a>';
    });
    html += '<h3 class="list-title">Relationship types <span class="count">' + S.relations.length + '</span></h3>';
    S.relations.forEach(function (r) {
      var n = usageOfRelation(r.id);
      html += '<a class="row" href="#/manage/relation/' + r.id + '"><span class="row-top"><span class="row-name">' + esc(r.label) + (r.is_symmetric ? '' : ' / ' + esc(r.reverse_label)) + '</span></span>' +
        '<span class="row-sub">' + (r.is_symmetric ? 'Same both ways' : 'Has a direction') + ' · ' + n + (n === 1 ? ' link' : ' links') + '</span></a>';
    });
    el.innerHTML = html;
  }

  /* ---------- manage: add an item ---------- */

  function blankItem() {
    return { id: null, name: '', scientific_name: '', description: '', text_origin: null, source_id: null, details: {} };
  }

  function viewNewItem(typeKey) {
    var t = (typeKey && S.typeByKey[typeKey]) || S.types[0];
    var opts = S.types.map(function (x) {
      return '<option value="' + x.id + '"' + (x.id === t.id ? ' selected' : '') + '>' + esc(typeLabel(x)) + '</option>';
    }).join('');
    viewEl.innerHTML = '<a class="back" href="#/manage">‹ Manage</a>' +
      '<form id="item-new-form" class="card block" novalidate><p class="eyebrow">New item</p>' +
      '<label for="n-type">Type</label><select id="n-type">' + opts + '</select>' +
      '<div id="dup-warn" role="status"></div>' +
      itemFieldsHtml(blankItem(), t, true) +
      '<p class="error form-error" role="alert" hidden></p>' +
      '<div class="edit-actions"><button type="submit" class="btn-primary" data-label="Add item">Add item</button>' +
      '<button type="button" class="btn-quiet" data-add-another>Save and add another</button>' +
      '<button type="button" class="btn-quiet" data-nf-cancel>Cancel</button></div></form>';
    formSnap = formState(document.getElementById('item-new-form'));
  }

  // Warns, but never blocks: two things can fairly share a name.
  function showDuplicates() {
    var box = document.getElementById('dup-warn');
    if (!box) return;
    var name = norm(document.getElementById('e-name').value);
    var typeId = parseInt(document.getElementById('n-type').value, 10);
    var same = [], other = [];
    if (name) {
      S.items.forEach(function (it) {
        var byAlias = it._n !== name && (S.aliasesByItem[it.id] || []).some(function (a) { return a._n === name; });
        if (it._n !== name && !byAlias) return;
        var link = '<a href="#/item/' + it.id + '">' + esc(it.name) + '</a> (' + esc(S.typeById[it.type_id].name.toLowerCase()) + (byAlias ? ', as an alias' : '') + ')';
        (it.type_id === typeId ? same : other).push(link);
      });
    }
    var html = '';
    if (same.length) html += '<p class="dup-strong"><strong>This may already be in your database:</strong> ' + same.join(', ') + '</p>';
    if (other.length) html += '<p class="hint">The name is also used by ' + other.join(', ') + '.</p>';
    if (box.innerHTML !== html) box.innerHTML = html;
  }

  async function saveNewItem(form, another) {
    var t = S.typeById[parseInt(form.querySelector('#n-type').value, 10)];
    var c = collectEdit(form);
    var slug = form.querySelector('#e-slug').value.trim();
    if (!c.name) { formFail(form, 'The name cannot be empty.'); return; }
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) { formFail(form, 'The slug can only use lowercase letters, numbers and single hyphens.'); return; }
    if (S.itemsByType[t.id].some(function (i) { return i.slug === slug; })) { formFail(form, 'There is already a ' + t.name.toLowerCase() + ' with the slug "' + slug + '". Change the slug.'); return; }
    var badDate = dateError(c.date);
    if (badDate) { formFail(form, badDate); return; }
    var anotherButton = form.querySelector('[data-add-another]');
    if (anotherButton.disabled) return;
    formBusy(form, 'Adding...');
    anotherButton.disabled = true;
    var details = {};
    Object.keys(c.details).forEach(function (k) { if (!isEmpty(c.details[k])) details[k] = c.details[k]; });
    var res = await client.from('items').insert({
      type_id: t.id, slug: slug, name: c.name,
      scientific_name: c.sci || null,
      description: c.description || null,
      text_origin: c.description ? (c.origin || null) : null,
      source_id: c.source ? parseInt(c.source, 10) : null,
      details: details
    }).select().single();
    if (res.error) { anotherButton.disabled = false; formFail(form, res.error.code === '23505' ? 'That slug is already used by another ' + t.name.toLowerCase() + '.' : 'Could not add the item. ' + res.error.message); return; }
    var row = res.data;
    var aliasRows = [];
    var note = 'Item added.';
    var wanted = c.aliases.filter(function (a) { return !a.removed && a.alias; })
      .map(function (a) { return { item_id: row.id, alias: a.alias, context: a.context || null }; });
    if (wanted.length) {
      var ar = await client.from('aliases').insert(wanted).select();
      if (ar.error) note = 'Item added, but the aliases were not saved: ' + ar.error.message;
      else aliasRows = ar.data;
    }
    addItemToState(row, aliasRows);
    var dateProblem = await saveDate(row.id, c.date);
    if (dateProblem) note += ' Its date was not saved: ' + dateProblem;
    // A clean run clears the form for the next one; a problem opens the item so it can be fixed.
    if (another && note === 'Item added.') {
      if (!form.isConnected) return;
      window.history.replaceState(null, '', '#/manage/new-item/' + encodeURIComponent(t.key));
      viewNewItem(t.key);
      var next = document.getElementById('item-new-form');
      next.querySelector('#e-source').value = c.source;
      formSnap = formState(next);
      next.insertAdjacentHTML('beforebegin', '<p class="status-ok" role="status">Added <a href="#/item/' + row.id + '">' + esc(row.name) + '</a>. Ready for the next one.</p>');
      renderSide();
      window.scrollTo(0, 0);
      next.querySelector('#e-name').focus({ preventScroll: true });
      return;
    }
    window.__flash = note;
    window.location.hash = '#/item/' + row.id;
  }

  async function deleteItem(id) {
    var it = S.itemById[id];
    if (!it) return;
    var n = (S.linksByItem[id] || []).length;
    if (!window.confirm('Delete "' + it.name + '"? This also removes its ' + n + (n === 1 ? ' link' : ' links') + ', its aliases and ' + notesFor(id).length + (notesFor(id).length === 1 ? ' note' : ' notes') + '. This cannot be undone.')) return;
    var res = await client.from('items').delete().eq('id', id).select();
    if (res.error) {
      window.alert(res.error.code === '23503'
        ? '"' + it.name + '" is used by a working, so it can\'t be deleted. Remove it from that working first, then try again.'
        : 'Could not delete the item. ' + res.error.message);
      return;
    }
    if (!res.data || !res.data.length) { window.alert('Nothing was deleted. Try Reload.'); return; }
    S.items = S.items.filter(function (x) { return x.id !== id; });
    delete S.itemById[id];
    S.itemsByType[it.type_id] = S.itemsByType[it.type_id].filter(function (x) { return x.id !== id; });
    S.aliases = S.aliases.filter(function (a) { return a.item_id !== id; });
    delete S.aliasesByItem[id];
    var gone = S.links.filter(function (l) { return l.from_id === id || l.to_id === id; });
    S.links = S.links.filter(function (l) { return l.from_id !== id && l.to_id !== id; });
    gone.forEach(function (l) {
      var other = l.from_id === id ? l.to_id : l.from_id;
      S.linksByItem[other] = (S.linksByItem[other] || []).filter(function (x) { return x.id !== l.id; });
    });
    delete S.linksByItem[id];
    S.festivals = S.festivals.filter(function (f) { return f.item_id !== id; });
    delete S.festivalByItem[id];
    S.notes = S.notes.filter(function (x) { return x.item_id !== id; });
    window.__flash = 'Item deleted.';
    window.location.replace('#/browse');
  }

  /* ---------- manage: sources ---------- */

  function viewSourceForm(id) {
    var s = id ? S.sourceById[id] : { title: '', author: '', url: '', notes: '' };
    if (id && !s) { viewEl.innerHTML = '<p class="muted">That source was not found.</p>'; return; }
    var u = id ? usageOfSource(id) : null;
    var html = '<a class="back" href="#/manage">‹ Manage</a>' +
      '<form id="source-form" class="card block" novalidate' + (id ? ' data-id="' + id + '"' : '') + '>' +
      '<p class="eyebrow">' + (id ? 'Edit source' : 'New source') + '</p>' +
      '<div class="fields"><div class="f"><label for="s-title">Title</label><input type="text" id="s-title" value="' + esc(s.title) + '" required></div>' +
      '<div class="f"><label for="s-author">Author (optional)</label><input type="text" id="s-author" value="' + esc(s.author) + '"></div></div>' +
      '<label for="s-url">Web address (optional)</label><input type="url" id="s-url" inputmode="url" autocapitalize="off" value="' + esc(s.url) + '">' +
      '<label for="s-notes">Notes (optional)</label><textarea id="s-notes" rows="4">' + esc(s.notes) + '</textarea>';
    if (id && norm(s.title) === 'claude draft') {
      html += '<p class="hint">This source is what marks entries as a Claude draft. Renaming it turns that marking off.</p>';
    }
    if (u) html += '<p class="hint">Used by ' + usageText(u) + '.</p>';
    html += '<p class="error form-error" role="alert" hidden></p>' +
      '<div class="edit-actions"><button type="submit" class="btn-primary" data-label="' + (id ? 'Save' : 'Add source') + '">' + (id ? 'Save' : 'Add source') + '</button>' +
      '<button type="button" class="btn-quiet" data-nf-cancel>Cancel</button>' +
      (id ? '<button type="button" class="btn-danger" data-delete-source="' + id + '">Delete this source</button>' : '') +
      '</div></form>';
    viewEl.innerHTML = html;
    formSnap = formState(document.getElementById('source-form'));
  }

  async function saveSource(form) {
    var id = form.getAttribute('data-id') ? parseInt(form.getAttribute('data-id'), 10) : null;
    var title = form.querySelector('#s-title').value.trim();
    var url = form.querySelector('#s-url').value.trim();
    if (!title) { formFail(form, 'The title cannot be empty.'); return; }
    if (url && !/^https?:\/\//i.test(url)) { formFail(form, 'The web address should start with http:// or https://'); return; }
    var row = {
      title: title,
      author: form.querySelector('#s-author').value.trim() || null,
      url: url || null,
      notes: form.querySelector('#s-notes').value.trim() || null
    };
    formBusy(form, 'Saving...');
    var res = id ? await client.from('sources').update(row).eq('id', id).select()
                 : await client.from('sources').insert(row).select();
    if (res.error) { formFail(form, 'Could not save the source. ' + res.error.message); return; }
    if (!res.data || !res.data.length) { formFail(form, 'Nothing was saved. Try Reload.'); return; }
    var saved = res.data[0];
    if (id) {
      Object.assign(S.sourceById[id], saved);
    } else {
      S.sources.push(saved);
      S.sourceById[saved.id] = saved;
    }
    refreshDraftId();
    window.__flash = id ? 'Source saved.' : 'Source added.';
    window.location.hash = '#/manage';
  }

  async function deleteSource(id) {
    var s = S.sourceById[id];
    var u = usageOfSource(id);
    if (u.items || u.links || u.notes) {
      window.alert('"' + s.title + '" is still used by ' + usageText(u) + '. Change their source first, then delete it.');
      return;
    }
    if (!window.confirm('Delete the source "' + s.title + '"? This cannot be undone.')) return;
    var res = await client.from('sources').delete().eq('id', id).select();
    if (res.error) { window.alert('Could not delete the source. ' + res.error.message); return; }
    if (!res.data || !res.data.length) { window.alert('Nothing was deleted. Try Reload.'); return; }
    S.sources = S.sources.filter(function (x) { return x.id !== id; });
    delete S.sourceById[id];
    refreshDraftId();
    window.__flash = 'Source deleted.';
    window.location.replace('#/manage');
  }

  /* ---------- manage: types ---------- */

  var FIELD_KINDS = [['text', 'Text'], ['choice', 'Pick one'], ['multi_choice', 'Pick several'], ['list', 'List']];

  function fieldRowHtml(f, existing) {
    var kind = f.kind || 'text';
    var kinds = FIELD_KINDS.slice();
    if (!kinds.some(function (k) { return k[0] === kind; })) kinds.push([kind, kind]);
    var hasOpts = kind === 'choice' || kind === 'multi_choice';
    return '<div class="field-row" data-orig="' + esc(JSON.stringify(f)) + '"' + (existing ? ' data-existing="1"' : '') + '>' +
      '<input type="text" class="fd-name" placeholder="field name, like care_note" aria-label="Field name" autocapitalize="off" value="' + esc(f.name || '') + '"' + (existing ? ' readonly' : '') + '>' +
      '<select class="fd-kind" aria-label="Field kind">' + kinds.map(function (k) {
        return '<option value="' + esc(k[0]) + '"' + (k[0] === kind ? ' selected' : '') + '>' + esc(k[1]) + '</option>';
      }).join('') + '</select>' +
      '<input type="text" class="fd-options" placeholder="Options, separated by commas" aria-label="Options" value="' + esc(Array.isArray(f.options) ? f.options.join(', ') : '') + '"' + (hasOpts ? '' : ' hidden') + '>' +
      '<button type="button" class="btn-remove" data-remove-field>Remove</button></div>';
  }

  function viewTypeForm(id) {
    var t = id ? S.typeById[id] : { key: '', name: '', plural: '', symbol: '', fields: [] };
    if (id && !t) { viewEl.innerHTML = '<p class="muted">That type was not found.</p>'; return; }
    var html = '<a class="back" href="#/manage">‹ Manage</a>' +
      '<form id="type-form" class="card block" novalidate' + (id ? ' data-id="' + id + '"' : '') + '>' +
      '<p class="eyebrow">' + (id ? 'Edit type' : 'New type') + '</p>' +
      '<div class="fields"><div class="f"><label for="t-name">Name (singular)</label><input type="text" id="t-name" value="' + esc(t.name) + '" required></div>' +
      '<div class="f"><label for="t-plural">Plural</label><input type="text" id="t-plural" value="' + esc(t.plural) + '" required></div>' +
      '<div class="f"><label for="t-symbol">Symbol (optional)</label><input type="text" id="t-symbol" value="' + esc(t.symbol) + '"></div>' +
      '<div class="f"><label for="t-key">Key</label><input type="text" id="t-key" autocapitalize="off" value="' + esc(t.key) + '"' + (id ? ' readonly' : '') + '>' +
      '<p class="hint">' + (id ? 'The key can\'t be changed after a type is created.' : 'Lowercase letters, numbers and underscores. Filled in from the name; it can\'t be changed later.') + '</p></div></div>' +
      '<h3 class="list-title">Fields</h3>' +
      '<p class="hint">Extra details every item of this type can have. Existing field names can\'t be renamed. Removing a field hides it from forms, but values already saved on items stay in the database.</p>' +
      '<div id="field-list">';
    (t.fields || []).forEach(function (f) { html += fieldRowHtml(f, true); });
    html += '</div><button type="button" class="btn-quiet" data-add-field>+ Add field</button>' +
      '<p class="error form-error" role="alert" hidden></p>' +
      '<div class="edit-actions"><button type="submit" class="btn-primary" data-label="' + (id ? 'Save' : 'Add type') + '">' + (id ? 'Save' : 'Add type') + '</button>' +
      '<button type="button" class="btn-quiet" data-nf-cancel>Cancel</button>' +
      (id ? '<button type="button" class="btn-danger" data-delete-type="' + id + '">Delete this type</button>' : '') +
      '</div></form>';
    viewEl.innerHTML = html;
    formSnap = formState(document.getElementById('type-form'));
  }

  function collectFields(form) {
    var defs = [];
    var seen = {};
    var rows = form.querySelectorAll('.field-row');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var existing = row.getAttribute('data-existing') === '1';
      var raw = row.querySelector('.fd-name').value.trim();
      if (!raw && !existing) continue;
      var name = raw.toLowerCase().replace(/\s+/g, '_');
      if (!/^[a-z][a-z0-9_]*$/.test(name)) return { error: 'Field names use letters, numbers and underscores, and start with a letter ("' + raw + '" does not).' };
      if (seen[name]) return { error: 'There are two fields named "' + name + '".' };
      seen[name] = true;
      var kind = row.querySelector('.fd-kind').value;
      var def = existing ? Object.assign({}, JSON.parse(row.getAttribute('data-orig'))) : { name: name };
      def.kind = kind;
      if (kind === 'choice' || kind === 'multi_choice') {
        var opts = row.querySelector('.fd-options').value.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
        if (!opts.length) return { error: 'The field "' + name + '" needs at least one option.' };
        def.options = opts;
      } else {
        delete def.options;
      }
      defs.push(def);
    }
    return { defs: defs };
  }

  async function saveType(form) {
    var id = form.getAttribute('data-id') ? parseInt(form.getAttribute('data-id'), 10) : null;
    var name = form.querySelector('#t-name').value.trim();
    var plural = form.querySelector('#t-plural').value.trim();
    var key = form.querySelector('#t-key').value.trim();
    if (!name || !plural) { formFail(form, 'Both the name and the plural are needed.'); return; }
    if (!id) {
      if (!/^[a-z][a-z0-9_]*$/.test(key)) { formFail(form, 'The key uses lowercase letters, numbers and underscores, and starts with a letter.'); return; }
      if (S.typeByKey[key]) { formFail(form, 'There is already a type with the key "' + key + '".'); return; }
    }
    var f = collectFields(form);
    if (f.error) { formFail(form, f.error); return; }
    var row = { name: name, plural: plural, symbol: form.querySelector('#t-symbol').value.trim() || null, fields: f.defs };
    formBusy(form, 'Saving...');
    var note;
    if (id) {
      var up = await client.from('types').update(row).eq('id', id).select();
      if (up.error) { formFail(form, 'Could not save the type. ' + up.error.message); return; }
      if (!up.data || !up.data.length) { formFail(form, 'Nothing was saved. Try Reload.'); return; }
      Object.assign(S.typeById[id], up.data[0]);
      note = 'Type saved.';
    } else {
      row.key = key;
      var ins = await client.from('types').insert(row).select().single();
      if (ins.error) { formFail(form, 'Could not add the type. ' + ins.error.message); return; }
      var t = ins.data;
      S.types.push(t);
      S.typeById[t.id] = t;
      S.typeByKey[t.key] = t;
      S.itemsByType[t.id] = [];
      note = 'Type added.';
      if (S.relations.length) {
        var tr = await client.from('type_relations').insert(S.relations.map(function (r) { return { type_id: t.id, relation_id: r.id }; })).select();
        if (tr.error) {
          note = 'Type added, but its relationships could not be allowed: ' + tr.error.message + ' Links for this type may not work yet.';
        } else {
          tr.data.forEach(function (x) { S.typeRelations.push(x); S.allowedRel[x.type_id + ':' + x.relation_id] = true; });
        }
      }
    }
    window.__flash = note;
    window.location.hash = '#/manage';
  }

  async function deleteType(id) {
    var t = S.typeById[id];
    if (t.key === 'festival' || t.key === 'intention') { window.alert('The editor relies on the "' + t.name + '" type, so it can\'t be deleted.'); return; }
    var n = S.itemsByType[id].length;
    if (n) { window.alert('"' + t.plural + '" still has ' + n + (n === 1 ? ' item' : ' items') + '. Delete or move them first.'); return; }
    if (!window.confirm('Delete the type "' + t.name + '"? This cannot be undone.')) return;
    var res = await client.from('types').delete().eq('id', id).select();
    if (res.error) { window.alert('Could not delete the type. ' + res.error.message); return; }
    if (!res.data || !res.data.length) { window.alert('Nothing was deleted. Try Reload.'); return; }
    S.types = S.types.filter(function (x) { return x.id !== id; });
    delete S.typeById[id];
    delete S.typeByKey[t.key];
    delete S.itemsByType[id];
    S.typeRelations = S.typeRelations.filter(function (x) { return x.type_id !== id; });
    Object.keys(S.allowedRel).forEach(function (k) { if (k.indexOf(id + ':') === 0) delete S.allowedRel[k]; });
    window.__flash = 'Type deleted.';
    window.location.replace('#/manage');
  }

  /* ---------- manage: relationship types ---------- */

  function usageOfRelation(id) {
    return S.links.filter(function (l) { return l.relation_id === id; }).length;
  }

  function viewRelationForm(id) {
    var r = id ? S.relById[id] : { label: '', reverse_label: '', is_symmetric: true };
    if (!r) { viewEl.innerHTML = '<p class="muted">That relationship type was not found.</p>'; return; }
    var used = id ? usageOfRelation(id) : 0;
    var html = '<a class="back" href="#/manage">‹ Manage</a>' +
      '<form id="relation-form" class="card block" novalidate' + (id ? ' data-id="' + id + '"' : '') + '>' +
      '<p class="eyebrow">' + (id ? 'Edit relationship type' : 'New relationship type') + '</p>' +
      '<label for="r-label">Reads as</label><input type="text" id="r-label" autocapitalize="off" placeholder="like sacred to" value="' + esc(r.label) + '" required>' +
      '<label class="check"><input type="checkbox" id="r-sym"' + (r.is_symmetric ? ' checked' : '') + (used ? ' disabled' : '') + '> Reads the same from both sides</label>' +
      '<div id="r-reverse-wrap"' + (r.is_symmetric ? ' hidden' : '') + '><label for="r-reverse">From the other side, reads as</label>' +
      '<input type="text" id="r-reverse" autocapitalize="off" placeholder="like holds sacred" value="' + esc(r.is_symmetric ? '' : r.reverse_label) + '"></div>' +
      '<p class="hint" id="r-preview"></p>';
    if (used) html += '<p class="hint">Used by ' + used + (used === 1 ? ' link' : ' links') + '. New wording changes how they all read. Whether it has a direction can\'t change while it is in use.</p>';
    html += '<fieldset class="checks" id="r-types"><legend>Item types that can use it</legend>';
    S.types.forEach(function (t) {
      var on = !id || !S.typeRelations.length || S.allowedRel[t.id + ':' + id];
      html += '<label class="check"><input type="checkbox" value="' + t.id + '"' + (on ? ' checked' : '') + '> ' + esc(typeLabel(t)) + '</label>';
    });
    html += '</fieldset><p class="hint">Both items in a new link must be one of the ticked types. Existing links stay as they are.</p>' +
      '<p class="error form-error" role="alert" hidden></p>' +
      '<div class="edit-actions"><button type="submit" class="btn-primary" data-label="' + (id ? 'Save' : 'Add relationship type') + '">' + (id ? 'Save' : 'Add relationship type') + '</button>' +
      '<button type="button" class="btn-quiet" data-nf-cancel>Cancel</button>' +
      (id ? '<button type="button" class="btn-danger" data-delete-relation="' + id + '">Delete this relationship type</button>' : '') +
      '</div></form>';
    viewEl.innerHTML = html;
    relationPreview();
    formSnap = formState(document.getElementById('relation-form'));
  }

  function relationPreview() {
    var el = document.getElementById('r-preview');
    if (!el) return;
    var label = document.getElementById('r-label').value.trim() || '...';
    var sym = document.getElementById('r-sym').checked;
    var reverse = sym ? label : (document.getElementById('r-reverse').value.trim() || '...');
    el.textContent = 'Preview: "A ' + label + ' B" and, on the other side, "B ' + reverse + ' A".';
  }

  async function saveRelation(form) {
    var id = form.getAttribute('data-id') ? parseInt(form.getAttribute('data-id'), 10) : null;
    var label = form.querySelector('#r-label').value.trim();
    var sym = form.querySelector('#r-sym').checked;
    var reverse = sym ? label : form.querySelector('#r-reverse').value.trim();
    if (!label || !reverse) { formFail(form, sym ? 'Say how the relationship reads.' : 'Say how it reads from both sides.'); return; }
    if (!sym && norm(label) === norm(reverse)) { formFail(form, 'Both sides read the same, so tick "Reads the same from both sides".'); return; }
    var taken = S.relations.some(function (r) {
      return r.id !== id && [norm(r.label), norm(r.reverse_label)].some(function (w) { return w === norm(label) || w === norm(reverse); });
    });
    if (taken) { formFail(form, 'Another relationship type already uses that wording.'); return; }
    var wanted = Array.prototype.map.call(form.querySelectorAll('#r-types input:checked'), function (c) { return parseInt(c.value, 10); });
    if (!wanted.length) { formFail(form, 'Tick at least one item type.'); return; }
    formBusy(form, 'Saving...');
    var row = { label: label, reverse_label: reverse, is_symmetric: sym };
    var res = id ? await client.from('relations').update(row).eq('id', id).select()
                 : await client.from('relations').insert(row).select();
    if (res.error) { formFail(form, res.error.code === '23505' ? 'Another relationship type already uses that wording.' : 'Could not save the relationship type. ' + res.error.message); return; }
    if (!res.data || !res.data.length) { formFail(form, 'Nothing was saved. Try Reload.'); return; }
    var saved = res.data[0];
    if (id) Object.assign(S.relById[id], saved);
    else { S.relations.push(saved); S.relById[saved.id] = saved; }

    var rid = saved.id;
    var had = S.typeRelations.filter(function (x) { return x.relation_id === rid; }).map(function (x) { return x.type_id; });
    var add = wanted.filter(function (t) { return had.indexOf(t) < 0; });
    var drop = had.filter(function (t) { return wanted.indexOf(t) < 0; });
    var problem = null;
    if (add.length) {
      var ins = await client.from('type_relations').insert(add.map(function (t) { return { type_id: t, relation_id: rid }; })).select();
      if (ins.error) problem = ins.error;
      else ins.data.forEach(function (x) { S.typeRelations.push(x); S.allowedRel[x.type_id + ':' + rid] = true; });
    }
    if (drop.length && !problem) {
      var del = await client.from('type_relations').delete().eq('relation_id', rid).in('type_id', drop);
      if (del.error) problem = del.error;
      else {
        S.typeRelations = S.typeRelations.filter(function (x) { return !(x.relation_id === rid && drop.indexOf(x.type_id) > -1); });
        drop.forEach(function (t) { delete S.allowedRel[t + ':' + rid]; });
      }
    }
    window.__flash = problem
      ? 'Relationship type saved, but its item types were not: ' + problem.message + ' Open it and save again.'
      : (id ? 'Relationship type saved.' : 'Relationship type added.');
    window.location.hash = '#/manage';
  }

  async function deleteRelation(id) {
    var r = S.relById[id];
    var n = usageOfRelation(id);
    if (n) { window.alert('"' + r.label + '" is used by ' + n + (n === 1 ? ' link' : ' links') + '. Change or remove those first, then delete it.'); return; }
    if (!window.confirm('Delete the relationship type "' + r.label + '"? This cannot be undone.')) return;
    var res = await client.from('relations').delete().eq('id', id).select();
    if (res.error) { window.alert('Could not delete the relationship type. ' + res.error.message); return; }
    if (!res.data || !res.data.length) { window.alert('Nothing was deleted. Try Reload.'); return; }
    S.relations = S.relations.filter(function (x) { return x.id !== id; });
    delete S.relById[id];
    S.typeRelations = S.typeRelations.filter(function (x) { return x.relation_id !== id; });
    Object.keys(S.allowedRel).forEach(function (k) { if (k.split(':')[1] === String(id)) delete S.allowedRel[k]; });
    window.__flash = 'Relationship type deleted.';
    window.location.replace('#/manage');
  }

  /* ---------- manage: events ---------- */

  viewEl.addEventListener('submit', function (e) {
    var f = e.target;
    if (f.id === 'item-new-form') { e.preventDefault(); saveNewItem(f); }
    else if (f.id === 'source-form') { e.preventDefault(); saveSource(f); }
    else if (f.id === 'type-form') { e.preventDefault(); saveType(f); }
    else if (f.id === 'relation-form') { e.preventDefault(); saveRelation(f); }
  });

  viewEl.addEventListener('input', function (e) {
    var el = e.target;
    if (el.id === 'r-label' || el.id === 'r-reverse') relationPreview();
    if (el.id === 'e-name') {
      showDuplicates();
      var slug = document.getElementById('e-slug');
      if (slug && slug.getAttribute('data-touched') !== '1') slug.value = slugify(el.value, '-');
    } else if (el.id === 'e-slug' || el.id === 't-key' || el.id === 't-plural') {
      el.setAttribute('data-touched', '1');
    } else if (el.id === 't-name') {
      var key = document.getElementById('t-key');
      if (key && !key.readOnly && key.getAttribute('data-touched') !== '1') key.value = slugify(el.value, '_');
      var pl = document.getElementById('t-plural');
      if (pl && pl.getAttribute('data-touched') !== '1') pl.value = el.value.trim() ? el.value.trim() + 's' : '';
    }
  });

  viewEl.addEventListener('change', function (e) {
    var el = e.target;
    if (el.id === 'n-type') {
      var t = S.typeById[parseInt(el.value, 10)];
      document.getElementById('detail-fields').innerHTML = detailFieldsHtml(blankItem(), t);
      document.getElementById('date-fields').innerHTML = dateFieldsHtml(blankItem(), t);
      showDuplicates();
    } else if (el.id === 'e-rule') {
      var box = document.getElementById('date-fields');
      box.querySelector('[data-rule="fixed"]').hidden = el.value !== 'fixed';
      box.querySelector('[data-rule="any"]').hidden = !el.value;
      document.getElementById('rnote-label').textContent = noteLabel(el.value);
    } else if (el.id === 'r-sym') {
      document.getElementById('r-reverse-wrap').hidden = el.checked;
      relationPreview();
    } else if (el.classList && el.classList.contains('fd-kind')) {
      var opts = el.closest('.field-row').querySelector('.fd-options');
      opts.hidden = !(el.value === 'choice' || el.value === 'multi_choice');
    }
  });

  viewEl.addEventListener('click', function (e) {
    var t = e.target;
    if (!t.closest) return;
    var more = t.closest('[data-add-another]');
    if (more) { saveNewItem(more.closest('form'), true); return; }
    var dr = t.closest('[data-delete-relation]');
    if (dr) { deleteRelation(parseInt(dr.getAttribute('data-delete-relation'), 10)); return; }
    if (t.closest('[data-nf-cancel]')) {
      var form = t.closest('form');
      if (formSnap !== null && formState(form) !== formSnap && !window.confirm('Discard your changes?')) return;
      window.location.hash = '#/manage';
      return;
    }
    if (t.closest('[data-add-field]')) {
      document.getElementById('field-list').insertAdjacentHTML('beforeend', fieldRowHtml({ name: '', kind: 'text' }, false));
      var names = document.querySelectorAll('#field-list .fd-name');
      names[names.length - 1].focus();
      return;
    }
    var rf = t.closest('[data-remove-field]');
    if (rf) { rf.closest('.field-row').parentNode.removeChild(rf.closest('.field-row')); return; }
    var ds = t.closest('[data-delete-source]');
    if (ds) { deleteSource(parseInt(ds.getAttribute('data-delete-source'), 10)); return; }
    var dt = t.closest('[data-delete-type]');
    if (dt) { deleteType(parseInt(dt.getAttribute('data-delete-type'), 10)); return; }
    if (t.closest('[data-delete-item]')) {
      var m = window.location.hash.match(/^#\/item\/(\d+)\/edit/);
      if (m) deleteItem(parseInt(m[1], 10));
    }
  });

  /* ---------- themes ---------- */

  var THEME_KEY = 'editor-theme';
  var THEMES = [
    ['', 'Herbarium', 'Ivory pages, pine green and gold.', ['#F4EEDD', '#FFFFFF', '#1F3B2C', '#7C8A5C', '#B7A3C7', '#B8912F']],
    ['dark-academia', 'Dark academia', 'Espresso and leather with parchment, brass and oxblood.', ['#1E1814', '#2A211B', '#7A2F36', '#C9A24E', '#3E8A86', '#E6D8BE']],
    ['dark-forest', 'Dark forest', 'Deep greens with soft blush and muted gold.', ['#121A13', '#0F2A1F', '#3F4F3A', '#C48A8F', '#B08A4E', '#E8E0D6']],
    ['midnight-magic', 'Midnight magic', 'Moonlit blues with lavender, pale glow green and warm gold.', ['#071742', '#142D4D', '#25468D', '#C9A2D5', '#B4E4B7', '#D5A25E']],
    ['rose-court', 'Rose Court', 'Satin pinks and pastels with deep rose and gold.', ['#FBEAEE', '#F3C3CF', '#E4D6F2', '#D3E5F5', '#B8924A', '#96365A']]
  ];

  function currentTheme() { return document.documentElement.getAttribute('data-theme') || ''; }

  function syncThemeColor() {
    var c = getComputedStyle(document.documentElement).getPropertyValue('--header-bg').trim();
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta && c) meta.setAttribute('content', c);
  }

  function viewSettings() {
    var cur = currentTheme();
    var html = '<a class="back" href="' + esc(listHash) + '">‹ Back</a><h2 class="page-title" id="theme-head">Theme</h2>' +
      '<p class="muted">Colors only. Your choice is saved on this device.</p>' +
      '<div class="theme-options" role="radiogroup" aria-labelledby="theme-head">';
    THEMES.forEach(function (t) {
      html += '<label class="theme-option"><input type="radio" name="theme" value="' + t[0] + '"' + (t[0] === cur ? ' checked' : '') + '>' +
        '<span class="theme-text"><strong>' + t[1] + '</strong><span class="row-sub">' + t[2] + '</span>' +
        '<span class="swatches" aria-hidden="true">' + t[3].map(function (c) { return '<span style="background:' + c + '"></span>'; }).join('') +
        '</span></span></label>';
    });
    viewEl.innerHTML = html + '</div><p class="muted" role="status" id="theme-note"></p>';
  }

  viewEl.addEventListener('change', function (e) {
    var r = e.target;
    if (r.name !== 'theme') return;
    if (r.value) document.documentElement.setAttribute('data-theme', r.value);
    else document.documentElement.removeAttribute('data-theme');
    syncThemeColor();
    var name = THEMES.filter(function (t) { return t[0] === r.value; })[0][1];
    var note = document.getElementById('theme-note');
    try { window.localStorage.setItem(THEME_KEY, r.value); note.textContent = name + ' is on. Saved on this device.'; }
    catch (err) { note.textContent = name + ' is on for now, but this browser would not save it.'; }
  });

  /* ---------- routing ---------- */

  // At this width the list sits beside the item or form. Keep in step with styles.css.
  var wide = window.matchMedia('(min-width: 900px)');
  var sideEl = document.getElementById('side');
  var listHash = '#/browse';   // the last list shown: browse, a type, a gap check or Manage
  var sideShown = '';

  function parseHash(h) {
    var parts = (h || '#/browse').replace(/^#\/?/, '').split('/');
    var name = parts[0] || 'browse';
    if (name === 'search') name = 'browse';
    var arg = parts[1] ? decodeURIComponent(parts.slice(1).join('/')) : '';
    if (['browse', 'type', 'item', 'review', 'manage', 'settings'].indexOf(name) < 0) { name = 'browse'; arg = ''; }
    var kind = name === 'settings' ? 'full' : (name === 'item' || (name === 'manage' && arg) ? 'detail' : 'list');
    return { name: name, arg: arg, kind: kind };
  }

  function renderList(r, el) {
    if (r.name === 'type') viewType(r.arg, el);
    else if (r.name === 'review') viewReview(r.arg, el);
    else if (r.name === 'manage') viewManageHub(el);
    else viewBrowse(r.arg, el);
  }

  function clearSide() { sideEl.innerHTML = ''; sideShown = ''; }

  function renderSide() {
    var r = parseHash(window.location.hash);
    if (!S || !wide.matches || r.kind === 'full') return;
    var h = listHash;
    var open = r.name === 'item' ? S.itemById[parseInt(r.arg, 10)] : null;
    // A new item opened from the Manage forms is listed with the rest of its type.
    if (open && parseHash(h).name === 'manage') h = '#/type/' + encodeURIComponent(S.typeById[open.type_id].key);
    var top = h === sideShown ? sideEl.scrollTop : 0;
    renderList(parseHash(h), sideEl);
    sideShown = h;
    sideEl.scrollTop = top;
    var href = open ? '#/item/' + open.id : (r.kind === 'detail' ? window.location.hash : '');
    if (href) {
      Array.prototype.forEach.call(sideEl.querySelectorAll('a.row'), function (a) {
        if (a.getAttribute('href') === href) { a.classList.add('current'); a.setAttribute('aria-current', 'true'); }
      });
    }
  }

  function route() {
    if (!S) return;
    var r = parseHash(window.location.hash);
    var name = r.name, arg = r.arg;
    var root = name === 'item' || name === 'type' ? (name === 'type' ? 'browse' : (window.__lastRoot || 'browse')) : name;
    if (name !== 'item' && name !== 'settings') window.__lastRoot = root;
    if (r.kind === 'list') listHash = window.location.hash || '#/browse';

    var split = wide.matches && r.kind !== 'full';
    appView.classList.toggle('split', split);
    if (!split) clearSide();

    if (name === 'settings') viewSettings();
    else if (name === 'item') {
      var ip = arg.split('/');
      if (ip[1] === 'edit') viewEdit(parseInt(ip[0], 10)); else viewItem(parseInt(ip[0], 10));
    }
    else if (r.kind === 'detail') viewManageForm(arg);
    else if (split) viewEl.innerHTML = flashHtml() + '<p class="placeholder">Pick something from the list to see it here.</p>';
    else renderList(r, viewEl);
    renderSide();

    Array.prototype.forEach.call(tabbar.querySelectorAll('a[data-tab]'), function (a) {
      a.classList.toggle('active', a.getAttribute('data-tab') === root);
    });
    window.scrollTo(0, 0);
  }

  /* ---------- unsaved changes ---------- */

  function isDirty() {
    var f = document.getElementById('edit-form');
    if (f) return JSON.stringify(collectEdit(f)) !== editSnapshot;
    f = document.getElementById('note-form');
    if (f) return formState(f) !== noteSnap;
    f = viewEl.querySelector('#item-new-form, #source-form, #type-form, #relation-form');
    return !!f && formSnap !== null && formState(f) !== formSnap;
  }

  // With the list and buttons always on screen it is easy to click away from a half-filled form, so ask first.
  document.addEventListener('click', function (e) {
    var link = e.target.closest ? e.target.closest('a[href^="#/"]') : null;
    if (!link || link.getAttribute('href') === window.location.hash || !S) return;
    if (isDirty() && !window.confirm('Discard your changes?')) e.preventDefault();
  }, true);

  // Crossing the width breakpoint redraws the page, but never over unsaved typing.
  function onWidthChange() {
    if (!S) return;
    if (!isDirty()) { route(); return; }
    appView.classList.toggle('split', wide.matches);
    if (wide.matches) renderSide(); else clearSide();
  }
  if (wide.addEventListener) wide.addEventListener('change', onWidthChange); else wide.addListener(onWidthChange);

  // The side list sticks just under the header and tabs, whatever height they are.
  var topbar = document.querySelector('.topbar');
  function measureTopbar() { document.documentElement.style.setProperty('--topbar-h', topbar.offsetHeight + 'px'); }
  if (window.ResizeObserver) new ResizeObserver(measureTopbar).observe(topbar); else measureTopbar();
  syncThemeColor();

  window.addEventListener('hashchange', route);

  viewEl.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-back]') : null;
    if (!b) return;
    if (window.history.length > 1) window.history.back();
    else window.location.hash = '#/browse';
  });

  /* ---------- auth and boot ---------- */

  function showLogin() {
    clearSide();
    viewEl.innerHTML = '';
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
    clearSide();
    appView.classList.remove('split');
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
  document.getElementById('reload-button').addEventListener('click', function () {
    if (isDirty() && !window.confirm('Discard your changes?')) return;
    start();
  });

  client.auth.onAuthStateChange(function (event, session) { onSession(session); });
  client.auth.getSession().then(function (res) { onSession(res.data.session); });
})();
