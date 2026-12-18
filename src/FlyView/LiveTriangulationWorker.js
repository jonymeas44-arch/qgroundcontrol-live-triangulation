/****************************************************************************
 *
 * Live triangulation engine for QGroundControl.
 *
 * This file is the SignalStudio "DF" direction-finding / triangulation engine
 * (pure JavaScript, no DOM dependencies) ported to run inside a QML
 * WorkerScript thread, so that the (multi second) solve never blocks the
 * flight view UI.
 *
 * The engine is used as-is; only the cooperative-progress generators of the
 * original run()/feed() were turned into plain functions, because the result
 * is identical and plain ES5 is what every QML JavaScript engine handles
 * best.  See LiveTriangulationWorker.md for the provenance details.
 *
 * Protocol (main thread -> worker):
 *   { op: 'locate', id: <int>, text: <csv text>, opts: {...}, maxPoints: <int> }
 *   { op: 'full',   id: <int> }        -> last result with every point
 *   { op: 'clear',  id: <int> }
 *
 * Worker -> main thread:
 *   { id: <int>, ok: true,  result: {...} }
 *   { id: <int>, ok: false, error: <string> }
 *
 ****************************************************************************/

  var DF = function () {
    'use strict';

    var RB = 720,
      RBD = 360 / RB;
    var D2R = Math.PI / 180,
      R2D = 180 / Math.PI,
      EARTH_R = 6371008.8;

    /* ثوابت DOA (HeatMap.java) */
    var K_BEARING_SIGMA_DEG = 3.0; // BEARING_SIGMA_DEG
    var K_TEMPERING_ALPHA = 0.25; // TEMPERING_ALPHA
    var K_UNIFORM_MIX = 0.05; // UNIFORM_MIX
    var K_HPD_LEVELS = [0.5, 0.9]; // HPD gate 0.5 → 50% و 90%
    var CAL_MIN_FRAMES = 30,
      CAL_MIN_SCORE_SPREAD_NATS = 1.0,
      CAL_PASS1_N = 160;
    var SURF_MAX = 84; // أقصى بُعد لسطح الحرارة المُصدَّر

    function mod360(x) {
      x = x % 360.0;
      if (x < 0) x += 360.0;
      return x;
    }
    function wrap180(x) {
      return ((x + 180) % 360 + 360) % 360 - 180;
    }
    var wrap360 = mod360;
    function now() {
      return typeof performance !== 'undefined' ? performance.now() : Date.now();
    }
    function clamp(x, a, b) {
      return x < a ? a : x > b ? b : x;
    }

    /* ---------- جغرافيا ---------- */
    function haversine(a, b) {
      return rdfDistM(a[0], a[1], b[0], b[1]);
    }
    function rdfDistM(la1, lo1, la2, lo2) {
      var p1 = la1 * D2R,
        p2 = la2 * D2R,
        dp = p2 - p1,
        dl = (lo2 - lo1) * D2R;
      var a = Math.pow(Math.sin(dp / 2), 2) + Math.cos(p1) * Math.cos(p2) * Math.pow(Math.sin(dl / 2), 2);
      return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
    }
    function rdfBrg(la1, lo1, la2, lo2) {
      var p1 = la1 * D2R,
        p2 = la2 * D2R,
        dl = (lo2 - lo1) * D2R;
      return wrap360(Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * R2D);
    }
    function rdfToEnu(la0, lo0, la, lo) {
      var d = rdfDistM(la0, lo0, la, lo),
        b = rdfBrg(la0, lo0, la, lo) * D2R;
      return [d * Math.sin(b), d * Math.cos(b)];
    }
    function rdfFromEnu(la0, lo0, e, n) {
      var d = Math.hypot(e, n) / EARTH_R,
        b = Math.atan2(e, n),
        p1 = la0 * D2R,
        l1 = lo0 * D2R;
      var p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
      var l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
      return [p2 * R2D, (l2 * R2D + 540) % 360 - 180];
    }
    function destPoint(lat, lon, brg, d) {
      var b = brg * D2R,
        p1 = lat * D2R,
        l1 = lon * D2R,
        dr = d / EARTH_R;
      var p2 = Math.asin(Math.sin(p1) * Math.cos(dr) + Math.cos(p1) * Math.sin(dr) * Math.cos(b));
      var l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(dr) * Math.cos(p1), Math.cos(dr) - Math.sin(p1) * Math.sin(p2));
      return [p2 * R2D, l2 * R2D];
    }
    function latlonToXY(lat, lon, lat0, lon0) {
      return rdfToEnu(lat0, lon0, lat, lon);
    }
    function xyToLatLon(x, y, lat0, lon0) {
      return rdfFromEnu(lat0, lon0, x, y);
    }

    /* ---------- الفصوص ---------- */
    // طيف خطّي ≥ 0 + الاتجاه → فص شمالي مموَّه بـ sigma (null = غير صالح)
    function rdfNorthLobe(spec, res, hdg, sigma, compass) {
      var n = spec.length;
      if (n < 8 || !(res > 0)) return null;
      var mx = 0,
        i;
      for (i = 0; i < n; i++) {
        var s = spec[i];
        if (!(s >= 0) || s > 3e38) return null;
        if (s > mx) mx = s;
      }
      if (!(mx > 0)) return null;
      var v = new Float64Array(RB);
      for (var k = 0; k < RB; k++) {
        var x = (compass ? wrap360(k * RBD) : wrap360(k * RBD - hdg)) / res;
        var i0 = Math.floor(x),
          f = x - i0;
        i0 %= n;
        v[k] = (spec[i0] * (1 - f) + spec[(i0 + 1) % n] * f) / mx;
      }
      return rdfBlur(v, sigma);
    }
    function rdfBlur(v, sigma) {
      var sb = Math.max(sigma, 0.25) / RBD,
        half = Math.ceil(3 * sb),
        ker = new Float64Array(2 * half + 1),
        ks = 0,
        j;
      for (j = -half; j <= half; j++) ks += ker[j + half] = Math.exp(-0.5 * j * j / (sb * sb));
      var out = new Float32Array(RB),
        tot = 0;
      for (var k = 0; k < RB; k++) {
        var s = 0;
        for (j = -half; j <= half; j++) s += ker[j + half] * v[((k + j) % RB + RB) % RB];
        out[k] = s / ks;
        tot += s / ks;
      }
      if (!(tot > 0) || !isFinite(tot)) return null;
      for (var q = 0; q < RB; q++) out[q] /= tot;
      return out;
    }
    function rdfBearingLobe(brg, sigma) {
      var v = new Float64Array(RB),
        x = wrap360(brg) / RBD,
        i0 = Math.floor(x) % RB,
        f = x - Math.floor(x);
      v[i0] = 1 - f;
      v[(i0 + 1) % RB] = f;
      return rdfBlur(v, sigma);
    }
    function rdfLobePeak(p) {
      var m = 0;
      for (var k = 1; k < RB; k++) if (p[k] > p[m]) m = k;
      var a = p[(m + RB - 1) % RB],
        b = p[m],
        c = p[(m + 1) % RB],
        den = a - 2 * b + c;
      var d = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) : 0;
      return wrap360((m + d) * RBD);
    }
    // عرض الفص عند نصف القمة (درجات) — لرسم شكل الفص
    function rdfLobeWidth(p) {
      var m = 0,
        k;
      for (k = 1; k < RB; k++) if (p[k] > p[m]) m = k;
      var h = p[m] * 0.5,
        cnt = 0;
      for (k = 1; k < RB / 2; k++) {
        if (p[(m + k) % RB] < h) break;
        cnt++;
      }
      for (k = 1; k < RB / 2; k++) {
        if (p[(m - k + RB) % RB] < h) break;
        cnt++;
      }
      return Math.max(4, cnt * RBD);
    }

    /* ---------- بوابة المسافة: إطارات → سجلات ---------- */
    function RdfGate() {
      this.sum = new Float64Array(RB);
      this.reset();
      this.tlast = 0;
    }
    RdfGate.prototype.reset = function () {
      this.n = 0;
      this.slat = this.slon = this.sconf = 0;
      this.tsum = 0;
      this.sum.fill(0);
      this.moved = 0;
    };
    RdfGate.prototype.add = function (t, lat, lon, p, conf, R) {
      if (this.n > 0 && t - this.tlast > 10000) this.reset();
      if (this.n === 0) {
        this.lat0 = lat;
        this.lon0 = lon;
        this.t0 = t;
        this.gate = Math.max(15, Math.min(60, (R > 0 ? R : 1000) * Math.tan(3 * D2R)));
      }
      var s = this.sum,
        k;
      for (k = 0; k < RB; k++) s[k] += Math.log(0.95 * p[k] + 0.05 / RB);
      this.slat += lat;
      this.slon += lon;
      this.sconf += conf;
      this.tsum += t - this.t0;
      this.n++;
      this.tlast = t;
      this.moved = rdfDistM(this.lat0, this.lon0, lat, lon);
      var out = null;
      if (this.moved >= this.gate && this.n >= 2) {
        var mx = -Infinity;
        for (k = 0; k < RB; k++) if (s[k] > mx) mx = s[k];
        var q = new Float32Array(RB),
          tot = 0;
        for (k = 0; k < RB; k++) tot += q[k] = Math.exp((s[k] - mx) / this.n);
        for (k = 0; k < RB; k++) q[k] /= tot;
        out = {
          t: this.t0 + this.tsum / this.n,
          lat: this.slat / this.n,
          lon: this.slon / this.n,
          conf: this.sconf / this.n,
          frames: this.n,
          p: q
        };
        this.reset();
      } else if (t - this.t0 > 90000) this.reset();
      return out;
    };

    /* ---------- atan2 سريع (جدول 2048 كما في HeatMap.fastAtan2Deg) ---------- */
    var ATAN_LUT = function () {
      var t = new Float32Array(2049);
      for (var i = 0; i <= 2048; i++) t[i] = Math.atan(i / 2048) * R2D;
      return t;
    }();
    function fastAtan2Deg(y, x) {
      // y = شرق، x = شمال → زاوية من الشمال
      var ax = x < 0 ? -x : x,
        ay = y < 0 ? -y : y,
        a;
      if (ax + ay === 0) return 0;
      if (ax >= ay) a = ATAN_LUT[ay / ax * 2048 + 0.5 | 0];else a = 90 - ATAN_LUT[ax / ay * 2048 + 0.5 | 0];
      if (x < 0) a = 180 - a;
      return y < 0 ? -a : a;
    }

    /* ---------- الشبكة الاحتمالية ---------- */
    // opt.offsets: طبقات إزاحة (كل طبقة شبكة مستقلة) — تسمح بحساب الأصلية والمعايرة معًا
    function RdfGrid(opt, lat0, lon0, half, n) {
      var K = opt.offsets.length;
      this.opt = opt;
      this.lat0 = lat0;
      this.lon0 = lon0;
      this.half = half;
      this.n = n;
      this.cell = 2 * half / n;
      this.K = K;
      this.records = 0;
      this.ver = 0;
      this.mc = null;
      this.mcVer = -1;
      this.cx = 0;
      this.cy = 0;
      this.L = new Float32Array(K * n * n);
      this.e = new Float32Array(n * n);
      this.nn = new Float32Array(n * n);
      this.place();
      var sd = Math.max(opt.prior_sd, 0.1);
      var lp = opt.offsets.map(function (d) {
        return -0.5 * d * d / (sd * sd);
      });
      var mx = Math.max.apply(null, lp),
        ls = lp.reduce(function (a, x) {
          return a + Math.exp(x - mx);
        }, 0);
      this.lprior = lp.map(function (x) {
        return x - mx - Math.log(ls);
      });
    }
    RdfGrid.prototype.place = function () {
      var n = this.n;
      for (var j = 0; j < n; j++) for (var i = 0; i < n; i++) {
        this.e[j * n + i] = this.cx - this.half + (i + 0.5) * this.cell;
        this.nn[j * n + i] = this.cy - this.half + (j + 0.5) * this.cell;
      }
    };
    RdfGrid.prototype.add = function (r) {
      this.addRect(r, 0, this.n, 0, this.n);
      this.records++;
      this.ver++;
    };
    RdfGrid.prototype.addRect = function (r, i0, i1, j0, j1) {
      if (i0 >= i1 || j0 >= j1) return;
      var opt = this.opt,
        ell = r.ell,
        k;
      if (!ell) {
        // tempering: alpha·log((1−eps)·p·RB + eps)  يساوي alpha·log(0.95p + 0.05/360)·RB
        var al = opt.alpha,
          eps = opt.eps;
        ell = r.ell = new Float32Array(RB + 1);
        for (k = 0; k < RB; k++) ell[k] = al * Math.log((1 - eps) * r.p[k] * RB + eps);
        ell[RB] = ell[0];
      }
      var en = rdfToEnu(this.lat0, this.lon0, r.lat, r.lon),
        er = en[0],
        nr = en[1];
      var ll = rdfFromEnu(this.lat0, this.lon0, er, nr + 1000);
      var gamma = rdfBrg(r.lat, r.lon, ll[0], ll[1]);
      var nearM = Math.max(opt.near_m, 1.5 * this.cell),
        near2 = nearM * nearM,
        n = this.n,
        cells = n * n,
        wv = r.w > 0 ? r.w : 1;
      var xoff = [],
        K = this.K;
      for (k = 0; k < K; k++) xoff.push((gamma - opt.offsets[k]) / RBD);
      var INV = RB / (2 * Math.PI);
      var L = this.L,
        E = this.e,
        N = this.nn;
      for (var j = j0; j < j1; j++) for (var c = j * n + i0, ce = j * n + i1; c < ce; c++) {
        var dx = E[c] - er,
          dy = N[c] - nr;
        if (dx * dx + dy * dy < near2) continue;
        var xb = fastAtan2Deg(dx, dy) * (RB / 360);
        for (k = 0; k < K; k++) {
          var x = xb + xoff[k];
          x -= RB * Math.floor(x / RB);
          var i = x | 0;
          if (i >= RB) i -= RB;
          L[k * cells + c] += wv * (ell[i] + (x - i) * (ell[i + 1] - ell[i]));
        }
      }
    };
    RdfGrid.prototype.scroll = function (di, dj, recs, count) {
      if (!di && !dj) return;
      var n = this.n,
        cells = n * n,
        all = Math.abs(di) >= n || Math.abs(dj) >= n,
        k;
      if (all) this.L.fill(0);else {
        var plane = new Float32Array(cells),
          i0 = Math.max(0, -di),
          i1 = Math.min(n, n - di);
        for (k = 0; k < this.K; k++) {
          var Lk = this.L.subarray(k * cells, (k + 1) * cells);
          plane.fill(0);
          for (var j = Math.max(0, -dj); j < Math.min(n, n - dj); j++) plane.set(Lk.subarray((j + dj) * n + i0 + di, (j + dj) * n + i1 + di), j * n + i0);
          Lk.set(plane);
        }
      }
      this.cx += di * this.cell;
      this.cy += dj * this.cell;
      this.place();
      var ci0 = di > 0 ? Math.max(0, n - di) : 0,
        ci1 = di > 0 ? n : Math.min(n, -di);
      var rj0 = dj > 0 ? Math.max(0, n - dj) : 0,
        rj1 = dj > 0 ? n : Math.min(n, -dj);
      for (var q = 0; q < count && q < recs.length; q++) {
        if (all) {
          this.addRect(recs[q], 0, n, 0, n);
          continue;
        }
        if (di) this.addRect(recs[q], ci0, ci1, 0, n);
        if (dj) this.addRect(recs[q], di > 0 ? 0 : ci1, di > 0 ? ci0 : n, rj0, rj1);
      }
      this.ver++;
    };
    RdfGrid.prototype.centre = function () {
      return rdfFromEnu(this.lat0, this.lon0, this.cx, this.cy);
    };
    // خطة الطبقة k بمعامل الاسترخاء s
    RdfGrid.prototype.slack = function () {
      return Math.min(1, this.opt.ess_cap / Math.max(1e-9, this.opt.alpha * this.records));
    };
    RdfGrid.prototype.marginal = function () {
      if (this.mcVer === this.ver) return this.mc;
      var cells = this.n * this.n,
        K = this.K,
        L = this.L,
        lp = this.lprior;
      var m = this.mc && this.mc.length === cells ? this.mc : new Float32Array(cells);
      for (var c = 0; c < cells; c++) {
        var mx = -Infinity,
          k;
        for (k = 0; k < K; k++) {
          var v = L[k * cells + c] + lp[k];
          if (v > mx) mx = v;
        }
        var s = 0;
        for (k = 0; k < K; k++) s += Math.exp(L[k * cells + c] + lp[k] - mx);
        m[c] = mx + Math.log(s);
      }
      this.mc = m;
      this.mcVer = this.ver;
      return m;
    };
    RdfGrid.prototype.plane = function (k) {
      var cells = this.n * this.n;
      return this.K === 1 ? this.L.subarray(0, cells) : this.L.subarray(k * cells, (k + 1) * cells);
    };

    // القمة + الشكل + الكتلة + r50/r95 لخطة واحدة (L أو marginal)
    RdfGrid.prototype.estimatePlane = function (M, s) {
      var n = this.n,
        cells = n * n,
        e = {
          valid: false,
          records: this.records
        },
        cmax = 0,
        c;
      for (c = 1; c < cells; c++) if (M[c] > M[cmax]) cmax = c;
      var Mmax = M[cmax];
      var w = new Float64Array(cells),
        total = 0;
      for (c = 0; c < cells; c++) total += w[c] = Math.exp(s * (M[c] - Mmax));
      var inm = new Uint8Array(cells),
        mode = [],
        st = [cmax];
      inm[cmax] = 1;
      e.edge = false;
      while (st.length) {
        c = st.pop();
        mode.push(c);
        var i = c % n,
          j = c / n | 0;
        if (i === 0 || j === 0 || i === n - 1 || j === n - 1) e.edge = true;
        for (var dj = -1; dj <= 1; dj++) for (var di = -1; di <= 1; di++) {
          var a = i + di,
            b = j + dj;
          if (a < 0 || b < 0 || a >= n || b >= n) continue;
          var q = b * n + a;
          if (!inm[q] && w[q] >= 1e-4) {
            inm[q] = 1;
            st.push(q);
          }
        }
      }
      var mm = 0,
        me = 0,
        mn = 0,
        t;
      for (t = 0; t < mode.length; t++) {
        c = mode[t];
        mm += w[c];
        me += w[c] * this.e[c];
        mn += w[c] * this.nn[c];
      }
      me /= mm;
      mn /= mm;
      var cee = 0,
        cnn = 0,
        cen = 0;
      for (t = 0; t < mode.length; t++) {
        c = mode[t];
        var de = this.e[c] - me,
          dn = this.nn[c] - mn;
        cee += w[c] * de * de;
        cnn += w[c] * dn * dn;
        cen += w[c] * de * dn;
      }
      var cv = this.cell * this.cell / 12;
      cee = cee / mm + cv;
      cnn = cnn / mm + cv;
      cen /= mm;
      var tr = cee + cnn,
        det = cee * cnn - cen * cen,
        l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)),
        l2 = Math.max(0, tr - l1);
      e.a = Math.sqrt(l1);
      e.b = Math.sqrt(l2);
      var g1 = rdfFromEnu(this.lat0, this.lon0, me, mn),
        g2 = rdfFromEnu(this.lat0, this.lon0, me, mn + 1000);
      e.ang = wrap360(0.5 * Math.atan2(2 * cen, cnn - cee) * R2D + rdfBrg(g1[0], g1[1], g2[0], g2[1]));
      var ws = mode.map(function (cc) {
        return w[cc];
      }).sort(function (x, y) {
        return y - x;
      });
      var acc = 0,
        n50 = 0,
        n95 = 0;
      for (var u = 0; u < ws.length; u++) {
        acc += ws[u];
        if (!n50 && acc >= 0.5 * mm) n50 = u + 1;
        if (!n95 && acc >= 0.95 * mm) {
          n95 = u + 1;
          break;
        }
      }
      if (!n95) n95 = ws.length;
      if (!n50) n50 = n95;
      e.r50 = Math.sqrt(n50 * this.cell * this.cell / Math.PI);
      e.r95 = Math.sqrt(n95 * this.cell * this.cell / Math.PI);
      e.mass = mm / total;
      var ci = cmax % n,
        cj = cmax / n | 0;
      var sub = function (di2, dj2) {
        var a = ci - di2,
          b = cj - dj2,
          cc = ci + di2,
          d = cj + dj2;
        if (a < 0 || b < 0 || cc >= n || d >= n || a >= n || b >= n || cc < 0 || d < 0) return 0;
        var ya = M[b * n + a],
          yb = M[cmax],
          yc = M[d * n + cc],
          den = ya - 2 * yb + yc;
        return den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (ya - yc) / den)) : 0;
      };
      var ll = rdfFromEnu(this.lat0, this.lon0, this.e[cmax] + sub(1, 0) * this.cell, this.nn[cmax] + sub(0, 1) * this.cell);
      e.lat = ll[0];
      e.lon = ll[1];
      e.Mmax = Mmax;
      e.s = s;
      e.cmax = cmax;
      e.valid = true;
      return e;
    };
    RdfGrid.prototype.estimate = function () {
      if (this.estVer === this.ver) return this.est;
      this.est = {
        valid: false,
        records: this.records
      };
      this.estVer = this.ver;
      if (!this.records) return this.est;
      this.est = this.estimatePlane(this.marginal(), this.slack());
      return this.est;
    };
    RdfGrid.prototype.estimateLayer = function (k) {
      if (!this.records) return {
        valid: false,
        records: 0
      };
      return this.estimatePlane(this.plane(k), this.slack());
    };
    // الانحراف المنهجي (التوزيع اللاحق على طبقات الانحراف)
    RdfGrid.prototype.offset = function (e) {
      var K = this.K,
        cells = this.n * this.n,
        lp = [],
        opt = this.opt;
      if (K < 2 || !e.valid) return {
        off: K === 1 ? opt.offsets[0] : 0,
        sd: 0
      };
      for (var k = 0; k < K; k++) {
        var s2 = 0;
        for (var c = 0; c < cells; c++) s2 += Math.exp(e.s * (this.L[k * cells + c] - e.Mmax));
        lp.push(this.lprior[k] + Math.log(Math.max(s2, 1e-300)));
      }
      var mx = Math.max.apply(null, lp),
        z = 0,
        m1 = 0,
        m2 = 0;
      for (var q = 0; q < K; q++) {
        var p = Math.exp(lp[q] - mx),
          o = opt.offsets[q];
        z += p;
        m1 += p * o;
        m2 += p * o * o;
      }
      return {
        off: m1 / z,
        sd: Math.sqrt(Math.max(0, m2 / z - Math.pow(m1 / z, 2)))
      };
    };

    /* ---------- تصدير السطح والحدود ---------- */
    // كثافة معيارية على شبكة مُصغَّرة بحد أقصى 84×84 (max-pooling يحفظ القمم)
    function heatOf(self, M, s) {
      var n = self.n,
        cells = n * n,
        c,
        mx = -Infinity;
      for (c = 0; c < cells; c++) if (M[c] > mx) mx = M[c];
      var q = new Float32Array(cells),
        total = 0;
      for (c = 0; c < cells; c++) {
        q[c] = Math.exp(s * (M[c] - mx));
        total += q[c];
      }
      var step = Math.max(1, Math.ceil(n / SURF_MAX)),
        w = Math.ceil(n / step),
        h = Math.ceil(n / step);
      var vals = new Uint8Array(w * h),
        p50 = 0,
        p90 = 0;
      var sorted = Array.prototype.slice.call(q).sort(function (a, b) {
        return b - a;
      });
      var acc = 0,
        t50 = 0,
        t90 = 0;
      for (c = 0; c < sorted.length; c++) {
        acc += sorted[c];
        if (!t50 && acc >= 0.5 * total) t50 = sorted[c];
        if (!t90 && acc >= 0.9 * total) {
          t90 = sorted[c];
          break;
        }
      }
      p50 = mx + Math.log(Math.max(t50, 1e-30)) / s;
      p90 = mx + Math.log(Math.max(t90, 1e-30)) / s;
      for (var j = 0; j < h; j++) for (var i = 0; i < w; i++) {
        var v = 0;
        for (var jj = j * step; jj < Math.min(n, (j + 1) * step); jj++) for (var ii = i * step; ii < Math.min(n, (i + 1) * step); ii++) {
          var x = M[jj * n + ii];
          if (x > v) v = x;
        }
        // تطبيع بين p90 و Mmax لتوهّج واضح
        var lo = p90,
          hi = mx,
          u = hi > lo ? (v - lo) / (hi - lo) : v >= hi ? 1 : 0;
        vals[j * w + i] = Math.round(255 * Math.max(0, Math.min(1, u)));
      }
      var ll0 = rdfFromEnu(self.lat0, self.lon0, self.cx - self.half, self.cy - self.half);
      var ll1 = rdfFromEnu(self.lat0, self.lon0, self.cx + self.half, self.cy + self.half);
      return {
        w: w,
        h: h,
        vals: vals,
        cell: self.cell * step,
        n: n,
        bounds: [[Math.min(ll0[0], ll1[0]), Math.min(ll0[1], ll1[1])], [Math.max(ll0[0], ll1[0]), Math.max(ll0[1], ll1[1])]],
        p50: p50,
        p90: p90,
        pmax: mx,
        total: total,
        half: self.half,
        cx: self.cx,
        cy: self.cy,
        lat0: self.lat0,
        lon0: self.lon0
      };
    }
    // حدود HPD: مكوّن متصل حول القمة على الشبكة الدقيقة، ثم محيط مغلق واحد لكل مستوى
    function contoursOf(heat, M, s) {
      var w = heat.n,
        h = heat.n;
      var cellM = 2 * heat.half / w;
      var toLL = function (i, j) {
        return rdfFromEnu(heat.lat0, heat.lon0, heat.cx - heat.half + (i + 0.5) * cellM, heat.cy - heat.half + (j + 0.5) * cellM);
      };
      var pi = 0,
        pj = 0,
        best = -Infinity;
      for (var j0 = 0; j0 < h; j0++) for (var i0 = 0; i0 < w; i0++) {
        var v0 = M[j0 * w + i0];
        if (v0 > best) {
          best = v0;
          pi = i0;
          pj = j0;
        }
      }
      function component(t) {
        var mask = new Uint8Array(w * h),
          i,
          j,
          k;
        for (k = 0; k < w * h; k++) mask[k] = M[k] >= t ? 1 : 0;
        // ملء الثقوب الداخلية
        var out = new Uint8Array(w * h),
          st = [];
        for (i = 0; i < w; i++) {
          st.push(i);
          st.push((h - 1) * w + i);
        }
        for (j = 0; j < h; j++) {
          st.push(j * w);
          st.push(j * w + w - 1);
        }
        while (st.length) {
          k = st.pop();
          if (out[k] || mask[k]) continue;
          out[k] = 1;
          var ci = k % w,
            cj = (k - ci) / w;
          if (ci > 0) st.push(k - 1);
          if (ci < w - 1) st.push(k + 1);
          if (cj > 0) st.push(k - w);
          if (cj < h - 1) st.push(k + w);
        }
        // المكوّن المتصل الذي يحتوي القمة
        var lab = new Uint8Array(w * h),
          stack = [pj * w + pi],
          cnt = 0;
        while (stack.length) {
          var c = stack.pop();
          if (lab[c]) continue;
          if (!(mask[c] || !out[c])) continue;
          lab[c] = 1;
          cnt++;
          var ai0 = c % w,
            bj0 = (c - ai0) / w;
          for (var b = -1; b <= 1; b++) for (var a = -1; a <= 1; a++) {
            if (!a && !b) continue;
            var ai = ai0 + a,
              bj = bj0 + b;
            if (ai < 0 || ai >= w || bj < 0 || bj >= h) continue;
            var id = bj * w + ai;
            if (!lab[id]) stack.push(id);
          }
        }
        return {
          lab: lab,
          count: cnt
        };
      }
      function traceOuter(lab) {
        var si = -1,
          sj = -1,
          i,
          j,
          found = false;
        for (j = h - 1; j >= 0 && !found; j--) for (i = 0; i < w; i++) if (lab[j * w + i]) {
          si = i;
          sj = j;
          found = true;
          break;
        }
        if (!found) return null;
        var d8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
        var on = function (a, b) {
          return a >= 0 && a < w && b >= 0 && b < h && lab[b * w + a];
        };
        var cur = {
            i: si,
            j: sj
          },
          back = {
            i: si - 1,
            j: sj
          },
          pts = [cur],
          guard = 8 * w * h;
        while (guard-- > 0) {
          var bi = 4,
            k;
          for (k = 0; k < 8; k++) if (d8[k][0] === back.i - cur.i && d8[k][1] === back.j - cur.j) {
            bi = k;
            break;
          }
          var nxt = null,
            bg = null;
          for (k = 1; k <= 8; k++) {
            var kk = (bi + k) % 8,
              ni = cur.i + d8[kk][0],
              nj = cur.j + d8[kk][1];
            if (on(ni, nj)) {
              nxt = {
                i: ni,
                j: nj
              };
              bg = {
                i: cur.i + d8[(kk + 7) % 8][0],
                j: cur.j + d8[(kk + 7) % 8][1]
              };
              break;
            }
          }
          if (!nxt) break;
          if (pts.length > 3 && nxt.i === pts[0].i && nxt.j === pts[0].j) break;
          pts.push(nxt);
          back = bg;
          cur = nxt;
        }
        return pts;
      }
      function simplify(pts, tol) {
        if (pts.length < 5) return pts;
        function seg(a, b, arr, out) {
          var maxd = -1,
            idx = -1,
            dx = b.i - a.i,
            dy = b.j - a.j,
            len = Math.hypot(dx, dy) || 1e-9;
          for (var q = 1; q < arr.length - 1; q++) {
            var d = Math.abs(dy * (arr[q].i - a.i) - dx * (arr[q].j - a.j)) / len;
            if (d > maxd) {
              maxd = d;
              idx = q;
            }
          }
          if (maxd > tol) {
            seg(a, arr[idx], arr.slice(0, idx + 1), out);
            seg(arr[idx], b, arr.slice(idx), out);
          } else out.push(b);
        }
        var out = [pts[0]];
        seg(pts[0], pts[pts.length - 1], pts, out);
        return out;
      }

      // حلقة بيضاوية بديلة حين تكون المنطقة أصغر من أن تُتتبَّع (توزيع ضيق جدًا)
      function ringFromBox(comp) {
        var mnI = 1e9,
          mxI = -1e9,
          mnJ = 1e9,
          mxJ = -1e9;
        for (var j = 0; j < h; j++) for (var i = 0; i < w; i++) if (comp.lab[j * w + i]) {
          if (i < mnI) mnI = i;
          if (i > mxI) mxI = i;
          if (j < mnJ) mnJ = j;
          if (j > mxJ) mxJ = j;
        }
        if (mnI > mxI) return null;
        var ci = (mnI + mxI) / 2,
          cj = (mnJ + mxJ) / 2;
        var ri = Math.max(0.75, (mxI - mnI) / 2 + 0.45),
          rj = Math.max(0.75, (mxJ - mnJ) / 2 + 0.45);
        var N = 24,
          out = [];
        for (var k = 0; k < N; k++) {
          var a = 2 * Math.PI * k / N;
          out.push({
            i: ci + ri * Math.cos(a),
            j: cj + rj * Math.sin(a)
          });
        }
        return out;
      }
      var rings = [];
      [heat.p50, heat.p90].forEach(function (t) {
        var comp = component(t);
        if (!comp.count) return;
        var pts = traceOuter(comp.lab);
        if (!pts || pts.length < 12) pts = ringFromBox(comp);
        if (!pts) return;
        var mnI = 1e9,
          mxI = -1e9,
          mnJ = 1e9,
          mxJ = -1e9;
        pts.forEach(function (q) {
          mnI = Math.min(mnI, q.i);
          mxI = Math.max(mxI, q.i);
          mnJ = Math.min(mnJ, q.j);
          mxJ = Math.max(mxJ, q.j);
        });
        if (mxI - mnI > 0.94 * w && mxJ - mnJ > 0.94 * h) return; // سطح شبه مسطّح
        pts = simplify(pts, 0.3);
        // تنعيم شابلن: يحوّل حدود الخلايا المتدرّجة إلى منحنى ناعم
        for (var pass = 0; pass < 3; pass++) {
          var n2 = pts.length,
            out2 = [];
          for (var q2 = 0; q2 < n2; q2++) {
            var a1 = pts[q2],
              b1 = pts[(q2 + 1) % n2];
            out2.push({
              i: 0.75 * a1.i + 0.25 * b1.i,
              j: 0.75 * a1.j + 0.25 * b1.j
            });
            out2.push({
              i: 0.25 * a1.i + 0.75 * b1.i,
              j: 0.25 * a1.j + 0.75 * b1.j
            });
          }
          pts = out2;
        }
        var ll = pts.map(function (q) {
          return toLL(q.i, q.j);
        });
        ll.push(ll[0]);
        rings.push([ll]);
      });
      return rings;
    }

    /* ---------- شبكة خشنة + دقيقة (rdf::Solver) ---------- */
    var RDF_REANCHOR_M = 100000,
      RDF_KEEP_EST = 0.7,
      RDF_FINE_N = 128,
      RDF_FOLLOW_STEP = 2;
    var rnd = function (x) {
      return x < 0 ? -Math.round(-x) : Math.round(x);
    };
    function RdfSolver(opt, halfKm, n) {
      this.opt = opt;
      this.halfKm = halfKm;
      this.n = n || 256;
      this.recs = [];
      this.coarse = null;
      this.fine = null;
      this.est = {
        valid: false
      };
      this.pull = null;
      this.estGrid = null;
    }
    RdfSolver.prototype.rebuildCoarse = function (lat, lon) {
      this.coarse = new RdfGrid(this.opt, lat, lon, this.halfKm * 1000, this.n);
      for (var i = 0; i < this.recs.length; i++) this.coarse.add(this.recs[i]);
    };
    RdfSolver.prototype.followCoarse = function (r, count) {
      var g = this.coarse,
        e = this.pull;
      var t = rdfToEnu(g.lat0, g.lon0, r.lat, r.lon),
        tx = t[0],
        ty = t[1];
      if (e) {
        var ee = rdfToEnu(g.lat0, g.lon0, e[0], e[1]),
          dx = tx - ee[0],
          dy = ty - ee[1],
          d = Math.hypot(dx, dy),
          lim = RDF_KEEP_EST * g.half;
        if (d > lim) {
          tx = ee[0] + dx * lim / d;
          ty = ee[1] + dy * lim / d;
        }
      }
      var di = rnd((tx - g.cx) / g.cell),
        dj = rnd((ty - g.cy) / g.cell);
      if (!di && !dj) return;
      var p = this.recs[count - 1],
        moved = count ? rdfDistM(p.lat, p.lon, r.lat, r.lon) / g.cell : 0;
      var step = Math.max(RDF_FOLLOW_STEP, Math.ceil(1.5 * moved));
      di = Math.max(-step, Math.min(step, di));
      dj = Math.max(-step, Math.min(step, dj));
      var ncx = g.cx + di * g.cell,
        ncy = g.cy + dj * g.cell;
      if (Math.hypot(ncx, ncy) > RDF_REANCHOR_M) {
        var ll = rdfFromEnu(g.lat0, g.lon0, ncx, ncy);
        this.coarse = new RdfGrid(this.opt, ll[0], ll[1], this.halfKm * 1000, this.n);
        for (var q = 0; q < count; q++) this.coarse.add(this.recs[q]);
        return;
      }
      g.scroll(di, dj, this.recs, count);
    };
    RdfSolver.prototype.refresh = function () {
      var est = this.coarse ? this.coarse.estimate() : {
        valid: false
      };
      this.estGrid = this.coarse;
      if (this.fine) {
        var f = this.fine.estimate();
        if (f.valid && !f.edge) {
          est = Object.assign({}, f, {
            mass: Math.min(f.mass, est.mass)
          });
          this.estGrid = this.fine;
        }
      }
      this.est = est;
      if (est.valid && est.mass > 0.5 && !est.edge) this.pull = [est.lat, est.lon];
    };
    RdfSolver.prototype.updateFine = function (force) {
      if (this.opt.noFine) {
        this.fine = null;
        return;
      }
      var c = this.coarse ? this.coarse.estimate() : {
          valid: false
        },
        ch = this.halfKm * 1000;
      if (!(c.valid && c.records >= 5 && c.mass > 0.5 && !c.edge && c.r95 < ch / 3)) {
        this.fine = null;
        return;
      }
      var want = Math.max(250, Math.min(ch / 3, 4 * c.r95));
      var rebuild = force || !this.fine;
      if (this.fine) {
        var ratio = want / this.fine.half;
        if (ratio > 1.6 || ratio < 1 / 1.6) rebuild = true;
      }
      if (!rebuild) {
        var f = this.fine,
          ex = rdfToEnu(f.lat0, f.lon0, c.lat, c.lon);
        var di = rnd((ex[0] - f.cx) / f.cell),
          dj = rnd((ex[1] - f.cy) / f.cell);
        if (!di && !dj) return;
        if (Math.abs(di) < RDF_FINE_N / 2 && Math.abs(dj) < RDF_FINE_N / 2 && Math.hypot(f.cx + di * f.cell, f.cy + dj * f.cell) <= RDF_REANCHOR_M) {
          f.scroll(di, dj, this.recs, this.recs.length);
          return;
        }
      }
      this.fine = new RdfGrid(this.opt, c.lat, c.lon, want, RDF_FINE_N);
      for (var i = 0; i < this.recs.length; i++) this.fine.add(this.recs[i]);
    };
    RdfSolver.prototype.add = function (r) {
      this.recs.push(r);
      if (this.recs.length > 4000) {
        var half = this.recs.length >> 1;
        this.recs = this.recs.filter(function (x, i) {
          return i >= half || i % 2 === 0;
        });
        var cc = this.coarse ? this.coarse.centre() : [r.lat, r.lon];
        this.rebuildCoarse(cc[0], cc[1]);
        this.updateFine(true);
        this.refresh();
        return;
      }
      if (this.opt.bulk) {
        if (!this.coarse) this.rebuildCoarse(r.lat, r.lon);else {
          this.coarse.add(r);
          if (this.fine) this.fine.add(r);
        }
        return;
      }
      if (!this.coarse) this.rebuildCoarse(r.lat, r.lon);else {
        this.followCoarse(r, this.recs.length - 1);
        this.coarse.add(r);
      }
      if (this.fine) this.fine.add(r);
      this.updateFine(false);
      this.refresh();
    };
    // تقدير مستقل لكل طبقة (الأصلية/المعايرة) مع شبكة السطح والحدود
    RdfSolver.prototype.layers = function (withSurface) {
      var out = [],
        k;
      for (k = 0; k < this.opt.offsets.length; k++) {
        var g = null,
          e = null;
        if (this.fine) {
          e = this.fine.estimateLayer(k);
          if (e.valid && !e.edge) g = this.fine;
        }
        if (!g && this.coarse) {
          e = this.coarse.estimateLayer(k);
          g = this.coarse;
        }
        if (!g) {
          out.push({
            k: k,
            offset: this.opt.offsets[k],
            est: {
              valid: false
            },
            heat: null,
            contours: null
          });
          continue;
        }
        var s = g.slack(),
          M = g.plane(k),
          heat = null,
          contours = null;
        if (withSurface) {
          heat = heatOf(g, M, s);
          contours = contoursOf(heat, M, s);
        }
        out.push({
          k: k,
          offset: this.opt.offsets[k],
          est: e,
          heat: heat,
          contours: contours,
          grid: g
        });
      }
      return out;
    };

    /* ---------- قراءة السجل (lrParseCsv) ---------- */
    var MODES = ['GPS', 'COMPASS', 'KRAKEN', 'MANUAL'];
    function modeOf(s) {
      var k = MODES.indexOf(String(s || '').trim().toUpperCase());
      return k < 0 ? 0 : k;
    }
    function num(s) {
      if (s === null || s === undefined) return NaN;
      if (typeof s === 'number') return s;
      s = String(s).trim().replace(/^"|"$/g, '');
      return s === '' ? NaN : Number(s);
    }
    // التخطيطات: ≥377 سطر DOA_value.html | 372/373 تخطيط 2021 | 8 اتجاه+ثقة | 6 اتجاه فقط
    function parseCSV(text) {
      var lines = String(text || '').split('\n');
      var bad = 0,
        fmt = {},
        rows = [];
      var head = lines.slice(0, 20).join('\n'),
        cnt = function (c) {
          var total = 0,
            at = -1;
          while ((at = head.indexOf(c, at + 1)) !== -1) total++;
          return total;
        };
      var sep = cnt(';') > cnt(',') && cnt(';') >= cnt('\t') ? ';' : cnt('\t') > cnt(',') ? '\t' : ',';
      var dec = sep !== ',' && /\d,\d/.test(head);
      var N = dec ? function (s) {
        return num(s == null ? s : String(s).replace(',', '.'));
      } : num;
      function split(line) {
        var tok;
        if (line.indexOf('"') < 0) tok = line.split(sep);else {
          tok = [];
          var cur = '',
            q = false;
          for (var i = 0; i < line.length; i++) {
            var ch = line[i];
            if (q) {
              if (ch === '"') {
                if (line[i + 1] === '"') {
                  cur += '"';
                  i++;
                } else q = false;
              } else cur += ch;
            } else if (ch === '"') q = true;else if (ch === sep) {
              tok.push(cur);
              cur = '';
            } else cur += ch;
          }
          tok.push(cur);
        }
        for (var k = 0; k < tok.length; k++) tok[k] = tok[k].trim();
        while (tok.length && tok[tok.length - 1] === '') tok.pop();
        return tok;
      }
      function add(tok, f) {
        var r,
          s0 = -1;
        if (f === 'new') {
          r = {
            t: N(tok[0]),
            rel: N(tok[1]),
            conf: N(tok[2]),
            pow: N(tok[3]),
            freq: N(tok[4]),
            ant: tok[5],
            lat: N(tok[8]),
            lon: N(tok[9]),
            gh: N(tok[10]),
            ch: N(tok[11]),
            mode: modeOf(tok[12])
          };
          s0 = tok.length >= 377 ? 17 : -1;
        } else if (f === '373') {
          r = {
            t: N(tok[0]),
            lat: N(tok[1]),
            lon: N(tok[2]),
            gh: N(tok[3]),
            ch: N(tok[4]),
            rel: N(tok[5]),
            conf: N(tok[6]),
            pow: N(tok[7]),
            freq: N(tok[8]),
            ant: tok[9],
            mode: modeOf(tok[11])
          };
          s0 = 12;
        } else {
          r = {
            t: N(tok[0]),
            lat: N(tok[1]),
            lon: N(tok[2]),
            gh: N(tok[3]),
            ch: N(tok[4]),
            rel: N(tok[5]),
            conf: f === '8' ? N(tok[6]) : NaN,
            pow: f === '8' ? N(tok[7]) : NaN,
            freq: NaN,
            mode: 0
          };
        }
        if (s0 >= 0) {
          var sp = new Float32Array(360),
            ok = 0;
          for (var i = 0; i < 360; i++) {
            var v = N(tok[s0 + i]);
            sp[i] = v;
            if (isFinite(v)) ok++;
          }
          r.spec = ok === 360 ? sp : null;
        }
        fmt[f] = (fmt[f] || 0) + 1;
        rows.push(r);
      }
      for (var li = 0; li < lines.length; li++) {
        var line = lines[li];
        if (li === 0 && line.charCodeAt(0) === 0xFEFF) line = line.slice(1);
        line = line.trim();
        if (!line) continue;
        var tok = split(line),
          n = tok.length;
        var f = n >= 377 ? 'new' : n === 372 || n === 373 ? '373' : n === 8 ? '8' : n === 6 ? '6' : n >= 11 ? 'new' : null;
        if (!f) {
          bad++;
          continue;
        }
        var t0 = N(tok[0]);
        if (!isFinite(t0)) {
          bad++;
          continue;
        }
        add(tok, f);
      }
      return {
        rows: rows,
        bad: bad,
        fmt: fmt,
        sep: sep
      };
    }

    /* ---------- اختيار الإزاحة (runCalibrationSweep) ---------- */
    function calMode(opts) {
      var manual = opts.manualOffsetDeg === null || opts.manualOffsetDeg === undefined || opts.manualOffsetDeg === '' ? null : +opts.manualOffsetDeg;
      if (manual != null && isFinite(manual)) return {
        mode: 'manual',
        manual: manual,
        range: 0
      };
      if (opts.calibrate === false) return {
        mode: 'off',
        manual: null,
        range: 0
      };
      var r = opts.maxOffsetDeg != null ? +opts.maxOffsetDeg : 10;
      r = Math.max(1, Math.min(30, Math.round(r)));
      return {
        mode: 'sweep',
        manual: null,
        range: r
      };
    }
    function sweepOffsets(range) {
      var step = Math.max(1, Math.ceil(range / 10)),
        nn = Math.floor(range / step),
        arr = [];
      for (var k = -nn; k <= nn; k++) arr.push(k * step);
      return {
        arr: arr,
        step: step
      };
    }
    // درجة الإزاحة = لوغاريتم مجموع الأرجحية على كل الخلايا (أدق من القمة وحدها)
    function calScores(grid) {
      var cells = grid.n * grid.n,
        sc = [];
      for (var k = 0; k < grid.K; k++) {
        var mx = -Infinity,
          Lk = k * cells,
          c,
          v;
        for (c = 0; c < cells; c++) {
          v = grid.L[Lk + c];
          if (v > mx) mx = v;
        }
        sc.push(mx);
      }
      return sc;
    }
    function pickOffset(offsets, step, sc) {
      var bi = 0,
        lo = Infinity,
        hi = -Infinity,
        k;
      for (k = 0; k < sc.length; k++) {
        if (sc[k] > sc[bi]) bi = k;
        lo = Math.min(lo, sc[k]);
        hi = Math.max(hi, sc[k]);
      }
      var off = offsets[bi];
      if (bi > 0 && bi < sc.length - 1) {
        var ya = sc[bi - 1],
          yb = sc[bi],
          yc = sc[bi + 1],
          den = ya - 2 * yb + yc;
        if (den < 0) off += Math.max(-0.5, Math.min(0.5, 0.5 * (ya - yc) / den)) * step;
      }
      var spread = hi - lo;
      // دلالة إحصائية: انحناء منحنى الأرجحية يعطي خطأ الإزاحة؛ لا تُقبل إزاحة أقل من 2σ
      var sigmaOff = Infinity;
      if (bi > 0 && bi < sc.length - 1) {
        var curv = -(sc[bi - 1] - 2 * sc[bi] + sc[bi + 1]);
        if (curv > 1e-9) sigmaOff = step / Math.sqrt(curv);
      }
      var significant = Math.abs(off) >= 2 * sigmaOff;
      return {
        offset: off,
        spread_nats: spread,
        sigma_deg: isFinite(sigmaOff) ? sigmaOff : null,
        significant: significant,
        ok: spread >= CAL_MIN_SCORE_SPREAD_NATS && significant,
        at_edge: bi === 0 || bi === sc.length - 1,
        index: bi
      };
    }

    /* ---------- التثليث الكامل ---------- */
    function normalizeMode(opts) {
      var m = String(opts.mode || '').toLowerCase();
      if (m === 'original' || m === 'raw') return 'original';
      if (m === 'calibrated' || m === 'cal') return 'calibrated';
      if (m === 'compare' || m === 'both') return 'compare';
      return opts.calibrate === false ? 'original' : 'calibrated';
    }
    function run(rows, opts) {
      opts = opts || {};
      var T0 = now(),
        flow = [];
      var stamp = function (key, label, t, note) {
        var it = {
          key: key,
          label: label,
          ms: Math.round(now() - t),
          at: Math.round(now() - T0),
          note: note || ''
        };
        flow.push(it);
        return it;
      };
      var mode = normalizeMode(opts);
      var rangeKm = opts.rangeKm != null ? +opts.rangeKm : 10;
      var maxSources = opts.maxSources != null ? opts.maxSources : 4;
      var minRecs = opts.minInliers != null ? opts.minInliers : 1;
      var confMin = opts.confMin != null ? opts.confMin : 0;
      var powerMin = opts.powerMin != null ? opts.powerMin : -200;
      var movingOnly = !!opts.movingOnly,
        skipDup = !!opts.skipDup;
      var cm = calMode(opts);
      var wantCal = mode !== 'original';
      var mkOpt = function (offsets, noFine) {
        return {
          eps: K_UNIFORM_MIX,
          alpha: K_TEMPERING_ALPHA,
          ess_cap: 1e9,
          offsets: offsets,
          prior_sd: 4,
          near_m: 5,
          noFine: !!noFine,
          bulk: true
        };
      };
      var out = {
        mode: mode,
        sources: [],
        points: [],
        n_points: 0,
        n_total: rows.length,
        rejected: 0,
        offset_deg: 0,
        ms: 0,
        flow: flow,
        why: {
          used: 0,
          nopos: 0,
          nohdg: 0,
          dup: 0,
          slow: 0,
          turning: 0,
          nolobe: 0,
          lowq: 0
        },
        params: {
          rangeKm: rangeKm,
          maxSources: maxSources,
          minInliers: minRecs,
          confMin: confMin,
          powerMin: powerMin,
          mode: mode,
          calibrate: wantCal && cm.mode !== 'off',
          manualOffsetDeg: cm.manual,
          maxOffsetDeg: cm.mode === 'sweep' ? cm.range : opts.maxOffsetDeg != null ? +opts.maxOffsetDeg : 10
        }
      };
      var n = rows.length,
        why = out.why;
      if (!n) {
        stamp('parse', 'قراءة', T0, 'لا سطور');
        return out;
      }

      // الزمن: يُستعاض عن الطابع غير الصالح بإطار كل ثانية
      var synth = 0,
        prevT = NaN,
        i;
      for (i = 0; i < n; i++) {
        var r0 = rows[i];
        if (!(r0.t > 1e11 && r0.t < 1e14)) {
          if (!(r0.t >= 0 && isFinite(r0.t))) {
            r0.t = isFinite(prevT) ? prevT + 1000 : 1e12;
            synth++;
          }
        }
        prevT = r0.t;
        r0.i = i;
      }
      rows.sort(function (a, b) {
        return a.t - b.t || a.i - b.i;
      });
      {
        stage: stamp('prep', 'ترتيب الإطارات', T0, n + ' إطار')
      };

      // الإشارات (التردد) + المصفوفات
      var tSig = now(),
        sigs = [],
        sigIx = {};
      var o = {
        t: new Float64Array(n),
        lat: new Float64Array(n),
        lon: new Float64Array(n),
        hdg: new Float32Array(n),
        brg: new Float32Array(n),
        rel: new Float32Array(n),
        conf: new Float32Array(n),
        pow: new Float32Array(n),
        spd: new Float32Array(n),
        yaw: new Float32Array(n),
        mode: new Uint8Array(n),
        sig: new Uint16Array(n),
        dup: new Uint8Array(n),
        lmin: new Float32Array(n),
        pbrg: new Float32Array(n)
      };
      var lobes = new Array(n),
        prevSpec = [];
      // اتجاه المصفوفة: std = كما هي، flip = +180°، mirror = انعكاس مرآة
      var CONV = opts && opts.conv || 'std';
      if (CONV !== 'flip' && CONV !== 'mirror') CONV = 'std';
      for (i = 0; i < n; i++) {
        var r = rows[i];
        var fq = isFinite(r.freq) && r.freq > 100 ? Math.round(r.freq) : 0;
        var s = sigIx[fq];
        if (s === undefined) {
          s = sigs.length;
          sigIx[fq] = s;
          sigs.push({
            freq: fq,
            n: 0
          });
        }
        sigs[s].n++;
        var pos = isFinite(r.lat) && isFinite(r.lon) && Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180 && !(r.lat === 0 && r.lon === 0);
        var hdg = r.mode === 1 ? r.ch : r.mode >= 2 ? 0 : r.gh;
        var rel = r.rel;
        lobes[i] = null;
        if (r.spec) {
          var mx = -Infinity,
            im = 0,
            k2;
          for (k2 = 0; k2 < 360; k2++) if (r.spec[k2] > mx) {
            mx = r.spec[k2];
            im = k2;
          }
          var lmin = 1;
          for (k2 = 0; k2 < 360; k2++) lmin = Math.min(lmin, Math.pow(10, (r.spec[k2] - mx) / 10));
          var rg = 1 - lmin,
            u8 = new Uint8Array(360);
          for (k2 = 0; k2 < 360; k2++) u8[k2] = rg > 1e-9 ? Math.round(255 * (Math.pow(10, (r.spec[k2] - mx) / 10) - lmin) / rg) : 255;
          o.lmin[i] = lmin;
          if (!isFinite(rel)) rel = (360 - im) % 360;
          if (CONV !== 'std') {
            // تدوير/عكس «الفص» و«الزاوية النسبية» معًا حتى يبقى السطح متوافقًا مع الشعاع
            var nu = new Uint8Array(360),
              zz;
            for (zz = 0; zz < 360; zz++) nu[zz] = CONV === 'flip' ? u8[(zz + 180) % 360] : u8[(360 - zz) % 360];
            u8 = nu;
            if (isFinite(rel)) rel = CONV === 'flip' ? (rel + 180) % 360 : (360 - rel) % 360;
          }
          lobes[i] = u8;
          var pv = prevSpec[s],
            same = !!pv;
          if (pv) for (k2 = 0; k2 < 360 && same; k2++) same = pv[k2] === r.spec[k2];
          o.dup[i] = same ? 1 : 0;
          prevSpec[s] = r.spec;
          r.spec = null;
        }
        o.t[i] = r.t;
        o.lat[i] = pos ? r.lat : NaN;
        o.lon[i] = pos ? r.lon : NaN;
        o.hdg[i] = isFinite(hdg) ? (hdg % 360 + 360) % 360 : NaN;
        o.rel[i] = rel;
        o.brg[i] = isFinite(hdg) && isFinite(rel) ? ((hdg + rel) % 360 + 360) % 360 : NaN;
        o.conf[i] = r.conf;
        o.pow[i] = r.pow;
        o.mode[i] = r.mode;
        o.sig[i] = s;
      }
      // السرعة من المسار (±3 ث؛ السجلات المتباعدة: الجيران ضمن 30 ث)
      var pi = [];
      for (i = 0; i < n; i++) if (isFinite(o.lat[i])) pi.push(i);
      var a = 0,
        b = 0;
      for (var kq = 0; kq < pi.length; kq++) {
        var tt = o.t[pi[kq]];
        while (o.t[pi[a]] < tt - 3000) a++;
        if (b < kq) b = kq;
        while (b + 1 < pi.length && o.t[pi[b + 1]] <= tt + 3000) b++;
        var i0 = a,
          i1 = b;
        if (o.t[pi[i1]] - o.t[pi[i0]] < 1000) {
          if (i0 > 0 && tt - o.t[pi[i0 - 1]] <= 30000) i0--;
          if (i1 + 1 < pi.length && o.t[pi[i1 + 1]] - tt <= 30000) i1++;
        }
        var dt = (o.t[pi[i1]] - o.t[pi[i0]]) / 1000;
        o.spd[pi[kq]] = dt >= 0.5 ? rdfDistM(o.lat[pi[i0]], o.lon[pi[i0]], o.lat[pi[i1]], o.lon[pi[i1]]) / dt : NaN;
      }
      for (i = 0; i < n; i++) if (!isFinite(o.lat[i])) o.spd[i] = NaN;
      // معدل الدوران
      var bySig = sigs.map(function () {
        return [];
      });
      for (i = 0; i < n; i++) bySig[o.sig[i]].push(i);
      bySig.forEach(function (ix) {
        for (var k = 0; k < ix.length; k++) {
          var ii = ix[k],
            p = k > 0 && o.t[ii] - o.t[ix[k - 1]] <= 3000 ? ix[k - 1] : ii;
          var q = k + 1 < ix.length && o.t[ix[k + 1]] - o.t[ii] <= 3000 ? ix[k + 1] : ii;
          var dts = (o.t[q] - o.t[p]) / 1000;
          if (!(dts > 0) || !isFinite(o.hdg[p]) || !isFinite(o.hdg[q])) {
            o.yaw[ii] = 0;
            continue;
          }
          var d = (o.hdg[q] - o.hdg[p]) % 360;
          if (d > 180) d -= 360;else if (d < -180) d += 360;
          o.yaw[ii] = Math.abs(d) / dts;
        }
      });
      {
        stage: stamp('lobes', 'بناء الفصوص', tSig, sigs.length + ' إشارة · 720 خانة')
      };

      // تغذية المحرك بإطارات إشارة واحدة (كما يغذّيه rdf_mapper)
      var lin = new Float32Array(360),
        results = [],
        lastYield = now();
      var pass1Units = 0,
        pass2Units = 0;
      for (var si = 0; si < sigs.length; si++) pass1Units += bySig[si].length;
      pass2Units = pass1Units;
      var done = 0,
        totalWork = Math.max(1, pass1Units + pass2Units);
      var liveBuf = [],
        lastLive = 0;
      function feed(idx, solver, W) {
        var gate = movingOnly ? new RdfGate() : null,
          pend = null,
          usedIdx = [];
        for (var kk = 0; kk < idx.length; kk++) {
          var q2 = idx[kk];
          done++;
          if (now() - lastYield > 25) {
            lastYield = now();
          }
          var lat = o.lat[q2],
            lon = o.lon[q2],
            hd = o.hdg[q2],
            md = o.mode[q2];
          if (!isFinite(lat)) {
            W.nopos++;
            continue;
          }
          if (!isFinite(hd) || !isFinite(o.brg[q2]) && !lobes[q2]) {
            W.nohdg++;
            continue;
          }
          if (skipDup && o.dup[q2]) {
            W.dup++;
            continue;
          }
          if (isFinite(o.conf[q2]) && o.conf[q2] <= confMin && confMin > 0) {
            W.lowq++;
            continue;
          }
          if (isFinite(o.pow[q2]) && o.pow[q2] < powerMin) {
            W.lowq++;
            continue;
          }
          var gps = md === 0,
            spd = o.spd[q2];
          if (movingOnly) {
            if (gps && !(spd >= 2)) {
              W.slow++;
              continue;
            }
            if (o.yaw[q2] > (gps ? 8 : 30)) {
              W.turning++;
              continue;
            }
          }
          var p;
          if (lobes[q2]) {
            var u8b = lobes[q2],
              lm = o.lmin[q2];
            for (var z = 0; z < 360; z++) lin[z] = lm + (1 - lm) * u8b[z] / 255;
            p = rdfNorthLobe(lin, 1, hd, K_BEARING_SIGMA_DEG, false);
          } else p = rdfBearingLobe(o.brg[q2], K_BEARING_SIGMA_DEG);
          if (!p) {
            W.nolobe++;
            continue;
          }
          o.pbrg[q2] = rdfLobePeak(p); // اتجاه القمة الفعلية لهذا السجل (يُستخدم في رسم الأشعة)
          W.used++;
          usedIdx.push(q2);
          liveBuf.push([lat, lon, o.pbrg[q2]]);
          if (now() - lastLive > 80) {
            lastLive = now();
            {
              live: liveBuf.splice(0, liveBuf.length)
            };
          }
          var conf = isFinite(o.conf[q2]) ? o.conf[q2] : 0;
          if (gate) {
            var gr = gate.add(o.t[q2], lat, lon, p, conf, 0);
            if (gr) solver.add(gr);
          } else {
            // إطارات متطابقة (نفس الموقع + نفس الطيف + نفس الاتجاه) تُجمَّع بوزن = عددها
            var same = pend && o.dup[q2] && pend.hd === hd && pend.sig === o.sig[q2] && rdfDistM(pend.lat, pend.lon, lat, lon) < 3;
            if (same) {
              pend.n++;
              pend.lat = lat;
              pend.lon = lon;
            } else {
              if (pend) {
                pend.rec.w = pend.n;
                solver.add(pend.rec);
              }
              pend = {
                hd: hd,
                sig: o.sig[q2],
                lat: lat,
                lon: lon,
                n: 1,
                rec: {
                  t: o.t[q2],
                  lat: lat,
                  lon: lon,
                  conf: conf,
                  frames: 1,
                  p: p
                }
              };
            }
          }
        }
        if (pend) {
          pend.rec.w = pend.n;
          solver.add(pend.rec);
          pend = null;
        }
        if (solver.opt.bulk && solver.recs.length) {
          solver.updateFine(true);
          solver.refresh();
        }
        if (liveBuf.length) {
          live: liveBuf.splice(0, liveBuf.length)
        };
        return usedIdx;
      }
      var calInfo = null;
      for (var sj = 0; sj < sigs.length; sj++) {
        var idx = bySig[sj],
          offSel = 0,
          cal = null,
          layOff = [0];
        if (wantCal && cm.mode === 'manual') {
          offSel = cm.manual;
          layOff = [cm.manual];
        }
        if (wantCal && cm.mode === 'sweep') {
          // المرور الأول: مسح الإزاحات — طبقة لكل إزاحة على شبكة خشنة واحدة
          var sw = sweepOffsets(cm.range),
            t1 = now();
          var s1 = new RdfSolver(mkOpt(sw.arr, true), rangeKm, 128);
          var W1 = {
            used: 0,
            nopos: 0,
            nohdg: 0,
            dup: 0,
            slow: 0,
            turning: 0,
            nolobe: 0,
            lowq: 0
          };
          feed(idx, s1, W1);
          cal = {
            ok: false,
            offset: 0,
            spread_nats: 0,
            offsets: sw.arr,
            step: sw.step,
            scores: [],
            frames: W1.used,
            ms: 0,
            mode: 'sweep',
            range: cm.range
          };
          if (s1.coarse && s1.coarse.records && W1.used >= CAL_MIN_FRAMES) {
            var sc = calScores(s1.coarse),
              pk = pickOffset(sw.arr, sw.step, sc);
            cal.scores = sc;
            cal.spread_nats = pk.spread_nats;
            cal.at_edge = pk.at_edge;
            cal.ok = pk.ok;
            cal.offset = pk.ok ? pk.offset : 0;
            cal.index = pk.index;
            cal.frames = W1.used;
            cal.records = s1.coarse.records;
          } else {
            cal.reason = W1.used < CAL_MIN_FRAMES ? 'frames' : 'nogrid';
          }
          cal.ms = Math.round(now() - t1);
          offSel = cal.offset;
          layOff = [cal.offset];
        } else if (wantCal && cm.mode === 'off') {
          offSel = 0;
          layOff = [0];
        }
        // وضع المقارنة: طبقتان في شبكة واحدة — الأصلية بالإزاحة 0 والمعايرة بالإزاحة المختارة
        if (mode === 'compare') layOff = Math.abs(offSel) < 1e-9 ? [0] : [0, offSel];

        // المرور الثاني: الشبكة الكاملة (خشنة + دقيقة) بعدد الطبقات المطلوب
        var t2 = now();
        var solver = new RdfSolver(mkOpt(layOff, false), rangeKm, 160);
        var usedIdx = feed(idx, solver, why);
        var passMs = Math.round(now() - t2);
        results.push({
          sig: sigs[sj],
          solver: solver,
          used: usedIdx,
          offset: offSel,
          cal: cal,
          layers: layOff,
          passMs: passMs
        });
        if (cal && (!calInfo || usedIdx.length > calInfo._n)) {
          calInfo = cal;
          calInfo._n = usedIdx.length;
        }
      }
      {
        stage: stamp('solve', 'حلّ الشبكة', tSig, 'طبقات: ' + (mode === 'compare' ? 2 : 1))
      };

      // النتائج لكل إشارة
      var tOut = now(),
        cand = [];
      results.forEach(function (res) {
        var sv = res.solver;
        if (!sv.recs.length) return;
        var lay = sv.layers(true),
          chosen = lay[0],
          k;
        if (mode !== 'original') {
          for (k = 0; k < lay.length; k++) if (Math.abs(lay[k].offset - res.offset) < 1e-9) chosen = lay[k];
        }
        var e = chosen.est;
        if (!e || !e.valid || sv.recs.length < minRecs || !(e.mass > 0.3)) return;
        var peaks = sv.recs.map(function (rc) {
          return rdfLobePeak(rc.p);
        });
        var ss = 0,
          recs = sv.recs.length;
        for (var kk2 = 0; kk2 < recs; kk2++) {
          var want = rdfBrg(sv.recs[kk2].lat, sv.recs[kk2].lon, e.lat, e.lon);
          var d = wrap180(want - (peaks[kk2] + chosen.offset));
          ss += d * d;
        }
        var sorted = peaks.slice().sort(function (x, y) {
            return x - y;
          }),
          gap = 0;
        for (var g = 0; g < sorted.length; g++) {
          var nx = g + 1 < sorted.length ? sorted[g + 1] : sorted[0] + 360;
          gap = Math.max(gap, nx - sorted[g]);
        }
        var fq = res.sig.freq;
        var alt = null;
        if (mode === 'compare' && lay.length > 1) {
          var a0 = lay[0];
          if (a0.est && a0.est.valid) alt = packEst(a0);
        }
        cand.push(Object.assign(packEst(chosen), {
          n_inliers: recs,
          rms_deg: Math.sqrt(ss / recs),
          spread_deg: recs > 1 ? 360 - gap : 0,
          frames: res.used.length,
          cal: res.cal ? {
            ok: res.cal.ok,
            spread_nats: res.cal.spread_nats,
            frames: res.cal.frames,
            offset: res.cal.offset,
            scores: res.cal.scores,
            offsets: res.cal.offsets,
            at_edge: res.cal.at_edge,
            reason: res.cal.reason
          } : null,
          freq: fq,
          label: fq ? (fq / 1e6).toFixed(3) + ' MHz' : undefined,
          alt: alt,
          _used: res.used
        }));
      });
      {
        stage: stamp('hpd', 'السطح والحدود', tOut, 'HPD 50% · 90%')
      };
      cand.sort(function (x, y) {
        return y.n_inliers - x.n_inliers;
      });
      cand = cand.slice(0, maxSources);

      // مسار الإشارة الأقوى (للنقاط والأشعة)
      var lead = cand[0] ? cand[0]._used : (results.slice().sort(function (x, y) {
        return y.used.length - x.used.length;
      })[0] || {
        used: []
      }).used;
      var offDeg = cand[0] ? cand[0].offset_deg : 0;
      var maxPts = opts.maxPoints || 8000,
        step = Math.max(1, Math.ceil(lead.length / maxPts));
      for (var m = 0; m < lead.length; m += step) {
        var qi = lead[m];
        var drawB = isFinite(o.pbrg[qi]) && o.pbrg[qi] > 0 ? o.pbrg[qi] : isFinite(o.brg[qi]) ? o.brg[qi] : NaN;
        if (!isFinite(drawB)) continue;
        out.points.push([o.lat[qi], o.lon[qi], mod360(drawB + offDeg), isFinite(o.conf[qi]) ? o.conf[qi] : 0]);
      }
      cand.forEach(function (c) {
        delete c._used;
      });
      out.sources = cand;
      out.offset_deg = offDeg;
      out.n_points = why.used;
      out.rejected = n - why.used;
      out.n_signals = sigs.length;
      out.signals = sigs.map(function (sg) {
        var r = results.filter(function (x) {
          return x.sig === sg;
        })[0];
        return {
          freq: sg.freq,
          label: sg.freq ? (sg.freq / 1e6).toFixed(3) + ' MHz' : '—',
          frames: sg.n,
          used: r ? r.used.length : 0,
          offset: r ? r.offset : 0,
          cal: r && r.cal ? {
            ok: r.cal.ok,
            spread_nats: r.cal.spread_nats,
            frames: r.cal.frames
          } : null
        };
      });
      if (calInfo) {
        delete calInfo._n;
        out.calibration = calInfo;
      }
      out.cal_mode = wantCal ? cm.mode : 'off';
      out.cal_applied = wantCal && Math.abs(offDeg) > 1e-9;
      out.synthetic_time = synth;
      out.stats = pathStats(out.points);
      out.ms = Math.round(now() - T0);
      {
        stage: stamp('done', 'اكتمال', T0, cand.length + ' مصدر')
      };
      return out;
    }
    function packEst(layer) {
      var e = layer.est,
        h = layer.heat;
      return {
        lat: e.lat,
        lon: e.lon,
        offset_deg: layer.offset,
        offset_sd: 0,
        r50: e.r50,
        r95: e.r95,
        a: e.a,
        b: e.b,
        ang: e.ang,
        mass: e.mass,
        heat: h ? {
          w: h.w,
          h: h.h,
          vals: h.vals,
          bounds: h.bounds,
          p50: h.p50,
          p90: h.p90
        } : null,
        contours: layer.contours || null
      };
    }
    function locateRows(rows, opts) {
      return run(rows, opts);
    }
    function locate(text, opts) {
      var p = parseCSV(text),
        res = locateRows(p.rows, opts);
      res.bad_lines = p.bad;
      res.n_rows = p.rows.length;
      return res;
    }
    // متزامن (يُشغّل داخل خيط WorkerScript)
    function locateAsync(text, opts, onProgress, onStage, onLive, parsed) {
      return new Promise(function (resolve, reject) {
        try {
          var p = parsed || parseCSV(text);
          var res = run(p.rows, opts);
          res.bad_lines = p.bad;
          res.n_rows = p.rows.length;
          if (onStage && res.flow) {
            for (var i = 0; i < res.flow.length; i++) onStage(res.flow[i]);
          }
          if (onProgress) onProgress(100);
          resolve(res);
        } catch (e) {
          reject(e);
        }
      });
    }

    /* ---------- إحصاءات المسار ---------- */
    function pathStats(points) {
      if (!points || !points.length) return {
        dist_km: 0,
        span_km: 0,
        start: null,
        end: null,
        bearing_spread: 0
      };
      var dist = 0,
        start = points[0],
        end = points[points.length - 1];
      for (var i = 1; i < points.length; i++) dist += haversine(points[i - 1], points[i]);
      var span = haversine(start, end),
        bs = points.map(function (p) {
          return mod360(p[2]);
        }).sort(function (x, y) {
          return x - y;
        }),
        gap = 0;
      for (var g = 0; g < bs.length; g++) {
        var nx = g + 1 < bs.length ? bs[g + 1] : bs[0] + 360;
        gap = Math.max(gap, nx - bs[g]);
      }
      return {
        dist_km: dist / 1000,
        span_km: span / 1000,
        start: [start[0], start[1]],
        end: [end[0], end[1]],
        bearing_spread: bs.length > 1 ? 360 - gap : 0
      };
    }

    /* ---------- إجماع المصادر (بين الملفات) ---------- */
    function consensus(list) {
      var valid = (list || []).filter(function (s) {
        return s && isFinite(s.lat) && isFinite(s.lon) && s.n_inliers > 0 && s.lat >= -85 && s.lat <= 85 && s.lon >= -180 && s.lon <= 180;
      });
      if (!valid.length) return null;
      var wsum = 0,
        la = 0,
        lo = 0;
      valid.forEach(function (s) {
        var w = s.n_inliers / Math.max(0.5, s.rms_deg + 1);
        wsum += w;
        la += s.lat * w;
        lo += s.lon * w;
      });
      var c = [la / wsum, lo / wsum],
        spread = 0,
        rms = 0;
      valid.forEach(function (s) {
        spread = Math.max(spread, haversine(c, [s.lat, s.lon]));
        rms += s.rms_deg * s.n_inliers;
      });
      var tot = valid.reduce(function (a, s) {
        return a + s.n_inliers;
      }, 0);
      return {
        lat: c[0],
        lon: c[1],
        n: valid.length,
        spread_km: spread / 1000,
        rms_deg: rms / tot,
        n_inliers: tot,
        members: valid
      };
    }
    var API = {
      locate: locate,
      locateAsync: locateAsync,
      locateRows: locateRows,
      parseCSV: parseCSV,
      haversine: haversine,
      destPoint: destPoint,
      consensus: consensus,
      pathStats: pathStats,
      mod360: mod360,
      wrap180: wrap180,
      latlonToXY: latlonToXY,
      xyToLatLon: xyToLatLon,
      CONST: {
        sigma: K_BEARING_SIGMA_DEG,
        alpha: K_TEMPERING_ALPHA,
        uniform: K_UNIFORM_MIX,
        hpd: K_HPD_LEVELS,
        calMinFrames: CAL_MIN_FRAMES,
        calMinSpread: CAL_MIN_SCORE_SPREAD_NATS
      },
      _internals: {
        RdfGate: RdfGate,
        RdfGrid: RdfGrid,
        RdfSolver: RdfSolver,
        rdfNorthLobe: rdfNorthLobe,
        rdfBearingLobe: rdfBearingLobe,
        rdfLobePeak: rdfLobePeak,
        rdfLobeWidth: rdfLobeWidth
      }
    };
    if (typeof window !== 'undefined') window.DF = API;
    if (typeof module !== 'undefined' && module.exports) module.exports = API;
    return API;
  }();


