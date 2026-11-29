/*!
 * ec-profile.js —— 首页顶部个人简介卡片
 * 只在真正的首页（/ 或 /index.html）注入，其他页面一个节点都不加。
 * 文案全部在下面 NAME / GREET / INTRO / TRAITS 里，改文字只动这几行。
 */
(function () {
  'use strict';

  var NAME = 'Eclipse';
  var GREET = '嘿嘿，欢迎来到我的小破站！';
  var INTRO = '我是一名移动安全领域的技术爱好者，日常深耕安卓逆向工程、移动端攻防技术。在这里，我将以笔记形式记录技术探索的每一个脚印，分享实战中的经验与思考，期待与志同道合者共同成长。';
  var TRAITS = ['安卓逆向', '移动端攻防', '协议分析'];

  function isHome() {
    var p = location.pathname;
    return p === '/' || p === '/index.html';
  }

  /* 首页才有 #recent-posts；分页页 /page/2/ 也会命中 isHome 的 false，天然排除 */
  function host() {
    return document.getElementById('content-inner') || document.querySelector('.layout');
  }

  function ready(fn) {
    if (document.readyState !== 'loading') fn();
    else document.addEventListener('DOMContentLoaded', fn);
  }

  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function build() {
    var card = h('section', 'ec-profile');
    card.setAttribute('aria-label', '个人简介');

    /* 光晕装饰 */
    card.appendChild(h('div', 'ec-profile__glow'));

    var inner = h('div', 'ec-profile__inner');

    /* 抬头 */
    var hello = h('h2', 'ec-profile__hello');
    hello.appendChild(document.createTextNode('你好，我是'));
    var nameWrap = h('span', 'ec-profile__name');
    var typed = h('span', 'ec-profile__typed');
    var caret = h('span', 'ec-profile__caret');
    nameWrap.appendChild(typed);
    nameWrap.appendChild(caret);
    hello.appendChild(nameWrap);
    inner.appendChild(hello);

    /* 小标语 */
    inner.appendChild(h('p', 'ec-profile__greet', GREET));

    /* 正文 */
    inner.appendChild(h('p', 'ec-profile__intro', INTRO));

    /* 标签 */
    if (TRAITS.length) {
      var tags = h('div', 'ec-profile__tags');
      TRAITS.forEach(function (t) {
        tags.appendChild(h('span', 'ec-profile__tag', t));
      });
      inner.appendChild(tags);
    }

    /* 下滑按钮 */
    var jump = h('button', 'ec-profile__jump');
    jump.type = 'button';
    jump.innerHTML = '开始逛 <i class="fas fa-arrow-down"></i>';
    jump.addEventListener('click', function () {
      var target = document.getElementById('recent-posts');
      if (!target) return;
      var top = target.getBoundingClientRect().top + window.pageYOffset - 70;
      window.scrollTo({ top: top, behavior: 'smooth' });
    });
    inner.appendChild(jump);

    card.appendChild(inner);
    return card;
  }

  function typeOut(el) {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { el.textContent = NAME; return; }
    var i = 0;
    (function step() {
      el.textContent = NAME.slice(0, ++i);
      if (i < NAME.length) setTimeout(step, 110);
    })();
  }

  function mount() {
    if (!isHome() || document.querySelector('.ec-profile')) return;
    var target = document.getElementById('recent-posts');
    var root = host();
    if (!target || !root) return;

    var card = build();
    root.insertBefore(card, target);
    /* 让 .layout 这个 flex 容器为简介卡单独开一行 */
    root.classList.add('has-ec-profile');

    typeOut(card.querySelector('.ec-profile__typed'));

    requestAnimationFrame(function () {
      card.classList.add('is-in');
    });
  }

  ready(mount);
  /* pjax / 主题的异步切换兜底：导航回首页时再挂一次 */
  if (window.btf && typeof window.btf.addGlobalFn === 'function') {
    window.btf.addGlobalFn(function () { setTimeout(mount, 60); });
  }
  document.addEventListener('pjax:complete', mount);
})();
