/*!
 * ec-admin.js —— /categories/ 的分类看板 + 「分区管理」面板
 *
 * 只在 /categories/ 挂载；别的页面连脚本都不会被加载（见 _config.butterfly.yml 的 loader）。
 *
 * 两件事：
 *   1. 分类看板（所有访客都看得到）：读 /ec-manifest.json，把每个分区渲染成卡片 ——
 *      分区名 / 篇数 / 每篇文章的日期与标题 / 进分区归档与进文章的链接。
 *      看板没准备好之前，页面仍然是 Hexo 原生的分类列表；看板渲染成功后才把原生列表收起。
 *   2. 分区管理面板（默认对访客隐身）：第一次靠 /categories/?admin=1 打开，之后记住在本机浏览器里。
 *      - 读 /ec-manifest.json 拿全部文章的源文件路径
 *      - Git Trees API 一次性拿齐所有 blob sha
 *      - 按需读 front-matter 还原当前分区（内容按 sha 缓存进 sessionStorage）
 *      - 新建分区 / 勾文章进分区 / 移出 / 删除空分区
 *      - 保存 = 只 PATCH 真正改过的那几个 .md 的 categories 字段，其余字节原样不动
 *
 * 依赖：仓库里的 source/ec-vault.json（一个用你的访问密码加密过的令牌密文）。
 *   令牌本身从不落盘，只在解锁后短暂存在于内存里。仓库里只有密文。
 */
