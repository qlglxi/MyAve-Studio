/* ==========================================================================
   MyAve Studio · Web 控制台前端
   纯原生 ES5+ 语法，不引任何框架、不打包：双击 index.html 之外还要能直接被
   Python 后端当静态文件伺服，所以零构建是硬要求（与 xi-blog 同一条策略）。
   结构：state（全局状态）→ api（唯一网络出口）→ views（六个视图）→ router（hash 路由）
   ========================================================================== */
(function () {
  'use strict';

  var API_BASE = 'api';
  var PAGE_SIZE = 20;

  var state = {
    meta: null,
    health: null,
    theme: localStorage.getItem('myave.web.theme') || 'mygo',
    lastSearch: null
  };

  var SERIES_COLOR = { mygo: '#5a6fe0', avemujica: '#6b4f8c' };
  var SERIES_LABEL = { mygo: "It's MyGO!!!!!", avemujica: 'Ave Mujica' };

  /* ---------------- 工具 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 按命中区间把正文切成 <mark>，区间来自后端 search.py 的 find_spans。 */
  function mark(text, spans) {
    text = text == null ? '' : String(text);
    if (!spans || !spans.length) return esc(text);
    var out = '', cursor = 0;
    spans.forEach(function (sp) {
      var a = Math.max(0, sp[0]), b = Math.min(text.length, sp[1]);
      if (a < cursor || b <= a) return;
      out += esc(text.slice(cursor, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>';
      cursor = b;
    });
    return out + esc(text.slice(cursor));
  }

  function fmtTime(ms) {
    if (ms == null) return '--:--';
    var total = Math.floor(ms / 1000);
    var m = Math.floor(total / 60), s = total % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function num(n) {
    if (n == null) return '—';
    return Number(n).toLocaleString('zh-CN');
  }

  function shotUrl(shot) {

  function toast(msg) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('on'); }, 2200);
  }

  /* ---------------- 网络 ---------------- */
  function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    return fetch(API_BASE + path, init).then(function (r) {
      return r.json().catch(function () { throw new Error('服务返回的不是 JSON（HTTP ' + r.status + '）'); })
        .then(function (payload) {
          if (!r.ok || payload.ok === false) {
            throw new Error(payload && payload.error ? payload.error : ('HTTP ' + r.status));
          }
          return payload.data;
        });
    });
  }

  /* ---------------- 主题 ---------------- */
  function applyTheme(t) {
    state.theme = t;
    document.documentElement.setAttribute('data-theme', t);
    localStorage.setItem('myave.web.theme', t);
    document.getElementById('themeLabel').textContent = t === 'mygo' ? 'MyGO 白天' : 'Ave Mujica 黑夜';
  }

  /* ---------------- 公共片段 ---------------- */
  function statTile(label, value, sub, tint) {
    return '<div class="stat" style="--tint:' + (tint || 'var(--primary)') + '">' +
      '<div class="stat-label">' + esc(label) + '</div>' +
      '<div class="stat-value">' + value + '</div>' +
      '<div class="stat-sub">' + esc(sub || '') + '</div></div>';
  }

  function lineCard(item) {
    var who = item.character_name
      ? '<span class="who" style="--who:' + esc(item.character_color || '#999') + '"><i></i>' + esc(item.character_name) + '</span>'
      : '<span class="who"><i></i>未标注</span>';
    var thumb = item.shot
      ? '<div class="line-thumb"><img loading="lazy" src="' + shotUrl(item.shot) + '" alt="台词画面"><span class="ts">' + fmtTime(item.start_ms) + '</span></div>'
      : '<div class="line-thumb"></div>';
    return '<article class="line-card" data-line="' + item.id + '">' +
      thumb +
      '<div class="line-body">' +
        '<div class="line-top">' + who +
          '<span class="pill">' + esc(SERIES_LABEL[item.series] || item.series) + ' · 第 ' + item.episode_no + ' 集</span>' +
          (item.kind && item.kind !== 'dialog' ? '<span class="pill">' + esc(item.kind) + '</span>' : '') +
        '</div>' +
        '<div class="line-text">' + mark(item.text, item.spans) + '</div>' +
        (item.alt ? '<div class="line-alt">' + mark(item.alt, item.alt_spans) + '</div>' : '') +
      '</div>' +
      '<div class="line-actions">' +
        '<button class="icon-btn' + (item.favorited ? ' on' : '') + '" data-fav="' + item.id + '" title="收藏这句">' +
          '<svg><use href="#i-star"/></svg>' +
        '</button>' +
      '</div>' +
    '</article>';
  }

  function emptyBox(title, hint) {
    return '<div class="empty"><strong>' + esc(title) + '</strong><span>' + esc(hint || '') + '</span></div>';
  }

  /* ======================================================================
     视图一：数据概览
     ====================================================================== */
  function renderOverview(root) {
    root.innerHTML = '<div class="empty">正在读取数据库…</div>';
    api('/stats').then(function (d) {
      var t = d.totals;
      var maxChar = Math.max.apply(null, d.per_character.map(function (c) { return c.lines; }));

      var bars = d.per_character.slice(0, 8).map(function (c) {
        return '<div class="bar-row">' +
          '<span class="who" style="--who:' + esc(c.color) + '"><i></i>' + esc(c.name) + '</span>' +
          '<span class="bar-track"><span class="bar-fill" style="width:' + (c.lines / maxChar * 100).toFixed(1) + '%;background:' + esc(c.color) + '"></span></span>' +
          '<span class="bar-num">' + num(c.lines) + '</span></div>';
      }).join('');

      var epMin = Math.min.apply(null, d.per_episode.map(function (e) { return e.lines; }));
      var epMax = Math.max.apply(null, d.per_episode.map(function (e) { return e.lines; }));
      var epSpan = Math.max(1, epMax - epMin);

      function heatRow(series) {
        var eps = d.per_episode.filter(function (e) { return e.series === series; });
        var cells = eps.map(function (e) {
          var ratio = (e.lines - epMin) / epSpan;          // 0..1，按本季真实区间拉伸，避免全深或全浅
          var alpha = 0.16 + ratio * 0.84;
          return '<div class="heat-cell" title="第 ' + e.episode_no + ' 集 · ' + esc(e.title || '') + ' · ' + e.lines + ' 条" ' +
            'style="background:' + SERIES_COLOR[series] + ';opacity:' + alpha.toFixed(2) + '">' + e.episode_no + '</div>';
        }).join('');
        return '<div style="margin-bottom:10px">' +
          '<div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--faint);margin-bottom:5px">' +
          '<span>' + esc(SERIES_LABEL[series]) + '</span></div>' +
          '<div class="heat">' + cells + '</div></div>';
      }

      var seriesBars = d.by_series.map(function (s) {
        return '<div class="bar-row">' +
          '<span>' + esc(s.label) + '</span>' +
          '<span class="bar-track"><span class="bar-fill" style="width:' + (s.lines / t.lines * 100).toFixed(1) + '%;background:' + SERIES_COLOR[s.series] + '"></span></span>' +
          '<span class="bar-num">' + num(s.lines) + '</span></div>';
      }).join('');

      root.innerHTML =
        '<div class="stat-row">' +
          statTile('台词总数', num(t.lines), '六表之一 · lines', 'var(--primary)') +
          statTile('剧集', num(t.episodes), '两季各 13 集', 'var(--haze)') +
          statTile('角色', num(t.characters), '十位主角档案', 'var(--pink)') +
          statTile('对应画面', num(t.shots), '每条台词一张截图', 'var(--sky)') +
          statTile('收藏', num(t.favorites), '写在 settings 键值表', 'var(--gold)') +
        '</div>' +

        '<div class="section-head"><h2>剧情数据分布</h2><span class="hint">全部数字来自 SQL 聚合，不是写死的</span></div>' +
        '<div class="grid-2">' +
          '<div class="card panel"><h3>各集台词量</h3><div class="sub">颜色越深表示该集台词越多，格子里的数字是集号</div>' +
            heatRow('mygo') + heatRow('avemujica') +
            '<div class="heat-legend"><span class="heat-swatch"></span><span>深 → 台词多 ／ 浅 → 台词少</span></div>' +
            '<div class="sub" style="margin:18px 0 9px">两季台词量占比</div>' +
            '<div class="bar-list">' + seriesBars + '</div>' +
          '</div>' +
          '<div class="card panel"><h3>角色台词量 Top 8</h3><div class="sub">按 lines.character_id 分组统计，色条即角色主题色</div>' +
            '<div class="bar-list">' + bars + '</div>' +
          '</div>' +
        '</div>' +

        '<div class="section-head"><h2>数据健康</h2><span class="hint">点开「系统状态」可看建库版本与接口清单</span></div>' +
        '<div class="card panel"><div class="chip-row">' +
          '<span class="chip">已标注说话人 <b>' + num(t.labeled) + '</b></span>' +
          '<span class="chip">待 AI 分析 <b>' + num(t.lines - t.analyzed) + '</b></span>' +
          '<span class="chip">会话 <b>' + num(t.sessions) + '</b></span>' +
          '<span class="chip">消息 <b>' + num(t.messages) + '</b></span>' +
        '</div></div>';
    }).catch(function (e) {
      root.innerHTML = emptyBox('读取失败', e.message);
    });
  }

  /* ======================================================================
     视图二：台词检索
     ====================================================================== */
  function renderSearch(root, params) {
    var q = params.get('q') || '';
    var series = params.get('series') || '';
    var episode = params.get('episode') || '';
    var character = params.get('character') || '';
    var page = Math.max(1, parseInt(params.get('page') || '1', 10));

    function opts(list, selected, allLabel) {
      return '<option value="">' + allLabel + '</option>' + list.map(function (o) {
        return '<option value="' + esc(o.value) + '"' + (String(o.value) === String(selected) ? ' selected' : '') + '>' + esc(o.label) + '</option>';
      }).join('');
    }

    var epList = state.meta.episodes.map(function (e) {
      return { value: e.episode_no + '|' + e.series, label: SERIES_LABEL[e.series] + ' 第 ' + e.episode_no + ' 集 · ' + (e.title || '') };
    });
    var epValue = episode ? (episode + '|' + (series || 'mygo')) : '';

    root.innerHTML =
      '<div class="filters">' +
        '<div class="search-big"><svg><use href="#i-search"/></svg>' +
          '<input id="searchInput" type="search" placeholder="输入台词关键词，支持空格分词（中文两字词自动降级匹配）" value="' + esc(q) + '" autocomplete="off">' +
        '</div>' +
        '<div class="field"><label>季</label><select id="fSeries">' +
          opts([{ value: 'mygo', label: "It's MyGO!!!!!" }, { value: 'avemujica', label: 'Ave Mujica' }], series, '全部') +
        '</select></div>' +
        '<div class="field"><label>集</label><select id="fEpisode" style="max-width:250px">' +
          opts(epList, epValue, '全部') + '</select></div>' +
        '<div class="field"><label>角色</label><select id="fCharacter">' +
          opts(state.meta.characters.map(function (c) { return { value: c.slug, label: c.name + '（' + c.line_count + '）' }; }), character, '全部') +
        '</select></div>' +
        '<button class="btn" id="btnSearch">检索</button>' +
        '<button class="btn ghost" id="btnReset">重置</button>' +
      '</div>' +
      '<div id="resultMeta" class="result-meta"></div>' +
      '<div id="resultList" class="line-list"><div class="empty">正在检索…</div></div>' +
      '<div id="pager" class="pager"></div>';

    // 集下拉与季联动：换季时重建集选项
    var fSeries = root.querySelector('#fSeries');
    var fEpisode = root.querySelector('#fEpisode');
    fSeries.addEventListener('change', function () {
      var s = fSeries.value;
      var list = s ? state.meta.episodes.filter(function (e) { return e.series === s; }) : state.meta.episodes;
      fEpisode.innerHTML = opts(list.map(function (e) {
        return { value: e.episode_no + '|' + e.series, label: (s ? '第 ' + e.episode_no + ' 集' : SERIES_LABEL[e.series] + ' 第 ' + e.episode_no + ' 集') + ' · ' + (e.title || '') };
      }), '', '全部');
    });

    function collect() {
      var ev = fEpisode.value ? fEpisode.value.split('|') : ['', ''];
      return {
        q: root.querySelector('#searchInput').value.trim(),
        series: fSeries.value || ev[1] || '',
        episode: ev[0] || '',
        character: root.querySelector('#fCharacter').value,
        page: 1
      };
    }

    function go(p) {
      var c = collect();
      var hash = '#/search?' + new URLSearchParams({
        q: c.q, series: c.series, episode: c.episode, character: c.character, page: String(p || 1)
      }).toString();
      if (location.hash === hash) run(); else location.hash = hash;
    }

    root.querySelector('#btnSearch').addEventListener('click', function () { go(1); });
    root.querySelector('#btnReset').addEventListener('click', function () { location.hash = '#/search'; });
    root.querySelector('#searchInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') go(1);
    });
    fEpisode.addEventListener('change', function () { go(1); });
    root.querySelector('#fCharacter').addEventListener('change', function () { go(1); });

    function run() {
      var query = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String((page - 1) * PAGE_SIZE) });
      if (q) query.set('q', q);
      if (series) query.set('series', series);
      if (episode) query.set('episode', episode);
      if (character) query.set('character', character);

      api('/lines?' + query.toString()).then(function (d) {
        state.lastSearch = d;
        var meta = [];
        if (d.mode === 'fts') meta.push('<span class="pill ok">FTS5 全文索引</span>');
        if (d.mode === 'like') meta.push('<span class="pill warn">已降级子串匹配</span>');
        if (d.mode === 'browse') meta.push('<span class="pill">条件浏览</span>');
        if (d.total) meta.push('命中 <b class="mono">' + num(d.total) + '</b> 条' + (d.total_capped ? '（上限统计）' : ''));
        if (d.elapsed_ms) meta.push('<span class="mono">' + d.elapsed_ms + ' ms</span>');
        if (d.warning) meta.push('<span class="pill warn">' + esc(d.warning) + '</span>');
        root.querySelector('#resultMeta').innerHTML = meta.join('');

        var list = root.querySelector('#resultList');
        if (!d.items.length) {
          list.innerHTML = emptyBox('没有命中', q ? '换个关键词，或把筛选条件放宽' : '这个筛选条件下没有台词');
        } else {
          list.innerHTML = d.items.map(lineCard).join('');
        }

        var totalPages = Math.max(1, Math.ceil(d.total / PAGE_SIZE));
        root.querySelector('#pager').innerHTML =
          '<button ' + (page <= 1 ? 'disabled' : '') + ' data-page="' + (page - 1) + '"><svg style="transform:rotate(180deg)"><use href="#i-chev"/></svg></button>' +
          '<span>第 <b class="mono">' + page + '</b> / ' + totalPages + ' 页</span>' +
          '<button ' + (page >= totalPages ? 'disabled' : '') + ' data-page="' + (page + 1) + '"><svg><use href="#i-chev"/></svg></button>';
        root.querySelectorAll('#pager button[data-page]').forEach(function (b) {
          b.addEventListener('click', function () {
            if (b.disabled) return;
            var p = parseInt(b.getAttribute('data-page'), 10);
            var qs = new URLSearchParams({ q: q, series: series, episode: episode, character: character, page: String(p) });
            location.hash = '#/search?' + qs.toString();
          });
        });
      }).catch(function (e) {
        root.querySelector('#resultList').innerHTML = emptyBox('检索失败', e.message);
      });
    }

    run();
  }

  /* ======================================================================
     视图三：剧集浏览
     ====================================================================== */
  function renderEpisodes(root) {
    function block(series) {
      var eps = state.meta.episodes.filter(function (e) { return e.series === series; });
      var cards = eps.map(function (e) {
        return '<article class="ep-card" style="--band:' + SERIES_COLOR[series] + '" data-series="' + series + '" data-ep="' + e.episode_no + '">' +
          '<div class="ep-no">EP ' + (e.episode_no < 10 ? '0' : '') + e.episode_no + '</div>' +
          '<div class="ep-title">' + esc(e.title || '未命名') + '</div>' +
          '<div class="ep-foot"><span>' + (e.air_date || '—') + '</span><span class="mono">' + num(e.line_count) + ' 条</span></div>' +
        '</article>';
      }).join('');
      return '<div class="section-head"><h2>' + esc(SERIES_LABEL[series]) + '</h2><span class="hint">共 ' + eps.length + ' 集</span></div>' +
        '<div class="ep-grid">' + cards + '</div>';
    }
    root.innerHTML = block('mygo') + block('avemujica');
    root.querySelectorAll('.ep-card').forEach(function (c) {
      c.addEventListener('click', function () {
        var qs = new URLSearchParams({ series: c.getAttribute('data-series'), episode: c.getAttribute('data-ep'), page: '1' });
        location.hash = '#/search?' + qs.toString();
      });
    });
  }

  /* ======================================================================
     视图四：角色档案
     ====================================================================== */
  function renderCharacters(root) {
    var cards = state.meta.characters.map(function (c) {
      return '<article class="ch-card" style="--who:' + esc(c.color) + '" data-slug="' + esc(c.slug) + '">' +
        '<div class="avatar">' + esc(c.name.slice(0, 1)) + '</div>' +
        '<div class="ch-name">' + esc(c.name) + '</div>' +
        '<div class="ch-en">' + esc(c.name_en || '') + '</div>' +
        '<div class="ch-stat"><span>' + (c.band === 'mygo' ? 'MyGO!!!!!' : 'Ave Mujica') + '</span><span class="mono">' + num(c.line_count) + ' 条</span></div>' +
      '</article>';
    }).join('');
    root.innerHTML = '<div class="section-head"><h2>十位角色</h2><span class="hint">台词量取自 lines.character_id 分组</span></div>' +
      '<div class="ch-grid">' + cards + '</div>';
    root.querySelectorAll('.ch-card').forEach(function (card) {
      card.addEventListener('click', function () { openCharacter(card.getAttribute('data-slug')); });
    });
  }

  function openCharacter(slug) {
    var drawer = document.getElementById('drawer');
    drawer.innerHTML = '<div class="drawer-head"><span class="drawer-title">角色档案</span>' +
      '<button class="icon-btn" data-close><svg><use href="#i-close"/></svg></button></div>' +
      '<div class="drawer-body"><div class="empty">正在读取…</div></div>';
    openDrawer();
    drawer.querySelector('[data-close]').addEventListener('click', closeDrawer);

    api('/characters/' + encodeURIComponent(slug)).then(function (c) {
      var bars = c.episode_stats.map(function (e) {
        return '<div class="bar-row"><span class="mono" style="font-size:11px">' + e.series.slice(0, 2).toUpperCase() + ' E' + String(e.episode_no).padStart(2, '0') + '</span>' +
          '<span class="bar-track"><span class="bar-fill" style="width:' + Math.min(100, e.lines / 2) + '%;background:' + esc(c.color) + '"></span></span>' +
          '<span class="bar-num">' + e.lines + '</span></div>';
      }).join('');
      var tops = c.top_lines.map(function (l) {
        return '<div style="padding:7px 0;border-bottom:1px dashed var(--line)">' +
          '<div style="font-size:13px">' + esc(l.text) + '</div>' +
          '<div class="mono" style="font-size:10.5px;color:var(--faint)">' + esc(SERIES_LABEL[l.series]) + ' · 第 ' + l.episode_no + ' 集 · ' + fmtTime(l.start_ms) + '</div></div>';
      }).join('');
      drawer.querySelector('.drawer-body').innerHTML =
        '<div style="display:flex;gap:14px;align-items:center;margin-bottom:16px">' +
          '<div class="avatar" style="--who:' + esc(c.color) + ';margin:0;width:54px;height:54px;font-size:21px">' + esc(c.name.slice(0, 1)) + '</div>' +
          '<div><div class="ch-name" style="font-size:18px">' + esc(c.name) + '</div>' +
          '<div class="ch-en">' + esc(c.name_en || '') + ' · ' + (c.band === 'mygo' ? 'MyGO!!!!!' : 'Ave Mujica') + '</div></div>' +
        '</div>' +
        (c.greeting ? '<div class="quote" style="--who:' + esc(c.color) + '">' + esc(c.greeting) + '</div>' : '') +
        '<dl class="kv"><dt>台词总数</dt><dd class="mono">' + num(c.line_count) + ' 条</dd>' +
        '<dt>出场集数</dt><dd class="mono">' + c.episode_stats.length + ' 集</dd>' +
        '<dt>人设卡</dt><dd>' + (c.persona_len ? c.persona_len + ' 字（存在 characters.persona）' : '未填写') + '</dd></dl>' +
        '<h3 style="font-family:var(--font-display);font-size:14px;margin:0 0 8px">各集台词量</h3>' +
        '<div class="bar-list" style="margin-bottom:18px">' + bars + '</div>' +
        '<h3 style="font-family:var(--font-display);font-size:14px;margin:0 0 4px">最长的几句台词</h3>' + tops;
    }).catch(function (e) {
      drawer.querySelector('.drawer-body').innerHTML = emptyBox('读取失败', e.message);
    });
  }

  /* ======================================================================
     视图五：我的收藏
     ====================================================================== */
  function renderFavorites(root) {
    root.innerHTML = '<div class="section-head"><h2>我收藏的台词</h2><span class="hint">写在 settings 表，键名 fav.line.&lt;id&gt;</span></div>' +
      '<div id="favList" class="line-list"><div class="empty">正在读取…</div></div>';
    api('/favorites').then(function (list) {
      var box = root.querySelector('#favList');
      if (!list.length) {
        box.innerHTML = emptyBox('还没有收藏', '在「台词检索」里点台词右侧的星标即可收藏');
        return;
      }
      box.innerHTML = list.map(function (l) {
        return lineCard({
          id: l.id, text: l.text, start_ms: l.start_ms, shot: l.shot,
          series: l.series, episode_no: l.episode_no,
          character_name: l.character_name, character_color: l.color, favorited: true
        });
      }).join('');
    }).catch(function (e) {
      root.querySelector('#favList').innerHTML = emptyBox('读取失败', e.message);
    });
  }

  /* ======================================================================
     视图六：系统状态
     ====================================================================== */
  function renderSystem(root) {
    root.innerHTML = '<div class="empty">正在体检…</div>';
    api('/health').then(function (h) {
      var c = h.database.counts;
      root.innerHTML =
        '<div class="health-grid">' +
          '<div class="health-item"><div class="k">服务状态</div><div class="v" style="color:var(--ok)">正常运行 · v' + esc(h.version) + '</div></div>' +
          '<div class="health-item"><div class="k">服务器时间</div><div class="v">' + esc(h.time) + '</div></div>' +
          '<div class="health-item"><div class="k">库文件</div><div class="v">' + esc(h.database.path) + '</div></div>' +
          '<div class="health-item"><div class="k">库大小</div><div class="v">' + (h.database.size_bytes / 1048576).toFixed(2) + ' MB</div></div>' +
          '<div class="health-item"><div class="k">schema 版本</div><div class="v">' + esc(h.database.schema_version.version) + ' · ' + esc(h.database.schema_version.applied_at) + '</div></div>' +
          '<div class="health-item"><div class="k">画面目录</div><div class="v">' + (h.shots_dir.exists ? '可用' : '缺失') + '</div></div>' +
        '</div>' +
        '<div class="section-head"><h2>六张业务表</h2><span class="hint">与《数据库设计文档》定稿一致，未新增表</span></div>' +
        '<div class="stat-row">' +
          statTile('episodes', num(c.episodes), '剧集', 'var(--haze)') +
          statTile('characters', num(c.characters), '角色', 'var(--pink)') +
          statTile('lines', num(c.lines), '台词', 'var(--primary)') +
          statTile('sessions', num(c.sessions), '会话', 'var(--sky)') +
          statTile('messages', num(c.messages), '消息', 'var(--gold)') +
          statTile('settings', num(c.settings), '键值配置', 'var(--ok)') +
        '</div>' +
        '<div class="section-head"><h2>接口清单</h2><span class="hint">全部返回 JSON，前缀 /api</span></div>' +
        '<pre class="code">' +
          'GET    /api/health              服务与库体检\n' +
          'GET    /api/meta                季 / 集 / 角色元数据\n' +
          'GET    /api/stats               看板聚合（六表统计）\n' +
          'GET    /api/lines?q=&amp;series=&amp;episode=&amp;character=&amp;limit=&amp;offset=\n' +
          'GET    /api/lines/{id}          单条台词 + 前后句 + 笔记\n' +
          'GET    /api/episodes?series=    剧集列表\n' +
          'GET    /api/characters          角色列表（含台词量）\n' +
          'GET    /api/characters/{slug}   角色档案 + 各集分布\n' +
          'GET    /api/sessions            AI 会话记录（只读）\n' +
          'GET    /api/favorites           收藏列表\n' +
          'POST   /api/lines/{id}          切换收藏（写 settings）\n' +
          'PUT    /api/notes/{id}          保存笔记（写 settings）\n' +
          'GET    /shots/{path}            台词截图静态资源\n' +
        '</pre>';
    }).catch(function (e) {
      root.innerHTML = emptyBox('服务未就绪', e.message);
    });
  }

  /* ======================================================================
     抽屉：单条台词详情
     ====================================================================== */
  function openDrawer() {
    document.getElementById('drawer').classList.add('on');
    document.getElementById('drawer').setAttribute('aria-hidden', 'false');
    document.getElementById('drawerMask').classList.add('on');
  }
  function closeDrawer() {
    document.getElementById('drawer').classList.remove('on');
    document.getElementById('drawer').setAttribute('aria-hidden', 'true');
    document.getElementById('drawerMask').classList.remove('on');
  }

  function openLine(id) {
    var drawer = document.getElementById('drawer');
    drawer.innerHTML = '<div class="drawer-head"><span class="drawer-title">台词详情</span>' +
      '<button class="icon-btn" data-close><svg><use href="#i-close"/></svg></button></div>' +
      '<div class="drawer-body"><div class="empty">正在读取…</div></div>';
    openDrawer();
    drawer.querySelector('[data-close]').addEventListener('click', closeDrawer);

    api('/lines/' + id).then(function (l) {
      var color = l.character_color || '#999';
      var body = drawer.querySelector('.drawer-body');
      body.innerHTML =
        (l.shot ? '<img class="drawer-shot" src="' + shotUrl(l.shot) + '" alt="台词对应画面"><div class="shot-cap">' +
          esc(SERIES_LABEL[l.series]) + ' 第 ' + l.episode_no + ' 集 · ' + fmtTime(l.start_ms) + '</div>' : '') +
        '<blockquote class="quote" style="--who:' + esc(color) + '">' + esc(l.text) +
          (l.alt ? '<span class="alt">' + esc(l.alt) + '</span>' : '') + '</blockquote>' +
        '<dl class="kv">' +
          '<dt>角色</dt><dd>' + (l.character_name || '未标注') + '</dd>' +
          '<dt>剧集</dt><dd>' + esc(SERIES_LABEL[l.series]) + ' 第 ' + l.episode_no + ' 集 · ' + esc(l.episode_title || '') + '</dd>' +
          '<dt>时间轴</dt><dd class="mono">' + fmtTime(l.start_ms) + ' → ' + fmtTime(l.end_ms) + '（' + (l.duration_ms || 0) + ' ms）</dd>' +
          '<dt>类型</dt><dd>' + esc(l.kind || 'dialog') + '</dd>' +
          '<dt>台词 ID</dt><dd class="mono">' + l.id + '</dd>' +
        '</dl>' +
        '<h3 style="font-family:var(--font-display);font-size:13.5px;margin:0 0 6px">我的笔记</h3>' +
        '<textarea class="note-box" id="noteBox" maxlength="2000" placeholder="记一句剧情注释、一个伏笔、或者自己的翻译……">' + esc(l.note || '') + '</textarea>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px">' +
          '<span style="font-size:11px;color:var(--faint)" id="noteHint">' + (l.note_updated_at ? '上次保存 ' + esc(l.note_updated_at) : '尚未保存') + '</span>' +
          '<button class="btn ghost sm" id="saveNote">保存笔记</button>' +
        '</div>' +
        '<div style="display:flex;gap:8px;margin-top:18px">' +
          (l.prev ? '<button class="btn ghost sm" data-goto="' + l.prev.id + '">← 上一句</button>' : '') +
          (l.next ? '<button class="btn ghost sm" data-goto="' + l.next.id + '">下一句 →</button>' : '') +
        '</div>';

      drawer.querySelector('#saveNote').addEventListener('click', function () {
        var content = drawer.querySelector('#noteBox').value;
        api('/notes/' + id, { method: 'PUT', body: { content: content } }).then(function () {
          drawer.querySelector('#noteHint').textContent = '已保存';
          toast('笔记已写入 settings 表');
        }).catch(function (e) { toast('保存失败：' + e.message); });
      });
      drawer.querySelectorAll('[data-goto]').forEach(function (b) {
        b.addEventListener('click', function () { openLine(b.getAttribute('data-goto')); });
      });
    }).catch(function (e) {
      drawer.querySelector('.drawer-body').innerHTML = emptyBox('读取失败', e.message);
    });
  }

  /* ======================================================================
     路由
     ====================================================================== */
  var TITLES = {
    overview: '数据概览', search: '台词检索', episodes: '剧集浏览',
    characters: '角色档案', favorites: '我的收藏', system: '系统状态'
  };
  var RENDERERS = {
    overview: renderOverview, search: renderSearch, episodes: renderEpisodes,
    characters: renderCharacters, favorites: renderFavorites, system: renderSystem
  };

  function router() {
    var hash = location.hash.replace(/^#\/?/, '');
    var qi = hash.indexOf('?');
    var name = (qi >= 0 ? hash.slice(0, qi) : hash) || 'overview';
    var params = new URLSearchParams(qi >= 0 ? hash.slice(qi + 1) : '');
    if (!RENDERERS[name]) name = 'overview';

    document.querySelectorAll('.nav-item').forEach(function (a) {
      a.classList.toggle('active', a.getAttribute('data-view') === name);
    });
    document.getElementById('crumb').textContent = TITLES[name];
    closeDrawer();

    var root = document.getElementById('view');
    root.scrollTop = 0;
    RENDERERS[name](root, params);
  }

  /* ======================================================================
     启动
     ====================================================================== */
  function boot() {
    applyTheme(state.theme);

    document.getElementById('themeBtn').addEventListener('click', function () {
      applyTheme(state.theme === 'mygo' ? 'mujica' : 'mygo');
    });

    document.getElementById('quickSearch').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      var v = this.value.trim();
      location.hash = '#/search?' + new URLSearchParams({ q: v, page: '1' }).toString();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
        e.preventDefault();
        document.getElementById('quickSearch').focus();
      }
      if (e.key === 'Escape') closeDrawer();
    });

    document.getElementById('drawerMask').addEventListener('click', closeDrawer);

    // 事件委托：台词卡的星标 / 打开详情，切换视图后不必重新绑定
    document.getElementById('view').addEventListener('click', function (e) {
      var favBtn = e.target.closest('[data-fav]');
      if (favBtn) {
        e.stopPropagation();
        var id = favBtn.getAttribute('data-fav');
        api('/lines/' + id, { method: 'POST', body: {} }).then(function (r) {
          favBtn.classList.toggle('on', r.favorited);
          toast(r.favorited ? '已收藏（写入 settings）' : '已取消收藏');
          if (location.hash.indexOf('#/favorites') === 0) router();
        }).catch(function (err) { toast('操作失败：' + err.message); });
        return;
      }
      var card = e.target.closest('[data-line]');
      if (card) openLine(card.getAttribute('data-line'));
    });

    api('/meta').then(function (m) {
      state.meta = m;
      return api('/health');
    }).then(function (h) {
      state.health = h;
      var dot = document.getElementById('healthDot');
      dot.classList.add('on');
      document.getElementById('healthText').textContent =
        '已连接 · ' + num(h.database.counts.lines) + ' 条台词';
      if (!location.hash) location.hash = '#/overview';
      router();
    }).catch(function (e) {
      var dot = document.getElementById('healthDot');
      dot.classList.add('off');
      document.getElementById('healthText').textContent = '连接失败';
      document.getElementById('view').innerHTML = emptyBox('后端没有响应', e.message + '　请确认 server/app.py 已启动');
    });

    window.addEventListener('hashchange', router);
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
