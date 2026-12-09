/* audio/player.js — 「系统汉字」拼音读音播放器
 *
 * 页面里凡是 <a class="pya" href="/audio/xxx.mp3">拼音</a>，点一下就地播放；
 * 浏览器没有 JS 或播放失败时，它仍是一条普通链接，直接打开那个音频文件。
 * 同一时刻只播一个音；正在播的那条再点一次即停。
 */
(function () {
  var au = null, cur = null;

  function clear() {
    if (cur) cur.classList.remove('playing');
    cur = null;
  }

  function stop() {
    if (au) {
      try { au.pause(); au.currentTime = 0; } catch (e) { /* 还没准备好，忽略 */ }
    }
    clear();
  }

  function player() {
    if (au) return au;
    au = new Audio();
    au.preload = 'auto';
    au.addEventListener('ended', clear);
    au.addEventListener('error', function () {
      var a = cur;
      stop();
      if (a) location.href = a.getAttribute('href'); // 音频坏了就退回直接打开文件
    });
    return au;
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    var a = t && t.closest ? t.closest('a.pya') : null;
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href) return;
    e.preventDefault();
    var p = player();
    if (cur === a && !p.paused) { stop(); return; } // 再点一次：停
    stop();
    cur = a;
    a.classList.add('playing');
    p.src = href;
    var r = p.play();
    if (r && r.catch) r.catch(function () { clear(); location.href = href; });
  }, false);

  addEventListener('pagehide', stop);
})();
