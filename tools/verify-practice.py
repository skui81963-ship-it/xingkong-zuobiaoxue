#!/usr/bin/env python3
"""核对第一课到第六课「虚拟实践」的答案。

页面本身不运行这个脚本。它做三件事：

1. 用 Node 调用 practice.js / calculator.js（和网页同一套）。
2. 用另一份 Python 实现的 Meeus 儒略日、恒星时和高度方位再算一遍。
3. 若装了 astropy，再给出含岁差、不含大气折射的高度方位，方便和 J2000 结果比。

在仓库根目录运行：python3 tools/verify-practice.py
"""

from __future__ import annotations

import json
import math
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def parse_forms():
    forms = []
    for path in sorted(ROOT.glob("lesson-0*.html")):
        text = path.read_text(encoding="utf-8")
        for tag in re.findall(r'<form class="practice-form"[^>]*>', text):
            def attr(name, tag=tag):
                match = re.search(r'data-%s="([^"]*)"' % name, tag)
                return match.group(1) if match else ""

            forms.append({
                "lesson": path.name,
                "id": attr("practice"),
                "star": attr("star"),
                "year": int(attr("year")),
                "month": int(attr("month")),
                "day": int(attr("day")),
                "hour": int(attr("hour")),
                "minute": int(attr("minute") or "0"),
                "lat": float(attr("lat")),
                "lon": float(attr("lon")),
                "tz": float(attr("tz")),
                "ask": attr("ask"),
                "tol": float(attr("tol") or "2"),
            })
    return forms


def catalog_stars():
    """第六课星表。虚拟观星的 prepare() 会把同名亮星改成这一份。"""
    text = (ROOT / "calculator.js").read_text(encoding="utf-8")
    stars = {}
    pattern = re.compile(
        r'\{\s*id:\s*"(\w+)",\s*name:\s*"([^"]+)",\s*bayer:.*?ra:\s*\[([^\]]+)\],\s*decSign:\s*(-?1),\s*dec:\s*\[([^\]]+)\]',
        re.S,
    )
    for match in pattern.finditer(text):
        ra_parts = [float(x) for x in match.group(3).split(",")]
        dec_parts = [float(x) for x in match.group(5).split(",")]
        sign = int(match.group(4))
        ra_hours = ra_parts[0] + ra_parts[1] / 60 + ra_parts[2] / 3600
        dec = dec_parts[0] + dec_parts[1] / 60 + dec_parts[2] / 3600
        stars[match.group(1)] = {
            "name": match.group(2),
            "ra": ra_hours * 15,
            "dec": -dec if sign < 0 else dec,
        }
    return stars


def stargaze_named_stars():
    text = (ROOT / "stargaze-stars.js").read_text(encoding="utf-8")
    stars = {}
    for match in re.finditer(
        r'sky:\s*"(\w+)".*?name:\s*"([^"]*)".*?ra:\s*([0-9.eE+-]+),\s*dec:\s*([-0-9.eE+]+)',
        text,
    ):
        sky = match.group(1)
        if not sky:
            continue
        stars[sky] = {
            "name": match.group(2),
            "ra": float(match.group(3)),
            "dec": float(match.group(4)),
        }
    return stars


def norm360(deg):
    x = deg % 360.0
    if x < 0:
        x += 360.0
    return x


def norm180(deg):
    x = norm360(deg)
    if x > 180:
        x -= 360
    return x


def julian_day(year, month, day_fraction):
    y = year
    m = month
    if m <= 2:
        y -= 1
        m += 12
    a = math.floor(y / 100)
    b = 2 - a + math.floor(a / 4)
    return (
        math.floor(365.25 * (y + 4716))
        + math.floor(30.6001 * (m + 1))
        + day_fraction
        + b
        - 1524.5
    )


