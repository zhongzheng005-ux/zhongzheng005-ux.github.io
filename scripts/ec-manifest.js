/*!
 * ec-manifest.js —— 给「分类管理」面板提供数据
 *
 * Hexo 在构建时生成 /ec-manifest.json，内容包括：
 *   - 每篇文章的 title / url / 源文件路径(source) / 日期 / 所属分类
 *   - 分类名 -> 该分类下所有文章的源文件路径
 *
 * 为什么需要它：主题默认只把文章渲染成 HTML，浏览器端拿不到「这篇文章
 * 对应仓库里哪个 .md 文件」，而没有这个路径就没法调 GitHub API 去改写
 * front-matter。search.json 只有 title/url/content，不够用。
 */

'use strict';

hexo.extend.generator.register('ec_manifest', function (locals) {
  const posts = locals.posts
    .sort('-date')
    .toArray()
    .map(function (p) {
      return {
        title: p.title || '',
        url: p.path || '',
        source: p.source || '',
        date: p.date ? p.date.format('YYYY-MM-DD') : '',
        categories: p.categories && p.categories.length
          ? p.categories.toArray().map(function (c) { return c.name; })
          : [],
        tags: p.tags && p.tags.length
          ? p.tags.toArray().map(function (t) { return t.name; })
          : []
      };
    });

  const categories = {};
  posts.forEach(function (p) {
    p.categories.forEach(function (c) {
      if (!categories[c]) categories[c] = [];
      categories[c].push(p.source);
    });
  });

  const tags = {};
  posts.forEach(function (p) {
    p.tags.forEach(function (t) {
      if (!tags[t]) tags[t] = [];
      tags[t].push(p.source);
    });
  });

  return {
    path: 'ec-manifest.json',
    data: JSON.stringify({ generated: new Date().toISOString(), posts: posts, categories: categories, tags: tags })
  };
});
