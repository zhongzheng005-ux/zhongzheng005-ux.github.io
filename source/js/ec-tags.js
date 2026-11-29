/*!
 * ec-tags.js —— 标签页上的「标签管理」面板
 *
 * 只在 /tags/ 挂载；别的页面连脚本都不会被加载（见 _config.butterfly.yml 的 loader）。
 * 默认对访客完全不可见：第一次要靠 /tags/?admin=1 打开（分类页开过也算），之后记住在本机浏览器里。
 *
 * 做什么：
 *   1. 读 /ec-manifest.json 拿全部文章的源文件路径
 *   2. Git Trees API 一次性拿齐所有 blob sha
 *   3. 按需读 front-matter 还原每篇文章当前的 tags（内容按 sha 缓存进 sessionStorage）
 *   4. 面板里新建标签（输入框自带「从已有标签里选」的提示，防错字造出单篇标签）
 *      / 勾文章进标签 / 移出 / 删除空标签
 *   5. 保存前先弹一个确认框，把「哪篇、从什么变成什么」逐条列出来，你点确定才真的写
 *   6. 保存 = 只 PATCH 真正改过的那几个 .md 的 tags 字段，正文和别的字段一个字节都不动
 *
 * 依赖：仓库里的 source/ec-vault.json（用密码加密过的令牌密文），和分类面板共用同一份。
 */
