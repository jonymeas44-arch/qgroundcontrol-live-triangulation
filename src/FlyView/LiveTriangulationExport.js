.pragma library

// Export helpers for the live triangulation feature.
//
// Pure string builders so they can be shared by the Fly View panel and the
// tests.  The shapes written here follow SignalStudio's exportResults()
// (assets/web/index.html) so a file produced by QGroundControl can be read by
// the Android app and vice versa.

function _num(v, digits) {
    const x = +v
    if (!isFinite(x)) {
        return ""
    }
    return x.toFixed(digits === undefined ? 2 : digits)
}

function _csvField(v) {
    const s = (v === null || v === undefined) ? "" : String(v)
    if (s.indexOf(",") > -1 || s.indexOf("\"") > -1 || s.indexOf("\n") > -1) {
        return "\"" + s.replace(/"/g, "\"\"") + "\""
    }
    return s
}

/// One row per located source, the same columns as SignalStudio's
/// "kdf_results" CSV plus the uncertainty radii.
function resultsCsv(result) {
    if (!result) {
        return ""
    }
    const rows = []
    rows.push([
        "rank", "label", "lat", "lon", "inliers", "rms_deg", "offset_deg", "offset_sd",
        "spread_deg", "frames", "r50_m", "r95_m", "semi_major_m", "semi_minor_m",
        "angle_deg", "mass", "freq", "alt"
    ].join(","))

    const sources = result.sources || []
    for (let i = 0; i < sources.length; i++) {
        const s = sources[i]
        rows.push([
            i + 1,
            _csvField(s.label === undefined || s.label === null ? "" : s.label),
            _num(s.lat, 6),
            _num(s.lon, 6),
            s.n_inliers === undefined ? "" : s.n_inliers,
            _num(s.rms_deg, 2),
            _num(s.offset_deg, 2),
            _num(s.offset_sd, 2),
            _num(s.spread_deg, 2),
            s.frames === undefined ? "" : s.frames,
            _num(s.r50, 1),
            _num(s.r95, 1),
            _num(s.a, 1),
            _num(s.b, 1),
            _num(s.ang, 1),
            _num(s.mass, 2),
            _csvField(s.freq === undefined || s.freq === null ? "" : s.freq),
            _num(s.alt, 0)
        ].join(","))
    }
    return "\uFEFF" + rows.join("\n") + "\n"
}

/// Sources as points, the recorded track as a LineString.
function resultsGeoJson(result) {
    if (!result) {
        return ""
    }
    const features = []

    const sources = result.sources || []
    for (let i = 0; i < sources.length; i++) {
        const s = sources[i]
        features.push({
            type: "Feature",
            geometry: { type: "Point", coordinates: [+_num(s.lon, 6), +_num(s.lat, 6)] },
            properties: {
                rank: i + 1,
                label: s.label === undefined ? null : s.label,
                inliers: s.n_inliers,
                rms_deg: +_num(s.rms_deg, 2),
                offset_deg: +_num(s.offset_deg, 2),
                r50_m: +_num(s.r50, 1),
                r95_m: +_num(s.r95, 1),
                freq: s.freq === undefined ? null : s.freq
            }
        })
    }

    const points = result.points || []
    if (points.length > 1) {
        const line = []
        for (let i = 0; i < points.length; i++) {
            line.push([+_num(points[i][1], 6), +_num(points[i][0], 6)])
        }
        features.push({
            type: "Feature",
            geometry: { type: "LineString", coordinates: line },
            properties: { kind: "recorded_track", n_points: points.length }
        })
    }

    return JSON.stringify({ type: "FeatureCollection", features: features }, null, 2)
}

