// build-slim-index.mjs — 生成前端检索用的精简索引（去掉 UI 不用的字段）
// 全量 index.json 4.6MB，gzip 后 650KB；首页只用来做本地匹配，不需要 t/h 这些元数据。
import fs from 'node:fs';

const SRC = 'D:/系统汉字/web/public/cards/index.json';
const OUT = 'D:/系统汉字/web/public/cards/slim.json';

const KEEP = ['c', 'p', 'a', 'x', 'v', 'b', 'n', 'ch', 'cn', 'cc', 'lv', 'pr', 'rl', 'rc', 'rc2', 'rlb', 'grade', 'chapter'];

const idx = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const slim = idx.map((o) => {
  const r = {};
  for (const k of KEEP) {
    const val = o[k];
    if (val === undefined || val === null || val === '') continue;
    if (Array.isArray(val) && val.length === 0) continue;
    r[k] = val;
  }
  return r;
});
fs.writeFileSync(OUT, JSON.stringify(slim));
// 同时输出 .js 版本：Cloudflare 默认只缓存静态扩展名（.js 在内、.json 不在），
// 用 <script src> 加载才能进边缘缓存，否则每个访客都要从家里宽带拉 1.8MB。
fs.writeFileSync(OUT.replace(/\.json$/, '.js'), 'window.__IDX__=' + JSON.stringify(slim) + ';');
const a = fs.statSync(SRC).size;
const b = fs.statSync(OUT).size;
console.log(`原 ${(a / 1048576).toFixed(2)} MB → 精简 ${(b / 1048576).toFixed(2)} MB（${idx.length} 条）`);