(function () {
  'use strict';

  var PAGE = document.querySelector('#page');
  var NATIVE = PAGE && PAGE.querySelector('.category-lists');
  if (!PAGE || !NATIVE) return;

  /* ---------------- 常量 ---------------- */
  var OWNER = 'zhongzheng005-ux';
  var REPO = 'zhongzheng005-ux.github.io';
  var BRANCH = 'main';

  var LS_OPEN = 'ec_admin_open_v1';
  var LS_SECS = 'ec_admin_open_sections_v1';
  var SS_CACHE = 'ec_md_cache_v1';

  /* 加密令牌的仓库内路径：source 下的文件会被 Hexo 原样发到站点根目录 */
  var VAULT_SRC = 'source/ec-vault.json';
  var VAULT_URL = '/ec-vault.json';
  var KDF_ITER = 310000;

  /* ---------------- 状态 ---------------- */
  var state = {
    token: '',        // 明文令牌只在内存里，解锁后才有，刷新页面即消失
    vault: null,      // /ec-vault.json 的内容（密文）
    vaultSha: '',     // 仓库里那份 vault 的 blob sha（改密码时要带上）
    unlocking: false,
    unlocked: false,
    manifest: null,   // 管理面板用的 manifest（解锁后由 load() 填）
    board: null,      // 看板用的 manifest（所有访客都会拉）
    files: {},        // source/_posts/x.md -> { sha, title, url, cats, text, error }
    cats: [],         // 面板里新建、还没写进任何文章的分区名
    deleted: [],      // 面板里删掉的空分区
    pending: {},      // path -> [cats]
    openSecs: {},     // 面板里展开着的分区名（记在 localStorage）
    busy: false,
    msg: null,
    saveBtn: null
  };

  /* 两个容器：看板在原生 .category-lists 之前，管理面板在它之后 */
  var boardHost = null;
  var panelHost = null;

  /* ---------------- base64（UTF-8 安全） ---------------- */
  function b64encode(str) {
    var bytes = new TextEncoder().encode(str), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function b64decode(b64) {
    var bin = atob(String(b64).replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  /* ---------------- 令牌保险箱（AES-GCM + PBKDF2） ----------------
   * 仓库里只放密文；明文令牌一刻都不落盘。
   * PBKDF2-SHA256 迭代 31 万次把密码拉成 256 位密钥，
   * 密码错了 GCM 认证标签过不去，会直接抛错，不存在「解出垃圾」的情况。
   */
  function bufToB64(buf) {
    var b = new Uint8Array(buf), s = '';
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s);
  }
  function b64ToBuf(b64) {
    var bin = atob(String(b64)), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function deriveKey(password, salt, iter) {
    if (!window.crypto || !window.crypto.subtle) {
      return Promise.reject(new Error('这个浏览器不支持 WebCrypto，请用 Chrome / Edge / Firefox 的较新版本'));
    }
    var enc = new TextEncoder();
    return window.crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return window.crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        );
      });
  }

  /* 返回 { cipher, data } —— data 是让 vault 解出明文令牌的凭证 */
  function sealToken(token, password) {
    var salt = window.crypto.getRandomValues(new Uint8Array(16));
    var iv = window.crypto.getRandomValues(new Uint8Array(12));
    return deriveKey(password, salt, KDF_ITER).then(function (key) {
      return window.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv },
        key,
        new TextEncoder().encode(token)
      );
    }).then(function (cipher) {
      return {
        cipher: new Uint8Array(cipher),
        data: {
          v: 1,
          alg: 'AES-GCM',
          kdf: 'PBKDF2-SHA256',
          iter: KDF_ITER,
          salt: bufToB64(salt),
          iv: bufToB64(iv),
          createdAt: new Date().toISOString()
        }
      };
    });
  }

  function openVault(vault, password) {
    var d = vault && vault.data;
    if (!d || !d.salt || !d.iv || !vault.cipher) {
      return Promise.reject(new Error('保险箱文件格式不对，可能是手改坏了'));
    }
    var salt = b64ToBuf(d.salt), iv = b64ToBuf(d.iv), cipher = b64ToBuf(vault.cipher);
    return deriveKey(password, salt, d.iter || KDF_ITER).then(function (key) {
      return window.crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, cipher);
    }).then(function (plain) {
      return new TextDecoder('utf-8').decode(plain);
    }).catch(function () {
      throw new Error('密码不对');
    });
  }

  /* ---------------- GitHub API ---------------- */
  function api(path, opts) {
    opts = opts || {};
    var headers = {
      Authorization: 'Bearer ' + state.token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (opts.body) headers['Content-Type'] = 'application/json';

    return fetch('https://api.github.com/repos/' + OWNER + '/' + REPO + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (r) {
      return r.text().then(function (t) {
        var j = null;
        try { j = JSON.parse(t); } catch (e) {}
        if (!r.ok) {
          var m = (j && j.message) || String(t).slice(0, 160) || ('HTTP ' + r.status);
          if (r.status === 401) m = '令牌无效或已过期';
          else if (r.status === 403 && /not accessible/i.test(m)) m = '令牌没有写权限（需要 Contents: Read and write）';
          throw new Error(m);
        }
        return j;
      });
    });
  }

  /* 内容缓存：按 blob sha 失效，避免每次刷新都重读全文 */
  function cacheGet() {
    try { return JSON.parse(sessionStorage.getItem(SS_CACHE) || '{}'); } catch (e) { return {}; }
  }
  function cacheSet(o) {
    try { sessionStorage.setItem(SS_CACHE, JSON.stringify(o)); } catch (e) {}
  }

  /* ---------------- front-matter ---------------- */
  function splitFM(text) {
    var m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    return m ? { head: m[1], body: String(text).slice(m[0].length) } : null;
  }

  function clean(v) {
    v = String(v).trim().replace(/^["']|["']$/g, '');
    var nest = v.match(/^\[(.*)\]$/);        // [父, 子] 这种嵌套写法
    if (nest) return nest[1].split(',').map(function (s) { return s.trim(); }).filter(Boolean).join('/');
    return v;
  }

  function readCats(head) {
    var out = [], lines = head.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];

      var inline = l.match(/^categories\s*:\s*\[(.*)\]\s*$/);
      if (inline) {
        inline[1].split(',').forEach(function (s) { s = clean(s); if (s) out.push(s); });
        return out;
      }

      if (/^categories\s*:\s*$/.test(l)) {
        for (var k = i + 1; k < lines.length; k++) {
          var it = lines[k].match(/^\s+-\s*(.+?)\s*$/);
          if (!it) break;
          var v = clean(it[1]);
          if (v) out.push(v);
        }
        return out;
      }

      var single = l.match(/^categories\s*:\s*(.+)$/);
      if (single) {
        var v2 = clean(single[1]);
        if (v2) out.push(v2);
        return out;
      }
    }
    return out;
  }

  /* 只重写 categories 这一段，其他字段逐字节保留 */
  function writeCats(text, cats) {
    var parts = splitFM(text);
    if (!parts) return null;

    var kept = [], dropping = false;
    parts.head.split(/\r?\n/).forEach(function (line) {
      if (/^categories\s*:/.test(line)) { dropping = true; return; }
      if (dropping) {
        if (/^\s+-\s+/.test(line) || /^\s+\S/.test(line)) return;
        dropping = false;
      }
      kept.push(line);
    });

    if (cats.length) {
      var block = ['categories:'].concat(cats.map(function (c) { return '  - ' + c; }));
      var at = -1;
      for (var t = 0; t < kept.length; t++) {
        if (/^tags\s*:/.test(kept[t])) { at = t; break; }
      }
      if (at < 0) at = kept.length;
      kept = kept.slice(0, at).concat(block, kept.slice(at));
    }

    while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
    return '---\n' + kept.join('\n') + '\n---\n' + parts.body;
  }

  /* ---------------- 分类看板（所有访客） ---------------- */
  function ensureHosts() {
    if (!boardHost) {
      boardHost = el('div', 'ec-cats-host');
      PAGE.insertBefore(boardHost, NATIVE);
    }
    if (!panelHost) {
      panelHost = el('div', 'ec-admin-host');
      if (NATIVE.nextSibling) PAGE.insertBefore(panelHost, NATIVE.nextSibling);
      else PAGE.appendChild(panelHost);
    }
  }

  function nativeCatLinks() {
    var map = {};
    var as = NATIVE.querySelectorAll('.category-list a.category-list-link');
    for (var i = 0; i < as.length; i++) {
      var name = (as[i].textContent || '').trim();
      if (name) map[name] = as[i].getAttribute('href') || '';
    }
    return map;
  }

  function postHref(p) {
    var u = String((p && p.url) || '');
    return u.charAt(0) === '/' ? u : '/' + u;
  }

  function shortDate(d) {
    var m = String(d || '').match(/^\d{4}-(\d{2})-(\d{2})/);
    return m ? m[1] + '-' + m[2] : '';
  }

  function loadBoard() {
    return fetch('/ec-manifest.json', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('manifest ' + r.status);
        return r.json();
      })
      .then(function (m) { state.board = m; renderBoard(); })
      .catch(function () { state.board = null; renderBoard(); });
  }

  function renderBoard() {
    ensureHosts();
    var m = state.board;
    var posts = (m && m.posts ? m.posts : []).filter(function (p) { return p && p.title; });

    if (!posts.length) {
      boardHost.innerHTML = '';
      PAGE.classList.remove('ec-cats-on');
      return;
    }

    var links = nativeCatLinks();
    var cats = {}, order = [];
    posts.forEach(function (p) {
      (p.categories || []).forEach(function (c) {
        if (!c) return;
        if (!cats[c]) { cats[c] = []; order.push(c); }
        cats[c].push(p);
      });
    });
    order.sort(function (a, b) {
      return (cats[b].length - cats[a].length) || a.localeCompare(b, 'zh-CN');
    });

    var wrap = el('section', 'ec-cats');

    /* 头部：标题 + 统计 + 搜索 */
    var head = el('div', 'ec-cats__head');
    var titleBox = el('div', 'ec-cats__heading');
    titleBox.innerHTML = '<i class="fas fa-layer-group"></i>';
    titleBox.appendChild(el('span', null, '全部分区'));
    head.appendChild(titleBox);
    head.appendChild(el('span', 'ec-cats__stats', order.length + ' 个分区 · ' + posts.length + ' 篇文章'));

    var search = el('div', 'ec-cats__search');
    var si = document.createElement('input');
    si.type = 'search';
    si.placeholder = '搜分区或文章标题…';
    si.setAttribute('aria-label', '搜分区或文章标题');
    search.appendChild(si);
    head.appendChild(search);
    wrap.appendChild(head);

    var grid = el('div', 'ec-cats__grid');

    order.forEach(function (cat) {
      var list = cats[cat];
      var href = links[cat] || ('/categories/' + encodeURIComponent(cat) + '/');

      var card = el('article', 'ec-cat');
      card.setAttribute('data-cat', cat);

      var top = el('div', 'ec-cat__top');
      var icon = el('span', 'ec-cat__icon');
      icon.innerHTML = '<i class="fas fa-folder-open"></i>';
      top.appendChild(icon);

      var h = el('h3', 'ec-cat__name');
      var a = el('a', null, cat);
      a.href = href;
      h.appendChild(a);
      top.appendChild(h);

      top.appendChild(el('span', 'ec-cat__count', list.length + ' 篇'));
      card.appendChild(top);

      var ul = el('ul', 'ec-cat__list');
      list.forEach(function (p) {
        var li = el('li', 'ec-cat__item');
        var d = el('time', 'ec-cat__date', shortDate(p.date));
        if (p.date) d.setAttribute('datetime', p.date);
        li.appendChild(d);
        var pa = el('a', 'ec-cat__link', p.title);
        pa.href = postHref(p);
        pa.title = p.title;
        li.appendChild(pa);
        ul.appendChild(li);
      });
      card.appendChild(ul);

      var more = el('a', 'ec-cat__more');
      more.href = href;
      more.innerHTML = '查看该分区 <i class="fas fa-arrow-right"></i>';
      card.appendChild(more);

      grid.appendChild(card);
    });

    wrap.appendChild(grid);

    var none = el('div', 'ec-cats__none', '没有匹配的分区或文章。');
    none.hidden = true;
    wrap.appendChild(none);

    /* 搜索：命中分区名 → 整张卡留下；否则按文章标题筛行，一行不中整张卡收起 */
    si.oninput = function () {
      var q = si.value.trim().toLowerCase();
      var shown = 0;
      var cards = grid.querySelectorAll('.ec-cat');
      for (var i = 0; i < cards.length; i++) {
        var card = cards[i];
        var catHit = !q || String(card.getAttribute('data-cat') || '').toLowerCase().indexOf(q) >= 0;
        var rows = card.querySelectorAll('.ec-cat__item');
        var hit = 0;
        for (var k = 0; k < rows.length; k++) {
          var pa = rows[k].querySelector('.ec-cat__link');
          var ok = catHit || (pa && (pa.textContent || '').toLowerCase().indexOf(q) >= 0);
          rows[k].hidden = !ok;
          if (ok) hit++;
        }
        var any = catHit || hit > 0;
        card.hidden = !any;
        if (any) shown++;
      }
      none.hidden = shown > 0;
    };

    boardHost.innerHTML = '';
    boardHost.appendChild(wrap);
    PAGE.classList.add('ec-cats-on');
  }

  /* ---------------- 管理面板：加载 ---------------- */
  function load() {
    var cache = cacheGet();

    return fetch('/ec-manifest.json', { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('读不到 /ec-manifest.json（' + r.status + '）');
        return r.json();
      })
      .then(function (m) {
        state.manifest = m;
        var posts = (m.posts || []).filter(function (p) { return p.source; });
        var wanted = {};
        posts.forEach(function (p) { wanted['source/' + p.source] = 1; });

        return api('/git/trees/' + BRANCH + '?recursive=1').then(function (tree) {
          var shaOf = {};
          (tree.tree || []).forEach(function (n) {
            if (n.type === 'blob' && wanted[n.path]) shaOf[n.path] = n.sha;
          });
          return { posts: posts, shaOf: shaOf };
        });
      })
      .then(function (ctx) {
        return ctx.posts.reduce(function (chain, p) {
          return chain.then(function () {
            var full = 'source/' + p.source;
            var sha = ctx.shaOf[full] || null;
            var hit = cache[p.source];

            function apply(text) {
              var parts = splitFM(text);
              state.files[p.source] = {
                sha: sha, title: p.title, url: p.url, text: text,
                cats: parts ? readCats(parts.head) : [],
                noFM: !parts
              };
            }

            if (!sha) {
              state.files[p.source] = {
                sha: null, title: p.title, url: p.url, cats: [], text: '',
                error: '仓库里找不到这个源文件'
              };
              return;
            }
            if (hit && hit.sha === sha) { apply(hit.text); return; }

            return api('/contents/' + encodeURI(full) + '?ref=' + BRANCH).then(function (j) {
              var text = b64decode(j.content);
              apply(text);
              cache[p.source] = { sha: sha, text: text };
              cacheSet(cache);
            }).catch(function (e) {
              state.files[p.source] = {
                sha: sha, title: p.title, url: p.url, cats: [], text: '', error: e.message
              };
            });
          });
        }, Promise.resolve());
      });
  }

  /* ---------------- 小工具 ---------------- */
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function paths() { return Object.keys(state.files); }

  function catsOf(p) {
    return state.pending[p] ? state.pending[p] : ((state.files[p] && state.files[p].cats) || []);
  }

  function setCats(p, arr) {
    var base = (state.files[p] && state.files[p].cats) || [];
    var same = base.length === arr.length && base.every(function (c, i) { return c === arr[i]; });
    if (same) delete state.pending[p]; else state.pending[p] = arr.slice();
  }

  function dirty() { return Object.keys(state.pending).length; }

  function liveCats() {
    var seen = {};
    paths().forEach(function (p) { catsOf(p).forEach(function (c) { seen[c] = 1; }); });
    state.cats.forEach(function (c) { seen[c] = 1; });
    state.deleted.forEach(function (c) {
      var used = paths().some(function (p) { return catsOf(p).indexOf(c) >= 0; });
      if (!used) delete seen[c];
    });
    return Object.keys(seen).sort(function (a, b) { return a.localeCompare(b, 'zh-CN'); });
  }

  function membersOf(cat) {
    return paths().filter(function (p) { return catsOf(p).indexOf(cat) >= 0; });
  }

  function syncBar() {
    if (!state.saveBtn) return;
    var n = dirty();
    state.saveBtn.textContent = n ? '保存（' + n + '）' : '保存';
    state.saveBtn.disabled = !n || state.busy;
  }

  function refreshCount(sec) {
    if (sec._count && sec._cat) sec._count.textContent = String(membersOf(sec._cat).length);
  }

  /* 面板里展开过的分区记到本机，刷新后保持 */
  function loadOpenSecs() {
    try {
      var o = JSON.parse(localStorage.getItem(LS_SECS) || '{}');
      state.openSecs = (o && typeof o === 'object') ? o : {};
    } catch (e) {
      state.openSecs = {};
    }
  }
  function saveOpenSecs() {
    try { localStorage.setItem(LS_SECS, JSON.stringify(state.openSecs)); } catch (e) {}
  }

  /* ---------------- 管理面板：渲染 ---------------- */
  function renderPanel() {
    ensureHosts();
    panelHost.innerHTML = '';
    if (!state.unlocked) return;                 // 对访客完全隐身

    var box = el('div', 'ec-admin');
    box.appendChild(renderBar());
    if (state.msg) box.appendChild(el('div', 'ec-admin__msg ec-admin__msg--' + state.msg.type, state.msg.text));

    if (!state.token) {
      var vhint = el('div', 'ec-admin__hint');
      vhint.innerHTML =
        '面板已开启，但还没解锁。<br>' +
        '忘了密码？用本机的 <code>tools\\make-vault.ps1</code> 重新生成一份密文再 push 上来。';
      box.appendChild(vhint);
      panelHost.appendChild(box);
      return;
    }

    if (!state.manifest) {
      box.appendChild(el('div', 'ec-admin__hint', '正在读取文章列表…'));
      panelHost.appendChild(box);
      return;
    }

    var list = liveCats();
    if (!list.length) {
      box.appendChild(el('div', 'ec-admin__hint',
        '还没有任何分区。点右上角「+ 新建分区」，再把文章勾进去，保存后分类页就会多出这一块。'));
    }

    list.forEach(function (cat) {
      var sec = el('div', 'ec-admin__cat');
      sec._cat = cat;
      if (state.openSecs[cat]) sec.classList.add('is-open');

      var head = el('div', 'ec-admin__cat-head');
      var name = el('div', 'ec-admin__cat-name');
      name.innerHTML = '<i class="fas fa-folder"></i> ';
      name.appendChild(document.createTextNode(cat));
      head.appendChild(name);

      var mine = membersOf(cat);
      var count = el('span', 'ec-admin__count', String(mine.length));
      sec._count = count;
      head.appendChild(count);

      var ops = el('div', 'ec-admin__cat-ops');
      var add = el('button', 'ec-admin__mini', mine.length ? '调整文章' : '添加文章');
      add.onclick = function () { togglePicker(sec, cat); };
      ops.appendChild(add);

      if (!mine.length) {
        var del = el('button', 'ec-admin__mini ec-admin__mini--danger', '删除分区');
        del.onclick = function () { removeCategory(cat); };
        ops.appendChild(del);
      }
      head.appendChild(ops);

      head.onclick = function (e) {
        if (e.target.closest('.ec-admin__cat-ops')) return;
        var open = sec.classList.toggle('is-open');
        if (open) state.openSecs[cat] = 1; else delete state.openSecs[cat];
        saveOpenSecs();
      };
      sec.appendChild(head);

      var body = el('div', 'ec-admin__cat-body');
      if (!mine.length) body.appendChild(el('div', 'ec-admin__empty', '这个分区下还没有文章'));
      mine.forEach(function (p) {
        var row = el('div', 'ec-admin__row');
        var a = el('a', 'ec-admin__row-title', state.files[p].title);
        a.href = '/' + state.files[p].url;
        a.target = '_blank';
        a.rel = 'noopener';
        row.appendChild(a);

        var rm = el('button', 'ec-admin__mini ec-admin__mini--danger', '移出');
        rm.onclick = function () {
          setCats(p, catsOf(p).filter(function (c) { return c !== cat; }));
          renderPanel();
        };
        row.appendChild(rm);
        body.appendChild(row);
      });
      sec.appendChild(body);
      box.appendChild(sec);
    });

    if (dirty()) {
      var foot = el('div', 'ec-admin__foot');
      foot.appendChild(el('span', null, '有 ' + dirty() + ' 篇文章待保存'));
      var b2 = el('button', 'ec-admin__btn ec-admin__btn--primary', '立即保存');
      b2.disabled = state.busy;
      b2.onclick = save;
      foot.appendChild(b2);
      box.appendChild(foot);
    }

    panelHost.appendChild(box);
    syncBar();
  }

  function renderBar() {
    var bar = el('div', 'ec-admin__bar');
    var title = el('div', 'ec-admin__title');
    title.innerHTML = '<i class="fas fa-folder-tree"></i> 分区管理';
    bar.appendChild(title);
    bar.appendChild(el('div', 'ec-admin__spacer'));

    if (!state.token) {
      var form = el('div', 'ec-admin__pat');
      var inp = document.createElement('input');
      inp.type = 'password';
      inp.className = 'ec-admin__pat-input';
      inp.placeholder = state.vault ? '输入访问密码' : '还没有保险箱，先用工具生成';
      inp.autocomplete = 'current-password';
      inp.spellcheck = false;
      inp.disabled = !state.vault || state.unlocking;
      var go = el('button', 'ec-admin__btn ec-admin__btn--primary', '解锁');
      go.disabled = !state.vault || state.unlocking;
      go.onclick = function () { unlock(inp.value); };
      inp.onkeydown = function (e) { if (e.key === 'Enter') unlock(inp.value); };
      form.appendChild(inp);
      form.appendChild(go);
      bar.appendChild(form);
      if (state.unlocking) bar.appendChild(el('span', 'ec-admin__hint', '正在解密…'));
      return bar;
    }

    var nw = el('button', 'ec-admin__btn', '+ 新建分区');
    nw.onclick = newCategory;
    bar.appendChild(nw);

    var sv = el('button', 'ec-admin__btn ec-admin__btn--primary', '保存');
    sv.onclick = save;
    state.saveBtn = sv;
    bar.appendChild(sv);

    var rl = el('button', 'ec-admin__btn ec-admin__btn--ghost', '重载');
    rl.onclick = function () {
      state.pending = {};
      state.deleted = [];
      state.cats = [];
      state.msg = null;
      state.saveBtn = null;
      try { sessionStorage.removeItem(SS_CACHE); } catch (e) {}
      boot(true);
    };
    bar.appendChild(rl);

    var lock = el('button', 'ec-admin__btn ec-admin__btn--ghost', '锁定');
    lock.title = '关闭面板并清掉内存里的令牌，下次要 /categories/?admin=1 才再打开';
    lock.onclick = function () {
      try { localStorage.removeItem(LS_OPEN); } catch (e) {}
      state.unlocked = false;
      state.token = '';
      renderPanel();
    };
    bar.appendChild(lock);

    return bar;
  }

  /* 文章选择器 */
  function togglePicker(sec, cat) {
    var old = sec.querySelector('.ec-admin__picker');
    if (old) { old.remove(); return; }

    var picker = el('div', 'ec-admin__picker');
    var avail = paths().filter(function (p) {
      return !state.files[p].error && catsOf(p).indexOf(cat) < 0;
    });

    if (!avail.length) {
      picker.appendChild(el('div', 'ec-admin__empty', '所有文章都已经在这个分区里了'));
      sec.appendChild(picker);
      sec.classList.add('is-open');
      state.openSecs[cat] = 1;
      saveOpenSecs();
      return;
    }

    avail.forEach(function (p) {
      var row = el('label', 'ec-admin__pick');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.onchange = function () {
        var arr = catsOf(p).slice();
        if (cb.checked) { if (arr.indexOf(cat) < 0) arr.push(cat); }
        else arr = arr.filter(function (c) { return c !== cat; });
        setCats(p, arr);
        refreshCount(sec);
        syncBar();
      };
      row.appendChild(cb);
      row.appendChild(el('span', null, state.files[p].title));
      picker.appendChild(row);
    });

    sec.appendChild(picker);
    sec.classList.add('is-open');
    state.openSecs[cat] = 1;
    saveOpenSecs();
  }

  /* ---------------- 操作 ---------------- */
  /* 用密码把仓库里的密文解成令牌；只在内存里留着 */
  function unlock(password) {
    var pw = String(password || '');
    if (!pw) return;
    if (!state.vault) {
      state.msg = { type: 'error', text: '还没找到保险箱文件 /ec-vault.json，先在本地生成一份再推上来' };
      renderPanel();
      return;
    }
    state.unlocking = true;
    state.msg = { type: 'info', text: '正在用密码解密令牌…' };
    renderPanel();

    openVault(state.vault, pw).then(function (token) {
      token = String(token || '').trim();
      if (!/^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/.test(token)) {
        throw new Error('解出来的不是一个 GitHub 令牌，保险箱可能存错了内容');
      }
      state.token = token;
      state.unlocking = false;
      state.msg = { type: 'ok', text: '已解锁。令牌只在这个标签页的内存里，刷新即消失。' };
      boot(true);
    }).catch(function (e) {
      state.unlocking = false;
      state.token = '';
      state.msg = { type: 'error', text: '解锁失败：' + e.message };
      renderPanel();
    });
  }

  /* 拉一下仓库里的保险箱密文 */
  function loadVault() {
    return fetch(VAULT_URL, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) return null;
      return r.json().catch(function () { return null; });
    }).catch(function () { return null; });
  }

  function newCategory() {
    var name = window.prompt('新分区名字（例如：逆向分析）：');
    if (!name) return;
    name = name.trim().replace(/\s+/g, ' ');
    if (!name) return;
    if (liveCats().indexOf(name) >= 0) {
      state.msg = { type: 'warn', text: '「' + name + '」已经存在了' };
      renderPanel();
      return;
    }
    state.cats.push(name);
    state.msg = {
      type: 'info',
      text: '已建好「' + name + '」。点它的「添加文章」把要放进去的文章勾上，再点保存，分区才会真正生成。'
    };
    renderPanel();
  }

  function removeCategory(cat) {
    var used = membersOf(cat);
    if (used.length) {
      state.msg = { type: 'warn', text: '「' + cat + '」下还有 ' + used.length + ' 篇文章，先把它们移出再删' };
      renderPanel();
      return;
    }
    if (!window.confirm('确认删除空分区「' + cat + '」？')) return;
    state.cats = state.cats.filter(function (c) { return c !== cat; });
    state.deleted.push(cat);
    state.msg = { type: 'info', text: '已删除「' + cat + '」' };
    renderPanel();
  }

  function save() {
    var todo = Object.keys(state.pending);
    if (!todo.length || state.busy) return;

    state.busy = true;
    state.msg = { type: 'info', text: '正在保存 0/' + todo.length + '…' };
    renderPanel();

    var done = 0, failed = [];

    todo.reduce(function (chain, p) {
      return chain.then(function () {
        var f = state.files[p];
        var next = writeCats(f.text, state.pending[p]);
        if (next == null) {
          failed.push(f.title + '（没有 front-matter，跳过）');
          delete state.pending[p];
          return;
        }
        var label = state.pending[p].join(' / ') || '清空分区';
        return api('/contents/' + encodeURI('source/' + p), {
          method: 'PUT',
          body: {
            message: 'chore(categories): ' + label + ' —— ' + p,
            content: b64encode(next),
            sha: f.sha,
            branch: BRANCH
          }
        }).then(function (res) {
          f.text = next;
          f.cats = state.pending[p].slice();
          if (res && res.content && res.content.sha) f.sha = res.content.sha;
          delete state.pending[p];
          var cache = cacheGet();
          cache[p] = { sha: f.sha, text: next };
          cacheSet(cache);
          done++;
          state.msg = { type: 'info', text: '正在保存 ' + done + '/' + todo.length + '…' };
          renderPanel();
        }).catch(function (e) {
          failed.push(f.title + '（' + e.message + '）');
          delete state.pending[p];
        });
      });
    }, Promise.resolve()).then(function () {
      state.busy = false;
      if (failed.length) {
        state.msg = { type: 'error', text: '有 ' + failed.length + ' 篇没存上：' + failed.join('；') };
      } else {
        state.msg = {
          type: 'ok',
          text: '已保存 ' + done + ' 篇。GitHub Actions 正在重新构建，约 1 分钟后刷新分类页就能看到新分区。'
        };
      }
      renderPanel();
    });
  }

  /* ---------------- 启动 ---------------- */
  function boot(withLoad) {
    var qs = location.search;
    try {
      /* 老版本把明文令牌存在这里，升级后顺手清掉 */
      localStorage.removeItem('ec_gh_pat_v1');
      if (/[?&]admin=1\b/.test(qs)) localStorage.setItem(LS_OPEN, '1');
      state.unlocked = localStorage.getItem(LS_OPEN) === '1';
    } catch (e) {
      state.unlocked = /[?&]admin=1\b/.test(qs);
    }

    loadOpenSecs();
    state.saveBtn = null;

    /* 看板：所有访客都拉，拉到了就替换原生列表 */
    if (!state.board) loadBoard();
    else renderBoard();

    renderPanel();
    if (!state.unlocked) return;

    /* 每次打开都重新拉密文，隔着 git push 改了密码也能立刻生效 */
    loadVault().then(function (v) {
      state.vault = v;
      if (!v) {
        state.msg = { type: 'warn', text: '没找到 /ec-vault.json，先在本地跑 tools\\make-vault.ps1 生成密文再 push' };
        renderPanel();
        return;
      }
      if (!withLoad || !state.token) { renderPanel(); return; }
      load().then(function () {
        renderPanel();
      }).catch(function (e) {
        state.msg = { type: 'error', text: '读取失败：' + e.message };
        renderPanel();
      });
    });
  }

  boot(true);
})();
