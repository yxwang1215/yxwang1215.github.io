// Adds "教程" links to knowledge-tree nodes on /interview/, pointing at /interview/learn/ sections.
(function () {
  var el = document.getElementById("iv-learn-map");
  if (!el) return;
  var map;
  try { map = JSON.parse(el.textContent); } catch (e) { return; }
  var norm = function (s) { return String(s || "").replace(/[`\s]/g, "").replace(/（/g, "(").replace(/）/g, ")"); };
  var ownText = function (li) {
    var s = "";
    li.childNodes.forEach(function (n) {
      if (n.nodeType === 1 && (n.tagName === "UL" || n.tagName === "OL" || n.classList.contains("iv-tl"))) return;
      s += n.textContent;
    });
    return norm(s);
  };
  var tag = function (li, href, label) {
    var a = document.createElement("a");
    a.className = "iv-tl";
    a.href = href;
    a.textContent = label;
    a.title = "打开图文教程";
    var sub = li.querySelector(":scope > ul, :scope > ol");
    li.insertBefore(a, sub || null);
  };
  var byDir = {};
  map.forEach(function (t) { (byDir[t.dir] = byDir[t.dir] || []).push(t); });
  Object.keys(byDir).forEach(function (dir) {
    var tree = document.querySelector('[data-iv-tree="' + dir + '"]');
    if (!tree) return;
    var tops = tree.querySelectorAll(":scope > ul > li");
    tops.forEach(function (li) {
      var key = ownText(li);
      var tut = byDir[dir].filter(function (t) { return norm(t.node) === key; })[0];
      if (!tut) return;
      tag(li, tut.url, "📖 教程");
      var secs = {};
      (tut.sections || []).forEach(function (x) { secs[norm(x.t)] = x.id; });
      li.querySelectorAll(":scope > ul > li").forEach(function (sub) {
        var id = secs[ownText(sub)];
        if (id) tag(sub, tut.url + "#" + id, "教程");
      });
    });
  });
})();
