// Applied before first paint to avoid a light/dark flash.
(function () {
  try {
    // One-time move of saved settings and drafts from the old name ("asmin:") to "opsly:".
    for (var i = localStorage.length - 1; i >= 0; i -= 1) {
      var k = localStorage.key(i);
      if (k && k.indexOf('asmin:') === 0) {
        var nk = 'opsly:' + k.slice(6);
        if (localStorage.getItem(nk) === null) localStorage.setItem(nk, localStorage.getItem(k));
        localStorage.removeItem(k);
      }
    }
    var pref = localStorage.getItem('opsly:theme') || 'system';
    var dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch (e) { document.documentElement.dataset.theme = 'light'; }
})();
