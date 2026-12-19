// 首頁「想吃什麼？直接問」的畫面。怎麼判斷、怎麼挑店寫在 assistant.js。
(function () {
  var F = window.Food, A = window.FoodAssistant;
  var ENDPOINT = ((window.ASSISTANT || {}).endpoint || "").replace(/\/+$/, "");
  var STEPS = ["", "① AI 正在看懂你的問題…", "② 找出有開又符合條件的店…", "③ AI 正在挑店、寫原因…"];

  // 呼叫自己的 worker，由它去問 AI
  function post(path, body) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 20000);
    var stop = function () { clearTimeout(timer); };
    return fetch(ENDPOINT + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw Object.assign(new Error("worker"), { code: data.error || "http_" + res.status });
        return data;
      });
    }).then(function (data) { stop(); return data; }, function (e) { stop(); throw e; });
  }

  // 每個條件一個標籤，按了就拿掉那個條件重新找
  function conditions(out) {
    var c = out.cond, list = [];
    var add = function (label, change, next) { list.push({ label: label, change: change, cond: next && Object.assign({}, c, next) }); };
    var without = function (key, value) {
      var next = {};
      next[key] = c[key].filter(function (x) { return x !== value; });
      return next;
    };
    var when = out.found.groups[0].when;
    if (c.intent === "排行程") {
      add(F.shortDate(F.dateNumber(when.at)));
      out.found.groups.forEach(function (g) {
        var p = c.periods.filter(function (x) { return x.name === g.name; })[0];
        add(g.name + (p && p.categories.length ? "：" + p.categories.join("、") : ""), "不排" + g.name,
          c.periods.length > 1 ? { periods: c.periods.filter(function (x) { return x !== p; }) } : null);
      });
    } else {
      add(A.whenLabel(when), "現在", when.isNow ? null : { day: "", time: "" });
    }
    if (c.budget) add(c.budget + " 元以內", "不限預算", { budget: 0 });
    if (c.intent !== "排行程") c.categories.forEach(function (x) { add(x, "不一定要" + x, without("categories", x)); });
    c.keywords.forEach(function (x) { add("「" + x + "」", "不一定要" + x, without("keywords", x)); });
    if (c.avoidKeywords.length) {
      add("不要" + c.avoidKeywords.slice(0, 3).join("、") + (c.avoidKeywords.length > 3 ? "…等 " + c.avoidKeywords.length + " 種" : ""),
        "不用避開食物", c.allergy ? null : { avoidKeywords: [] });   // 過敏的條件不給一鍵拿掉
    }
    if (c.vegetarian) add("不要有肉和海鮮");
    c.wantTags.forEach(function (x) { add("#" + x, "不一定要" + x, without("wantTags", x)); });
    c.avoidTags.forEach(function (x) { add("不要 #" + x, "可以是" + x, without("avoidTags", x)); });
    return list;
  }

  function notes(out) {
    var list = [], quote = function (words) { return "「" + words.join("」「") + "」"; };
    if (out.error === "too_many") list.push("這個網路一分鐘內問太多次了，這次先用程式找，等一分鐘再問 AI。");
    else if (out.error === "quota") list.push("今天的免費 AI 額度用完了，早上 8 點後會恢復。這次先由程式" + (out.parsedBy === "keyword" ? "用關鍵字找店。" : "依條件列出。"));
    else if (out.error === "incomplete" && out.parsedBy === "keyword") list.push("AI 這次的回答格式不對，改用關鍵字找店，結果可能沒那麼準。");
    else if (out.error && out.parsedBy === "keyword") list.push("AI 暫時連不上，這次改用關鍵字找店，結果可能沒那麼準。");
    else if (out.error) list.push("AI 看懂了問題，但挑店時沒有正確回答，下面由程式依條件列出。");
    else if (!ENDPOINT) list.push("目前是關鍵字模式，還沒接上 AI。");
    if (out.found) {
      if (out.found.missing.length) list.push("店家資料裡沒有" + quote(out.found.missing) + (out.picks.length ? "，先列出其他符合的店。" : "，可以放寬條件或換別的。"));
      if (out.found.groups.some(function (g) { return g.unsure; })) {
        list.push("符合其他條件的店都沒有標示" + quote(out.cond.wantTags) + "，不代表沒有，請先問店家。");
      }
      var gone = out.found.groups.filter(function (g) { return g.when.past; }).map(function (g) { return g.name; });
      if (gone.length) list.push((gone[0] === "推薦" ? "今天的這個時間" : "今天" + gone.join("、") + "的時間") + "已經過了，要去的話請改天。");
      if (out.picks.length) out.found.groups.forEach(function (g) {
        if (!out.picks.some(function (p) { return p.group === g; })) list.push(g.name + "沒有符合條件又有開的店。");
      });
    }
    if (out.allergy) list.unshift("店家資料沒有過敏原資訊，推薦的店不代表沒有使用，請一定要直接問店家。");
    if (!out.found) return list;
    if (out.cond.vegetarian) list.push("店家資料沒有標示是不是素食。這裡只先拿掉品項或介紹寫到肉、海鮮的店，湯頭、醬料和蛋奶請直接問店家。");
    var unmarked = out.unmarked.filter(function (t) { return t !== "素食友善"; });
    if (unmarked.length) list.push("目前沒有店家標示" + quote(unmarked) + "，所以沒有列入條件，請自己確認或問店家。");
    if (out.cond.cannotJudge.length) list.push("店家資料裡查不到" + quote(out.cond.cannotJudge) + "，所以沒有列入條件，請自己確認或問店家。");
    return list;
  }

  function pickCard(p) {
    var s = p.shop, plan = p.group.name !== "推薦", now = A.isNow(p, p.group.when);
    return '<li class="pick">' +
      '<div class="pick__head">' + F.sticker(s.category) +
        '<a class="pick__name" id="ask-name-' + s.slug + '" href="shops/' + s.slug + '.html">' + F.esc(s.name) + "</a>" +
        '<span class="muted">' + (plan ? p.group.name + "・" : "") + F.esc(s.category) + " " + F.esc(s.price) + "</span></div>" +
      '<p class="pick__reason"><small>' + (p.by === "ai" ? "AI 推薦原因" : "店家特色") + "</small>" + F.esc(p.reason) + "</p>" +
      "<div" + (now ? ' data-open-now="' + s.slug + '"' : "") + ">" + F.openLine(s, p.at, now) + "</div>" +   // main.js 會更新「現在有開」
      '<div class="card__actions">' +
        '<button type="button" class="btn btn--route" data-route-add="' + s.slug + '" aria-describedby="ask-name-' + s.slug + '" aria-pressed="false">＋ 加入路線</button>' +
        '<button type="button" class="btn" data-locate="' + s.slug + '" aria-describedby="ask-name-' + s.slug + '">在地圖上看</button>' +
      "</div></li>";
  }

  // 「看 AI 做了什麼」：把每一步的結果攤開來，讓人知道哪些是 AI 做的、哪些是程式做的
  function howItWorked(out, conds, total) {
    var names = function (list) { return list.map(function (x) { return F.esc(x.shop.name); }).join("、"); };
    var by = function (ai, who) { return '<b class="ask__by">' + (ai ? "AI" : who) + "</b>"; };
    var rows = [
      by(out.parsedBy === "ai", "關鍵字") + "看懂問題：" + F.esc(conds.map(function (c) { return c.label; }).join("、")),
      by(false, "程式") + "從 " + total + " 家篩選：" + out.found.groups.map(function (g) {
        return (g.name === "推薦" ? "" : g.name) + g.found + " 家符合" + (g.list.length ? "（" + names(g.list.slice(0, 8)) + (g.found > 8 ? "…" : "") + "）" : "");
      }).join("；")
    ];
    if (out.picks.length) rows.push(by(out.pickedBy === "ai", "程式") + "挑出" + (out.allergy ? "（說到過敏時不讓 AI 寫原因，避免寫錯）" : "") + "：" + names(out.picks));
    if (out.pickedBy === "ai" || out.log.length) {
      rows.push(by(false, "程式") + "檢查 AI 的回答：" + (out.log.length ? F.esc(out.log.join("；")) : "店家都在名單裡，原因裡的數字都查得到"));
    }
    return '<details class="ask__how"><summary>看' + (ENDPOINT ? " AI " : "程式") + "做了什麼</summary><ol><li>" + rows.join("</li><li>") + "</li></ol></details>";
  }

  // ctx：shops、route（一日路線的面板）
  function createBox(ctx) {
    var $ = function (id) { return document.getElementById(id); };
    var turn = 0, last = null, conds = [], changes = [];

    function renderNotes(out) {
      $("ask-notes").innerHTML = out ? notes(out).map(function (n) { return '<p class="ask__note">' + F.esc(n) + "</p>"; }).join("") : "";
    }

    function render(out) {
      last = out;
      if (out.cond.intent === "其他") {
        $("ask-status").textContent = out.parsedBy === "keyword"
          ? "關鍵字模式看不懂這個問題。可以照上面的例子問問看，或用下面的篩選找店。"
          : "這個問題我幫不上忙。我只會找台南中西區的小吃店，可以照上面的例子問問看。";
        renderNotes(out);
        $("ask-result").innerHTML = "";
        return;
      }
      conds = conditions(out);
      var found = out.found, picks = out.picks, plan = out.cond.intent === "排行程";
      $("ask-status").textContent = picks.length ? "推薦這 " + picks.length + " 家：" + picks.map(function (p) { return p.shop.name; }).join("、") : out.askAllergy ? "請先告訴我你對什麼食物過敏，例如「我對蝦子過敏」。" : "沒有找到符合條件又有開的店。";
      renderNotes(out);
      $("ask-result").innerHTML =
        '<div class="filter-row ask__conds"><span class="muted">我理解成</span>' + conds.map(function (c, i) {
          return c.cond
            ? '<button type="button" class="chip" data-cond="' + i + '" aria-label="拿掉條件：' + F.esc(c.label) + '">' + F.esc(c.label) + ' <span aria-hidden="true">✕</span></button>'
            : '<span class="ask__cond">' + F.esc(c.label) + "</span>";
        }).join("") + "</div>" +
        (picks.length ? '<ol class="ask__picks">' + picks.map(pickCard).join("") + "</ol>" : "") +
        (found.relax.length ? '<div class="filter-row"><span class="muted">可以試試</span>' + found.relax.map(function (r, i) {
          return '<button type="button" class="chip" data-relax="' + i + '">' + F.esc(r.label) + "</button>";
        }).join("") + "</div>" : "") +
        (picks.length > 1 ? '<p class="ask__route"><button type="button" class="btn btn--ink" id="ask-route">把這 ' + picks.length + " 家排成路線</button>" +
          " <small data-route-replace hidden>會取代現在的路線</small>" + (plan ? " <small>排路線時會再調整順序，讓走路比較順</small>" : "") + "</p>" : "") +
        howItWorked(out, conds, ctx.shops.length);
      ctx.route.syncButtons();
    }

    // 等回答時先不能再改條件：第二次會從舊的條件算，第一次改的就不見了
    function lock(on) {
      document.querySelectorAll("#ask-result [data-cond], #ask-result [data-relax]").forEach(function (b) { b.disabled = on; });
    }

    // change：使用者改過的條件 { cond, change }，沒有就是新的問題
    function ask(question, change) {
      var mine = ++turn;
      changes = change ? changes.concat(change.change).slice(-5) : [];   // 改過的條件全部都要告訴 AI，不能只說最後一個
      $("ask").setAttribute("aria-busy", "true");
      if (!change) { $("ask-result").innerHTML = ""; renderNotes(null); }
      $("ask-status").textContent = "找店中…";
      lock(true);
      A.answer({
        question: question, shops: ctx.shops, now: F.taipeiNow(), post: ENDPOINT ? post : null,
        cond: change && change.cond, change: changes.join("、"), parsedBy: last && last.parsedBy,
        onStep: function (n) { if (mine === turn && ENDPOINT) $("ask-status").textContent = STEPS[n]; }
      }).then(function (out) {
        if (mine === turn) render(out);   // 又問了新的問題，舊的答案就不顯示
      }).catch(function (e) {
        console.error(e);
        if (mine === turn) $("ask-status").textContent = "出了一點問題，請再問一次，或用下面的篩選找店。";
      }).then(function () { if (mine === turn) { $("ask").removeAttribute("aria-busy"); lock(false); } });
    }

    $("ask-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var question = $("ask-input").value.trim();
      if (question) ask(question); else $("ask-input").focus();
    });
    $("ask-examples").innerHTML = '<span class="muted">例如</span>' + window.ASSISTANT.examples.map(function (x) {
      return '<button type="button" class="chip" data-example>' + F.esc(x) + "</button>";
    }).join("");
    $("ask-privacy").textContent = ENDPOINT
      ? "問題會送到 AI（Cloudflare 上的 Gemma 4）處理，請不要輸入姓名、電話等個人資料。" : "";
    $("ask").addEventListener("click", function (e) {
      var example = e.target.closest("[data-example]"), cond = e.target.closest("[data-cond]"), relax = e.target.closest("[data-relax]");
      if (example) { $("ask-input").value = example.textContent; ask(example.textContent); }
      if (cond) ask(last.question, conds[cond.dataset.cond]);
      if (relax) {
        var r = last.found.relax[relax.dataset.relax];
        ask(last.question, { cond: r.cond, change: r.label.replace(/（\d+ 家）$/, "") });
      }
      if (cond || relax) $("ask-title").focus({ preventScroll: true });   // 按鈕會被重畫，焦點先移到標題
      if (e.target.closest("#ask-route")) {
        var when = last.found.groups[0].when, day = Math.floor(when.at / F.DAY), start = when.at % F.DAY, now = F.taipeiNow();
        var byMeal = last.cond.intent === "排行程" || !!when.any;
        // 問「今天」而早上已經過了：從最早能去的時間一路走，才不會排到已經過去的時段
        if (when.any && day === Math.floor(now / F.DAY) && now % F.DAY > F.toMin(window.MEALS[0].time)) {
          byMeal = false;
          start = Math.min.apply(null, last.picks.map(function (p) { return p.at; })) % F.DAY;
        }
        ctx.route.set(last.picks.map(function (p) { return p.shop.slug; }), {
          mode: byMeal ? "meals" : "walk", day: day, start: start,
          slots: last.cond.intent === "排行程" ? last.picks.map(function (p) { return p.group.name; }) : []
        });
      }
    });
  }

  window.FoodAsk = { createBox: createBox };
})();
