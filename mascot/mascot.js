/*
  mascot.js
  ---------
  深葵夜的引擎。页面只负责引用脚本，并调用 Shenkuiye.start(配置)。
  台词在 mascot-persona.js，事件表在 mascot-events.js，测验在 quizzes/。
  普通脚本，没有 type="module"，file:// 直接打开也能跑。

  她现在有三个出场方式，都由读者主动触发，没有任何自动弹出：
    1. 全站右下角一个圆形小头像，点开是一块小面板（一句话、换一句、复习入口、先收起）。
    2. 首页的欢迎卡：页面里写好的一块内嵌卡片，这里只负责把欢迎语和表情填进去。
    3. 课文页的复习测验：读者点「和深葵夜一起复习」才会全屏打开。
  表情图只在用到时才下载，不预加载。

  月相：先用下面的本地公式，立刻可用，不等任何网络。
  在线月相（美国海军天文台的公开接口）只在读者第一次点开面板时才后台去取，
  取不到就继续用本地公式，不会拖慢任何界面。

  月相公式对照过这些已知时刻，相位差都在大约半天以内，
  多数在几小时内，足够判断「今晚是哪一种月相」：
    2026-02-17 日环食（朔）         公式的新月在同一天
    2026-03-03 11:34 UT 月全食食甚  公式满月约 07:36 UT
    2026-08-12 日全食（朔）         公式的新月在同一天
    2026-08-28 04:14 UT 月偏食食甚  公式满月约 07:00 UT
    2026-12-24 01:28 UT 满月        公式约 01:16 UT
    2027-01-07 20:24 UT 新月        公式约 19:03 UT
*/
(function () {
  var SYNODIC = 29.530588853;
  var PHASE_NAME = {
    new: "新月",
    waxingCrescent: "峨眉月",
    firstQuarter: "上弦月",
    waxingGibbous: "盈凸月",
    full: "满月",
    waningGibbous: "亏凸月",
    lastQuarter: "下弦月",
    waningCrescent: "残月"
  };
  /* 「先收起」只管这一次访问（sessionStorage）：关掉标签页再来，小头像就回来了。 */
  var KEY_AWAY = "shenkuiye.awayThisVisit";
  /* 小圆点只在读者第一次点开面板之前出现，不闪烁。 */
  var KEY_SEEN = "shenkuiye.avatarSeen";

  var state = {
    root: "mascot/",
    page: "companion",
    lesson: "",
    online: [],
    onlineAsked: false,
    mode: "",
    sideAt: -1,
    bank: null,
    quiz: null,
    resume: null,
    returnFocus: null,
    scrollTimer: 0
  };

  function persona() {
    return window.SHENKUIYE_PERSONA || {};
  }

  function pad(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function dayKey(date) {
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  }

  function dayIndex(key) {
    var p = String(key).split("-");
    return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000);
  }

  function hash(text) {
    var h = 2166136261;
    text = String(text);
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function pick(list, seed) {
    if (!list || !list.length) return null;
    return list[hash(seed) % list.length];
  }

  function fill(text, map) {
    return String(text).replace(/\{(\w+)\}/g, function (_, key) {
      return map[key] != null ? map[key] : "";
    });
  }

  function storageGet(key) {
    try {
      return localStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (err) {
      /* 有的浏览器在 file:// 下会拒绝本地存储，页面仍能用。 */
    }
  }

  function moonPhase(date) {
    var pi = Math.PI;
    var rad = pi / 180;
    var dayMs = 86400000;
    var d = date.valueOf() / dayMs - 0.5 + 2440588 - 2451545;

    function sin(x) { return Math.sin(x); }
    function cos(x) { return Math.cos(x); }
    function rightAscension(l, b) {
      return Math.atan2(sin(l) * cos(rad * 23.4397) - Math.tan(b) * sin(rad * 23.4397), cos(l));
    }
    function declination(l, b) {
      return Math.asin(sin(b) * cos(rad * 23.4397) + cos(b) * sin(rad * 23.4397) * sin(l));
    }

    var mean = rad * (357.5291 + 0.98560028 * d);
    var center = rad * (1.9148 * sin(mean) + 0.02 * sin(2 * mean) + 0.0003 * sin(3 * mean));
    var sunLon = mean + center + rad * 102.9372 + pi;
    var sunDec = declination(sunLon, 0);
    var sunRa = rightAscension(sunLon, 0);

    var moonLon = rad * (218.316 + 13.176396 * d);
    var moonMean = rad * (134.963 + 13.064993 * d);
    var moonLatArg = rad * (93.272 + 13.229350 * d);
    var lon = moonLon + rad * 6.289 * sin(moonMean);
    var lat = rad * 5.128 * sin(moonLatArg);
    var dist = 385001 - 20905 * cos(moonMean);
    var moonDec = declination(lon, lat);
    var moonRa = rightAscension(lon, lat);

    var sunDist = 149598000;
    var cosPhi = sin(sunDec) * sin(moonDec) + cos(sunDec) * cos(moonDec) * cos(sunRa - moonRa);
    cosPhi = Math.max(-1, Math.min(1, cosPhi));
    var phi = Math.acos(cosPhi);
    var inc = Math.atan2(sunDist * sin(phi), dist - sunDist * cos(phi));
    var angle = Math.atan2(
      cos(sunDec) * sin(sunRa - moonRa),
      sin(sunDec) * cos(moonDec) - cos(sunDec) * sin(moonDec) * cos(sunRa - moonRa)
    );
    var phase = 0.5 + 0.5 * inc * (angle < 0 ? -1 : 1) / pi;
    phase = ((phase % 1) + 1) % 1;
    var age = phase * SYNODIC;
    var id = classify(age);
    return {
      phase: phase,
      ageDays: age,
      illumination: (1 + Math.cos(inc)) / 2,
      id: id,
      name: PHASE_NAME[id],
      waxing: age < SYNODIC / 2,
      source: "local"
    };
  }

  function classify(age) {
    var half = SYNODIC / 2;
    if (Math.min(age, SYNODIC - age) <= 1.5) return "new";
    if (Math.abs(age - half) <= 1.5) return "full";
    if (age < half) {
      if (age < 5.8) return "waxingCrescent";
      if (age < 9.6) return "firstQuarter";
      return "waxingGibbous";
    }
    if (age < half + 4.6) return "waningGibbous";
    if (age < half + 8.4) return "lastQuarter";
    return "waningCrescent";
  }

  function slotOf(date) {
    var hour = date.getHours();
    if (hour >= 5 && hour < 11) return "morning";
    if (hour >= 11 && hour < 14) return "noon";
    if (hour >= 14 && hour < 18) return "afternoon";
    if (hour >= 18 && hour < 22) return "evening";
    return "latenight";
  }

  function seasonOf(key, events) {
    var today = dayIndex(key);
    var map = { "立春": "spring", "立夏": "summer", "立秋": "autumn", "立冬": "winter" };
    var best = -1e15;
    var season = "";
    for (var i = 0; i < events.length; i++) {
      var item = events[i];
      if (!item || item.kind !== "term" || !map[item.name]) continue;
      var index = dayIndex(item.date);
      if (index <= today && index > best) {
        best = index;
        season = map[item.name];
      }
    }
    if (season) return season;
    var parts = key.split("-");
    var md = (+parts[1]) * 100 + (+parts[2]);
    if (md >= 204 && md < 506) return "spring";
    if (md >= 506 && md < 808) return "summer";
    if (md >= 808 && md < 1108) return "autumn";
    return "winter";
  }

  function nearbyEvents(key, events) {
    var today = dayIndex(key);
    var priority = { eclipse: 0, meteor: 1, conjunction: 2, term: 3 };
    var list = [];
    for (var i = 0; i < events.length; i++) {
      var item = events[i];
      if (!item || !item.date || item.kind === "moon") continue;
      var delta = dayIndex(item.date) - today;
      if (delta < -1 || delta > 2) continue;
      list.push({ item: item, delta: delta });
    }
    list.sort(function (a, b) {
      var ad = Math.abs(a.delta);
      var bd = Math.abs(b.delta);
      if (ad !== bd) return ad - bd;
      return (priority[a.item.kind] || 5) - (priority[b.item.kind] || 5);
    });
    if (!list.length) return [];
    var best = Math.abs(list[0].delta);
    var chosen = [];
    for (var j = 0; j < list.length && chosen.length < 2; j++) {
      if (Math.abs(list[j].delta) !== best) break;
      chosen.push({
        name: list[j].item.name,
        detail: list[j].item.detail || "",
        delta: list[j].delta
      });
    }
    return chosen;
  }

  function parseUsno(json) {
    var rows = (json && (json.phasedata || json.phaseData)) || [];
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i] || {};
      var label = String(row.phase || "");
      var id = "";
      if (/new/i.test(label)) id = "new";
      else if (/full/i.test(label)) id = "full";
      else if (/first/i.test(label)) id = "firstQuarter";
      else if (/last/i.test(label)) id = "lastQuarter";
      if (!id) continue;
      var time = String(row.time || "0:0").split(":");
      var when = new Date(Date.UTC(+row.year, +row.month - 1, +row.day, +time[0] || 0, +time[1] || 0));
      if (!isNaN(when.getTime())) out.push({ id: id, when: when });
    }
    return out;
  }

  function loadOnline(ms) {
    var year = new Date().getFullYear();
    var url = "https://aa.usno.navy.mil/api/moon/phases/year?year=" + year;
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (ctrl) ctrl.abort();
    }, ms);
    var options = ctrl ? { signal: ctrl.signal } : undefined;
    return fetch(url, options).then(function (res) {
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    }).then(function (json) {
      var parsed = parseUsno(json);
      if (parsed.length) state.online = parsed;
    }).catch(function () {
      /* 离线、file:// 被拦截、或接口变更，都留在本地月相。 */
    }).then(function () {
      clearTimeout(timer);
    });
  }

  function withOnline(moon, now) {
    var phases = state.online;
    if (!phases || !phases.length) return moon;
    var best = null;
    var bestHours = 1e9;
    for (var i = 0; i < phases.length; i++) {
      var hours = Math.abs(phases[i].when.getTime() - now.getTime()) / 3600000;
      if (hours < bestHours) {
        bestHours = hours;
        best = phases[i];
      }
    }
    if (!best || bestHours > 18) return moon;
    return {
      phase: moon.phase,
      ageDays: moon.ageDays,
      illumination: moon.illumination,
      id: best.id,
      name: PHASE_NAME[best.id] || moon.name,
      waxing: moon.waxing,
      source: "usno"
    };
  }

  function context(now) {
    now = now || new Date();
    var key = dayKey(now);
    var events = window.SHENKUIYE_EVENTS || [];
    return {
      dayKey: key,
      slot: slotOf(now),
      season: seasonOf(key, events),
      moon: withOnline(moonPhase(now), now),
      events: nearbyEvents(key, events)
    };
  }

  function eventLine(ctx) {
    var events = ctx.events;
    var bank = persona().event;
    if (!events || !events.length || !bank) return null;
    var kind = events[0].delta > 0 ? "soon" : events[0].delta < 0 ? "recent" : "today";
    var template = pick(bank[kind], ctx.dayKey + kind);
    if (!template) return null;
    var when = events[0].delta === 1 ? "明天" : events[0].delta === 2 ? "后天" : "就这两天";
    return {
      expression: template.expression,
      text: fill(template.text, {
        name: events.map(function (item) { return item.name; }).join("，还有"),
        detail: events.map(function (item) { return item.detail; }).join(""),
        when: when
      })
    };
  }

  function buildWelcome(ctx) {
    var data = persona();
    var lines = [];
    var open = pick((data.welcome && data.welcome[ctx.slot]) || [], ctx.dayKey + "open");
    var season = pick((data.season && data.season[ctx.season]) || [], ctx.dayKey + "season");
    var moon = pick((data.moon && data.moon[ctx.moon.id]) || [], ctx.dayKey + "moon");
    [open, season, moon].forEach(function (line) {
      if (line) lines.push(line);
    });
    var extra = eventLine(ctx);
    if (extra) lines.push(extra);
    var closing = pick(data.closing, ctx.dayKey + "close");
    if (closing) lines.push(closing);
    if (!lines.length) {
      lines.push({ expression: "normal", text: "观星者，你来了。" });
    }
    return lines;
  }

  function sidePool(ctx) {
    var data = persona();
    var pool = []
      .concat((data.side && data.side[ctx.slot]) || [])
      .concat((data.sideSeason && data.sideSeason[ctx.season]) || [])
      .concat((data.sideMoon && data.sideMoon[ctx.moon.id]) || []);
    var extra = eventLine(ctx);
    if (extra) pool.push(extra);
    return pool;
  }

  function setSprite(img, expression) {
    var names = persona().expressions || {};
    var name = names[expression] ? expression : "normal";
    img.src = state.root + "img/" + name + ".webp";
    img.alt = "深葵夜" + (names[name] ? "，" + names[name] : "");
  }

  function paintLine(line) {
    setSprite(state.sprite, line && line.expression);
    state.textEl.textContent = "";
    if (line && line.text) {
      var p = document.createElement("p");
      p.textContent = line.text;
      state.textEl.appendChild(p);
    }
    if (line && line.anchor && line.section) {
      var link = document.createElement("a");
      link.href = line.anchor;
      link.setAttribute("data-sk-jump", "1");
      link.textContent = "去看「" + line.section + "」";
      state.textEl.appendChild(link);
    }
  }

  function resetOverlay() {
    var overlay = state.overlay;
    if (!overlay) return;
    overlay.scrollTop = 0;
    overlay.scrollLeft = 0;
    var stage = overlay.querySelector(".sk-stage");
    var body = overlay.querySelector(".sk-body");
    if (stage) stage.scrollTop = 0;
    if (body) body.scrollTop = 0;
  }

  function alignOverlay() {
    var overlay = state.overlay;
    if (!overlay || overlay.hidden) return;
    overlay.style.top = "0px";
    overlay.style.left = "0px";
    var rect = overlay.getBoundingClientRect();
    if (Math.abs(rect.top) > 1) overlay.style.top = (-rect.top) + "px";
    if (Math.abs(rect.left) > 1) overlay.style.left = (-rect.left) + "px";
    resetOverlay();
  }


  function sessionGet(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function sessionSet(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (err) {
      /* 存不了也没关系，只是「先收起」不会跨页记住。 */
    }
  }

  function showOverlay() {
    state.returnFocus = document.activeElement;
    state.lockY = window.scrollY || document.documentElement.scrollTop || 0;
    document.body.style.top = "-" + state.lockY + "px";
    document.body.classList.add("sk-lock");
    state.overlay.hidden = false;
    alignOverlay();
    window.requestAnimationFrame(alignOverlay);
    if (state.skip && state.skip.focus) state.skip.focus();
  }

  function hideOverlay() {
    var y = state.lockY || 0;
    state.overlay.hidden = true;
    state.overlay.style.top = "";
    state.overlay.style.left = "";
    resetOverlay();
    document.body.classList.remove("sk-lock");
    document.body.style.top = "";
    window.scrollTo(0, y);
    var back = state.returnFocus;
    state.returnFocus = null;
    if (back && back.focus && document.body.contains(back)) {
      try {
        back.focus({ preventScroll: true });
      } catch (err) {
        back.focus();
      }
    }
  }

  /* ---------- 右下角小头像和小面板 ---------- */

  function showAvatar() {
    state.avatar.hidden = false;
    document.body.classList.add("sk-has-avatar");
  }

  function hideAvatar() {
    closePanel(false);
    state.avatar.hidden = true;
    document.body.classList.remove("sk-has-avatar");
  }

  function currentPool() {
    var pool = sidePool(context(new Date()));
    if (!pool.length) pool = buildWelcome(context(new Date()));
    return pool;
  }

  function renderPanelLine() {
    var pool = currentPool();
    if (state.sideAt < 0) {
      var ctx = context(new Date());
      state.sideAt = hash(ctx.dayKey + ctx.slot) % pool.length;
    }
    var line = pool[state.sideAt % pool.length] || { expression: "normal", text: "观星者，你来了。" };
    setSprite(state.panelImg, line.expression);
    state.panelImg.alt = "";
    state.panelText.textContent = line.text || "";
    state.nextBtn.hidden = pool.length < 2;
  }

  function openPanel() {
    if (!state.panel.hidden) return;
    renderPanelLine();
    state.panel.hidden = false;
    state.avatar.setAttribute("aria-expanded", "true");
    state.avatar.classList.remove("sk-unseen");
    storageSet(KEY_SEEN, "1");
    state.panel.focus();
    if (!state.onlineAsked) {
      state.onlineAsked = true;
      loadOnline(4000);
    }
  }

  function closePanel(restoreFocus) {
    if (!state.panel || state.panel.hidden) return;
    var hadFocus = state.panel.contains(document.activeElement);
    state.panel.hidden = true;
    state.avatar.setAttribute("aria-expanded", "false");
    if ((restoreFocus || hadFocus) && !state.avatar.hidden) state.avatar.focus();
  }

  function togglePanel() {
    if (state.panel.hidden) openPanel();
    else closePanel(true);
  }

  function nextLine() {
    state.sideAt += 1;
    renderPanelLine();
  }

  function awayThisVisit() {
    sessionSet(KEY_AWAY, "1");
    hideAvatar();
  }

  function onDocumentClick(event) {
    if (!state.panel || state.panel.hidden) return;
    var target = event.target;
    if (state.panel.contains(target) || state.avatar.contains(target)) return;
    closePanel(false);
  }

  function onScroll() {
    if (!state.avatar) return;
    state.avatar.classList.add("sk-quiet");
    clearTimeout(state.scrollTimer);
    state.scrollTimer = setTimeout(function () {
      state.avatar.classList.remove("sk-quiet");
    }, 700);
  }

  /* ---------- 首页欢迎卡：HTML 里已经写好，这里只填欢迎语和表情 ---------- */

  function fillWelcomeCard() {
    var card = document.querySelector("[data-sk-welcome]");
    if (!card) return;
    var lines = buildWelcome(context(new Date()));
    var line = lines[0];
    if (!line) return;
    var text = card.querySelector("[data-sk-welcome-text]");
    var img = card.querySelector("[data-sk-welcome-img]");
    if (text && line.text) text.textContent = line.text;
    if (img) {
      setSprite(img, line.expression);
      img.alt = "";
    }
  }

  function mountQuizButton() {
    var banks = window.SHENKUIYE_QUIZZES || {};
    var bank = banks[state.lesson];
    if (!bank || !bank.questions || !bank.questions.length) return;
    state.bank = bank;
    var heading = null;
    var headings = document.querySelectorAll("h2");
    for (var i = 0; i < headings.length; i++) {
      if ((headings[i].textContent || "").replace(/\s/g, "") === "小练习") heading = headings[i];
    }
    if (!heading) return;
    var section = heading.closest ? heading.closest("section") : heading.parentNode;
    var holder = document.createElement("p");
    holder.className = "sk-review-launch";
    var button = document.createElement("button");
    button.type = "button";
    button.className = "sk-review-btn";
    button.textContent = "和深葵夜一起复习";
    button.addEventListener("click", openQuiz);
    holder.appendChild(button);
    var list = section.querySelector("ol.exercises");
    if (list) list.insertAdjacentElement("afterend", holder);
    else heading.insertAdjacentElement("afterend", holder);
  }

  function openQuiz() {
    if (!state.bank) return;
    closePanel(false);
    state.quiz = {
      index: -1,
      phase: "intro",
      reactAt: 0,
      reactLines: [],
      correct: 0,
      missed: [],
      afterJump: ""
    };
    state.mode = "quiz";
    state.skip.textContent = "先停一下";
    if (state.resume) {
      state.resume.remove();
      state.resume = null;
    }
    showOverlay();
    renderQuiz();
  }

  function renderQuiz() {
    var quiz = state.quiz;
    var bank = state.bank;
    if (!quiz || !bank) return;
    state.choicesEl.textContent = "";
    if (quiz.phase === "intro") {
      state.progressEl.textContent = "";
      state.hintEl.hidden = false;
      state.hintEl.textContent = "点击继续";
      paintLine(persona().quizIntro || { expression: "normal", text: "来复习。观星者。" });
      return;
    }
    if (quiz.phase === "ask") {
      var question = bank.questions[quiz.index];
      state.progressEl.textContent = (quiz.index + 1) + " / " + bank.questions.length;
      state.hintEl.hidden = true;
      paintLine({ expression: "normal", text: question.prompt });
      question.choices.forEach(function (choice, index) {
        var button = document.createElement("button");
        button.type = "button";
        button.className = "sk-choice";
        button.textContent = choice;
        button.addEventListener("click", function (event) {
          event.stopPropagation();
          grade(index);
        });
        state.choicesEl.appendChild(button);
      });
      return;
    }
    if (quiz.phase === "react") {
      var line = quiz.reactLines[quiz.reactAt];
      state.progressEl.textContent = (quiz.index + 1) + " / " + bank.questions.length;
      state.hintEl.hidden = false;
      state.hintEl.textContent = quiz.reactAt < quiz.reactLines.length - 1 ? "点击继续" : "点击下一题";
      paintLine(line);
      return;
    }
    renderSummary();
  }

  function grade(index) {
    var quiz = state.quiz;
    var question = state.bank.questions[quiz.index];
    var correct = index === question.answer;
    if (correct) quiz.correct += 1;
    var pack = correct ? question.correct : question.wrong;
    var lines = [{
      expression: (pack && pack.expression) || (correct ? "smug" : "worried"),
      text: (pack && pack.text) || (correct ? "对。" : "不对。")
    }];
    if (!correct) {
      lines.push({
        expression: "worried",
        text: (pack && pack.review) || "",
        anchor: pack && pack.anchor,
        section: pack && pack.section
      });
      quiz.missed.push({
        section: pack && pack.section,
        anchor: pack && pack.anchor,
        review: pack && pack.review
      });
    }
    quiz.reactLines = lines;
    quiz.reactAt = 0;
    quiz.phase = "react";
    renderQuiz();
  }

  function advanceReact() {
    var quiz = state.quiz;
    quiz.reactAt += 1;
    if (quiz.reactAt < quiz.reactLines.length) {
      renderQuiz();
      return;
    }
    goNextQuestion();
  }

  function goNextQuestion() {
    var quiz = state.quiz;
    quiz.index += 1;
    quiz.afterJump = "";
    if (quiz.index >= state.bank.questions.length) quiz.phase = "summary";
    else quiz.phase = "ask";
    renderQuiz();
  }

  function renderSummary() {
    var quiz = state.quiz;
    var total = state.bank.questions.length;
    var key = quiz.correct === total ? "perfect" : (quiz.correct * 2 >= total ? "good" : "poor");
    var bank = (persona().summary && persona().summary[key]) || [];
    var template = bank[0] || { expression: "normal", text: "{correct}／{total}" };
    state.progressEl.textContent = "复习结束";
    state.hintEl.hidden = true;
    paintLine({
      expression: template.expression,
      text: fill(template.text, { correct: String(quiz.correct), total: String(total) })
    });
    if (quiz.missed.length) {
      var list = document.createElement("ul");
      list.className = "sk-missed";
      quiz.missed.forEach(function (item) {
        var li = document.createElement("li");
        if (item.anchor) {
          var link = document.createElement("a");
          link.href = item.anchor;
          link.setAttribute("data-sk-jump", "summary");
          link.textContent = item.section || "这一节";
          li.appendChild(link);
        }
        var note = document.createElement("span");
        note.textContent = (item.anchor ? "：" : "") + (item.review || "");
        li.appendChild(note);
        list.appendChild(li);
      });
      state.textEl.appendChild(list);
    }
    addSummaryButton("先这样", function () { closeQuiz(); });
    addSummaryButton("再来一次", function () { openQuiz(); });
  }

  function addSummaryButton(label, action) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "sk-choice";
    button.textContent = label;
    button.addEventListener("click", function (event) {
      event.stopPropagation();
      action();
    });
    state.choicesEl.appendChild(button);
  }

  function closeQuiz() {
    hideOverlay();
    state.mode = "";
    if (state.resume) {
      state.resume.remove();
      state.resume = null;
    }
  }

  function jumpTo(href, fromSummary) {
    var quiz = state.quiz;
    if (quiz) quiz.afterJump = fromSummary ? "summary" : "next";
    hideOverlay();
    if (!state.resume) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "sk-resume";
      button.textContent = "继续和深葵夜复习";
      button.addEventListener("click", resumeQuiz);
      document.body.appendChild(button);
      state.resume = button;
    }
    if (href && href.charAt(0) === "#") {
      var target = document.querySelector(href);
      if (target) {
        var top = target.getBoundingClientRect().top + (window.scrollY || document.documentElement.scrollTop || 0);
        window.scrollTo(0, Math.max(0, top - 12));
      }
      try {
        history.replaceState(null, "", href);
      } catch (err) {
        /* 地址改不了时，页面仍然会滚到那一节。 */
      }
    }
  }

  function resumeQuiz() {
    if (state.resume) {
      state.resume.remove();
      state.resume = null;
    }
    var quiz = state.quiz;
    if (!quiz) return;
    if (quiz.afterJump === "summary") quiz.phase = "summary";
    else if (quiz.afterJump === "next") goNextQuestion();
    state.mode = "quiz";
    showOverlay();
    if (quiz.afterJump !== "next") renderQuiz();
    quiz.afterJump = "";
    alignOverlay();
  }

  function onOverlayClick(event) {
    var link = event.target.closest && event.target.closest("a[data-sk-jump]");
    if (link) {
      event.preventDefault();
      jumpTo(link.getAttribute("href"), link.getAttribute("data-sk-jump") === "summary");
      return;
    }
    if (event.target.closest && event.target.closest("button")) return;
    if (state.mode !== "quiz" || !state.quiz) return;
    if (state.quiz.phase === "intro") {
      state.quiz.index = 0;
      state.quiz.phase = "ask";
      renderQuiz();
    } else if (state.quiz.phase === "react") {
      advanceReact();
    }
  }

  function trapTab(event) {
    var items = state.overlay.querySelectorAll("button, a[href]");
    var list = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].offsetParent !== null || items[i] === document.activeElement) list.push(items[i]);
    }
    if (!list.length) return;
    var first = list[0];
    var last = list[list.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function onKey(event) {
    if (state.overlay && !state.overlay.hidden) {
      if (event.key === "Escape") {
        if (state.mode === "quiz") closeQuiz();
        return;
      }
      if (event.key === "Tab") {
        trapTab(event);
        return;
      }
      if (event.key !== "Enter" && event.key !== " " && event.key !== "ArrowRight") return;
      var tag = event.target && event.target.tagName;
      if (tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      event.preventDefault();
      onOverlayClick({ target: state.overlay, preventDefault: function () {} });
      return;
    }
    if (event.key === "Escape" && state.panel && !state.panel.hidden) {
      closePanel(true);
    }
  }

  function makeFace(small) {
    var face = document.createElement("span");
    face.className = "sk-face" + (small ? " sk-face-sm" : "");
    var img = document.createElement("img");
    img.alt = "";
    img.width = 540;
    img.height = 960;
    img.decoding = "async";
    face.appendChild(img);
    return { face: face, img: img };
  }

  function makeButton(className, label) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = label;
    return button;
  }

  function buildShell() {
    /* 复习测验用的全屏层。读者点了复习才会打开。 */
    var overlay = document.createElement("div");
    overlay.className = "sk-overlay";
    overlay.hidden = true;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "深葵夜");
    overlay.innerHTML =
      '<button type="button" class="sk-skip">先停一下</button>' +
      '<div class="sk-stage">' +
        '<div class="sk-figure"><img class="sk-sprite" alt="深葵夜"></div>' +
        '<div class="sk-box">' +
          '<div class="sk-name"></div>' +
          '<div class="sk-progress"></div>' +
          '<div class="sk-body">' +
            '<div class="sk-text" aria-live="polite"></div>' +
            '<p class="sk-hint">点击继续</p>' +
          "</div>" +
          '<div class="sk-choices"></div>' +
        "</div>" +
      "</div>";
    document.body.appendChild(overlay);
    state.overlay = overlay;
    state.sprite = overlay.querySelector(".sk-sprite");
    state.nameEl = overlay.querySelector(".sk-name");
    state.progressEl = overlay.querySelector(".sk-progress");
    state.textEl = overlay.querySelector(".sk-text");
    state.choicesEl = overlay.querySelector(".sk-choices");
    state.hintEl = overlay.querySelector(".sk-hint");
    state.skip = overlay.querySelector(".sk-skip");
    state.nameEl.textContent = persona().name || "深葵夜";
    state.skip.addEventListener("click", function (event) {
      event.stopPropagation();
      if (state.mode === "quiz") closeQuiz();
    });
    overlay.addEventListener("click", onOverlayClick);

    /* 右下角的小头像。表情图只下载这一张。 */
    var avatar = document.createElement("button");
    avatar.type = "button";
    avatar.className = "sk-avatar";
    avatar.setAttribute("aria-label", "和深葵夜说话");
    avatar.setAttribute("aria-haspopup", "dialog");
    avatar.setAttribute("aria-expanded", "false");
    avatar.setAttribute("aria-controls", "sk-panel");
    var face = makeFace(false);
    avatar.appendChild(face.face);
    var dot = document.createElement("span");
    dot.className = "sk-dot";
    dot.setAttribute("aria-hidden", "true");
    avatar.appendChild(dot);
    avatar.hidden = true;
    avatar.addEventListener("click", togglePanel);
    document.body.appendChild(avatar);
    state.avatar = avatar;
    setSprite(face.img, "normal");
    face.img.alt = "";
    if (storageGet(KEY_SEEN) !== "1") avatar.classList.add("sk-unseen");

    /* 点开后的小面板。 */
    var panel = document.createElement("div");
    panel.className = "sk-panel";
    panel.id = "sk-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "深葵夜");
    panel.tabIndex = -1;
    panel.hidden = true;
    var head = document.createElement("div");
    head.className = "sk-panel-head";
    var small = makeFace(true);
    head.appendChild(small.face);
    var name = document.createElement("span");
    name.className = "sk-panel-name";
    name.textContent = persona().name || "深葵夜";
    head.appendChild(name);
    var close = document.createElement("button");
    close.type = "button";
    close.className = "sk-panel-close";
    close.setAttribute("aria-label", "关闭");
    close.textContent = "×";
    close.addEventListener("click", function () { closePanel(true); });
    head.appendChild(close);
    panel.appendChild(head);
    var text = document.createElement("p");
    text.className = "sk-panel-text";
    text.setAttribute("aria-live", "polite");
    panel.appendChild(text);
    var actions = document.createElement("div");
    actions.className = "sk-panel-actions";
    var review = makeButton("sk-act sk-act-primary", "和深葵夜一起复习");
    review.hidden = !state.bank;
    review.addEventListener("click", openQuiz);
    var next = makeButton("sk-act", "换一句");
    next.addEventListener("click", nextLine);
    var away = makeButton("sk-act", "先收起");
    away.addEventListener("click", awayThisVisit);
    actions.appendChild(review);
    actions.appendChild(next);
    actions.appendChild(away);
    panel.appendChild(actions);
    document.body.appendChild(panel);
    state.panel = panel;
    state.panelImg = small.img;
    state.panelText = text;
    state.nextBtn = next;
    state.reviewBtn = review;

    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onDocumentClick);
    window.addEventListener("scroll", onScroll, { passive: true });
  }

  function start(config) {
    config = config || {};
    if (!document.body || config.page === "off") return;
    state.root = config.root || "mascot/";
    if (state.root.charAt(state.root.length - 1) !== "/") state.root += "/";
    state.page = config.page || "companion";
    state.lesson = config.lesson || "";
    if (state.page === "lesson") mountQuizButton();
    buildShell();
    fillWelcomeCard();
    if (sessionGet(KEY_AWAY) !== "1") showAvatar();
  }

  window.Shenkuiye = {
    start: start,
    moonPhase: moonPhase
  };
})();
