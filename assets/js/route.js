// 一日路線：挑 2–5 家店，排出抵達時有開、又最順路的順序（規則見 CLAUDE.md §8、§10）。
(function () {
  var F = window.Food;
  var CFG = window.ROUTE;

  // ---------- 一、計算（不碰畫面，方便單獨測試）----------

  // 兩家店的步行距離（公尺）：直線距離 × detour 估算
  function walkMeters(a, b) {
    var rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var h = Math.pow(Math.sin(dLat / 2), 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.pow(Math.sin(dLng / 2), 2);
    return 2 * 6371000 * Math.asin(Math.sqrt(h)) * CFG.detour;
  }

  function walkMinutes(meters) { return Math.ceil(meters / CFG.metersPerMin); }

  // 從 items 取 size 個的所有排列。最多 5 家＝120 種，全部試過就能找到最好的。
  function permutations(items, size) {
    if (size === 0) return [[]];
    var out = [];
    items.forEach(function (item, i) {
      var rest = items.slice(0, i).concat(items.slice(i + 1));
      permutations(rest, size - 1).forEach(function (tail) { out.push([item].concat(tail)); });
    });
    return out;
  }

  // 抵達時還沒開，但 maxWait 分鐘內會開，就等到開門。
  function arrive(shop, at) {
    var info = F.openAt(shop, at), wait = 0;
    if (!info.open && info.next && info.next.wait <= CFG.maxWait) {
      wait = info.next.wait;
      info = F.openAt(shop, at + wait);
    }
    return { at: at + wait, wait: wait, info: info };
  }

  // 一路吃過去：從 start 出發，每家停留 stay 分鐘
  function simulateWalk(order, start, stay) {
    var t = start, prev = null;
    return order.map(function (shop) {
      var meters = prev ? walkMeters(prev, shop) : 0;
      t += walkMinutes(meters);
      var a = arrive(shop, t);
      t = a.info.open ? a.at + stay : t;
      prev = shop;
      return { shop: shop, meters: meters, minutes: walkMinutes(meters), at: a.at, wait: a.wait, info: a.info, leave: t };
    });
  }

  // 分早中晚吃：每家店配一個時段，時間由 MEALS 決定
  function simulateMeals(shops, slots, dayStart, from) {
    var pairs = shops.map(function (shop, i) { return { shop: shop, slot: slots[i] }; });
    pairs.sort(function (a, b) { return F.toMin(a.slot.time) - F.toMin(b.slot.time); });
    return pairs.map(function (p, i) {
      var meters = i ? walkMeters(pairs[i - 1].shop, p.shop) : 0;
      var a = arrive(p.shop, dayStart + Math.max(F.toMin(p.slot.time), from));
      return {
        shop: p.shop, slot: p.slot, meters: meters, minutes: walkMinutes(meters),
        at: a.at, wait: a.wait, info: a.info, misfit: p.slot.fits.indexOf(p.shop.category) === -1
      };
    });
  }

  function sum(list, key) { return list.reduce(function (n, x) { return n + (x[key] || 0); }, 0); }

  // 比較兩種排法，數字小的好。依序比：沒開的家數、時段不合的家數、
  // 沒開的店排得多前面（越後面越好）、走路加等待的時間。
  function costOf(stops) {
    return [
      stops.filter(function (s) { return !s.info.open; }).length,
      stops.filter(function (s) { return s.misfit; }).length,
      stops.reduce(function (n, s, i) { return n + (s.info.open ? 0 : stops.length - i); }, 0),
      sum(stops, "meters") / CFG.metersPerMin + sum(stops, "wait")
    ];
  }

  function isBetter(a, b) {
    for (var i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-9) return a[i] < b[i];
    return false;
  }

  // opts：mode "walk" 或 "meals"、day 0–6、start 出發時間（當天第幾分鐘）、stay 每家停留幾分鐘
  function plan(shops, opts) {
    var dayStart = opts.day * F.DAY;
    // slots：只排這些時段（AI 助理用），這時 start 是最早幾點能到；沒給或不夠放就用全部時段
    var slots = window.MEALS.filter(function (m) { return (opts.slots || []).indexOf(m.name) !== -1; });
    var limited = slots.length >= shops.length;
    var tries = opts.mode === "meals"
      ? permutations(limited ? slots : window.MEALS, shops.length).map(function (s) { return simulateMeals(shops, s, dayStart, limited ? opts.start : 0); })
      : permutations(shops, shops.length).map(function (order) { return simulateWalk(order, dayStart + opts.start, opts.stay); });
    var best = null, bestCost = null;
    tries.forEach(function (stops) {
      var cost = costOf(stops);
      if (!best || isBetter(cost, bestCost)) { best = stops; bestCost = cost; }
    });
    return {
      stops: best, closed: bestCost[0],
      meters: sum(best, "meters"), minutes: sum(best, "minutes"), dayStart: dayStart
    };
  }

  function directionsLink(stops) {
    var point = function (s) { return s.shop.lat + "," + s.shop.lng; };
    var middle = stops.slice(1, -1).map(point);
    return "https://www.google.com/maps/dir/?api=1&travelmode=walking" +
      "&origin=" + encodeURIComponent(point(stops[0])) +
      "&destination=" + encodeURIComponent(point(stops[stops.length - 1])) +
      (middle.length ? "&waypoints=" + encodeURIComponent(middle.join("|")) : "");
  }

  // ---------- 二、畫面 ----------

  // ctx：shops、map、markers、getWhen()（首頁篩選用的時間，選「不限」時回傳 null）、onChange()
  function createPanel(ctx) {
    var $ = function (id) { return document.getElementById(id); };
    var picked = [];          // 已選店家的 slug，照加入順序
    var opts = { mode: "walk", day: 0, start: 600, stay: 40, slots: [] };
    var STAYS = [20, 40, 60, 90];
    var line = null;
    var bySlug = {};
    ctx.shops.forEach(function (s) { bySlug[s.slug] = s; });

    // 沒有指定時間時的預設出發時間
    function defaultWhen() {
      var now = F.taipeiNow(), day = Math.floor(now / F.DAY), min = now % F.DAY;
      min = Math.ceil(min / 10) * 10;
      if (min < 8 * 60) min = 8 * 60;                          // 太早就從早上 8 點開始
      if (min > 20 * 60) { day = (day + 1) % 7; min = 10 * 60; } // 太晚就排隔天
      return { day: day, start: min };
    }

    // 只在加入第一家店時帶入一次時間，之後都由使用者決定，不會自己變
    function startWhen() {
      var when = ctx.getWhen() || defaultWhen();
      opts.day = when.day;
      opts.start = when.start;
    }

    function distanceText(m) {
      return m >= 950 ? (m / 1000).toFixed(1) + " 公里" : Math.max(50, Math.round(m / 50) * 50) + " 公尺";
    }

    function stopText(stop, dayStart) {
      var time = (stop.at - dayStart >= F.DAY ? "隔天 " : "") + F.toTime(stop.at);
      if (!stop.info.open) {
        var text = F.openText(stop.shop, stop.at, false).split("沒開・").pop();
        // 已經過了午夜，「隔天」會跟前面的「隔天」搞混，改寫成星期幾
        if (stop.at - dayStart >= F.DAY && stop.info.next) {
          text = text.replace("隔天", "週" + F.DAYS[Math.floor(stop.info.next.at / F.DAY) % 7]);
        }
        return time + " 抵達時沒開・" + text;
      }
      return time + (stop.wait && !stop.slot ? " 開門，會早到 " + stop.wait + " 分鐘" : " 抵達") + "・" +
        F.soonText(stop.info) +
        (stop.info.isLastOrder ? stop.info.until + " 最後點餐" : "開到 " + stop.info.until);
    }

    function stopItem(stop, i, dayStart) {
      var s = stop.shop, confirm = (s.open || {}).confirm;
      return '<li class="stop' + (stop.info.open ? "" : " stop--closed") + '">' +
        (i ? '<p class="stop__leg">↓ 步行約 ' + stop.minutes + " 分鐘（" + distanceText(stop.meters) + "）</p>" : "") +
        '<div class="stop__main">' +
          '<span class="stop__no">' + (i + 1) + "</span>" +
          '<div class="stop__body">' +
            '<a class="stop__name" href="shops/' + s.slug + '.html">' + F.esc(s.name) + "</a> " +
            '<span class="muted">' + (stop.slot ? stop.slot.name + "・" : "") + F.esc(s.category) + " " + F.esc(s.price) + "</span>" +
            '<span class="stop__time">' + F.esc(stopText(stop, dayStart)) + "</span>" +
            (confirm ? '<span class="stop__time muted">' + F.esc(confirm) + "，出發前請確認</span>" : "") +
          "</div>" +
          '<button type="button" class="btn" data-route-remove="' + s.slug + '" aria-label="從路線移除' + F.esc(s.name) + '">移除</button>' +
        "</div></li>";
    }

    function summary(result) {
      var html = "<b>" + result.stops.length + " 家，步行約 " + distanceText(result.meters) + "、" + result.minutes + " 分鐘。</b>";
      if (result.closed) {
        html += ' <span class="route__warn">有 ' + result.closed + " 家抵達時沒開，換個時間或拿掉它會更順。</span>";
        var other = opts.mode === "walk" ? "meals" : "walk";
        if (plan(shopsOf(picked), { mode: other, day: opts.day, start: opts.start, stay: opts.stay }).closed < result.closed) {
          html += " 也可以改用「" + (other === "meals" ? "分早中晚吃" : "一路吃過去") + "」，開著的店比較多。";
        }
      }
      var now = F.taipeiNow();
      if (result.stops.some(function (s) { return s.at < now - 30; }) && opts.day === Math.floor(now / F.DAY)) {
        html += " 今天有些時段已經過了，可以改排別天。";
      }
      return html + '<br><a href="' + F.esc(directionsLink(result.stops)) + '" target="_blank" rel="noopener">在 Google 地圖看實際走法 ↗</a>' +
        '<br><small>步行時間用直線距離的 ' + CFG.detour + " 倍估算，排隊時間沒有算進去。國定假日和臨時公休請看店家公告。</small>";
    }

    function shopsOf(slugs) { return slugs.map(function (slug) { return bySlug[slug]; }); }

    function drawMap(stops) {
      if (line) { line.remove(); line = null; }
      ctx.map.getContainer().classList.toggle("has-route", stops.length > 1);
      Object.keys(ctx.markers).forEach(function (slug) {
        var order = stops.map(function (s) { return s.shop.slug; }).indexOf(slug) + 1;
        ctx.markers[slug].setIcon(F.pinIcon(bySlug[slug], order));
        ctx.markers[slug].setZIndexOffset(order ? 1000 : 0);
        if (order) ctx.markers[slug].addTo(ctx.map);
      });
      if (stops.length < 2) return;
      var points = stops.map(function (s) { return [s.shop.lat, s.shop.lng]; });
      line = window.L.polyline(points, { className: "route-line", interactive: false }).addTo(ctx.map);
      ctx.map.fitBounds(line.getBounds(), { padding: [50, 50], maxZoom: 17, animate: false });
    }

    function syncButtons() {
      var full = picked.length >= CFG.max;
      document.querySelectorAll("[data-route-add]").forEach(function (btn) {
        var on = picked.indexOf(btn.dataset.routeAdd) !== -1;
        btn.setAttribute("aria-pressed", on);
        btn.disabled = full && !on;
        btn.textContent = on ? "✓ 在路線裡" : full ? "路線滿了" : "＋ 加入路線";
      });
      // AI 推薦的「排成路線」會蓋掉原本的路線，有路線時才提醒
      document.querySelectorAll("[data-route-replace]").forEach(function (el) { el.hidden = !picked.length; });
    }

    // 網址記下店家和設定，看完詳細頁回來不會不見，也可以直接傳給朋友
    function syncHash() {
      var hash = !picked.length ? "" : "#route=" + picked.join(",") + "&mode=" + opts.mode + "&day=" + opts.day +
        "&start=" + F.toTime(opts.start).replace(":", "") + "&stay=" + opts.stay +
        (opts.slots.length ? "&slots=" + window.MEALS.map(function (m, i) { return opts.slots.indexOf(m.name) === -1 ? "" : i; }).join("") : "");
      if (location.hash === hash) return;
      try { history.replaceState(null, "", location.pathname + location.search + hash); } catch (e) {}
    }

    function render() {
      $("route-day").value = String(opts.day);
      $("route-start").value = F.toTime(opts.start);
      $("route-stay").value = String(opts.stay);
      var result = picked.length ? plan(shopsOf(picked), opts) : null;
      var stops = picked.length > 1 ? result.stops : [];
      $("route-count").textContent = picked.length ? "已選 " + picked.length + "／" + CFG.max + " 家" : "";
      $("route-clear").hidden = !picked.length;
      $("route-options").hidden = picked.length < 2;
      $("route-start-field").hidden = $("route-stay-field").hidden = opts.mode === "meals";
      document.querySelectorAll("[data-route-mode]").forEach(function (btn) {
        btn.setAttribute("aria-pressed", btn.dataset.routeMode === opts.mode);
      });
      $("route-list").innerHTML = picked.length > 1
        ? stops.map(function (s, i) { return stopItem(s, i, result.dayStart); }).join("")
        : "";
      $("route-sum").innerHTML = !picked.length
        ? "在店家卡片上按「＋ 加入路線」，選 2 到 " + CFG.max + " 家，就會排出順路又有開的走法。"
        : picked.length === 1
          ? "已加入 <b>" + F.esc(bySlug[picked[0]].name) + "</b>，再選 1 家就能排路線。"
          : summary(result);
      $("route-bar").textContent = "路線 " + picked.length + " 家・看路線";
      $("route-bar").hidden = !picked.length || panelVisible;
      drawMap(picked.length > 1 ? stops : shopsOf(picked).map(function (s) { return { shop: s }; }));
      syncButtons();
      syncHash();
    }

    function setPicked(next) {
      if (!picked.length && next.length) startWhen();
      if (next.length > picked.length) opts.slots = [];   // 自己加了店，就不限 AI 說的時段
      picked = next;
      render();
      ctx.onChange();
    }

    function toggle(slug) {
      if (!bySlug[slug]) return;
      var i = picked.indexOf(slug);
      if (i !== -1) setPicked(picked.filter(function (s) { return s !== slug; }));
      else if (picked.length < CFG.max) setPicked(picked.concat(slug));
    }

    // 一次放進好幾家，會取代原本的路線（AI 助理用）
    function set(slugs, next) {
      picked = slugs.filter(function (slug) { return bySlug[slug]; }).slice(0, CFG.max);
      opts.mode = next.mode;
      opts.day = next.day;
      opts.start = next.start;
      opts.slots = next.slots || [];
      render();
      ctx.onChange();
      show();
    }

    function show() {
      $("route").scrollIntoView({ behavior: "smooth", block: "start" });
      $("route-title").focus({ preventScroll: true });
    }

    // 從網址讀回店家和設定，寫錯或沒寫的就用預設值
    function readHash() {
      var q = new URLSearchParams(location.hash.slice(1));
      picked = (q.get("route") || "").split(",").filter(function (slug, i, all) {
        return bySlug[slug] && all.indexOf(slug) === i;
      }).slice(0, CFG.max);
      if (!picked.length) return;
      startWhen();
      opts.slots = window.MEALS.filter(function (m, i) { return (q.get("slots") || "").indexOf(i) !== -1; }).map(function (m) { return m.name; });
      var start = F.toMin((q.get("start") || "").replace(/^(\d\d)(\d\d)$/, "$1:$2"));
      if (q.get("mode") === "meals" || q.get("mode") === "walk") opts.mode = q.get("mode");
      if (/^[0-6]$/.test(q.get("day") || "")) opts.day = Number(q.get("day"));
      if (!isNaN(start)) opts.start = start;
      if (STAYS.indexOf(Number(q.get("stay"))) !== -1) opts.stay = Number(q.get("stay"));
    }

    // ---- 事件 ----
    $("route-day").innerHTML = F.DAYS.map(function (d, i) { return '<option value="' + i + '">週' + d + "</option>"; }).join("");
    $("route").addEventListener("click", function (e) {
      var mode = e.target.closest("[data-route-mode]"), remove = e.target.closest("[data-route-remove]");
      if (mode) { opts.mode = mode.dataset.routeMode; render(); }
      if (remove) { toggle(remove.dataset.routeRemove); $("route-title").focus(); }
    });
    $("route-clear").addEventListener("click", function () { setPicked([]); $("route-title").focus(); });
    $("route-day").addEventListener("change", function () { opts.day = Number(this.value); render(); });
    $("route-start").addEventListener("change", function () {
      var min = F.toMin(this.value);
      if (isNaN(min)) { this.value = F.toTime(opts.start); return; }
      opts.start = min; opts.slots = []; render();
    });
    $("route-stay").innerHTML = STAYS.map(function (n) { return '<option value="' + n + '">' + n + " 分鐘</option>"; }).join("");
    $("route-stay").addEventListener("change", function () { opts.stay = Number(this.value); render(); });
    $("route-bar").addEventListener("click", show);
    window.addEventListener("hashchange", function () { readHash(); render(); ctx.onChange(); });
    // 去詳細頁時把路線一起帶過去，按「← 回地圖」才接得回來（shop-page.js 會用到）。
    // 用捕獲階段（true），因為地圖的彈出視窗會擋住一般的點擊事件。
    // auxclick 是滑鼠中鍵；設定 hash 後 href 會變成完整網址，所以用「包含」來找連結。
    ["click", "auxclick"].forEach(function (type) {
      document.addEventListener(type, function (e) {
        var link = e.target.closest && e.target.closest('a[href*="shops/"]');
        if (link) link.hash = location.hash;
      }, true);
    });

    // 路線區塊不在畫面上時，才顯示下方的小按鈕
    var panelVisible = true;
    if (window.IntersectionObserver) {
      new IntersectionObserver(function (entries) {
        panelVisible = entries[entries.length - 1].isIntersecting;
        $("route-bar").hidden = !picked.length || panelVisible;
      }).observe($("route"));
    }

    readHash();
    return {
      render: render, toggle: toggle, set: set, syncButtons: syncButtons,
      has: function (slug) { return picked.indexOf(slug) !== -1; }
    };
  }

  window.FoodRoute = { plan: plan, walkMeters: walkMeters, directionsLink: directionsLink, createPanel: createPanel };
})();