def shift_date(year, month, day):
    # 与 calculator.js 一样，只处理时区造成的前后一天。
    import datetime
    base = datetime.datetime(year, month, 1, tzinfo=datetime.timezone.utc)
    shifted = base + datetime.timedelta(days=day - 1)
    return shifted.year, shifted.month, shifted.day


def gmst_degrees(jd):
    d = jd - 2451545.0
    t = d / 36525.0
    gmst = (
        280.46061837
        + 360.98564736629 * d
        + 0.000387933 * t * t
        - (t * t * t) / 38710000.0
    )
    return norm360(gmst)


def horizontal(ha_deg, dec_deg, lat_deg):
    sin_alt = (
        math.sin(math.radians(lat_deg)) * math.sin(math.radians(dec_deg))
        + math.cos(math.radians(lat_deg))
        * math.cos(math.radians(dec_deg))
        * math.cos(math.radians(ha_deg))
    )
    sin_alt = max(-1.0, min(1.0, sin_alt))
    alt = math.degrees(math.asin(sin_alt))
    cos_alt = math.cos(math.radians(alt))
    if abs(cos_alt) < 1e-8:
        az = 0.0
    else:
        sin_az = -math.sin(math.radians(ha_deg)) * math.cos(math.radians(dec_deg)) / cos_alt
        cos_az = (
            math.sin(math.radians(dec_deg)) - sin_alt * math.sin(math.radians(lat_deg))
        ) / (cos_alt * math.cos(math.radians(lat_deg)))
        az = norm360(math.degrees(math.atan2(sin_az, cos_az)))
    return alt, az


def python_solve(spec, star):
    local_hour = spec["hour"] + spec["minute"] / 60.0
    ut_hour = local_hour - spec["tz"]
    year, month, day = spec["year"], spec["month"], spec["day"]
    if ut_hour < 0:
        ut_hour += 24
        day -= 1
    elif ut_hour >= 24:
        ut_hour -= 24
        day += 1
    year, month, day = shift_date(year, month, day)
    jd = julian_day(year, month, day + ut_hour / 24.0)
    gmst = gmst_degrees(jd)
    lst = norm360(gmst + spec["lon"])
    ha = norm180(lst - star["ra"])
    alt, az = horizontal(ha, star["dec"], spec["lat"])
    return {"alt": alt, "az": az, "lst": lst, "jd": jd, "gmst": gmst, "ha": ha}


NODE_SOURCE = r"""
const fs = require("fs");
const vm = require("vm");
const ctx = { console, Date, Math };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync("calculator.js", "utf8"), ctx);
vm.runInContext(fs.readFileSync("practice.js", "utf8"), ctx);
let raw = "";
process.stdin.on("data", (c) => { raw += c; });
process.stdin.on("end", () => {
  const specs = JSON.parse(raw);
  const out = specs.map((spec) => {
    const solved = ctx.SkyPractice.solve(spec);
    return {
      id: spec.id,
      alt: solved.alt,
      az: solved.az,
      lst: solved.lst,
      altText: ctx.SkyCalc.formatDeg(solved.alt, 2),
      azText: ctx.SkyCalc.formatDeg(solved.az, 2),
      lstText: ctx.SkyCalc.formatDeg(solved.lst, 2),
      lstClock: ctx.SkyCalc.formatClock(solved.lst / 15)
    };
  });
  process.stdout.write(JSON.stringify(out));
});
"""