// ===========================================================================
// WorkerScript glue
// ===========================================================================

var _lastFull = null;

function _round(v, digits) {
    var x = +v;
    if (!isFinite(x)) {
        return null;
    }
    var f = Math.pow(10, digits);
    return Math.round(x * f) / f;
}

function _toArray(a) {
    if (!a) {
        return null;
    }
    var out = [];
    for (var i = 0; i < a.length; i++) {
        out.push(a[i]);
    }
    return out;
}

/// The five "prediction" points inside a 1 km circle around a source.
/// SignalStudio ranked the candidates by DEM elevation; QGC has no bundled DEM
/// here, so the points are spread by azimuth only (one per ring, 200..1000 m).
function _predict(lat, lon, n, radiusM) {
    var rings = [0.20, 0.40, 0.60, 0.80, 1.0];
    var azN = 72;
    var chosen = [];
    function angSep(brg) {
        var m = 180;
        for (var k = 0; k < chosen.length; k++) {
            var d = Math.abs(brg - chosen[k].brg) % 360;
            if (d > 180) {
                d = 360 - d;
            }
            if (d < m) {
                m = d;
            }
        }
        return m;
    }
    for (var ri = 0; ri < rings.length && chosen.length < n; ri++) {
        var r = radiusM * rings[ri];
        var pick = null;
        for (var pass = 0; pass < 2 && !pick; pass++) {
            var minAng = pass === 0 ? 55 : 0;
            for (var a = 0; a < azN; a++) {
                var brg = a * 360 / azN;
                if (pass === 0 && angSep(brg) < minAng) {
                    continue;
                }
                var pt = DF.destPoint(lat, lon, brg, r);
                var ok = true;
                for (var k = 0; k < chosen.length; k++) {
                    if (DF.haversine([pt[0], pt[1]], [chosen[k].lat, chosen[k].lon]) < radiusM * 0.12) {
                        ok = false;
                        break;
                    }
                }
                if (ok) {
                    pick = { lat: _round(pt[0], 6), lon: _round(pt[1], 6), dist: r, brg: _round(brg, 1) };
                    break;
                }
            }
        }
        if (pick) {
            chosen.push(pick);
        }
    }
    return chosen;
}