function _esc(v) {
    return String(v === null || v === undefined ? "" : v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
}

/// A self contained, printable report of one solve.
/// meta is an optional { title, source, date } object.
function htmlReport(result, meta) {
    if (!result) {
        return ""
    }
    meta = meta || {}
    const title = meta.title || "تقرير التثليث"
    const when = meta.date || new Date().toISOString().replace("T", " ").slice(0, 19)

    const stats = result.stats || {}
    const params = result.params || {}
    const sources = result.sources || []

    let sourceRows = ""
    for (let i = 0; i < sources.length; i++) {
        const s = sources[i]
        sourceRows += "<tr>"
            + "<td>" + (i === 0 ? "★" : (i + 1)) + "</td>"
            + "<td class=\"mono\">" + _num(s.lat, 6) + "</td>"
            + "<td class=\"mono\">" + _num(s.lon, 6) + "</td>"
            + "<td>" + _esc(s.n_inliers) + "</td>"
            + "<td>" + _num(s.rms_deg, 2) + "</td>"
            + "<td>" + _num(s.offset_deg, 2) + "</td>"
            + "<td>" + _num(s.spread_deg, 2) + "</td>"
            + "<td>" + _num(s.r50, 1) + "</td>"
            + "<td>" + _num(s.r95, 1) + "</td>"
            + "<td>" + _esc(s.freq === undefined || s.freq === null ? "" : s.freq) + "</td>"
            + "</tr>"
    }
    if (sourceRows === "") {
        sourceRows = "<tr><td colspan=\"10\">لا توجد مصادر</td></tr>"
    }

    const summary = [
        ["عدد السجلات", _esc(result.n_rows)],
        ["عدد النقاط المستخدمة", _esc(result.n_points)],
        ["عدد النقاط المرفوضة", _esc(result.rejected)],
        ["أسطر غير صالحة", _esc(result.bad_lines)],
        ["طول المسار (كم)", _num(stats.dist_km, 2)],
        ["امتداد المسار (كم)", _num(stats.span_km, 2)],
        ["انتشار الاتجاهات (درجة)", _num(stats.bearing_spread, 1)],
        ["الإزاحة المطبقة (درجة)", _num(result.offset_deg, 2)],
        ["المدى (كم)", _num(params.rangeKm, 1)],
        ["أقصى عدد مصادر", _esc(params.maxSources)],
        ["أقل عدد نقاط متوافقة", _esc(params.minInliers)],
        ["زمن الحل (مللي ثانية)", _esc(result.ms)],
        ["الوضع", _esc(result.mode)]
    ]
    let summaryRows = ""
    for (let i = 0; i < summary.length; i++) {
        summaryRows += "<tr><th>" + summary[i][0] + "</th><td class=\"mono\">" + summary[i][1] + "</td></tr>"
    }

    return "<!DOCTYPE html>\n"
        + "<html lang=\"ar\" dir=\"rtl\">\n<head>\n<meta charset=\"utf-8\">\n"
        + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
        + "<title>" + _esc(title) + "</title>\n"
        + "<style>\n"
        + "  body { font-family: system-ui, -apple-system, 'Segoe UI', Tahoma, sans-serif; background:#0b1220; color:#e2e8f0; margin:0; padding:24px; }\n"
        + "  h1 { font-size:20px; margin:0 0 4px; }\n"
        + "  .sub { color:#94a3b8; font-size:12px; margin-bottom:20px; }\n"
        + "  h2 { font-size:15px; margin:24px 0 8px; color:#7dd3fc; }\n"
        + "  table { border-collapse:collapse; width:100%; font-size:12px; }\n"
        + "  th, td { border:1px solid #1e293b; padding:6px 8px; text-align:center; }\n"
        + "  th { background:#111c2e; color:#94a3b8; font-weight:600; }\n"
        + "  tr:nth-child(even) td { background:#0f1a2b; }\n"
        + "  .mono { font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; direction:ltr; }\n"
        + "  .summary { max-width:520px; }\n"
        + "  .summary th { text-align:right; width:60%; }\n"
        + "  .summary td { text-align:left; }\n"
        + "  @media print { body { background:#fff; color:#000; } th { background:#eee; color:#000; } tr:nth-child(even) td { background:#f7f7f7; } h2 { color:#036; } }\n"
        + "</style>\n</head>\n<body>\n"
        + "<h1>" + _esc(title) + "</h1>\n"
        + "<div class=\"sub\">" + _esc(when) + (meta.source ? " — " + _esc(meta.source) : "") + "</div>\n"
        + "<h2>المصادر</h2>\n"
        + "<table>\n<tr><th>#</th><th>خط العرض</th><th>خط الطول</th><th>متوافق</th><th>RMS°</th>"
        + "<th>إزاحة°</th><th>انتشار°</th><th>r50 (م)</th><th>r95 (م)</th><th>التردد</th></tr>\n"
        + sourceRows + "\n</table>\n"
        + "<h2>ملخص</h2>\n"
        + "<table class=\"summary\">\n" + summaryRows + "\n</table>\n"
        + "</body>\n</html>\n"
}
