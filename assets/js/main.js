// 首頁：依 data/shops.js 產生篩選列、卡片與地圖標記。不需要手動修改。
(function () {
  var F = window.Food;
  var SITE = window.SITE;
  var SHOPS = window.SHOPS || [];

  F.showProblems(F.validate(SHOPS));

  // ---- 網站標題 ----
  document.title = SITE.title + "｜" + SITE.area + "美食地圖";
  document.querySelector("[data-site=title]").textContent = SITE.title;
  document.querySelector("[data-site=subtitle]").textContent = SITE.subtitle;
  document.querySelector("[data-site=area]").textContent = SITE.area;
  document.querySelector("[data-site=author]").textContent = SITE.author;

  // ---- 篩選狀態 ----
  // time：any 不限、now 現在有開、pick 自選時間（用 pickDay、pickMin）
  var state = { status: "全部", time: "any", pickDay: 0, pickMin: 0, category: "全部", price: "全部", tags: [] };

  // 目前用哪個時間判斷有沒有開：自選時間，或台灣現在的時間
  function whenMin() {
    return state.time === "pick" ? state.pickDay * F.DAY + state.pickMin : F.taipeiNow();
  }

  function whenText() {
    return state.time === "pick" ? F.shortDate(F.dateNumber(whenMin())) + F.toTime(state.pickMin) : "現在";
  }

  function openLine(s) { return F.openLine(s, whenMin(), state.time !== "pick"); }

  function matches(s) {
    if (state.time !== "any" && !F.openAt(s, whenMin()).open) return false;
    if (state.status !== "全部" && s.status !== state.status) return false;
    if (state.category !== "全部" && s.category !== state.category) return false;
    if (state.price !== "全部" && s.price !== state.price) return false;
    for (var i = 0; i < state.tags.length; i++) {
      if ((s.tags || []).indexOf(state.tags[i]) === -1) return false;
    }
    return true;
  }

  // ---- 篩選按鈕（只列出資料中真的有用到的值）----
  function countBy(getter) {
    var c = {};
    SHOPS.forEach(function (s) {
      [].concat(getter(s)).forEach(function (v) { c[v] = (c[v] || 0) + 1; });
    });
    return c;
  }

  function chip(group, value, label, pressed) {
    return '<button type="button" class="chip" data-group="' + group + '" data-value="' +
      F.esc(value) + '" aria-pressed="' + pressed + '">' + label + "</button>";
  }

  function renderFilters() {
    var catCount = countBy(function (s) { return s.category; });
    var tagCount = countBy(function (s) { return s.tags || []; });
    var priceCount = countBy(function (s) { return s.price; });
    var statusCount = countBy(function (s) { return s.status; });

    var statuses = chip("status", "全部", "都看看", state.status === "全部");
    window.STATUSES.forEach(function (st) {
      statuses += chip("status", st, st + " <small>" + (statusCount[st] || 0) + "</small>", state.status === st);
    });

    var cats = chip("category", "全部", "全部 <small>" + SHOPS.length + "</small>", state.category === "全部");
    Object.keys(window.CATEGORIES).forEach(function (c) {
      if (catCount[c]) cats += chip("category", c, window.CATEGORIES[c] + " " + c + " <small>" + catCount[c] + "</small>", state.category === c);
    });

    var prices = chip("price", "全部", "不限", state.price === "全部");
    Object.keys(window.PRICES).forEach(function (p) {
      if (priceCount[p]) prices += chip("price", p, p + ' <small>' + window.PRICES[p] + "</small>", state.price === p);
    });

    var tags = "";
    window.TAGS.forEach(function (t) {
      if (tagCount[t]) tags += chip("tag", t, "#" + t, state.tags.indexOf(t) !== -1);
    });

    var times = chip("time", "any", "不限", state.time === "any") +
      chip("time", "now", "現在有開", state.time === "now") +
      chip("time", "pick", "自選時間", state.time === "pick");

    document.getElementById("filter-status").innerHTML = statuses;
    document.getElementById("filter-time").innerHTML = times;
    document.getElementById("filter-when").hidden = state.time !== "pick";
    document.getElementById("filter-time-note").hidden = state.time === "any";
    document.getElementById("filter-category").innerHTML = cats;
    document.getElementById("filter-price").innerHTML = prices;
    document.getElementById("filter-tags").innerHTML = tags || '<span class="muted">（還沒有標籤）</span>';
  }

  document.querySelector(".filters").addEventListener("click", function (e) {
    var btn = e.target.closest(".chip");
    if (!btn) return;
    var group = btn.dataset.group, value = btn.dataset.value;
    if (group === "tag") {
      var i = state.tags.indexOf(value);
      if (i === -1) state.tags.push(value); else state.tags.splice(i, 1);
    } else {
      if (group === "time" && value === "pick" && state.time !== "pick") startPicking();
      state[group] = value;
    }
    renderFilters();
    renderCards();
    // 按鈕重畫後把焦點放回同一顆，用鍵盤操作才不會跳掉
    document.querySelectorAll(".filters .chip").forEach(function (el) {
      if (el.dataset.group === group && el.dataset.value === value) el.focus({ preventScroll: true });
    });
  });

  // ---- 自選時間 ----
  var daySelect = document.getElementById("when-day"), timeInput = document.getElementById("when-time");
  daySelect.innerHTML = F.DAYS.map(function (d, i) { return '<option value="' + i + '">週' + d + "</option>"; }).join("");

  // 第一次按「自選時間」時，從現在的時間開始調
  function startPicking() {
    if (!timeInput.value) {
      var now = F.taipeiNow();
      state.pickDay = Math.floor(now / F.DAY);
      state.pickMin = now % F.DAY;
    }
    daySelect.value = String(state.pickDay);
    timeInput.value = F.toTime(state.pickMin);
  }

  function changeWhen() {
    var min = F.toMin(timeInput.value);
    if (isNaN(min)) { timeInput.value = F.toTime(state.pickMin); return; }
    state.pickDay = Number(daySelect.value);
    state.pickMin = min;
    renderCards();
  }
  daySelect.addEventListener("change", changeWhen);
  timeInput.addEventListener("change", changeWhen);

  // ---- 卡片 ----
  function card(s) {
    var photo = s.photo
      ? '<img src="' + F.esc(s.photo) + '" alt="' + F.esc(s.name) + '" loading="lazy">'
      : F.sticker(s.category, "big");
    return '' +
      '<article class="card" id="card-' + s.slug + '">' +
        '<div class="card__photo">' + photo + F.statusBadge(s.status) + "</div>" +
        '<div class="card__body">' +
          '<div class="card__meta">' +
            '<span class="cat-label">' + F.sticker(s.category) + F.esc(s.category) + "</span>" +
            F.priceStamp(s.price) +
          "</div>" +
          '<h3 class="card__name" id="name-' + s.slug + '"><a href="shops/' + s.slug + '.html">' + F.esc(s.name) + "</a></h3>" +
          '<p class="card__open" data-open="' + s.slug + '">' + openLine(s) + "</p>" +
          '<p class="card__line">「' + F.esc(s.oneLiner) + "」</p>" +
          '<ul class="must">' + s.must.map(function (m) { return "<li>" + F.esc(m) + "</li>"; }).join("") + "</ul>" +
          '<p class="card__addr">📍 ' + F.esc(s.address) + "</p>" +
          '<p class="tags">' + (s.tags || []).map(function (t) { return "#" + F.esc(t); }).join(" ") + "</p>" +
          '<div class="card__actions">' +
            '<button type="button" class="btn btn--route" data-route-add="' + s.slug + '" aria-describedby="name-' + s.slug + '" aria-pressed="false">＋ 加入路線</button>' +
            '<button type="button" class="btn" data-locate="' + s.slug + '">在地圖上看</button>' +
            '<a class="btn btn--ink" href="shops/' + s.slug + '.html">' + (s.status === "吃過" ? "看心得 →" : "看詳情 →") + "</a>" +
          "</div>" +
        "</div>" +
      "</article>";
  }

  var shown = "";   // 目前列出哪些店，用來判斷時間過了要不要重畫

  function renderCards() {
    var list = SHOPS.filter(matches);
    var grid = document.getElementById("cards");
    shown = list.map(function (s) { return s.slug; }).join();
    grid.innerHTML = list.length
      ? list.map(card).join("")
      : '<p class="empty">' + (state.time === "any"
          ? "沒有符合條件的店，換個條件試試看。"
          : F.esc(whenText()) + " 沒有符合條件又開著的店，換個時間或放寬條件試試看。") + "</p>";
    document.getElementById("result-count").textContent =
      "共 " + list.length + " 家" + (state.time === "any" ? "" : "（" + whenText() + (state.time === "pick" ? " " : "") + "有開）");
    syncMarkers();
    route.syncButtons();
  }

  // 地圖只留下列出來的店，加上路線裡的店
  function syncMarkers() {
    var slugs = shown.split(",");
    Object.keys(markers).forEach(function (slug) {
      if (slugs.indexOf(slug) !== -1 || route.has(slug)) markers[slug].addTo(map); else markers[slug].remove();
    });
  }

  // 時間一直在走：更新「現在有開」的字，有店剛開門或打烊才重畫卡片
  function tick() {
    // AI 推薦裡的「現在有開」不受下面的篩選影響，一律更新
    document.querySelectorAll("[data-open-now]").forEach(function (el) {
      var s = SHOPS.filter(function (x) { return x.slug === el.dataset.openNow; })[0];
      var html = F.openLine(s, F.taipeiNow(), true);
      if (el.innerHTML !== html) el.innerHTML = html;
    });
    if (state.time === "pick") return;
    if (state.time === "now" && SHOPS.filter(matches).map(function (s) { return s.slug; }).join() !== shown) {
      renderCards();
      return;
    }
    document.querySelectorAll("[data-open]").forEach(function (el) {
      var s = SHOPS.filter(function (x) { return x.slug === el.dataset.open; })[0];
      var html = openLine(s);
      if (el.innerHTML !== html) el.innerHTML = html;
    });
  }
  setInterval(tick, 30000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) tick(); });

  // ---- 地圖 ----
  var map = window.L.map("map", { scrollWheelZoom: false }).setView(SITE.center, SITE.zoom);
  F.addTiles(map);
  var markers = {};
  SHOPS.forEach(function (s) {
    if (typeof s.lat !== "number" || typeof s.lng !== "number") return;
    markers[s.slug] = window.L.marker([s.lat, s.lng], { icon: F.pinIcon(s), title: s.name })
      .bindPopup('<strong>' + F.esc(s.name) + '</strong><br>' + F.esc(s.must[0] || "") +
                 '<br><a href="shops/' + s.slug + '.html">' + (s.status === "吃過" ? "看心得 →" : "看詳情 →") + "</a>");
    markers[s.slug].on("click", function () {
      var el = document.getElementById("card-" + s.slug);
      if (el) { el.classList.add("is-flash"); setTimeout(function () { el.classList.remove("is-flash"); }, 1200); }
    });
  });
  var points = SHOPS.filter(function (s) { return markers[s.slug]; }).map(function (s) { return [s.lat, s.lng]; });
  if (points.length > 1) map.fitBounds(points, { padding: [40, 40] });
  else if (points.length === 1) map.setView(points[0], 16);

  // ---- 一日路線 ----
  var route = window.FoodRoute.createPanel({
    shops: SHOPS.filter(function (s) { return markers[s.slug]; }),
    map: map,
    markers: markers,
    getWhen: function () {
      if (state.time === "any") return null;
      var t = whenMin();
      return { day: Math.floor(t / F.DAY), start: t % F.DAY };
    },
    onChange: function () { syncMarkers(); }
  });

  // 卡片和 AI 推薦上的按鈕
  function onShopClick(e) {
    var add = e.target.closest("[data-route-add]");
    if (add) {
      // 路線區塊在上面，加店後會變高，把捲動位置補回來，按鈕才不會跑掉
      var before = add.getBoundingClientRect().top;
      route.toggle(add.dataset.routeAdd);
      window.scrollBy(0, add.getBoundingClientRect().top - before);
      return;
    }
    var btn = e.target.closest("[data-locate]");
    if (!btn) return;
    var m = markers[btn.dataset.locate];
    if (!m) return;
    m.addTo(map);   // AI 推薦的店可能被篩選條件藏起來了
    document.getElementById("map").scrollIntoView({ behavior: "smooth", block: "center" });
    map.flyTo(m.getLatLng(), 17, { duration: 0.8 });
    m.openPopup();
  }
  document.getElementById("cards").addEventListener("click", onShopClick);
  document.getElementById("ask").addEventListener("click", onShopClick);

  // ---- AI 美食助理 ----
  window.FoodAsk.createBox({ shops: SHOPS, route: route });

  renderFilters();
  renderCards();
  route.render();
})();
