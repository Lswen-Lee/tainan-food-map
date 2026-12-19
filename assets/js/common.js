// 首頁與詳細頁共用的小工具。
(function () {
  var REQUIRED = ["slug", "name", "category", "price", "address", "lat", "lng",
                  "open", "must", "oneLiner", "status"];

  function esc(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // ---- 營業時間（open 欄位，格式見 CLAUDE.md §5）----
  // 時間一律換算成「這一週的第幾分鐘」：週日 00:00 是 0，週一 00:00 是 1440。
  var DAYS = ["日", "一", "二", "三", "四", "五", "六"];
  var DAY = 1440, WEEK = 7 * DAY;
  var TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

  function toMin(text) {
    if (!TIME_RE.test(text)) return NaN;
    return Number(text.slice(0, 2)) * 60 + Number(text.slice(3));
  }

  function toTime(min) {
    var m = ((min % DAY) + DAY) % DAY;
    return ("0" + Math.floor(m / 60)).slice(-2) + ":" + ("0" + (m % 60)).slice(-2);
  }

  // 不管訪客的電腦在哪個時區，都用台灣時間（UTC+8，沒有日光節約時間）。
  // 回傳從 1970-01-01 算起的第幾分鐘；那天是週四，所以星期幾是 (天數 + 4) % 7。
  function taipeiMinutes() { return Math.floor(Date.now() / 60000) + 8 * 60; }

  function taipeiNow() { return (taipeiMinutes() + 4 * DAY) % WEEK; }

  // 這一週的某個時間，實際是哪一天（回傳從 1970-01-01 算起的第幾天）。
  // 今天以前的星期幾，指的是下一次，例如週六說的「週日」就是明天。
  function dateNumber(weekMin) {
    var today = Math.floor(taipeiMinutes() / DAY), todayDay = (today + 4) % 7;
    var day = Math.floor(weekMin / DAY);
    return today - todayDay + day + (day < todayDay ? 7 : 0);
  }

  function toDate(number) { return new Date(number * 86400000).toISOString().slice(0, 10); }

  function daysBetween(from, to) { return Math.floor(to / DAY) - Math.floor(from / DAY); }

  // 例如「1/20（三）」
  function shortDate(number) {
    var d = toDate(number).split("-");
    return Number(d[1]) + "/" + Number(d[2]) + "（" + DAYS[(number + 4) % 7] + "）";
  }

  // 這一天有沒有在公告的店休期間（open.off）裡
  function offOn(shop, number) {
    var list = (shop.open || {}).off;
    if (!list || !list.length) return null;
    var date = toDate(number);
    return list.filter(function (x) {
      return x.from <= date && (!x.to || date <= x.to);
    })[0] || null;
  }

  // 某一天的營業時段。to 可能超過 1440，代表開到隔天凌晨；last 是還能點餐的最後時間。
  function segmentsOf(shop, day) {
    var o = shop.open || {}, name = DAYS[day];
    if ((o.closed || []).indexOf(name) !== -1) return [];
    return ((o.except && o.except[name]) || o.daily || []).map(function (seg) {
      var ends = String(seg).split("-"), from = toMin(ends[0]), to = toMin(ends[1]);
      if (to <= from) to += DAY;
      var last = to;
      if (o.lastOrder) {
        var limit = toMin(o.lastOrder);
        if (limit < from) limit += DAY;
        if (limit < to) last = limit;
      }
      return { from: from, to: to, last: last };
    }).filter(function (seg) { return seg.from >= 0 && seg.to > seg.from; });
  }

  // 這家店在某個時間能不能吃。過了最後點餐時間、或在公告的店休期間，都算不能吃。
  // 回傳 open、left（還剩幾分鐘）、until、isLastOrder、pastLastOrder、next（下次開門）、off（店休公告）。
  function openAt(shop, weekMin) {
    var t = ((weekMin % WEEK) + WEEK) % WEEK;
    var result = { open: false, pastLastOrder: false, next: null, off: null };
    var sunday = dateNumber(t) - Math.floor(t / DAY);   // 這一週的週日是哪一天
    for (var day = 0; day < 7; day++) {
      segmentsOf(shop, day).forEach(function (seg) {
        // 前後各多看一週，才接得上週六深夜到週日凌晨
        [-WEEK, 0, WEEK].forEach(function (shift) {
          if (offOn(shop, sunday + day + shift / DAY)) return;
          var from = day * DAY + shift + seg.from, last = day * DAY + shift + seg.last;
          if (t >= from && t < last) {
            result.open = true;
            result.left = last - t;
            result.until = toTime(last);
            result.isLastOrder = seg.last < seg.to;
          } else if (t >= last && t < day * DAY + shift + seg.to) {
            result.pastLastOrder = true;
          } else if (from > t && (!result.next || from - t < result.next.wait)) {
            result.next = { wait: from - t, at: from };
          }
        });
      });
    }
    if (!result.open) {
      // 當天就在店休，或接下來一週都不會開，把店休的原因找出來
      var date = sunday + Math.floor(t / DAY);
      var far = !result.next || daysBetween(t, result.next.at) >= 7;
      for (var i = 0; i < (far ? 7 : 1) && !result.off; i++) result.off = offOn(shop, date + i);
    }
    return result;
  }

  // 剩不到 30 分鐘時的提醒；還沒打烊、只是快停止點餐的要分清楚
  function soonText(info) {
    return info.left > 30 ? "" : info.isLastOrder ? "快停止點餐，" : "快打烊，";
  }

  // 「現在有開・到 19:30」「週六 15:00 沒開・隔天 08:30 開」
  function openText(shop, weekMin, isNow) {
    var info = openAt(shop, weekMin);
    var when = isNow ? "現在" : "週" + DAYS[Math.floor(weekMin / DAY) % 7] + " " + toTime(weekMin) + " ";
    if (info.open) {
      var end = info.isLastOrder ? info.until + " 最後點餐" : "到 " + info.until;
      return when + "有開・" + soonText(info) + end;
    }
    if (!info.next) return info.off ? when + "沒開・" + info.off.note : "營業時間未提供";
    var t = ((weekMin % WEEK) + WEEK) % WEEK;
    var days = daysBetween(t, info.next.at);
    var label = days >= 7 ? shortDate(dateNumber(t) + days)   // 一週以後的寫日期，才不會跟這週搞混
      : (days === 0 ? (isNow ? "今天" : "當天")
      : days === 1 ? (isNow ? "明天" : "隔天")
      : "週" + DAYS[Math.floor(info.next.at / DAY) % 7]) + " ";
    return when + "沒開・" + (info.off ? info.off.note + "，" : info.pastLastOrder ? "已過最後點餐，" : "") + label + toTime(info.next.at) + " 開";
  }

  function openLine(shop, weekMin, isNow) {
    var info = openAt(shop, weekMin);
    var kind = !info.open ? "no" : info.left <= 30 ? "soon" : "yes";
    var confirm = (shop.open || {}).confirm;
    return '<span class="open-line open-line--' + kind + '">' + esc(openText(shop, weekMin, isNow)) +
      (confirm ? "<small>" + esc(confirm) + "，出發前請確認</small>" : "") + "</span>";
  }

  // 由 open 產生給人看的營業時間，例如「11:00–23:00（22:00 最後點餐；週二公休）」
  function hoursText(shop) {
    var o = shop.open || {};
    var show = function (segs) { return segs.join("、").replace(/-/g, "–"); };
    var week = function (names) { return names.map(function (d) { return "週" + d; }).join("、"); };
    var closed = o.closed || [], notes = [], groups = {};
    if (o.lastOrder) notes.push(o.lastOrder + " 最後點餐");
    Object.keys(o.except || {}).forEach(function (d) {
      if (closed.indexOf(d) !== -1) return;
      var key = show(o.except[d]);
      (groups[key] = groups[key] || []).push(d);
    });
    Object.keys(groups).forEach(function (key) { notes.push(week(groups[key]) + " " + key); });
    if (closed.length) notes.push(week(closed) + "公休");
    else if (!o.confirm) notes.push("無固定公休");
    (o.off || []).forEach(function (x) {
      if (!x.to || x.to >= toDate(Math.floor(taipeiMinutes() / DAY))) notes.push(x.note);   // 已經過去的就不寫
    });
    if (o.confirm) notes.push(o.confirm);
    return show(o.daily || []) + (notes.length ? "（" + notes.join("；") + "）" : "");
  }

  // 檢查 open 欄位的寫法
  function validateOpen(o) {
    var out = [];
    if (typeof o !== "object" || Array.isArray(o)) return ["的 open 必須是 { daily, closed, … }"];
    var checkSegs = function (segs, where) {
      if (!Array.isArray(segs) || !segs.length) { out.push("的 open." + where + " 至少要有一個時段"); return; }
      segs.forEach(function (seg) {
        var ends = String(seg).split("-");
        if (ends.length !== 2 || isNaN(toMin(ends[0])) || isNaN(toMin(ends[1]))) {
          out.push("的 open." + where + "「" + seg + "」格式應為 HH:MM-HH:MM");
        }
      });
    };
    checkSegs(o.daily, "daily");
    if (!Array.isArray(o.closed)) out.push("的 open.closed 必須是陣列，沒有固定公休就寫 []");
    (Array.isArray(o.closed) ? o.closed : []).concat(Object.keys(o.except || {})).forEach(function (d) {
      if (DAYS.indexOf(d) === -1) out.push("的 open 裡「" + d + "」不是星期，只能寫 日一二三四五六");
    });
    Object.keys(o.except || {}).forEach(function (d) { checkSegs(o.except[d], "except." + d); });
    if (o.lastOrder !== undefined && isNaN(toMin(o.lastOrder))) out.push("的 open.lastOrder 格式應為 HH:MM");
    if (o.off !== undefined && !Array.isArray(o.off)) out.push("的 open.off 必須是陣列");
    (Array.isArray(o.off) ? o.off : []).forEach(function (x) {
      var isDate = function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)); };
      if (!isDate(x.from) || (x.to !== undefined && (!isDate(x.to) || x.to < x.from)) || !x.note) {
        out.push("的 open.off 格式應為 { from: \"YYYY-MM-DD\", to: \"YYYY-MM-DD\", note: \"說明\" }，還不知道何時恢復就省略 to");
      }
    });
    if (o.checked !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(o.checked)) out.push("的 open.checked 必須是查詢日期 YYYY-MM-DD");
    if (o.confirm !== undefined && (typeof o.confirm !== "string" || !o.confirm)) out.push("的 open.confirm 要用一句話說明原因");
    if (!out.length && o.lastOrder && !segmentsOf({ open: o }, DAYS.indexOf(DAYS.filter(function (d) {
      return o.closed.indexOf(d) === -1;
    })[0])).some(function (seg) { return seg.last < seg.to; })) {
      out.push("的 open.lastOrder「" + o.lastOrder + "」不在營業時段內");
    }
    Object.keys(o).forEach(function (key) {
      if (["daily", "closed", "except", "lastOrder", "confirm", "off", "checked"].indexOf(key) === -1) out.push("的 open 不認得欄位 " + key);
    });
    return out;
  }

  // 依 CLAUDE.md §5、§7、§8 檢查資料，回傳問題清單（中文）。
  function validate(shops) {
    var problems = [];
    var seen = {};
    shops.forEach(function (s, i) {
      var who = "第 " + (i + 1) + " 筆（" + (s.name || s.slug || "未命名") + "）";
      REQUIRED.forEach(function (key) {
        if (s[key] == null || s[key] === "" ||
            (Array.isArray(s[key]) && s[key].length === 0)) {
          problems.push(who + "缺少必填欄位 " + key);
        }
      });
      if (s.slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.slug)) {
        problems.push(who + "的 slug「" + s.slug + "」不符合命名規則（小寫英數＋連字號）");
      }
      if (s.slug && seen[s.slug]) problems.push(who + "的 slug「" + s.slug + "」重複了");
      seen[s.slug] = true;
      if (s.category && !window.CATEGORIES[s.category]) {
        problems.push(who + "的類別「" + s.category + "」不在詞彙表內");
      }
      (s.tags || []).forEach(function (t) {
        if (window.TAGS.indexOf(t) === -1) problems.push(who + "的標籤「" + t + "」不在詞彙表內");
      });
      if ((s.tags || []).length > 3) problems.push(who + "的標籤超過 3 個");
      if (s.price && !window.PRICES[s.price]) problems.push(who + "的價位「" + s.price + "」不是 $、$$、$$$");
      if (s.must && s.must.length > 3) problems.push(who + "的推薦品項超過 3 樣");
      if (typeof s.lat !== "number" || typeof s.lng !== "number") {
        problems.push(who + "的座標 lat／lng 必須是數字");
      }
      if (s.hours !== undefined) problems.push(who + "的 hours 已經不用了，營業時間只寫在 open");
      if (s.open) validateOpen(s.open).forEach(function (p) { problems.push(who + p); });
      if (s.gmap && !/^\d+$/.test(s.gmap)) problems.push(who + "的 gmap 必須是純數字的 Google 地圖店家編號");
      if (s.status && window.STATUSES.indexOf(s.status) === -1) {
        problems.push(who + "的狀態「" + s.status + "」只能是 吃過 或 想吃");
      }
      if (s.status === "吃過" && !/^\d{4}-\d{2}$/.test(s.visited || "")) {
        problems.push(who + "是「吃過」，visited 必須是 YYYY-MM");
      }
      if (s.status === "想吃") {
        if (s.visited) problems.push(who + "是「想吃」，visited 應該留空");
        if (!s.sources || s.sources.length < 2) problems.push(who + "是「想吃」，sources 至少要 2 個來源");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s.checked || "")) problems.push(who + "是「想吃」，checked 必須是查詢日期 YYYY-MM-DD");
      }
    });
    return problems;
  }

  function showProblems(problems) {
    if (!problems.length) return;
    problems.forEach(function (p) { console.warn("[資料檢查] " + p); });
    var box = document.createElement("div");
    box.className = "data-warning";
    box.setAttribute("role", "alert");
    box.innerHTML = "<strong>資料檢查發現 " + problems.length + " 個問題（請依 CLAUDE.md 修正）：</strong><ul>" +
      problems.map(function (p) { return "<li>" + esc(p) + "</li>"; }).join("") + "</ul>";
    document.body.insertBefore(box, document.body.firstChild);
  }

  function sticker(category, size) {
    var emoji = window.CATEGORIES[category] || "🍽️";
    return '<span class="sticker' + (size ? " sticker--" + size : "") + '" aria-hidden="true">' + emoji + "</span>";
  }

  function priceStamp(price) {
    return '<span class="price-stamp" title="一人約 ' + esc(window.PRICES[price] || "") + '">' + esc(price) + "</span>";
  }

  function statusBadge(status) {
    var cls = status === "吃過" ? "status status--ate" : "status status--want";
    return '<span class="' + cls + '">' + esc(status) + "</span>";
  }

  function mapsLink(shop) {
    if (shop.gmap) return "https://maps.google.com/?cid=" + shop.gmap;
    return "https://www.google.com/maps/search/?api=1&query=" + shop.lat + "," + shop.lng;
  }

  // 地圖上的貼紙圖釘；在路線裡的店會多一個順序號碼
  function pinIcon(shop, number) {
    return window.L.divIcon({
      className: number ? "pin pin--stop" : "pin",
      html: '<span class="pin__face"><span>' + (window.CATEGORIES[shop.category] || "🍽️") + "</span></span>" +
        (number ? '<span class="pin__no">' + number + "</span>" : ""),
      iconSize: [40, 40],
      iconAnchor: [20, 38],
      popupAnchor: [0, -34]
    });
  }

  function addTiles(map) {
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);
  }

  window.Food = {
    esc: esc, validate: validate, showProblems: showProblems, sticker: sticker,
    priceStamp: priceStamp, statusBadge: statusBadge, mapsLink: mapsLink, pinIcon: pinIcon, addTiles: addTiles,
    DAYS: DAYS, DAY: DAY, WEEK: WEEK, toMin: toMin, toTime: toTime, taipeiNow: taipeiNow,
    openAt: openAt, dateNumber: dateNumber, shortDate: shortDate, openText: openText, soonText: soonText, openLine: openLine, hoursText: hoursText
  };
})();