def node_solve(forms):
    proc = subprocess.run(
        ["node", "-e", NODE_SOURCE],
        input=json.dumps(forms),
        text=True,
        cwd=ROOT,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        sys.stderr.write(proc.stderr)
        raise SystemExit("Node 核对失败")
    rows = json.loads(proc.stdout)
    return {row["id"]: row for row in rows}


def astropy_solve(spec, star):
    from astropy.coordinates import AltAz, EarthLocation, SkyCoord
    from astropy.time import Time
    import astropy.units as u

    import datetime
    local = datetime.datetime(spec["year"], spec["month"], spec["day"], spec["hour"], spec["minute"])
    ut = local - datetime.timedelta(hours=spec["tz"])
    when = Time(ut.strftime("%Y-%m-%d %H:%M:%S"), scale="utc")
    loc = EarthLocation(lat=spec["lat"] * u.deg, lon=spec["lon"] * u.deg, height=0 * u.m)
    coord = SkyCoord(ra=star["ra"] * u.deg, dec=star["dec"] * u.deg, frame="icrs")
    frame = AltAz(obstime=when, location=loc, pressure=0)
    transformed = coord.transform_to(frame)
    return float(transformed.alt.deg), float(transformed.az.deg)


def main():
    forms = parse_forms()
    if len(forms) != 12:
        raise SystemExit("应有 12 道虚拟实践，实际 %d" % len(forms))
    practice_stars = catalog_stars()
    sky_stars = stargaze_named_stars()
    needed = sorted({spec["star"] for spec in forms})
    for key in needed:
        star = practice_stars.get(key)
        other = sky_stars.get(key)
        if not star or not other:
            raise SystemExit("星表里没有 " + key)
        if abs(star["ra"] - other["ra"]) > 0.001 or abs(star["dec"] - other["dec"]) > 0.001:
            raise SystemExit(key + " 的赤经赤纬和虚拟观星星表差超过 0.001°")
        if star["name"] != other["name"]:
            raise SystemExit(key + " 的中文名不一致")

    site = node_solve(forms)
    try:
        import astropy  # noqa: F401
        have_astropy = True
    except ImportError:
        have_astropy = False

    print("虚拟实践答案（网页 SkyCalc / practice.js）")
    print("id\t页面显示\t精确值\tPython差(°)\tAstropy差(°，含岁差、无折射)")
    worst_py = 0.0
    worst_ap = 0.0
    for spec in forms:
        star = practice_stars[spec["star"]]
        web = site[spec["id"]]
        py = python_solve(spec, star)
        gaps = []
        for key in ("alt", "az", "lst"):
            gap = abs(py[key] - web[key])
            if key != "alt":
                gap = min(gap, 360 - gap)
            gaps.append(gap)
        py_gap = max(gaps)
        worst_py = max(worst_py, py_gap)
        asked = spec["ask"].split()
        shown = []
        precise = []
        for key in asked:
            label = {"alt": "高度", "az": "方位", "lst": "恒星时"}[key]
            text = {"alt": web["altText"], "az": web["azText"], "lst": web["lstText"]}[key]
            shown.append("%s %s" % (label, text))
            precise.append("%s %.4f" % (label, web[key]))
        ap_text = "—"
        if have_astropy:
            ap_alt, ap_az = astropy_solve(spec, star)
            ap_gaps = []
            if "alt" in asked:
                ap_gaps.append(abs(ap_alt - web["alt"]))
            if "az" in asked:
                d = abs(ap_az - web["az"])
                ap_gaps.append(min(d, 360 - d))
            if ap_gaps:
                ap_gap = max(ap_gaps)
                worst_ap = max(worst_ap, ap_gap)
                ap_text = "%.3f" % ap_gap
            else:
                ap_text = "（本题不读高度方位）"
        print("%s\t%s\t%s\t%.6f\t%s" % (
            spec["id"], "，".join(shown), "，".join(precise), py_gap, ap_text
        ))
        if py_gap > 0.02:
            raise SystemExit(spec["id"] + " 的 Python 复算和网页差了 %.4f°" % py_gap)
        if have_astropy and ap_text not in ("—", "（本题不读高度方位）") and float(ap_text) > 2:
            raise SystemExit(spec["id"] + " 和 astropy 差超过容许的 2°")

    print()
    print("Python 与网页最大差 %.6f°。" % worst_py)
    if have_astropy:
        print("Astropy（岁差+章动，压力 0 所以无折射）与网页最大差 %.3f°。" % worst_ap)
    else:
        print("未安装 astropy，跳过岁差对照。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