function _packPoint(p) {
    return [_round(p[0], 6), _round(p[1], 6), _round(p[2], 1), _round(p[3], 2)];
}

/// Builds the (JSON friendly, small) result that is sent back to QML.
function _pack(res, maxPoints) {
    var pts = res.points || [];
    var step = Math.max(1, Math.ceil(pts.length / Math.max(1, maxPoints)));
    var points = [];
    var i;
    for (i = 0; i < pts.length; i += step) {
        points.push(_packPoint(pts[i]));
    }
    if (pts.length && (pts.length - 1) % step !== 0) {
        points.push(_packPoint(pts[pts.length - 1]));
    }

    var sources = [];
    var srcs = res.sources || [];
    for (i = 0; i < srcs.length; i++) {
        var o = srcs[i];
        sources.push({
            lat: _round(o.lat, 6),
            lon: _round(o.lon, 6),
            offset_deg: _round(o.offset_deg, 2),
            offset_sd: _round(o.offset_sd, 2),
            r50: _round(o.r50, 1),
            r95: _round(o.r95, 1),
            a: _round(o.a, 1),
            b: _round(o.b, 1),
            ang: _round(o.ang, 1),
            mass: _round(o.mass, 2),
            n_inliers: o.n_inliers,
            rms_deg: _round(o.rms_deg, 2),
            spread_deg: _round(o.spread_deg, 2),
            frames: o.frames,
            freq: o.freq,
            label: o.label,
            alt: o.alt,
            pred: _predict(o.lat, o.lon, 5, 1000)
        });
    }

    return {
        mode: res.mode,
        sources: sources,
        points: points,
        point_step: step,
        n_points: res.n_points,
        n_total: res.n_total,
        rejected: res.rejected,
        offset_deg: _round(res.offset_deg, 2),
        ms: res.ms,
        flow: res.flow,
        why: res.why,
        params: res.params,
        n_signals: res.n_signals,
        signals: res.signals,
        cal_mode: res.cal_mode,
        cal_applied: res.cal_applied,
        synthetic_time: res.synthetic_time,
        stats: res.stats,
        bad_lines: res.bad_lines,
        n_rows: res.n_rows
    };
}

if (typeof WorkerScript !== 'undefined') {
    WorkerScript.onMessage = function (msg) {
        var id = msg ? msg.id : -1;
        try {
            if (msg.op === 'locate') {
                var res = DF.locate(msg.text || '', msg.opts || {});
                _lastFull = _pack(res, 1e9);
                WorkerScript.sendMessage({
                    id: id,
                    ok: true,
                    result: _pack(res, msg.maxPoints || 800)
                });
            } else if (msg.op === 'full') {
                if (!_lastFull) {
                    WorkerScript.sendMessage({ id: id, ok: false, error: 'no result yet' });
                } else {
                    WorkerScript.sendMessage({ id: id, ok: true, result: _lastFull });
                }
            } else if (msg.op === 'clear') {
                _lastFull = null;
                WorkerScript.sendMessage({ id: id, ok: true, result: null });
            } else {
                WorkerScript.sendMessage({ id: id, ok: false, error: 'unknown op: ' + msg.op });
            }
        } catch (e) {
            WorkerScript.sendMessage({
                id: id,
                ok: false,
                error: String((e && e.message) || e)
            });
        }
    };
}