(function () {
  'use strict';

  var PAGE = document.querySelector('#page');
  if (!PAGE) return;

  /* 面板挂在 #page 里、标签云前面。访客时这里是空 div，不留空白。 */
  var HOST = document.createElement('div');
  HOST.className = 'ec-tags-host';
  var CLOUD = PAGE.querySelector('.tag-cloud-list');
  if (CLOUD && CLOUD.parentNode === PAGE) PAGE.insertBefore(HOST, CLOUD);
  else PAGE.appendChild(HOST);

  /* ---------------- 常量 ---------------- */
  var OWNER = 'zhongzheng005-ux';
  var REPO = 'zhongzheng005-ux.github.io';
  var BRANCH = 'main';

  var LS_OPEN = 'ec_tags_open_v1';
  var LS_ADMIN = 'ec_admin_open_v1';   /* 分类面板的开关，开过一次这里也认 */
  var SS_CACHE = 'ec_md_cache_v1';     /* 和分类面板共用同一份正文缓存 */

  var VAULT_SRC = 'source/ec-vault.json';
  var VAULT_URL = '/ec-vault.json';
  var KDF_ITER = 310000;

  var TOKEN_RE = /^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/;

  /* ---------------- 状态 ---------------- */
  var state = {
    token: '',
    vault: null,
    vaultSha: '',
    unlocking: false,
    unlocked: false,
    manifest: null,
    files: {},        /* _posts/x.md -> { sha, title, url, text, tags, error } */
    tags: [],         /* 面板里新建、还没写进任何文章的标签 */
    deleted: [],
    pending: {},      /* path -> [tags] */
    busy: false,
    msg: null,
    saveBtn: null
  };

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
   * 与分类面板同一套：仓库里只放密文，密码错了 GCM 校验过不去，直接报「密码不对」。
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
    return String(v).trim().replace(/^["']|["']$/g, '');
  }

  /* 三种写法都认：行内 [a, b] / 块状 "  - a" / 单值 a */
  function readTags(head) {
    var out = [], lines = head.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i];

      var inline = l.match(/^tags\s*:\s*\[(.*)\]\s*$/);
      if (inline) {
        inline[1].split(',').forEach(function (s) { s = clean(s); if (s) out.push(s); });
        return out;
      }

      if (/^tags\s*:\s*$/.test(l)) {
        for (var k = i + 1; k < lines.length; k++) {
          var it = lines[k].match(/^\s+-\s*(.+?)\s*$/);
          if (!it) break;
          var v = clean(it[1]);
          if (v) out.push(v);
        }
        return out;
      }

      var single = l.match(/^tags\s*:\s*(.+)$/);
      if (single) {
        var v2 = clean(single[1]);
        if (v2) out.push(v2);
        return out;
      }
    }
    return out;
  }

  /* 只重写 tags 这一段，其他字段逐字节保留 */
  function writeTags(text, tags) {
    var parts = splitFM(text);
    if (!parts) return null;

    var kept = [], dropping = false;
    parts.head.split(/\r?\n/).forEach(function (line) {
      if (/^tags\s*:/.test(line)) { dropping = true; return; }
      if (dropping) {
        if (/^\s+-\s+/.test(line) || /^\s+\S/.test(line)) return;
        dropping = false;
      }
      kept.push(line);
    });

    if (tags.length) {
      var block = ['tags:'].concat(tags.map(function (t) { return '  - ' + t; }));

      /* 插在 categories 整段之后；没有 categories 就接到 front-matter 末尾 */
      var at = -1;
      for (var i = 0; i < kept.length; i++) {
        if (/^categories\s*:/.test(kept[i])) {
          at = i + 1;
          while (at < kept.length && (/^\s+-\s+/.test(kept[at]) || /^\s+\S/.test(kept[at]))) at++;
          break;
        }
      }
      if (at < 0) at = kept.length;
      kept = kept.slice(0, at).concat(block, kept.slice(at));
    }

    while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
    return '---\n' + kept.join('\n') + '\n---\n' + parts.body;
  }

  /* ---------------- 加载 ---------------- */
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
                tags: parts ? readTags(parts.head) : [],
                noFM: !parts
              };
            }

            if (!sha) {
              state.files[p.source] = {
                sha: null, title: p.title, url: p.url, tags: [], text: '',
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
                sha: sha, title: p.title, url: p.url, tags: [], text: '', error: e.message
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

  function tagsOf(p) {
    return state.pending[p] ? state.pending[p] : ((state.files[p] && state.files[p].tags) || []);
  }

  function setTags(p, arr) {
    var base = (state.files[p] && state.files[p].tags) || [];
    var same = base.length === arr.length && base.every(function (c, i) { return c === arr[i]; });
    if (same) delete state.pending[p]; else state.pending[p] = arr.slice();
  }

  function dirty() { return Object.keys(state.pending).length; }

  function liveTags() {
    var seen = {};
    paths().forEach(function (p) { tagsOf(p).forEach(function (t) { seen[t] = 1; }); });
    state.tags.forEach(function (t) { seen[t] = 1; });
    state.deleted.forEach(function (t) {
      var used = paths().some(function (p) { return tagsOf(p).indexOf(t) >= 0; });
      if (!used) delete seen[t];
    });
    return Object.keys(seen).sort(function (a, b) { return a.localeCompare(b, 'zh-CN'); });
  }

  function membersOf(tag) {
    return paths().filter(function (p) { return tagsOf(p).indexOf(tag) >= 0; });
  }

  function normTag(s) {
    return String(s || '').trim().replace(/\s+/g, ' ').replace(/[,，\[\]{}]/g, '');
  }

  function syncBar() {
    if (!state.saveBtn) return;
    var n = dirty();
    state.saveBtn.textContent = n ? '保存（' + n + '）' : '保存';
    state.saveBtn.disabled = !n || state.busy;
  }

  function refreshCount(sec) {
    if (sec._count && sec._tag) sec._count.textContent = String(membersOf(sec._tag).length);
  }

  /* ---------------- 渲染 ---------------- */
  function render() {
    HOST.innerHTML = '';
    if (!state.unlocked) return;               /* 对访客完全隐身 */

    var box = el('div', 'ec-admin ec-tags');
    box.appendChild(renderBar());
    if (state.msg) box.appendChild(el('div', 'ec-admin__msg ec-admin__msg--' + state.msg.type, state.msg.text));

    if (!state.token) {
      var vhint = el('div', 'ec-admin__hint');
      vhint.innerHTML =
        '面板已开启，但还没解锁。<br>' +
        '输入你的访问密码，令牌会从仓库里的密文解出来——明文不存任何地方，刷新或关掉标签页就消失。<br>' +
        '忘了密码？用本机的 <code>tools\\make-vault.ps1</code> 重新生成一份密文再 push 上来。';
      box.appendChild(vhint);
      HOST.appendChild(box);
      return;
    }

    if (!state.manifest) {
      box.appendChild(el('div', 'ec-admin__hint', '正在读取文章列表…'));
      HOST.appendChild(box);
      return;
    }

    var list = liveTags();
    if (!list.length) {
      box.appendChild(el('div', 'ec-admin__hint',
        '还没有任何标签。在上面的输入框里打一个新标签（会提示已有标签，避免打错字），' +
        '再把文章勾进去，保存后标签云就会长出来。'));
    }

    list.forEach(function (tag) {
      var sec = el('div', 'ec-admin__cat');
      sec._tag = tag;

      var head = el('div', 'ec-admin__cat-head');
      var name = el('div', 'ec-admin__cat-name');
      name.innerHTML = '<i class="fas fa-tag"></i> ';
      name.appendChild(document.createTextNode(tag));
      head.appendChild(name);

      var mine = membersOf(tag);
      var count = el('span', 'ec-admin__count', String(mine.length));
      sec._count = count;
      head.appendChild(count);

      var ops = el('div', 'ec-admin__cat-ops');
      var add = el('button', 'ec-admin__mini', mine.length ? '调整文章' : '添加文章');
      add.onclick = function () { togglePicker(sec, tag); };
      ops.appendChild(add);

      if (!mine.length) {
        var del = el('button', 'ec-admin__mini ec-admin__mini--danger', '删除标签');
        del.onclick = function () { removeTag(tag); };
        ops.appendChild(del);
      }
      head.appendChild(ops);

      head.onclick = function (e) {
        if (e.target.closest('.ec-admin__cat-ops')) return;
        sec.classList.toggle('is-open');
      };
      sec.appendChild(head);

      var body = el('div', 'ec-admin__cat-body');
      if (!mine.length) body.appendChild(el('div', 'ec-admin__empty', '这个标签下还没有文章'));
      mine.forEach(function (p) {
        var row = el('div', 'ec-admin__row');
        var a = el('a', 'ec-admin__row-title', state.files[p].title);
        a.href = '/' + state.files[p].url;
        a.target = '_blank';
        a.rel = 'noopener';
        row.appendChild(a);

        var others = tagsOf(p).filter(function (t) { return t !== tag; });
        if (others.length) {
          var sub = el('span', 'ec-admin__row-sub', others.join(' · '));
          row.appendChild(sub);
        }

        var rm = el('button', 'ec-admin__mini ec-admin__mini--danger', '移出');
        rm.onclick = function () {
          setTags(p, tagsOf(p).filter(function (t) { return t !== tag; }));
          render();
        };
        row.appendChild(rm);
        body.appendChild(row);
      });
      sec.appendChild(body);
      box.appendChild(sec);
    });

    if (dirty()) {
      var foot = el('div', 'ec-admin__foot');
      var n = dirty();
      foot.appendChild(el('span', null, '有 ' + n + ' 篇文章的 tags 待写入（正文不会动）'));
      var b2 = el('button', 'ec-admin__btn ec-admin__btn--primary', '立即保存');
      b2.disabled = state.busy;
      b2.onclick = save;
      foot.appendChild(b2);
      box.appendChild(foot);
    }

    HOST.appendChild(box);
    syncBar();
  }

  function renderBar() {
    var bar = el('div', 'ec-admin__bar');
    var title = el('div', 'ec-admin__title');
    title.innerHTML = '<i class="fas fa-tags"></i> 标签管理';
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

    /* 新建标签：输入框带 datalist，打一个字就把已有标签列出来，防错字 */
    var wrap = el('div', 'ec-admin__tagbox');
    var ti = document.createElement('input');
    ti.type = 'text';
    ti.className = 'ec-admin__tag-input';
    ti.placeholder = '新标签，或从已有里选';
    ti.setAttribute('list', 'ec-tags-dl');
    ti.spellcheck = false;
    var dl = document.createElement('datalist');
    dl.id = 'ec-tags-dl';
    liveTags().forEach(function (t) {
      var o = document.createElement('option');
      o.value = t;
      dl.appendChild(o);
    });
    var addBtn = el('button', 'ec-admin__btn', '+ 新建标签');
    addBtn.onclick = function () { newTag(ti.value, ti); };
    ti.onkeydown = function (e) { if (e.key === 'Enter') newTag(ti.value, ti); };
    wrap.appendChild(ti);
    wrap.appendChild(addBtn);
    wrap.appendChild(dl);
    bar.appendChild(wrap);

    var sv = el('button', 'ec-admin__btn ec-admin__btn--primary', '保存');
    sv.onclick = save;
    state.saveBtn = sv;
    bar.appendChild(sv);

    var rl = el('button', 'ec-admin__btn ec-admin__btn--ghost', '重载');
    rl.onclick = function () {
      state.pending = {};
      state.deleted = [];
      state.tags = [];
      state.msg = null;
      state.saveBtn = null;
      try { sessionStorage.removeItem(SS_CACHE); } catch (e) {}
      boot(true);
    };
    bar.appendChild(rl);

    var lock = el('button', 'ec-admin__btn ec-admin__btn--ghost', '锁定');
    lock.title = '关闭面板并清掉内存里的令牌，下次要 /tags/?admin=1 才再打开';
    lock.onclick = function () {
      try { localStorage.removeItem(LS_OPEN); } catch (e) {}
      state.unlocked = false;
      state.token = '';
      render();
    };
    bar.appendChild(lock);

    return bar;
  }

  /* 文章选择器：全部文章都列出来，勾上就是有这个标签 */
  function togglePicker(sec, tag) {
    var old = sec.querySelector('.ec-admin__picker');
    if (old) { old.remove(); return; }

    var picker = el('div', 'ec-admin__picker');
    var all = paths().filter(function (p) { return !state.files[p].error; });

    if (!all.length) {
      picker.appendChild(el('div', 'ec-admin__empty', '没有可用的文章'));
      sec.appendChild(picker);
      sec.classList.add('is-open');
      return;
    }

    all.forEach(function (p) {
      var row = el('label', 'ec-admin__pick');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = tagsOf(p).indexOf(tag) >= 0;
      cb.onchange = function () {
        var arr = tagsOf(p).slice();
        if (cb.checked) { if (arr.indexOf(tag) < 0) arr.push(tag); }
        else arr = arr.filter(function (t) { return t !== tag; });
        setTags(p, arr);
        refreshCount(sec);
        syncBar();
      };
      row.appendChild(cb);
      row.appendChild(el('span', null, state.files[p].title));
      picker.appendChild(row);
    });

    sec.appendChild(picker);
    sec.classList.add('is-open');
  }

  /* ---------------- 操作 ---------------- */
  function unlock(password) {
    var pw = String(password || '');
    if (!pw) return;
    if (!state.vault) {
      state.msg = { type: 'error', text: '还没找到保险箱文件 /ec-vault.json，先在本地生成一份再推上来' };
      render();
      return;
    }
    state.unlocking = true;
    state.msg = { type: 'info', text: '正在用密码解密令牌…' };
    render();

    openVault(state.vault, pw).then(function (token) {
      token = String(token || '').trim();
      if (!TOKEN_RE.test(token)) {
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
      render();
    });
  }

  function loadVault() {
    return fetch(VAULT_URL, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) return null;
      return r.json().catch(function () { return null; });
    }).catch(function () { return null; });
  }

  /* 新建标签：如果名字已经在列表里，就提示「已经有这个标签了」 */
  function newTag(raw, input) {
    var name = normTag(raw);
    if (!name) return;
    if (liveTags().indexOf(name) >= 0) {
      state.msg = { type: 'warn', text: '「' + name + '」已经存在了，直接在下面那一条里勾文章就行' };
      render();
      return;
    }
    state.tags.push(name);
    state.deleted = state.deleted.filter(function (t) { return t !== name; });
    if (input) input.value = '';
    state.msg = {
      type: 'info',
      text: '已建好「' + name + '」。点它的「添加文章」把文章勾上，再保存，标签才会真正写进文章里。'
    };
    render();
  }

  function removeTag(tag) {
    var used = membersOf(tag);
    if (used.length) {
      state.msg = { type: 'warn', text: '「' + tag + '」下还有 ' + used.length + ' 篇文章，先把它们移出再删' };
      render();
      return;
    }
    if (!window.confirm('确认删除空标签「' + tag + '」？')) return;
    state.tags = state.tags.filter(function (t) { return t !== tag; });
    state.deleted.push(tag);
    state.msg = { type: 'info', text: '已删除「' + tag + '」' };
    render();
  }

  /* 保存前把每一处改动逐条列出来，你点了确定才真的写 */
  function planText() {
    var out = [];
    Object.keys(state.pending).forEach(function (p) {
      var before = (state.files[p].tags || []).join('、') || '（无）';
      var after = state.pending[p].join('、') || '（无）';
      out.push('· ' + state.files[p].title + '\n      ' + before + '  →  ' + after);
    });
    return out.join('\n');
  }

  function save() {
    var todo = Object.keys(state.pending);
    if (!todo.length || state.busy) return;

    var ok = window.confirm(
      '下面这些文章只会被改写 front-matter 里的 tags 字段，正文一个字都不动：\n\n' +
      planText() + '\n\n确认写入？'
    );
    if (!ok) return;

    state.busy = true;
    state.msg = { type: 'info', text: '正在保存 0/' + todo.length + '…' };
    render();

    var done = 0, failed = [];

    todo.reduce(function (chain, p) {
      return chain.then(function () {
        var f = state.files[p];
        var next = writeTags(f.text, state.pending[p]);
        if (next == null) {
          failed.push(f.title + '（没有 front-matter，跳过）');
          delete state.pending[p];
          return;
        }
        var label = state.pending[p].join(' / ') || '清空标签';
        return api('/contents/' + encodeURI('source/' + p), {
          method: 'PUT',
          body: {
            message: 'chore(tags): ' + label + ' —— ' + p,
            content: b64encode(next),
            sha: f.sha,
            branch: BRANCH
          }
        }).then(function (res) {
          f.text = next;
          f.tags = state.pending[p].slice();
          if (res && res.content && res.content.sha) f.sha = res.content.sha;
          delete state.pending[p];
          var cache = cacheGet();
          cache[p] = { sha: f.sha, text: next };
          cacheSet(cache);
          done++;
          state.msg = { type: 'info', text: '正在保存 ' + done + '/' + todo.length + '…' };
          render();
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
          text: '已保存 ' + done + ' 篇。GitHub Actions 正在重新构建，约 1 分钟后刷新标签页就能看到新标签。'
        };
      }
      render();
    });
  }

  /* ---------------- 启动 ---------------- */
  function boot(withLoad) {
    var qs = location.search;
    try {
      localStorage.removeItem('ec_gh_pat_v1');
      if (/[?&]admin=1\b/.test(qs)) localStorage.setItem(LS_OPEN, '1');
      /* 分类页开过一次，标签页也算开了；反之不成立 */
      state.unlocked = localStorage.getItem(LS_OPEN) === '1' || localStorage.getItem(LS_ADMIN) === '1';
      if (state.unlocked) localStorage.setItem(LS_OPEN, '1');
    } catch (e) {
      state.unlocked = /[?&]admin=1\b/.test(qs);
    }

    state.saveBtn = null;
    render();
    if (!state.unlocked) return;

    loadVault().then(function (v) {
      state.vault = v;
      if (!v) {
        state.msg = { type: 'warn', text: '没找到 /ec-vault.json，先在本地跑 tools\\make-vault.ps1 生成密文再 push' };
        render();
        return;
      }
      if (!withLoad || !state.token) { render(); return; }
      load().then(function () {
        render();
      }).catch(function (e) {
        state.msg = { type: 'error', text: '读取失败：' + e.message };
        render();
      });
    });
  }

  boot(true);
})();
