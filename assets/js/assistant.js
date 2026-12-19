// AI 美食助理（規則見 CLAUDE.md §13）。流程：
// 1. 看懂問題：AI 把問題轉成條件（沒有 AI 時用關鍵字）
// 2. 篩選：程式依條件和營業時間，從 data/shops.js 找出候選店家
// 3. 挑店：AI 只能從候選店家裡挑，並寫出原因
// 4. 檢查：程式確認店家真的在名單裡、原因裡的數字查得到，不合格就換成店家資料
// 5. 顯示：推薦卡片，可以一鍵排成路線
(function () {
  var F = window.Food;

  // ---------- 一、條件 ----------

  // 籠統的時間：[從幾點, 到幾點, 預設幾點]。說「下午」而現在剛好是下午，就用現在的時間。
  var PARTS = {
    "早上": ["05:00", "11:00", "08:00"], "中午": ["11:00", "14:00", "12:00"],
    "下午": ["14:00", "17:00", "15:00"], "傍晚": ["17:00", "21:00", "18:00"],
    "晚上": ["18:00", "00:00", "19:00"], "深夜": ["21:00", "02:00", "22:00"],
    "凌晨": ["00:00", "05:00", "01:00"]
  };
  var DAY_WORDS = ["今天", "明天", "後天"];
  var MAX_SEND = 30;         // 送給 AI 的候選店家上限，要跟 worker 的 MAX_SHOPS 一樣
  var WIDE_FROM = 5 * 60;    // 只說哪一天、沒說幾點時，從早上 5 點開始找

  function has(list, value) { return list.indexOf(value) !== -1; }
  function unique(list) { return list.filter(function (x, i) { return list.indexOf(x) === i; }); }

  // AI 的回答也不能直接相信：不在詞彙表的值、太長的字、奇怪的數字都丟掉
  function normalize(raw) {
    raw = raw && typeof raw === "object" ? raw : {};
    var pick = function (value, allowed) {
      return unique((Array.isArray(value) ? value : []).map(function (x) {
        x = typeof x === "string" ? x.trim() : "";   // 「排隊」算「排隊名店」，「咖啡廳」算「咖啡」
        return x.length > 1 && allowed.filter(function (t) { return t.indexOf(x) !== -1 || x.indexOf(t) !== -1; })[0];
      }).filter(Boolean));
    };
    var words = function (value, max, length) {
      return unique((Array.isArray(value) ? value : []).filter(function (x) { return typeof x === "string"; })
        .map(function (x) { return x.trim(); })
        .filter(function (x) { return x && x.length <= length; })).slice(0, max);
    };
    var categories = Object.keys(window.CATEGORIES);
    var names = window.MEALS.map(function (m) { return m.name; });
    var periods = (Array.isArray(raw.periods) ? raw.periods : []).filter(function (p, i, all) {
      return p && has(names, p.name) && all.findIndex(function (q) { return q && q.name === p.name; }) === i;
    }).map(function (p) { return { name: p.name, categories: pick(p.categories, categories) }; })
      .sort(function (a, b) { return names.indexOf(a.name) - names.indexOf(b.name); });
    var budget = Number(raw.budget);
    var time = typeof raw.time === "string" ? raw.time.trim() : "";
    var avoidTags = pick(raw.avoidTags, window.TAGS);
    var intent = has(["推薦", "排行程", "其他"], raw.intent) ? raw.intent : "推薦";
    var wanted = pick(raw.categories, categories);
    if (!(time === "現在" || PARTS[time] || !isNaN(F.toMin(time)))) time = "";
    // 只有一個時段就不用排行程，當成一般的推薦，類別只看那個時段的
    if (intent === "排行程" && periods.length === 1) {
      var fits = window.MEALS[names.indexOf(periods[0].name)].fits;
      var own = periods[0].categories.length ? periods[0].categories : wanted.filter(function (x) { return has(fits, x); });
      intent = "推薦";
      time = time || (periods[0].name === "晚上" ? "深夜" : periods[0].name);   // 行程的「晚上」是宵夜
      wanted = own.length ? own : fits.slice();
    }
    if (intent === "排行程") wanted = [];   // 行程的類別寫在各個時段裡
    else periods = [];
    var avoidKeywords = words(raw.avoidKeywords, 40, 10);
    return {
      intent: intent,
      day: has(DAY_WORDS.concat(F.DAYS), raw.day) ? raw.day : "",
      time: time,
      count: has([1, 2, 3], raw.count) ? raw.count : 3,
      budget: budget > 0 && budget < 100000 ? Math.round(budget) : 0,
      categories: wanted,
      keywords: words(raw.keywords, 3, 10).filter(function (w) { return !has(avoidKeywords, w); }),
      avoidKeywords: avoidKeywords,
      wantTags: pick(raw.wantTags, window.TAGS).filter(function (t) { return !has(avoidTags, t); }),
      avoidTags: avoidTags,
      periods: periods,
      cannotJudge: words(raw.cannotJudge, 4, 16),
      allergy: raw.allergy === true,
      vegetarian: raw.vegetarian === true
    };
  }

  // 「明天」「週六」是幾天後，沒說就回傳 null
  function dayOffset(day, today) {
    if (!day) return null;
    return has(DAY_WORDS, day) ? DAY_WORDS.indexOf(day) : (F.DAYS.indexOf(day) - today + 7) % 7;
  }

  // 把「明天」「下午」換成這一週的第幾分鐘。
  // 回傳 at（沒說幾點時是那天開始找的時間）、isNow、any（只說了哪一天）、past（今天的這個時間已經過了）
  function resolveWhen(c, now) {
    var today = Math.floor(now / F.DAY), nowMin = now % F.DAY;
    var offset = dayOffset(c.day, today);
    var on = function (days, min) { return ((today + days) % 7) * F.DAY + min; };

    if (c.time === "現在" || (c.time === "" && offset === null)) return { at: now, isNow: true };
    if (c.time === "") return { at: on(offset, offset ? WIDE_FROM : Math.max(nowMin, WIDE_FROM)), any: true };

    var part = PARTS[c.time], min = F.toMin(part ? part[2] : c.time);
    if (part && !offset) {
      var from = F.toMin(part[0]), to = F.toMin(part[1]);
      if (to < from ? nowMin >= from || nowMin < to : nowMin >= from && nowMin < to) return { at: now, isNow: true };
    }
    var passed = min < nowMin;
    if (offset === null) offset = passed ? 1 : 0;
    else if (offset === 0 && passed && min < WIDE_FROM) offset = 1;   // 「今晚一點」是明天凌晨
    return { at: on(offset, min), past: offset === 0 && passed };
  }

  function whenLabel(when) {
    var date = F.shortDate(F.dateNumber(when.at));
    if (when.any) return date + "整天";
    return (when.isNow ? "現在，" : "") + date + F.toTime(when.at % F.DAY);
  }

  // 排行程的每個時段是幾點。沒說哪一天、而第一個時段已經結束了，就排明天；還沒結束就從現在開始。
  function periodWhens(c, now) {
    var wanted = c.periods.length ? c.periods : window.MEALS.slice(0, 4).map(function (m) { return { name: m.name, categories: [] }; });
    var meals = wanted.map(function (p) {
      var meal = window.MEALS.filter(function (m) { return m.name === p.name; })[0];
      return { name: p.name, min: F.toMin(meal.time), end: F.toMin(PARTS[p.name][1]) || F.DAY, categories: p.categories.length ? p.categories : meal.fits };
    });
    var today = Math.floor(now / F.DAY), nowMin = now % F.DAY, offset = dayOffset(c.day, today);
    if (offset === null) offset = meals[0].end <= nowMin ? 1 : 0;
    var list = meals.map(function (m) {
      var started = offset === 0 && m.min <= nowMin, past = started && m.end <= nowMin;
      var isNow = started && !past;
      return {
        name: m.name, categories: m.categories,
        when: { at: ((today + offset) % 7) * F.DAY + (isNow ? nowMin : m.min), isNow: isNow, past: past }
      };
    });
    // 時段是程式補的，今天已經過去的就不排；全部都過了才留著，由畫面提醒
    var left = list.filter(function (p) { return !p.when.past; });
    return c.periods.length || !left.length ? list : left;
  }

  // ---------- 二、篩選 ----------

  function plain(text) { return String(text).toLowerCase().replace(/臺/g, "台").replace(/\s+/g, ""); }
  // 「意面」「面店」是「意麵」「麵店」的錯字，「對面」「裡面」不是。「熱湯」在店家資料裡只寫「湯」
  function foodWords(text) {
    return text.replace(/熱(?:騰騰|呼呼)?的?(?=[湯粥])/g, "").replace(/([意拉湯炒乾涼吃燒擔仔])面/g, "$1麵").replace(/(^|[^對裡外上下前後方店門側背])面(?=[包線食店條攤])/g, "$1麵");
  }
  function shopText(s) { return plain([s.name].concat(s.must, s.oneLiner).join("|")); }
  function mentions(s, words) {
    var text = shopText(s);
    return words.some(function (w) { return text.indexOf(plain(w)) !== -1; });
  }

  function dishPrices(s) {
    return s.must.map(function (m) { return Number((m.match(/(\d+) 元$/) || [])[1]); }).filter(Boolean);
  }

  // 價位的下限，例如「100–250 元」是 100、「100 元以下」是 0
  function priceFloor(symbol) {
    var text = window.PRICES[symbol] || "";
    return /以下/.test(text) ? 0 : Number((text.match(/\d+/) || [0])[0]);
  }

  // 預算夠不夠：價位的下限要低於預算，而且至少有一樣推薦品項買得起
  function affordable(s, budget) {
    return priceFloor(s.price) < budget && dishPrices(s).some(function (p) { return p <= budget; });
  }

  // 這家店什麼時候可以去：回傳能去的時間，不能去就回傳 null
  function visitAt(s, when, maxWait) {
    if (when.any) {
      var end = Math.floor(when.at / F.DAY) * F.DAY + F.DAY;
      for (var t = when.at; t < end; t += 30) if (F.openAt(s, t).open) return t;
      return null;
    }
    var info = F.openAt(s, when.at);
    if (info.open) return when.at;
    return maxWait && info.next && info.next.wait <= maxWait ? when.at + info.next.wait : null;
  }

  // 吃素的人問時，品項或介紹寫到這些的店不列（「肉桂」「牛奶」「鴨蛋」不算）
  var MEAT = /肉(?!桂)|魚|蝦|蟹|小卷|花枝|蚵|蛤|雞(?!蛋)|鴨(?!蛋)|鵝|豬|牛(?!奶)|羊|排骨|腰花|火腿|培根|香腸/;

  // 這家店不符合哪些條件（空陣列＝全部符合）。放寬條件的建議也靠它計算。
  function failures(s, c, slot) {
    var out = [];
    var tags = s.tags || [], categories = slot.categories;
    if (slot.at(s) === null) out.push("time");
    if (c.budget && !affordable(s, c.budget)) out.push("budget");
    if (categories.length && !has(categories, s.category) && !slot.byKeyword(s)) out.push("categories");
    if (slot.keywords.length && !mentions(s, slot.keywords)) out.push("keywords");
    // 不吃的食物：平常只看店名和第一樣招牌；說到過敏時，提到一點點都不行
    var signature = c.allergy ? s : { name: s.name, must: s.must.slice(0, 1), oneLiner: "" };
    if (c.avoidKeywords.length && mentions(signature, c.avoidKeywords)) out.push("avoidKeywords");
    if (c.vegetarian && MEAT.test([s.name, s.oneLiner].concat(s.must).join("|"))) out.push("meat");
    c.wantTags.forEach(function (t) { if (!has(tags, t)) out.push("want"); });
    c.avoidTags.forEach(function (t) { if (has(tags, t)) out.push("tag:" + t); });
    return out;
  }

  // 把候選排好：營業時間不確定、快打烊的放後面，再讓不同類別輪流出現
  function arrange(list) {
    var score = function (x) {
      var info = F.openAt(x.shop, x.at);
      return (x.shop.open.confirm ? 1 : 0) + (info.open && info.left <= 30 ? 2 : 0);
    };
    var sorted = list.map(function (x, i) { return { x: x, score: score(x), i: i }; })
      .sort(function (a, b) { return a.score - b.score || a.i - b.i; });
    var seen = {};
    return sorted.map(function (item) {
      var c = item.x.shop.category;
      seen[c] = (seen[c] || 0) + 1;
      return { x: item.x, round: seen[c], i: item.i, score: item.score };
    }).sort(function (a, b) { return a.round - b.round || a.score - b.score || a.i - b.i; })
      .map(function (item) { return item.x; });
  }

  // 抵達時間就是現在（排行程會等到開門，那就不是現在）
  function isNow(x, when) { return !!when.isNow && x.at === when.at; }

  // 依條件找候選店家。回傳 groups（推薦只有一組；排行程每個時段一組）、missing（資料裡完全沒有的關鍵字）、relax
  function search(shops, c, now) {
    var known = c.keywords.filter(function (w) { return shops.some(function (s) { return mentions(s, [w]); }); });
    var isPlan = c.intent === "排行程", wanted = known.slice();
    var slots = isPlan
      ? periodWhens(c, now).map(function (p) { return { name: p.name, count: 1, when: p.when, categories: p.categories, wait: window.ROUTE.maxWait }; })
      : [{ name: "推薦", count: c.count, when: resolveWhen(c, now), categories: c.categories, wait: 0 }];

    var groups = slots.map(function (slot) {
      slot.at = function (s) { return visitAt(s, slot.when, slot.wait); };
      // 點名的食物找得到時，類別猜錯也沒關係；排行程的關鍵字只是優先，不會讓別的時段沒有店
      slot.keywords = isPlan ? [] : c.keywords;
      slot.byKeyword = function (s) { return slot.keywords.length > 0 && mentions(s, slot.keywords); };
      var all = shops.map(function (s) { return { shop: s, fails: failures(s, c, slot), at: slot.at(s) }; });
      var list = all.filter(function (x) { return !x.fails.length; });
      // 沒標示不代表沒有（例如能不能外帶），所以都沒標示時改列其他條件符合的店，並在畫面上說明
      var unsure = !list.length && c.wantTags.length > 0;
      if (unsure) list = all.filter(function (x) { return x.fails.every(function (f) { return f === "want"; }); });
      if (isPlan) {
        // 點名的食物只用在第一個找得到的時段，後面的時段才不會搶同一家店
        var named = list.filter(function (x) { return wanted.length && mentions(x.shop, wanted); });
        if (named.length) {
          list = named;
          wanted = wanted.filter(function (w) { return !named.some(function (x) { return mentions(x.shop, [w]); }); });
        }
      }
      return { name: slot.name, count: slot.count, when: slot.when, list: arrange(list), all: all, unsure: unsure && list.length > 0 };
    });
    var limit = Math.floor(MAX_SEND / groups.length);
    groups.forEach(function (g) { g.found = g.list.length; g.list = g.list.slice(0, limit); });

    return {
      groups: groups, budget: c.budget, missing: c.keywords.filter(function (w) { return !has(known, w); }),
      relax: groups.some(function (g) { return g.list.length; }) ? [] : relaxations(shops, c, groups[0], now, isPlan)
    };
  }

  // 一家都沒有時，算出「放寬哪個條件會有幾家」，讓使用者自己選
  function relaxations(shops, c, group, now, isPlan) {
    var out = [];
    var count = function (key) {
      return group.all.filter(function (x) { return has(x.fails, key) && x.fails.every(function (f) { return f === key; }); }).length;
    };
    var add = function (label, n, change) {
      if (n) out.push({ label: label + "（" + n + " 家）", cond: Object.assign({}, c, change) });
    };
    if (!isPlan && count("time")) {
      // 往後 24 小時內，最早有店開的時間（不建議已經過去的時間）
      var base = group.when.past ? now : group.when.at;
      for (var t = base + 30; t <= base + F.DAY; t += 30) {
        var at = Math.floor(t / 30) * 30 % F.WEEK, back = resolveWhen(dayTime(at, now), now);
        if (back.past || back.at !== at) break;
        var open = group.all.filter(function (x) {
          return x.fails.every(function (f) { return f === "time"; }) && F.openAt(x.shop, at).open;
        }).length;
        if (open) {
          add("改成 " + F.shortDate(F.dateNumber(at)) + F.toTime(at % F.DAY), open, dayTime(at, now));
          break;
        }
      }
    }
    if (c.budget) add("不限預算", count("budget"), { budget: 0 });
    if (c.categories.length) add("不限種類", count("categories"), { categories: [] });
    if (c.keywords.length) add("不限「" + c.keywords.join("、") + "」", count("keywords"), { keywords: [] });
    if (c.avoidKeywords.length && !c.allergy) add("可以有「" + c.avoidKeywords.join("、") + "」", count("avoidKeywords"), { avoidKeywords: [] });
    c.avoidTags.forEach(function (t) {
      add("可以是「" + t + "」", count("tag:" + t), { avoidTags: c.avoidTags.filter(function (x) { return x !== t; }) });
    });
    // 差不只一個條件時，至少給一條路：只看那個時間有開的店
    if (!out.length && !isPlan) {
      var any = Object.assign({}, c, { budget: 0, categories: [], keywords: [], wantTags: [], avoidTags: [] });
      add("只看這個時間有開的店", search(shops, any, now).groups[0].found, any);
    }
    return out.slice(0, 4);
  }

  function dayTime(at, now) {
    var offset = (Math.floor(at / F.DAY) - Math.floor(now / F.DAY) + 7) % 7;
    return { day: DAY_WORDS[offset] || F.DAYS[Math.floor(at / F.DAY)], time: F.toTime(at % F.DAY) };
  }

  // ---------- 三、挑店 ----------

  // 給 AI 看的候選資料，只放挑店用得到的欄位
  function forAI(x, when) {
    var s = x.shop, out = {
      slug: s.slug, name: s.name, category: s.category, price: s.price, tags: s.tags || [],
      must: s.must, intro: s.oneLiner, open: F.openText(s, x.at, isNow(x, when))
    };
    if (s.open.confirm) out.confirm = s.open.confirm;
    return out;
  }

  function pickRequest(question, found) {
    var groups = found.groups.filter(function (g) { return g.list.length; });
    var one = groups.length === 1 && groups[0].name === "推薦";
    return {
      question: question,
      when: one ? whenLabel(groups[0].when)
        : F.shortDate(F.dateNumber(groups[0].when.at)) + groups.map(function (g) { return g.name + " " + F.toTime(g.when.at % F.DAY); }).join("、"),
      groups: groups.map(function (g) {
        return { name: g.name, count: g.count, shops: g.list.map(function (x) { return forAI(x, g.when); }) };
      })
    };
  }

  // 不用 AI 時的原因，直接列出店家資料
  function plainReason(s) { return s.oneLiner; }

  function plainPicks(found) {
    var used = [], picks = [];
    found.groups.forEach(function (g) {
      g.list.filter(function (x) { return !has(used, x.shop.slug); }).slice(0, g.count).forEach(function (x) {
        used.push(x.shop.slug);
        picks.push({ shop: x.shop, at: x.at, group: g, reason: plainReason(x.shop), by: "data" });
      });
    });
    return picks;
  }

  // ---------- 四、檢查 AI 的回答 ----------

  // 沒有人吃過，所以不能出現評價。店家資料裡本來就有的字（例如店名）不算。
  var OPINION = /好吃|好喝|美味|可口|必吃|必點|必喝|必訪|超值|划算|人氣|口碑|最棒|第一名|神店|絕品|銷魂|激推|大推|[超都很]讚|鮮美|道地|綿密|氛圍|不錯|值得一試|一定要[試吃喝來點]|推薦給你|cp\s*值|我(?:也|最|很|都)?(?:覺得|吃過|喝過|去過|喜歡|愛|推薦)/gi;

  // 店家資料沒有這些資訊，寫了就是 AI 自己加的（小型模型會寫「適合帶小孩」來迎合問題）
  var UNKNOWN = /小孩|小朋友|孩子|親子|兒童|長輩|長者|老人|阿公|阿嬤|軟|好咬|清淡|溫和|養生|停車|冷氣|約會|寵物|插座|讀書|辦公|寫報告|附近|不(?:需要?|用|必)排隊|免排隊|不用等|刷卡|信用卡|支付|安靜|寧靜|清幽|不吵|靜謐|清靜|幽靜|過敏|素食|吃素/g;
  // 這些說法要店家有標示才能寫。沒標示不代表有，也不代表沒有
  var CLAIMS = { "可內用": /內用|位子|座位|坐[下得坐著]|慢慢坐|[位地][置方]可?以?坐|坐在店/g, "適合聚餐": /聚餐|聚會|適合.{0,3}(?:多人|一群)|大家一起/g, "只收現金": /現金/g };
  // 只有簡體才有的字
  var SIMPLIFIED = /[这们个说汤热卖开关点价气时间还没选过饭鱼虾鸡鸭饼馆层杂从为来对会让爱]/;

  // 句子裡的價格，「80 元」「八十元」都算。「一塊蛋糕」的塊不是錢
  function pricesIn(text) {
    return (text.match(/(?:幾[十百]|\d+|[一二三四五六七八九十百千兩]+)\s*(?:元|圓|塊)/g) || []).map(function (x) {
      if (/^幾/.test(x)) return null;
      var n = toNumber(x.replace(/\s*(元|圓|塊)$/, ""));
      return /塊$/.test(x) && n < 10 ? null : n;
    }).filter(function (n) { return n !== null; });
  }

  // 價格要寫在對的品項旁邊。「蝦仁飯配鴨蛋只要 65 元」的 65 元只有蝦仁飯，這樣寫會讓人以為含鴨蛋。
  // 回傳配錯的價格，沒有問題就回傳 undefined
  function wrongPrice(reason, must) {
    var items = must.map(function (m) { var x = m.match(/^(.*?)\s*(\d+) 元$/); return x && { name: x[1], price: Number(x[2]) }; }).filter(Boolean);
    // 離價格最近的品項：價格前面的字找最後一個，後面的字找第一個。有連續兩個字一樣，就當作在說這個品項
    var nearest = function (text, last) {
      var at = items.map(function (x) {
        var best = -1;
        for (var i = 0; i < x.name.length - 1; i++) {
          var w = x.name.substr(i, 2), p = /[\s（）()]/.test(w) ? -1 : last ? text.lastIndexOf(w) : text.indexOf(w);
          if (p !== -1) best = Math.max(best, last ? p : text.length - p);
        }
        return best;
      }), top = Math.max.apply(null, at);
      return top < 0 ? [] : items.filter(function (x, i) { return at[i] === top; });
    };
    var re = /(\d+)\s*元/g, from = 0, m;
    while ((m = re.exec(reason))) {
      var price = Number(m[1]), before = reason.slice(from, m.index), rest = reason.slice(re.lastIndex);
      from = re.lastIndex;
      // 預算之類的數字，由 reasonProblem 檢查
      if (!items.some(function (x) { return x.price === price; }) || /預算[^，。；]{0,3}$/.test(before) || /^\s*(?:以內|以下|內|有找|的?預算)/.test(rest)) continue;
      // 「65 元的蝦仁飯」「65 元就能吃到蝦仁飯」看後面，其他的看前面
      var tail = rest.match(/^(的|(?:就|即|便|可以?|能)(?![^，。；]{0,3}[配搭加][^，。；\d]*\d+ *元))([^，。；\d]*)/) || ["", "的", ""], near = nearest(tail[2]);
      // 「鴨腿飯 120 元可以吃到滿滿的鴨肉」後面是在形容，「65 元就能配鴨蛋湯」才是說價格包含什麼
      if (tail[1] !== "的" && !/[配搭加]/.test(tail[2])) near = near.concat(nearest(before.split(/[，。；]/).pop(), true));
      // 「綜合豆花有粉粿和布丁，85 元」列的是配料，價格是前面那個品項的
      if (!near.length) near = nearest(before, true).concat(nearest(before.replace(/([^還也])(?:有|用|是|放了?|可以?選)(?![配搭加])[^，。；]+(?=[，；])/g, "$1"), true));
      // 附近沒有品項、價格前面卻寫了別的東西，就是資料裡沒有價格的品項（「圓球提拉米蘇 100 元」）。「一杯 55 元」可以
      var other = before.split(/[，。；！、]/).pop().replace(/[每一兩三]個?人|身上只有|想[用找]|(?:[一兩三]|\d+)?\s*[杯份碗個顆盤條]|單點|[只才就都也每需要是為約]|售價|價格|大約|[\s：:]/g, "");
      if (near.length ? !near.some(function (x) { return x.price === price; }) : other && !items.some(function (x) { return x.price === price && x.name.indexOf(other) !== -1; })) return price;
    }
  }

  // 句子裡的鐘點，換成 24 小時制。沒說上午下午時，兩種都有可能
  var CLOCK = "(凌晨|早上|上午|中午|下午|傍晚|晚上|深夜)?\\s*(?:(\\d{1,2})(:\\d{2}|\\s*點)|([一二三四五六七八九十兩]{1,3})點)";
  function hoursIn(text, before) {
    var re = new RegExp((before || "") + CLOCK, "g"), out = [], m;
    while ((m = re.exec(text))) {
      if (m[4] && !m[1] && !before) continue;   // 「加一點糖」不是時間
      var h = m[2] ? Number(m[2]) : toNumber(m[4]);
      if (m[3] && m[3][0] === ":") out.push([h]);
      else if (!m[1]) out.push(h <= 12 ? [h, (h + 12) % 24] : [h]);
      else if (m[1] === "深夜" && h < 5) out.push([h]);
      else if (m[1] === "下午" && h === 12) out.push([12]);
      else if (has(["下午", "傍晚", "晚上", "深夜"], m[1]) || (m[1] === "中午" && h < 5)) out.push([h < 12 ? h + 12 : h === 12 ? 0 : h]);
      else out.push([m[1] === "凌晨" && h === 12 ? 0 : h]);
    }
    return out;
  }
  function flat(lists) { return lists.reduce(function (all, x) { return all.concat(x); }, []); }

  // 原因裡的數字都要在店家資料或使用者的問題裡找得到。有問題就回傳說明，沒問題回傳空字串。
  // facts：AI 看過的這家店的資料；context：使用者的問題和時間；budget：目前的預算條件
  function reasonProblem(reason, facts, context, budget) {
    if (typeof reason !== "string" || !reason.trim()) return "沒有寫原因";
    if (reason.length > 70) return "原因太長";
    if (/https?:|www\.|[<>]/i.test(reason)) return "出現網址或程式碼";
    var latin = (reason.match(/[a-z]+/gi) || []).filter(function (w) { return facts.toLowerCase().indexOf(w.toLowerCase()) === -1; }).join("");
    if (latin.length > 10 || SIMPLIFIED.test(reason)) return "不是繁體中文";
    var unlisted = function (re) { return (reason.match(re) || []).filter(function (w) { return facts.indexOf(w) === -1; })[0]; };
    var opinion = unlisted(OPINION);
    if (opinion) return "出現評價「" + opinion + "」";
    var unknown = unlisted(UNKNOWN);
    Object.keys(CLAIMS).forEach(function (tag) { if (!unknown && facts.indexOf(tag) === -1) unknown = unlisted(CLAIMS[tag]); });
    if (unknown) return "寫了店家資料沒有的「" + unknown + "」";

    // AI 沒有拿到開門時間，會把使用者想去的時間誤寫成開門時間
    var opening = reason.match(/開門|開店|開始營業|.{0,2}[就才]開(?!到)/);
    if (opening && facts.indexOf(opening[0]) === -1) return "寫了開門時間";

    var known = facts + "\n" + context;
    // 價格只能是店家的價格、價位，或還在用的預算，不能拿日期和時間來充數
    var prices = pricesIn(facts), range = facts.match(/(\d+)–\d+ 元/);
    if (range) prices.push(Number(range[1]));
    if (budget) prices = prices.concat(budget, pricesIn(context));
    var price = pricesIn(reason).filter(function (n) { return !has(prices, n); })[0];
    if (price !== undefined) return "價格「" + (price > 0 ? price + " 元" : "？") + "」查不到";
    // 「25 元搭配 60 元，剛好在 80 元預算內」：AI 會算錯，由程式加一次
    var spent = pricesIn(reason).filter(function (n) { return n !== budget && !has(pricesIn(context), n); }).reduce(function (sum, n) { return sum + n; }, 0);
    if (budget && /預算/.test(reason) && spent > budget) return "加起來超過預算";

    // 鐘點要查得到；「到○點」只能是打烊或最後點餐的時間
    var closing = flat(hoursIn(facts, "・[^\"\\d]*").concat(hoursIn(facts, "到\\s*"))), hours = flat(hoursIn(known));
    var missed = function (list, allowed) { return list.some(function (x) { return !x.some(function (h) { return has(allowed, h); }); }); };
    if (missed(hoursIn(reason, "到\\s*"), closing)) return "打烊時間查不到";
    if (missed(hoursIn(reason), hours)) return "時間查不到";

    var trim = function (n) { return n.replace(/^0(?=\d)/, ""); };
    var numbers = (known.match(/\d+(?::\d+)?/g) || []).map(trim);
    var number = (reason.replace(/\d+\s*點/g, "").match(/\d+(?::\d+)?/g) || []).filter(function (n) { return !has(numbers, trim(n)); })[0];
    if (number) return "數字「" + number + "」查不到";
    var years = (reason.match(/[〇零一二三四五六七八九十百千兩]+多?(?:年|代|歲)/g) || []).filter(function (y) { return known.indexOf(y) === -1; });
    return years.length ? "「" + years[0] + "」查不到" : "";
  }

  // 檢查 AI 挑的店。回傳 picks 和 log（哪些被換掉、為什麼）
  function checkPicks(raw, found, question) {
    var picks = [], log = [], used = {}, left = {};
    found.groups.forEach(function (g) { left[g.name] = g.count; });
    (raw && Array.isArray(raw.picks) ? raw.picks : []).forEach(function (p) {
      if (!p || typeof p !== "object") return;
      var inGroup = function (g) { return g.list.filter(function (x) { return x.shop.slug === p.slug || x.shop.name === p.slug; })[0]; };
      var groups = found.groups.filter(inGroup);
      var group = groups.filter(function (g) { return g.name === p.group; })[0] || (groups.length === 1 ? groups[0] : null);
      if (!group) { log.push("「" + String(p.slug).slice(0, 40) + "」不在候選名單裡，已拿掉"); return; }
      var item = inGroup(group), slug = item.shop.slug;
      if (used[slug] || !left[group.name]) return;
      var facts = JSON.stringify(forAI(item, group.when)) + window.PRICES[item.shop.price];
      var problem = reasonProblem(p.reason, facts, question + "\n" + pickRequest(question, found).when, found.budget);
      var price = problem ? undefined : wrongPrice(p.reason, item.shop.must);
      if (price !== undefined) problem = "把 " + price + " 元寫在別的品項旁邊";
      if (problem) log.push(item.shop.name + "的原因" + problem + "，改用店家資料");
      used[slug] = true;
      left[group.name]--;
      picks.push({
        shop: item.shop, at: item.at, group: group,
        reason: problem ? plainReason(item.shop) : p.reason.trim(), by: problem ? "data" : "ai"
      });
    });
    var order = found.groups.map(function (g) { return g.name; });
    picks.sort(function (a, b) { return order.indexOf(a.group.name) - order.indexOf(b.group.name); });
    // AI 漏掉的時段、或挑的店全都不合格時，由程式補上。AI 只是挑得比較少就不硬補，其他候選可能跟問題不合
    found.groups.forEach(function (g) {
      if (picks.some(function (p) { return p.group === g; })) return;
      g.list.filter(function (y) { return !used[y.shop.slug]; }).slice(0, g.count).forEach(function (x) {
        used[x.shop.slug] = true;
        log.push((g.name === "推薦" ? "" : g.name) + "由程式補上" + x.shop.name);
        picks.push({ shop: x.shop, at: x.at, group: g, reason: plainReason(x.shop), by: "data" });
      });
    });
    picks.sort(function (a, b) { return order.indexOf(a.group.name) - order.indexOf(b.group.name); });
    return { picks: picks, log: log };
  }

  // ---------- 五、沒有 AI 時的關鍵字版本 ----------

  var NUMERALS = "零一二三四五六七八九十";
  // 「30」「三十」「一百五」都變成數字
  function toNumber(text) {
    if (/^\d+$/.test(text)) return Number(text);
    text = text.replace(/兩/g, "二");
    var hundred = text.match(/^([一二三四五六七八九]?)百(.*)$/);
    if (hundred) {
      var tail = hundred[2].replace(/^零/, ""), head = (hundred[1] ? NUMERALS.indexOf(hundred[1]) : 1) * 100;
      if (!tail) return head;
      return head + (hundred[2].length === 1 && tail !== "十" ? NUMERALS.indexOf(tail) * 10 : toNumber(tail));   // 一百五＝150
    }
    if (text.length === 1) return NUMERALS.indexOf(text);
    var parts = text.split("十");
    return (parts[0] ? NUMERALS.indexOf(parts[0]) : 1) * 10 + (parts[1] ? NUMERALS.indexOf(parts[1]) : 0);
  }

  var MAIN = ["小吃", "麵食", "飯食"];
  var VEGETARIAN = /^(?!.*不吃素).*(?:吃素|素食|[全純奶蛋]素|蔬食|vegan|vegetarian)/i;
  var WORDS = {
    categories: [
      [/早餐|早點|早午餐/, ["早餐"]], [/甜|冰|豆花|下午茶|點心/, ["甜點"]], [/下午茶/, ["咖啡"]],
      [/喝(?!.*(咖啡|湯|粥))|飲料|手搖|渴|奶茶|紅茶/, ["飲料"]], [/咖啡/, ["咖啡"]], [/宵夜|消夜/, ["宵夜"]],
      [/午餐|晚餐|正餐|吃飽|主食|鹹的/, MAIN], [/小吃/, ["小吃"]], [/麵(?!包)/, ["麵食"]], [/飯(?!糰|店)/, ["飯食"]]
    ],
    want: [[/內用|坐/, "可內用"], [/外帶|帶走/, "外帶為主"], [/聚餐|聚會/, "適合聚餐"], [VEGETARIAN, "素食友善"]],
    avoid: [[/(不|別|免)[想要用]*排隊|趕時間/, "排隊名店"], [/沒有?帶?現金|刷卡|行動支付/, "只收現金"]],
    periods: [
      ["早上", /早餐/], ["中午", /午餐/], ["下午", /下午茶|甜點|點心/], ["傍晚", /晚餐/], ["晚上", /宵夜|消夜/]
    ],
    parts: [[/凌晨|半夜/, "凌晨"], [/宵夜|消夜|深夜/, "深夜"], [/早上|早餐|上午/, "早上"], [/中午|午餐/, "中午"],
      [/下午/, "下午"], [/傍晚|晚餐/, "傍晚"], [/晚上|今晚|明晚/, "晚上"], [/[今明]早|清晨/, "早上"]],
    // 資料裡沒有的條件，要告訴使用者沒有列入
    unknown: [[/停車/, "好不好停車"], [/附近|旁邊|離.{0,6}近|走路|步行|[遠近]一點|[太很]遠/, "附近"], [/冷氣/, "有沒有冷氣"], [/最好[吃喝]|好不好[吃喝]|哪家.{0,4}好[吃喝]|評價/, "好不好吃"],
      [/小孩|小朋友|親子|兒童/, "適合小孩"], [/約會/, "適合約會"], [/寵物|狗狗/, "帶寵物"], [/插座|讀書|報告|辦公|wifi/, "適合讀書工作"],
      [/安平|永康|東區|北區|南區|火車站/, "地區"], [/最便宜/, "最便宜"],
      [/元旦|跨年|聖誕節?|耶誕節?|平安夜|除夕|過年|春節|連假|國慶/, "日期"],
      [/(?:國華|海安|民族|民權|民生|保安|友愛|府前|府連|西門|永福|忠義|中山|中正|開山|康樂|大同|金華|尊王|慈聖|神農|正興|五妃|西和|新美|南門|北門|青年|林森|健康|成功|公園|大學|夏林|和平)[一二三四]?[街路]|孔廟|[^|]{2}(?:商圈|夜市)/, "地區"]]
  };
  // 這些字在店家資料裡也會出現，但不是使用者點名的食物
  var COMMON = /^(早餐店?|咖啡館|小吃|麵食|飯食|甜點|飲料|咖啡|宵夜|推薦|台南|中西區?|老店|專賣|好吃|可以|綜合|下午|晚上|早上|傍晚|中午|附近|什麼|冬季|限定|任選|一家|兩家|三家|元|開到|三個|三顆|媽媽|私房)$/;
  // 來台南常會問的食物。資料裡沒有時要直說，不能拆成「肉湯」「肉飯」去找
  var FOODS = /牛肉湯|牛肉麵|牛肉鍋|火鍋|滷肉飯|魯肉飯|火?雞肉飯|豬腳飯?|蚵仔煎|蚵仔麵線|麵線|碗粿|棺材板|肉圓|擔仔麵|虱目魚|土魠魚羹|魷魚羹|肉羹|生魚片|壽司|拉麵|義大利麵|鹹粥|水餃|鍋貼|小籠包|臭豆腐|[剉刨芒雪][果花]?冰|刈包|割包|肉粽|粽子|潤餅|[鹽鹹]酥雞|炸雞|牛排|漢堡|披薩|咖哩|燉飯|丼飯|便當|蔥油餅|油條|四神湯|薑母鴨|羊肉爐|珍珠奶茶|冬瓜茶|青草茶|楊桃湯|鬆餅|蛋糕|麵包|燒肉|熱炒|吃到飽/g;
  // 「想吃○○」後面如果是這些字，就不是在點名食物
  var GENERAL = /什麼|東西|哪|店|甜|冰|早餐|午餐|晚餐|宵夜|消夜|咖啡|飲料|小吃|麵|飯|便宜|飽|點心|手搖|下午茶|內用|外帶|好吃|好喝|美食|推薦|熱|鹹|喝|吃|一下|地方|餐|家|隨便|都可以|附近|停車|冷氣|小孩|約會|開|人|元|塊|位/;
  var CITIES = "(?:台北|新北|基隆|桃園|新竹|苗栗|台中|彰化|南投|雲林|嘉義|高雄|屏東|宜蘭|花蓮|台東|澎湖|金門)";

  // 不吃的食物，在菜名裡會怎麼寫（一大類要拆開，店家不會寫「海鮮」兩個字）
  var SEAFOOD = ["魚", "蝦", "蟹", "小卷", "花枝", "蚵", "蛤"], MILK = ["奶", "起司", "拿鐵", "布丁", "泡芙", "可麗餅"], WHEAT = ["麵", "餅", "包子", "肉包", "煎餃", "餛飩", "吐司", "泡芙", "厚片", "布丁", "塔", "戚風", "蛋糕"], SOY = ["豆花", "豆干", "豆漿", "豆腐"];
  var BEEF = ["牛肉", "牛腩", "牛雜"], PORK = ["豬", "肉燥", "排骨", "肉包", "腰花"], EGG = ["蛋", "布丁", "泡芙", "可麗餅", "戚風", "塔"], NUTS = ["花生", "杏仁", "核桃", "腰果", "堅果"];
  var AVOID = {
    "海鮮": SEAFOOD, "海產": SEAFOOD, "大豆": SOY, "黃豆": SOY, "麵粉": WHEAT, "乳類": MILK, "乳品": MILK, "甲殼類": ["蝦", "蟹"], "甲殼": ["蝦", "蟹"], "蝦蟹": ["蝦", "蟹"], "蝦子": ["蝦"], "蝦仁": ["蝦"], "蝦": ["蝦"], "螃蟹": ["蟹"], "蟹": ["蟹"],
    "魚": ["魚"], "蚵仔": ["蚵"], "牡蠣": ["蚵"], "蚵": ["蚵"], "蛤蜊": ["蛤"], "貝類": ["蚵", "蛤"], "頭足類": ["小卷", "花枝"], "花枝": ["花枝", "小卷"], "小卷": ["小卷", "花枝"],
    "牛奶": MILK, "乳製品": MILK, "奶製品": MILK, "乳糖": MILK, "奶": MILK, "堅果": NUTS, "花生": ["花生"], "芝麻": ["芝麻"], "麩質": WHEAT, "小麥": WHEAT,
    "牛肉": BEEF, "牛": BEEF, "豬肉": PORK, "豬": PORK, "羊肉": ["羊"], "羊": ["羊"], "雞蛋": EGG, "蛋": EGG, "雞肉": ["雞"], "雞": ["雞"], "鴨肉": ["鴨"], "鴨": ["鴨"],
    "辣": ["辣"], "冰": ["冰"], "內臟": ["腰花", "鴨血", "內臟"], "麵食": ["麵"], "麵": ["麵"], "飯": ["飯"]
  };
  var NOT_CATEGORY = { "甜點": "甜點", "甜食": "甜點", "甜的": "甜點", "麵食": "麵食", "麵": "麵食", "飯": "飯食", "飲料": "飲料", "咖啡": "咖啡", "小吃": "小吃" };

  // 從一句話裡找出不吃的食物。strict：要從開頭就是食物，遇到別的字就停（「羊肉想喝湯」只取羊肉）
  // whole：常見的菜名不拆開，「不吃牛肉麵」不是不吃牛肉、也不是不吃麵
  function foodsIn(text, names, strict, whole) {
    var out = { words: [], categories: [], length: 0 }, i = 0;
    while (i < text.length) {
      var hit = "", dish = whole && text.slice(i).match(FOODS);
      if (dish && text.indexOf(dish[0], i) === i) { out.words.push(dish[0]); i += dish[0].length; out.length = i; continue; }
      for (var size = Math.min(6, text.length - i); size >= 1 && !hit; size--) {
        var w = text.slice(i, i + size);
        if (AVOID[w] || NOT_CATEGORY[w] || (size > 1 && names.indexOf(w) !== -1 && !COMMON.test(w))) hit = w;
      }
      if (hit) {
        if (AVOID[hit]) out.words = out.words.concat(AVOID[hit]);
        else if (!NOT_CATEGORY[hit]) out.words.push(hit);
        if (NOT_CATEGORY[hit]) out.categories.push(NOT_CATEGORY[hit]);
        i += hit.length;
        out.length = i;
      } else if (!strict || /^[、和跟或與及]/.test(text.slice(i))) i++;
      else break;
    }
    return out;
  }

  function partOf(text) { return (WORDS.parts.filter(function (p) { return p[0].test(text); })[0] || [])[1] || ""; }

  // 這句話在說幾點。「便宜一點」「週六三點」不能看錯
  // near 是緊接在鐘點前面的早晚（「早上逛完，下午三點」的下午），沒有就是空字串
  function clockIn(q, part) {
    var text = q.replace(/(?:週|周|星期|禮拜)[日天一二三四五六]/g, "|").replace(/一點(?![半多鐘整])/g, function (x, i, all) {
      return /(^|\||十|上|午|餐|茶|夜|晨|今晚|明晚|天)$/.test(all.slice(0, i)) ? x : "|";
    });
    var m = text.match(/(\d{1,2})(?::(\d{2})|點(?!心)(半)?)/) || text.match(/([一二三四五六七八九十兩]{1,3})()點(?!心)(半)?/);
    if (!m) return { time: "", near: "", count: 0 };
    var near = partOf((text.slice(0, m.index).match(/(..)(?:的|大概|大約|差不多|約莫?|超過|過了?|快|我們?|想|要|在)*$/) || [])[1] || "");
    part = near || part;
    var h = toNumber(m[1]), night = has(["晚上", "深夜"], part);
    var late = part ? night || has(["下午", "傍晚"], part) || (part === "中午" && h < 5) : !m[2] && h < 6;
    if (h < 12 && late && !(night && h < 5)) h += 12;             // 「晚上一點」是凌晨
    if (h === 12 && (night || part === "凌晨")) h = 0;
    return { time: h > 24 ? "" : ("0" + (h % 24)).slice(-2) + ":" + (m[2] || (m[3] ? "30" : "00")), near: near, count: (text.match(/\d{1,2}(?::\d{2}|點(?!心))|[一二三四五六七八九十兩]{1,3}點(?!心)/g) || []).length };
  }

  function budgetIn(q) {
    var number = "(\\d{2,5}|[一二三四五六七八九兩]?百[一二三四五六七八九十零]*|[一二三四五六七八九]?十)";
    var m = q.match(new RegExp(number + "(?:元|塊|圓|以內|以下)")) || q.match(/\$(\d{2,5})/) || q.match(new RegExp("(?:^|[^\\d:點])" + number + "(?:內(?!用)|左右|上下)")) || q.match(new RegExp("預算(?:只有|大概|大約|約|是)?" + number));
    if (!m) return /銅板|便宜|平價|沒錢/.test(q) ? 100 : /不(?:要|想|用|能)?太?貴|別太貴/.test(q) ? 250 : 0;   // 「不要太貴」＝不要 $$$
    // 「4 個人總共 800 元」要換成一個人的預算
    var people = /每人|每個人|一個人|一人/.test(q) ? null : q.match(/(\d{1,2}|[兩二三四五六七八九十])個?人/);
    return Math.floor(toNumber(m[1]) / (people ? toNumber(people[1]) || 1 : 1));
  }

  function localParse(question, shops, now) {
    if (now === undefined) now = F.taipeiNow();
    var c = { intent: "推薦", day: "", time: "", budget: 0, categories: [], keywords: [], avoidKeywords: [], wantTags: [], avoidTags: [], periods: [], cannotJudge: [] };
    var names = shops.map(function (s) { return plain([s.name].concat(s.must).join("|")).replace(/[\d元（）()]/g, "|"); }).join("|");
    var q = foodWords(plain(question)).replace(/(\d),(?=\d{3})/g, "$1").replace(/[，。！？；,.!?~～;]/g, "|"), no = [], m;
    var whole = !/過敏|不耐/.test(q);   // 說到過敏時照樣拆開，寧可少推薦
    var avoid = function (found) { c.avoidKeywords = c.avoidKeywords.concat(found.words); no = no.concat(found.categories); };

    // 先處理不吃的食物並從句子裡拿掉，才不會反而拿去找店
    q = q.replace(/乳糖不耐症?/g, "對乳糖過敏").replace(/(對[^|過]+?)(?:有一?點|有些|輕微|嚴重|容易|[會很都有])+過敏/g, "$1過敏")
      .replace(/過敏(?:原|源|的)?(?:食物|東西)?(?:[是為有]|[:：])+([^|]+)/g, function (all, rest) {   // 「過敏原是蝦子」「食物過敏：蝦子」
        var found = foodsIn(rest, names, true);
        if (!found.words.length) return all;
        found.categories = [];
        avoid(found);
        return "|" + rest.slice(found.length);
      }).replace(/(對[^過]*?|[^|]*?)過敏(?!原)/g, function (all, before) {
      var cut = before.match(/^(.*?對|.*有)?(.*)$/), found = foodsIn(cut[2], names, false);
      if (!found.words.length) found = foodsIn(before, names, false);
      if (!found.words.length && /對$/.test(cut[1] || "") && cut[2].length < 7) found.words = [cut[2]];
      found.categories = [];
      avoid(found);
      return (cut[1] || "").replace(/我?[對有]$/, "") + "|";
    });
    // 「剛吃飽」「晚餐後」「吃完午餐」說的是已經吃過的，不是現在想吃的
    if (now % F.DAY >= 11 * 60) q = q.replace(/今早/g, "|");   // 中午以後說「今早」是在講已經過去的事
    var said = q;
    q = q.replace(/剛剛?吃飽(?:飯|了)?|吃飽(?:飯|了|以?後)|飯[前後]|[早午晚]餐(?:[以之]?[前後]|(?:已經|剛剛?)*吃(?:過|完|飽|了)了?)|[吃喝](?:過|完|了)了?(?:[早午晚]餐|飯)了?/g, "|");
    // 每個「不吃」前面先切開，才會各自處理。「有沒有」「不怕」「沒吃過」不算
    var NO = "不(?:太|是很|怎麼)?(?:可以|喜歡|習慣|[想能敢愛])?[吃喝]|不(?:太|是很|怎麼)?(?:喜歡|愛)|不要[吃喝加有]?|不[加含]|別[吃喝]|(?:沒辦法|無法)[吃喝]|討厭|避開|沒有(?![吃喝]過)|怕|除了(?!.*[還也][想要])|[吃喝](?:過|完|膩|了)了?";
    q = q.replace(new RegExp("([有不沒要想能敢]|有人|誰)?(" + NO + ")", "g"), function (all, pre, word) {
      return (pre === "有" && word === "沒有") || (pre === "不" && word === "怕") || (/^(?:有|沒|有人|誰)$/.test(pre) && /^[吃喝]/.test(word)) || (pre && word.indexOf("不" + pre) === 0) ? all : (pre || "") + "|" + word;
    });
    q = q.replace(new RegExp("([^|]*)\\|(" + NO + ")([^|]*)", "g"), function (all, before, word, rest) {
      var found = foodsIn(rest, names, true, whole);
      if (word === "沒有" && !/^(?:的|就)/.test(rest.slice(found.length))) return all;   // 「沒有火鍋店嗎」是在問有沒有，「沒有牛肉的」才是不吃
      if (found.length) { avoid(found); return before + "|" + rest.slice(found.length); }
      // 食物寫在前面：「羊肉我不吃」「豆花吃過了」
      var head = before.replace(/^(?:我|但是?|可是|還有)+/, "").replace(/(?:我|都|也|已經|昨天|剛剛?)+$/, "");
      if (/[吃喝]/.test(word) && head && !/^(?:太|很)/.test(rest)) {
        found = foodsIn(head, names, true, whole);
        if (found.length === head.length) { avoid(found); return "|" + rest; }
      }
      if (!/^(?:不|別|討厭|避開)/.test(word) || !/^[^、]{2,4}$/.test(rest) || /排隊|太|很|現金|等|貴|遠|走|人|餐|宵夜/.test(rest)) return all;
      c.cannotJudge.push("不要" + rest);
      return before + "|";
    }).replace(/([^|]+?)(?:以外|之外|除外|(?:我|都)*不行)/g, function (all, before) {   // 「豆花以外的甜點」
      var found = foodsIn(before, names, true, whole);
      if (found.length !== before.length) return all;
      avoid(found);
      return "|";
    }).replace(/、/g, "|").replace(/[少去微]冰|正常冰|[半少微無]糖/g, "");

    // 「12/22」「12月22日」「22號」「大後天」換成星期幾。一週以後的店休查不到，要說明
    var today = Math.floor(now / F.DAY), todayNumber = F.dateNumber(now), days = null;
    q = q.replace(/大後天/g, function () { days = 3; return "|"; })
      .replace(/(\d{1,2})[\/月](\d{1,2})[日號]?(?![\d:點])|(\d{1,2})號(?!店)/g, function (all, month, date, only) {
        var base = new Date(todayNumber * 86400000), y = base.getUTCFullYear(), mo = only ? base.getUTCMonth() : month - 1, d = Number(only || date);
        if (mo > 11 || d < 1 || d > 31) return all;
        var n = Date.UTC(y, mo, d) / 86400000;
        if (n < todayNumber) n = Date.UTC(only ? y : y + 1, only ? mo + 1 : mo, d) / 86400000;
        days = n - todayNumber;
        if (days > 6) c.cannotJudge.push(all + "當天的店休");
        return "|";
      });
    var day = q.match(/(今天|今晚|明天|明晚|後天)/) || q.match(/(今早|明早)/), week = q.match(/(?:週|周|星期|禮拜)([日天一二三四五六])/);
    if (days !== null) c.day = DAY_WORDS[days] || F.DAYS[(today + days) % 7];
    else if (day) c.day = { "今晚": "今天", "今早": "今天", "明晚": "明天", "明早": "明天" }[day[1]] || day[1];
    else if (week) c.day = week[1].replace("天", "日");
    else if (/週末|周末/.test(q)) c.day = "六";

    var part = partOf(q) || partOf(said), clock = clockIn(q, part);
    c.time = clock.time;
    c.near = clock.near;
    c.clocks = clock.count;
    part = clock.near || part;
    if (isNaN(F.toMin(c.time))) c.time = /現在|等一下|等下|待會|馬上/.test(q) ? "現在" : part || "";
    // 「明晚一點」「週六晚上十二點」其實是隔天的凌晨
    // 要緊接著說才算，「明天放假，晚上十二點」是今晚
    else if (c.day && c.day !== "今天" && has(["晚上", "深夜"], part) && F.toMin(c.time) < 5 * 60 && (days !== null || /(?:明天?|後天|(?:週|周|星期|禮拜)[日天一二三四五六末])(?:[^|晚]*[吃喝]|(?:的|我們?|大概|大約)*(?:晚|宵夜|消夜|深夜))/.test(q))) {
      c.nextDay = true;
      c.day = c.day === "明天" ? "後天" : has(F.DAYS, c.day) ? F.DAYS[(F.DAYS.indexOf(c.day) + 1) % 7] : c.day;
    }

    // 下午說「6點吃飯」是晚上六點，不是已經過去的早上六點
    var min = F.toMin(c.time), nowMin = now % F.DAY;
    if (!part && has(["", "今天"], c.day) && min >= 6 * 60 && min < nowMin && min + 720 > nowMin) c.time = F.toTime(min + 720);

    c.budget = budgetIn(q);
    WORDS.categories.forEach(function (w) { if (w[0].test(q)) c.categories = unique(c.categories.concat(w[1])); });
    if (no.length) {
      var left = function (list) { return list.filter(function (x) { return !has(no, x); }); };
      c.categories = left(c.categories).length ? left(c.categories) : left(MAIN);
    }
    c.wantTags = WORDS.want.filter(function (w) { return w[0].test(q); }).map(function (w) { return w[1]; });
    c.avoidTags = WORDS.avoid.filter(function (w) { return w[0].test(q); }).map(function (w) { return w[1]; });
    WORDS.unknown.forEach(function (w) {
      if (!(m = q.match(w[0]))) return;
      var asIs = has(["地區", "日期"], w[1]);
      c.cannotJudge.push(asIs ? m[0] : w[1]);
      if (asIs) q = q.replace(m[0], "|");   // 「民族路」不是在找「民族鍋燒」
    });

    // 點名的食物：常見食物整個詞比對；其他的看問題裡有哪些字也出現在店名或推薦品項裡（取最長的）
    c.keywords = q.match(FOODS) || [];
    q.replace(FOODS, "|").split("|").forEach(function (piece) {
      for (var i = 0; i < piece.length - 1; i++) {
        for (var size = Math.min(8, piece.length - i); size >= 2; size--) {
          var word = piece.slice(i, i + size);
          if (names.indexOf(word) === -1 || /^[a-z']{1,4}$/.test(word)) continue;   // 英文太短的是碰巧一樣
          if (COMMON.test(word)) { i += size - 1; break; }   // 整個跳過，「早餐店」才不會變成「餐店」
          // 「鵝肉飯」不是「肉飯」：前面還有肉的種類時要算在一起
          c.keywords.push((/[牛豬雞鴨鵝羊魚蝦]/.test(piece.charAt(i - 1)) ? piece.charAt(i - 1) : "") + word);
          i += size - 1;
          break;
        }
      }
    });
    // 資料裡沒有的食物也要記下來，才能告訴使用者沒有
    if (!c.keywords.length) (q.match(/(?:想吃|想喝|要吃|要喝|有沒有賣?|有賣|哪裡有賣?|哪裡吃)[^|]+/g) || []).forEach(function (x) {
      var word = x.replace(/^(?:想吃|想喝|要吃|要喝|有沒有賣?|有賣|哪裡有賣?|哪裡吃)/, "").replace(/^(?:一?[點些碗份杯盤個]|好吃的|好喝的)+/, "")
        .replace(/(?:的|了|嗎|呢|喔|啊|耶|得到)+$/, "");
      if ((/^.{2,4}$/.test(word) && !GENERAL.test(word)) || /^[粥湯辣魚蝦蛋鴨雞羊]$/.test(word)) c.keywords.push(word);
    });
    c.keywords = unique(c.keywords).slice(0, 3);

    // 「中午吃什麼」「好餓」是要吃飽，不是要喝飲料
    if (!c.categories.length && !c.keywords.length && (/餓/.test(q) || (/吃/.test(q) && has(["中午", "傍晚", "晚上", "深夜"], part)))) {
      c.categories = MAIN.concat(has(["晚上", "深夜"], part) ? ["宵夜"] : []);
    }

    var periods = WORDS.periods.filter(function (p) { return p[1].test(q); });
    // 「從早餐吃到宵夜」「下午到晚上的行程」：中間的時段也要排
    var span = /吃|行程|路線|規劃|安排/.test(q) && q.match(/(早上|早餐|中午|午餐|下午|傍晚|晚餐)[^|開]{0,6}?到(中午|午餐|下午|傍晚|晚餐|晚上|宵夜|消夜)/);
    if (span) {
      var order = [/早/, /午餐|中午/, /下午/, /傍晚|晚餐/, /晚上|宵夜|消夜/];
      var place = function (word) { return order.findIndex(function (re) { return re.test(word); }); };
      if (place(span[2]) > place(span[1])) periods = WORDS.periods.slice(place(span[1]), place(span[2]) + 1);
    }
    c.span = !!span;
    var meals = periods.filter(function (p) { return p[0] !== "下午"; }).length;   // 「早餐想吃甜點」不是排行程
    var asking = c.cannotJudge.length && /有什麼|哪/.test(q);   // 「附近有什麼」
    var food = asking || [c.categories, c.keywords, c.avoidKeywords, c.wantTags, c.avoidTags].some(function (x) { return x.length; }) || c.budget;
    if (new RegExp("(^|[^從自])" + CITIES + "(?![人來])").test(q) && !/台南/.test(q)) c.intent = "其他";
    else if (/行程|路線|一整天|一日|吃一天/.test(q) || meals > 1 || (span && periods.length > 1)) {
      c.intent = "排行程";
      c.time = "";
      c.periods = periods.length > 1 ? periods.map(function (p) {
        return { name: p[0], categories: p[0] === "下午" && p[1].test(q) ? c.categories.filter(function (x) { return has(["甜點", "飲料", "咖啡"], x); }) : [] };
      }) : [];
    } else if (!food && !/吃|喝|餓|店|餐廳|推薦|隨便|都可以|地方|還有什麼|有開|還開/.test(q)) {
      c.intent = "其他";
    }
    return c;
  }

  // ---------- 六、整理 AI 的回答 ----------

  // 「咖啡廳」「甜的」「麵店」是類別，不是點名的食物，拿去比對店名會變成找不到店
  var GENERIC = /^(?:台灣|台南|在地|熱的?|冰的?|好[吃喝]的?)*(?:咖啡[廳店館]?|甜[的點食]|冰的|點心|下午茶|飲料店?|手搖飲?|喝的|早餐店?|早點|午餐|晚餐|正餐|主食|鹹的|宵夜|消夜|小吃店?|美食|麵食|麵店|飯食)$/;

  // 意思對、寫法不標準的回答，換成程式看得懂的寫法。local 是同一個問題的關鍵字版結果，用來補 AI 漏掉的。
  // 關鍵字版比 AI 更容易看錯，所以只補有把握的；AI 已經說清楚的不能改。
  // 只用在 AI 的回答。使用者自己改過的條件不能再補，不然拿掉的條件會跑回來。
  function tidy(raw, local) {
    raw = Object.assign({}, raw);
    var strings = function (x) { return (Array.isArray(x) ? x : []).filter(function (w) { return typeof w === "string"; }).map(function (w) { return foodWords(w.trim()); }); };
    var avoid = strings(raw.avoidKeywords).join("、").split(/\s*[、，,/]\s*/).filter(Boolean), wanted = strings(raw.keywords);
    var generic = wanted.filter(function (w) { return GENERIC.test(w); });
    raw.keywords = wanted.filter(function (w) { return !has(generic, w) && !has(avoid, w); });
    if (!strings(raw.categories).length) WORDS.categories.forEach(function (c) {
      if (generic.some(function (w) { return c[0].test(w); })) raw.categories = unique((raw.categories || []).concat(c[1]));
    });
    // 「海鮮」「豬肉」要換成菜名會用的字，並加上關鍵字版找到的
    // 但點名想吃的不能變成不吃（「朋友吃了蝦仁飯很推薦」），AI 寫了完整菜名時也不加其中一部分的字
    var missed = local.avoidKeywords.filter(function (w) {
      return !raw.keywords.some(function (k) { return k.indexOf(w) !== -1; }) && !avoid.some(function (a) { return !AVOID[a] && a !== w && a.indexOf(w) !== -1; });
    });
    raw.avoidKeywords = unique(avoid.reduce(function (all, w) { return all.concat(AVOID[w] || w); }, missed));
    var time = typeof raw.time === "string" ? raw.time.trim() : "", min = F.toMin(time);
    if (time && time !== "現在" && !PARTS[time] && isNaN(min)) raw.time = time = partOf(time) || local.time;
    // 早晚要緊接在鐘點前面才能改，不然「明天七點下班」會變成早上，「早上十點到台南，晚上想吃麵」會變成十點
    var late = function (p) { return has(["晚上", "深夜", "凌晨"], p) ? "晚上" : p; }, clock = F.toMin(local.time);
    if (local.near && !isNaN(clock)) {
      if (local.clocks === 1 && Math.abs(min - clock) === F.DAY / 2) raw.time = local.time;   // 「下午三點」寫成 03:00
      if (PARTS[time] && late(time) === late(local.near) && !(time === "深夜" && clock >= 5 * 60 && clock < 21 * 60)) raw.time = local.time;   // 「晚上十點以後」只寫成晚上。「晚上七點看電影，看完吃宵夜」不算
      if (local.nextDay && raw.time === local.time && raw.day !== "今天") raw.day = local.day;   // 「明晚一點」是後天凌晨
    }
    raw.periods = (Array.isArray(raw.periods) ? raw.periods : []).map(function (p) {
      p = typeof p === "string" ? { name: p } : p || {};
      var meal = WORDS.periods.filter(function (x) { return x[0] === p.name || x[1].test(p.name); })[0];
      return { name: meal && meal[0], categories: p.categories };
    });
    // 「從中午一路吃到晚餐」漏掉中間的下午。沒說「從○到○」就不補，可能是使用者說不用排的（「飯店有附早餐」）
    if (local.span && raw.intent === local.intent) local.periods.forEach(function (p) {
      if (!raw.periods.some(function (x) { return x.name === p.name; })) raw.periods.push(p);
    });
    // 地址、時間、價格其實都有，不吃的食物已經列入條件，不能說查不到
    raw.cannotJudge = strings(raw.cannotJudge).filter(function (w) {
      return !/在哪|哪裡|地址|幾點|營業|多少錢|價格|價位|英文|過敏/.test(w) && !avoid.some(function (a) { return w.indexOf(a) !== -1; });
    });
    return raw;
  }

  // ---------- 七、整個流程 ----------

  // opts：question、shops、now、post（呼叫 AI 的函式，沒有就用關鍵字）、onStep，
  //       cond 和 change（使用者改過的條件和說明，有的話跳過第一步）
  function answer(opts) {
    var shops = opts.shops, step = opts.onStep || function () {};
    // 使用者改過條件時，也要讓 AI 知道，才不會照舊的條件寫原因
    var asked = opts.question + (opts.change ? "（條件已改成：" + opts.change + "）" : "").slice(0, 300);   // worker 最多收 300 字
    var out = { question: opts.question, parsedBy: "ai", pickedBy: "ai", log: [], error: "" };
    var failed = function (e) { out.error = (e && e.code) || "unknown"; };
    var post = opts.post;

    function readQuestion() {
      if (opts.cond) { out.parsedBy = opts.parsedBy || "ai"; return Promise.resolve(opts.cond); }
      var local = function () { out.parsedBy = "keyword"; return localParse(opts.question, shops, opts.now); };
      if (!post) return Promise.resolve(local());
      step(1);
      return post("/parse", { question: opts.question }).then(function (raw) {
        return tidy(raw, localParse(opts.question, shops, opts.now));
      }).catch(function (e) { failed(e); return local(); });
    }

    return readQuestion().then(function (raw) {
      out.cond = normalize(raw);
      // 過敏跟健康有關，不管 AI 有沒有看懂都要處理：一定會提醒，程式認得的食物也一定會避開
      out.allergy = out.cond.allergy = /過敏|不耐|allerg/i.test(opts.question);
      if (out.allergy) {
        out.cond.avoidKeywords = unique(localParse(opts.question, shops, opts.now).avoidKeywords.concat(out.cond.avoidKeywords));
        out.cond.cannotJudge = out.cond.cannotJudge.filter(function (x) { return !/過敏|不耐/.test(x); });   // 另外有專門的提醒
      }
      // 吃素也一樣由程式處理，不能推薦一眼就看得出有肉的店
      if (has(out.cond.wantTags, "素食友善") || VEGETARIAN.test(opts.question)) out.cond.vegetarian = true;
      // 沒有任何店標示的特色（例如素食友善）沒辦法篩選，改成提醒使用者
      out.unmarked = out.cond.wantTags.filter(function (t) { return !shops.some(function (s) { return has(s.tags || [], t); }); });
      out.cond.wantTags = out.cond.wantTags.filter(function (t) { return !has(out.unmarked, t); });
      if (out.cond.intent === "其他") { out.picks = []; return out; }
      step(2);
      out.found = search(shops, out.cond, opts.now);
      out.pickedBy = "data";
      out.picks = plainPicks(out.found);
      // 說到過敏、卻不知道對什麼過敏（或寫成程式比對不到的英文）：先問清楚，不推薦
      out.askAllergy = out.allergy && !out.cond.avoidKeywords.some(function (w) { return /[\u4e00-\u9fff]/.test(w); }) && !/(?:沒有?|不會)過敏|過敏原(?![是為有:：])/.test(opts.question);
      if (out.askAllergy) out.picks = [];
      // 第一步就連不上時，不用再試一次。說到過敏時由程式挑，AI 可能會寫「不含花生」，但店家資料沒有過敏原資訊
      if (!out.picks.length || !post || out.error || out.allergy) return out;
      step(3);
      return post("/pick", pickRequest(asked, out.found)).then(function (raw) {
        var checked = checkPicks(raw, out.found, asked);
        out.log = checked.log;
        out.picks = checked.picks;
        if (checked.picks.some(function (p) { return p.by === "ai"; })) out.pickedBy = "ai";
        return out;
      }, function (e) { failed(e); return out; });
    });
  }

  window.FoodAssistant = {
    normalize: normalize, tidy: tidy, isNow: isNow, resolveWhen: resolveWhen, whenLabel: whenLabel, search: search, pickRequest: pickRequest,
    checkPicks: checkPicks, reasonProblem: reasonProblem, wrongPrice: wrongPrice, localParse: localParse, answer: answer
  };
})();
