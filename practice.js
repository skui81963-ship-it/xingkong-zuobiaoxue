/*
  practice.js
  -----------
  第一课到第六课的「虚拟实践」。

  页面上每道题用一个 form.practice-form。读者填的是虚拟观星里读到的
  高度角、方位角或地方恒星时。这里用 calculator.js 的 SkyCalc 重算一遍。
  虚拟观星画图前会把同名亮星改成这份星表（见 stargaze-stars.js 的 prepare），
  所以点星星后左上角的数字和这里是同一套。

  算出来的标准答案不送到服务器。填过的数字可选地留在 localStorage，
  只存在这台浏览器里，换一台电脑就没有了。
*/

var SkyPractice = (function () {
  var STORE_KEY = "xingkong-practice";
  var LABELS = { alt: "高度角", az: "方位角", lst: "地方恒星时" };

  /* 赤经、赤纬从第六课星表现算，避免在这里再抄一份会慢慢对不上的数字。 */
  function starOf(id) {
    if (typeof SkyCalc === "undefined" || !SkyCalc.STARS) return null;
    var i;
    for (i = 0; i < SkyCalc.STARS.length; i++) {
      if (SkyCalc.STARS[i].id === id) {
        var item = SkyCalc.STARS[i];
        return {
          name: item.name,
          ra: SkyCalc.raToDegrees(item.ra[0], item.ra[1], item.ra[2]).degrees,
          dec: SkyCalc.decToDegrees(item.decSign, item.dec[0], item.dec[1], item.dec[2])
        };
      }
    }
    return null;
  }

  /*
    按课文表单上的时间、地点和星名，算出高度、方位、地方恒星时。
    时间和虚拟观星的 ?time= 一样，按页面上的时区解释，不按电脑自己的时区。
  */
  function solve(spec) {
    var star = starOf(spec.star);
    if (!star || typeof SkyCalc === "undefined") return null;
    var minute = Number(spec.minute || 0);
    var result = SkyCalc.compute({
      year: Number(spec.year),
      month: Number(spec.month),
      day: Number(spec.day),
      localHour: Number(spec.hour) + minute / 60,
      tzHours: Number(spec.tz),
      latDeg: Number(spec.lat),
      lonDeg: Number(spec.lon),
      raDeg: star.ra,
      decDeg: star.dec
    });
    return {
      name: star.name,
      alt: result.alt,
      az: result.az,
      lst: result.lst
    };
  }

  function specFromForm(form) {
    return {
      star: form.getAttribute("data-star"),
      year: form.getAttribute("data-year"),
      month: form.getAttribute("data-month"),
      day: form.getAttribute("data-day"),
      hour: form.getAttribute("data-hour"),
      minute: form.getAttribute("data-minute") || "0",
      lat: form.getAttribute("data-lat"),
      lon: form.getAttribute("data-lon"),
      tz: form.getAttribute("data-tz")
    };
  }

  function asksOf(form) {
    return (form.getAttribute("data-ask") || "alt").trim().split(/\s+/);
  }

  function toleranceOf(form) {
    var tol = Number(form.getAttribute("data-tol"));
    return isFinite(tol) && tol > 0 ? tol : 2;
  }

  /* 方位和恒星时是绕一圈的角度：359° 和 1° 只差 2°。高度不是，−10° 和 350° 不能算近。 */
  function circularDiff(a, b) {
    var d = Math.abs(a - b) % 360;
    if (d > 180) d = 360 - d;
    return d;
  }

  function parseDeg(raw) {
    if (raw == null) return NaN;
    var text = String(raw).trim();
    /* 手机键盘和中文输入法会打出 −、＋、全角句号，或在数字后面带上度。 */
    text = text.replace(/[°度]/g, "");
    text = text.replace(/−/g, "-").replace(/＋/g, "+").replace(/。/g, ".");
    text = text.replace(/\s+/g, "");
    if (!text || text === "-" || text === "+") return NaN;
    return Number(text);
  }

  function loadStore() {
    try {
      if (!window.localStorage) return {};
      return JSON.parse(window.localStorage.getItem(STORE_KEY) || "{}") || {};
    } catch (err) {
      return {};
    }
  }

  function saveStore(data) {
    try {
      if (!window.localStorage) return;
      window.localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch (err) {
      /* 无痕模式可能拒绝写入。核对仍然当场给出，只是刷新后不再帮你留着。 */
    }
  }

  function hintText(form) {
    var node = form.querySelector(".practice-hint");
    return node ? node.textContent.replace(/\s+/g, " ").trim() : "";
  }

  function showFeedback(form, message, ok) {
    var box = form.querySelector(".practice-feedback");
    if (!box) return;
    box.textContent = message;
    box.classList.toggle("is-ok", !!ok);
    box.classList.toggle("is-bad", !ok);
  }

  function checkForm(form) {
    var asks = asksOf(form);
    var truth = solve(specFromForm(form));
    if (!truth) {
      showFeedback(form, "这一题暂时算不出来。请确认浏览器允许运行脚本。", false);
      return false;
    }
    var tol = toleranceOf(form);
    var good = [];
    var bad = [];
    var missing = false;
    var azOutOfRange = false;
    var i;
    for (i = 0; i < asks.length; i++) {
      var key = asks[i];
      var input = form.querySelector('[name="' + key + '"]');
      var value = input ? parseDeg(input.value) : NaN;
      if (!isFinite(value)) {
        missing = true;
        continue;
      }
      /* 方位角收在 0° 到 360°。490° 和 130° 差整圈，但不能算对。 */
      if (key === "az" && (value < 0 || value > 360)) {
        azOutOfRange = true;
        continue;
      }
      var diff = key === "alt" ? Math.abs(value - truth[key]) : circularDiff(value, truth[key]);
      if (diff <= tol + 1e-9) good.push(LABELS[key] || key);
      else bad.push(LABELS[key] || key);
    }
    if (missing) {
      showFeedback(form, "请把要读的数填上。用普通数字即可，地平线以下写成负数，例如 -10。", false);
      return false;
    }
    if (azOutOfRange) {
      var prefix = "";
      if (good.length) prefix += good.join("和") + "对了。";
      if (bad.length) prefix += bad.join("和") + "还没对上。";
      showFeedback(form, prefix + "方位角要写在 0° 到 360° 之间。比 360° 大就先减掉 360°，负数先加上 360°。", false);
      return false;
    }
    if (!bad.length) {
      var done = good.join("和");
      showFeedback(form, done + "对了。和本站公式相差在 ±" + tol + "° 以内。", true);
      return true;
    }
    var parts = [];
    if (good.length) parts.push(good.join("和") + "对了");
    parts.push(bad.join("和") + "还没对上");
    var hint = hintText(form);
    showFeedback(form, parts.join("，") + "。" + (hint ? " " + hint : ""), false);
    return false;
  }

  function readFields(form) {
    var fields = {};
    var inputs = form.querySelectorAll("input[name]");
    var i;
    for (i = 0; i < inputs.length; i++) {
      fields[inputs[i].name] = inputs[i].value;
    }
    return fields;
  }

  function writeFields(form, fields) {
    if (!fields) return;
    var inputs = form.querySelectorAll("input[name]");
    var i;
    for (i = 0; i < inputs.length; i++) {
      if (Object.prototype.hasOwnProperty.call(fields, inputs[i].name)) {
        inputs[i].value = fields[inputs[i].name];
      }
    }
  }

  function persist(form, checked) {
    var id = form.getAttribute("data-practice");
    if (!id) return;
    var store = loadStore();
    store[id] = { fields: readFields(form), checked: !!checked };
    saveStore(store);
  }

  function start() {
    var forms = document.querySelectorAll("form.practice-form");
    var store = loadStore();
    var i;
    for (i = 0; i < forms.length; i++) {
      (function (form) {
        var id = form.getAttribute("data-practice");
        var saved = id && store[id];
        if (saved && saved.fields) writeFields(form, saved.fields);
        form.addEventListener("submit", function (event) {
          event.preventDefault();
          checkForm(form);
          persist(form, true);
        });
        form.addEventListener("input", function () {
          persist(form, false);
        });
        if (saved && saved.checked) checkForm(form);
      })(forms[i]);
    }
  }

  return {
    starOf: starOf,
    solve: solve,
    start: start
  };
})();

if (typeof document !== "undefined") {
  SkyPractice.start();
}
