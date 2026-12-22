// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-VLGC2A5L.js
import { jsx as ua } from "react/jsx-runtime";
import { useState as pa, useRef as da, useEffect as ha } from "react";
import { createContext as Ki } from "react";
import { Fragment as ya } from "react";
import { useState as Sa } from "react";
import { useRef as Ta } from "react";
import { useLayoutEffect as Ma, useEffect as va } from "react";
import { createContext as Pa } from "react";
import { createContext as Da } from "react";
import { createContext as Fa } from "react";
import { jsxs as Xa, jsx as Ja } from "react/jsx-runtime";
import { forwardRef as Qa, useContext as Oo } from "react";
import { createContext as Ea } from "react";
import { useContext as Ra, useMemo as Ia } from "react";
import { Fragment as Ka, useMemo as Wa, createElement as ja } from "react";
import { useMemo as Oa } from "react";
import { useMemo as Na } from "react";
import { useContext as Pi } from "react";
import { useRef as Ri, useInsertionEffect as Ua, useCallback as $a } from "react";
import { useContext as $t, useRef as zr, useInsertionEffect as Ya, useEffect as Za } from "react";
import { createContext as Ha } from "react";
var nl = (...e28) => e28.filter(Boolean).join(" ");
var Ue = Ki({ strict: false });
function Bo(e28, t5) {
  e28.indexOf(t5) === -1 && e28.push(t5);
}
function No(e28, t5) {
  let r2 = e28.indexOf(t5);
  r2 > -1 && e28.splice(r2, 1);
}
var q = (e28, t5, r2) => r2 > t5 ? t5 : r2 < e28 ? e28 : r2;
function ut(e28, t5) {
  return t5 ? `${e28}. For more information and steps for solving, visit https://motion.dev/troubleshooting/${t5}` : e28;
}
var ee = () => {
};
var j = () => {
};
typeof process < "u" && true && (ee = (e28, t5, r2) => {
  !e28 && typeof console < "u" && console.warn(ut(t5, r2));
}, j = (e28, t5, r2) => {
  if (!e28) throw new Error(ut(t5, r2));
});
var U = {};
var Ee = (e28) => /^-?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(e28);
var Re = (e28) => /^0[^.\s]+$/u.test(e28);
function pt(e28) {
  let t5;
  return () => (t5 === void 0 && (t5 = e28()), t5);
}
var ne = (e28) => e28;
var Ie = (...e28) => e28.reduce((t5, r2) => (o6) => r2(t5(o6)));
var Se = (e28, t5, r2) => {
  let o6 = t5 - e28;
  return o6 ? (r2 - e28) / o6 : 1;
};
var be = class {
  constructor() {
    this.subscriptions = [];
  }
  add(t5) {
    return Bo(this.subscriptions, t5), () => this.remove(t5);
  }
  remove(t5) {
    No(this.subscriptions, t5);
  }
  notify(t5, r2, o6) {
    let n30 = this.subscriptions.length;
    if (n30) if (n30 === 1) this.subscriptions[0](t5, r2, o6);
    else for (let i6 = 0; i6 < n30; i6++) {
      let s = this.subscriptions[i6];
      s && s(t5, r2, o6);
    }
  }
  getSize() {
    return this.subscriptions.length;
  }
  clear() {
    this.subscriptions.length = 0;
  }
};
var X = (e28) => e28 * 1e3;
var $ = (e28) => e28 / 1e3;
var dt = (e28, t5) => t5 ? e28 * (1e3 / t5) : 0;
var Lo = /* @__PURE__ */ new Set();
function ue(e28, t5, r2) {
  e28 || Lo.has(t5) || (console.warn(ut(t5, r2)), Lo.add(t5));
}
var $r = (e28, t5, r2) => e28 * (3 * (1 - e28) * ((1 - e28) * t5 + e28 * r2) + e28 * e28);
function Te(e28, t5, r2, o6) {
  return e28 === t5 && r2 === o6 ? ne : (n30) => {
    let i6 = 0, s = 1, a7 = n30;
    for (let l = 0; ; l++) {
      a7 >= i6 && a7 <= s || (a7 = (i6 + s) / 2);
      let m = $r(a7, e28, r2) - n30;
      if (m * m < 1e-28 || l === 40) break;
      m > 0 ? s = a7 : i6 = a7, a7 -= m * 1e-7 / ($r(a7 + 1e-7, e28, r2) - n30 - m);
    }
    return $r(a7, t5, o6);
  };
}
var Yt = (e28) => (t5) => t5 <= 0.5 ? e28(2 * t5) / 2 : (2 - e28(2 * (1 - t5))) / 2;
var Zt = (e28) => (t5) => 1 - e28(1 - t5);
var qt = Te(0.33, 1.53, 0.69, 0.99);
var $e = Zt(qt);
var ht = Yt($e);
var gt = (e28) => e28 >= 1 ? 1 : (e28 *= 2) < 1 ? 0.5 * $e(e28) : 0.5 * (2 - Math.pow(2, -10 * (e28 - 1)));
var xt = (e28) => 1 - Math.sin(Math.acos(e28));
var Hr = Zt(xt);
var yt = Yt(xt);
var Yr = Te(0.42, 0, 1, 1);
var Zr = Te(0, 0, 0.58, 1);
var He = Te(0.42, 0, 0.58, 1);
var qr = (e28) => Array.isArray(e28) && typeof e28[0] != "number";
var Oe = (e28) => Array.isArray(e28) && typeof e28[0] == "number";
var Go = { linear: ne, easeIn: Yr, easeInOut: He, easeOut: Zr, circIn: xt, circInOut: yt, circOut: Hr, backIn: $e, backInOut: ht, backOut: qt, anticipate: gt };
var Wi = (e28) => typeof e28 == "string";
var Xt = (e28) => {
  if (Oe(e28)) {
    j(e28.length === 4, "Cubic bezier arrays must contain four numerical values.", "cubic-bezier-length");
    let [t5, r2, o6, n30] = e28;
    return Te(t5, r2, o6, n30);
  } else if (Wi(e28)) return j(Go[e28] !== void 0, `Invalid easing type '${e28}'`, "invalid-easing-type"), Go[e28];
  return e28;
};
var te = { delta: 0, timestamp: 0, isProcessing: false };
var Jt;
function ji() {
  Jt = void 0;
}
var L = { now: () => (Jt === void 0 && L.set(te.isProcessing || U.useManualTiming ? te.timestamp : performance.now()), Jt), set: (e28) => {
  Jt = e28, queueMicrotask(ji);
} };
var me = (e28) => Math.round(e28 * 1e5) / 1e5;
var Ko = (e28) => (t5) => typeof t5 == "string" && t5.startsWith(e28);
var Qt = Ko("--");
var zi = Ko("var(--");
var Ye = (e28) => zi(e28) ? _i.test(e28.split("/*")[0].trim()) : false;
var _i = /var\(--(?:[\w-]+\s*|[\w-]+\s*,(?:\s*[^)(\s]|\s*\((?:[^)(]|\([^)(]*\))*\))+\s*)\)$/iu;
function er(e28) {
  return typeof e28 != "string" ? false : e28.split("/*")[0].includes("var(--");
}
var fe = { test: (e28) => typeof e28 == "number", parse: parseFloat, transform: (e28) => e28 };
var pe = { ...fe, transform: (e28) => q(0, 1, e28) };
var Vt = { ...fe, default: 1 };
var Ze = /-?(?:\d+(?:\.\d+)?|\.\d+)/gu;
function Wo(e28) {
  return e28 == null;
}
var jo = /^(?:#[\da-f]{3,8}|(?:rgb|hsl)a?\((?:-?[\d.]+%?[,\s]+){2}-?[\d.]+%?\s*(?:[,/]\s*)?(?:\b\d+(?:\.\d+)?|\.\d+)?%?\))$/iu;
var qe = (e28, t5) => (r2) => !!(typeof r2 == "string" && jo.test(r2) && r2.startsWith(e28) || t5 && !Wo(r2) && Object.prototype.hasOwnProperty.call(r2, t5));
var tr = (e28, t5, r2) => (o6) => {
  if (typeof o6 != "string") return o6;
  let [n30, i6, s, a7] = o6.match(Ze);
  return { [e28]: parseFloat(n30), [t5]: parseFloat(i6), [r2]: parseFloat(s), alpha: a7 !== void 0 ? parseFloat(a7) : 1 };
};
var Ui = (e28) => q(0, 255, e28);
var Xr = { ...fe, transform: (e28) => Math.round(Ui(e28)) };
var ce = { test: qe("rgb", "red"), parse: tr("red", "green", "blue"), transform: ({ red: e28, green: t5, blue: r2, alpha: o6 = 1 }) => "rgba(" + Xr.transform(e28) + ", " + Xr.transform(t5) + ", " + Xr.transform(r2) + ", " + me(pe.transform(o6)) + ")" };
function $i(e28) {
  let t5 = "", r2 = "", o6 = "", n30 = "";
  return e28.length > 5 ? (t5 = e28.substring(1, 3), r2 = e28.substring(3, 5), o6 = e28.substring(5, 7), n30 = e28.substring(7, 9)) : (t5 = e28.substring(1, 2), r2 = e28.substring(2, 3), o6 = e28.substring(3, 4), n30 = e28.substring(4, 5), t5 += t5, r2 += r2, o6 += o6, n30 += n30), { red: parseInt(t5, 16), green: parseInt(r2, 16), blue: parseInt(o6, 16), alpha: n30 ? parseInt(n30, 16) / 255 : 1 };
}
var St = { test: qe("#"), parse: $i, transform: ce.transform };
var bt = (e28) => ({ test: (t5) => typeof t5 == "string" && t5.endsWith(e28) && t5.split(" ").length === 1, parse: parseFloat, transform: (t5) => `${t5}${e28}` });
var ie = bt("deg");
var Me = bt("%");
var b = bt("px");
var zo = bt("vh");
var _o = bt("vw");
var Jr = { ...Me, parse: (e28) => Me.parse(e28) / 100, transform: (e28) => Me.transform(e28 * 100) };
var ve = { test: qe("hsl", "hue"), parse: tr("hue", "saturation", "lightness"), transform: ({ hue: e28, saturation: t5, lightness: r2, alpha: o6 = 1 }) => "hsla(" + Math.round(e28) + ", " + Me.transform(me(t5)) + ", " + Me.transform(me(r2)) + ", " + me(pe.transform(o6)) + ")" };
var W = { test: (e28) => ce.test(e28) || St.test(e28) || ve.test(e28), parse: (e28) => ce.test(e28) ? ce.parse(e28) : ve.test(e28) ? ve.parse(e28) : St.parse(e28), transform: (e28) => typeof e28 == "string" ? e28 : e28.hasOwnProperty("red") ? ce.transform(e28) : ve.transform(e28), getAnimatableNone: (e28) => {
  let t5 = W.parse(e28);
  return t5.alpha = 0, W.transform(t5);
} };
var Uo = /(?:#[\da-f]{3,8}|(?:rgb|hsl)a?\((?:-?[\d.]+%?[,\s]+){2}-?[\d.]+%?\s*(?:[,/]\s*)?(?:\b\d+(?:\.\d+)?|\.\d+)?%?\))/giu;
var Ho = new RegExp(Ze.source);
var Yo = new RegExp(Uo.source, "i");
function Hi(e28) {
  return isNaN(e28) && typeof e28 == "string" && (Ho.test(e28) || Yo.test(e28));
}
var Zo = "number";
var qo = "color";
var Yi = "var";
var Zi = "var(";
var $o = "${}";
var qi = /var\s*\(\s*--(?:[\w-]+\s*|[\w-]+\s*,(?:\s*[^)(\s]|\s*\((?:[^)(]|\([^)(]*\))*\))+\s*)\)|#[\da-f]{3,8}|(?:rgb|hsl)a?\((?:-?[\d.]+%?[,\s]+){2}-?[\d.]+%?\s*(?:[,/]\s*)?(?:\b\d+(?:\.\d+)?|\.\d+)?%?\)|-?(?:\d+(?:\.\d+)?|\.\d+)(?![a-z]*\()/giu;
function Xo(e28) {
  let t5 = e28.toString();
  return Ho.test(t5) || Yo.test(t5);
}
function Xe(e28) {
  let t5 = e28.toString(), r2 = [], o6 = { color: [], number: [], var: [] }, n30 = [], i6 = 0, a7 = t5.replace(qi, (l) => (W.test(l) ? (o6.color.push(i6), n30.push(qo), r2.push(W.parse(l))) : l.startsWith(Zi) ? (o6.var.push(i6), n30.push(Yi), r2.push(l)) : (o6.number.push(i6), n30.push(Zo), r2.push(parseFloat(l))), ++i6, $o)).split($o);
  return { values: r2, split: a7, indexes: o6, types: n30 };
}
function Xi(e28) {
  return Xe(e28).values;
}
function Jo({ split: e28, types: t5 }) {
  let r2 = e28.length;
  return (o6) => {
    let n30 = "";
    for (let i6 = 0; i6 < r2; i6++) if (n30 += e28[i6], o6[i6] !== void 0) {
      let s = t5[i6];
      s === Zo ? n30 += me(o6[i6]) : s === qo ? n30 += W.transform(o6[i6]) : n30 += o6[i6];
    }
    return n30;
  };
}
function Ji(e28) {
  return Jo(Xe(e28));
}
var Qi = (e28) => typeof e28 == "number" ? 0 : W.test(e28) ? W.getAnimatableNone(e28) : e28;
var es = (e28, t5) => typeof e28 == "number" ? t5?.trim().endsWith("/") ? e28 : 0 : Qi(e28);
function ts(e28) {
  let t5 = Xe(e28);
  return Jo(t5)(t5.values.map((o6, n30) => es(o6, t5.split[n30])));
}
var H = { test: Hi, parse: Xi, createTransformer: Ji, getAnimatableNone: ts };
function Qr(e28, t5, r2) {
  return r2 < 0 && (r2 += 1), r2 > 1 && (r2 -= 1), r2 < 1 / 6 ? e28 + (t5 - e28) * 6 * r2 : r2 < 1 / 2 ? t5 : r2 < 2 / 3 ? e28 + (t5 - e28) * (2 / 3 - r2) * 6 : e28;
}
function Qo({ hue: e28, saturation: t5, lightness: r2, alpha: o6 }) {
  e28 /= 360, t5 /= 100, r2 /= 100;
  let n30 = 0, i6 = 0, s = 0;
  if (!t5) n30 = i6 = s = r2;
  else {
    let a7 = r2 < 0.5 ? r2 * (1 + t5) : r2 + t5 - r2 * t5, l = 2 * r2 - a7;
    n30 = Qr(l, a7, e28 + 1 / 3), i6 = Qr(l, a7, e28), s = Qr(l, a7, e28 - 1 / 3);
  }
  return { red: Math.round(n30 * 255), green: Math.round(i6 * 255), blue: Math.round(s * 255), alpha: o6 };
}
function Je(e28, t5) {
  return (r2) => r2 > 0 ? t5 : e28;
}
var se = (e28, t5, r2) => e28 + (t5 - e28) * r2;
var eo = (e28, t5, r2) => {
  let o6 = e28 * e28, n30 = r2 * (t5 * t5 - o6) + o6;
  return n30 < 0 ? 0 : Math.sqrt(n30);
};
var rs = [St, ce, ve];
var os = (e28) => rs.find((t5) => t5.test(e28));
function en(e28) {
  let t5 = os(e28);
  if (!t5) return ee(false, `'${e28}' is not an animatable color. Use the equivalent color code instead.`, "color-not-animatable"), false;
  let r2 = t5.parse(e28);
  return t5 === ve && (r2 = Qo(r2)), r2;
}
var to = (e28, t5) => {
  let r2 = en(e28), o6 = en(t5);
  if (!r2 || !o6) return Je(e28, t5);
  let n30 = { ...r2 };
  return (i6) => (n30.red = eo(r2.red, o6.red, i6), n30.green = eo(r2.green, o6.green, i6), n30.blue = eo(r2.blue, o6.blue, i6), n30.alpha = se(r2.alpha, o6.alpha, i6), ce.transform(n30));
};
var rr = /* @__PURE__ */ new Set(["none", "hidden"]);
function tn(e28, t5) {
  return rr.has(e28) ? (r2) => r2 <= 0 ? e28 : t5 : (r2) => r2 >= 1 ? t5 : e28;
}
function ns(e28, t5) {
  return (r2) => se(e28, t5, r2);
}
function or(e28) {
  return typeof e28 == "number" ? ns : typeof e28 == "string" ? Ye(e28) ? Je : W.test(e28) ? to : as : Array.isArray(e28) ? rn : typeof e28 == "object" ? W.test(e28) ? to : is : Je;
}
function rn(e28, t5) {
  let r2 = [...e28], o6 = r2.length, n30 = e28.map((i6, s) => or(i6)(i6, t5[s]));
  return (i6) => {
    for (let s = 0; s < o6; s++) r2[s] = n30[s](i6);
    return r2;
  };
}
function is(e28, t5) {
  let r2 = { ...e28, ...t5 }, o6 = {};
  for (let n30 in r2) e28[n30] !== void 0 && t5[n30] !== void 0 && (o6[n30] = or(e28[n30])(e28[n30], t5[n30]));
  return (n30) => {
    for (let i6 in o6) r2[i6] = o6[i6](n30);
    return r2;
  };
}
function ss(e28, t5) {
  let r2 = [], o6 = { color: 0, var: 0, number: 0 };
  for (let n30 = 0; n30 < t5.values.length; n30++) {
    let i6 = t5.types[n30], s = e28.indexes[i6][o6[i6]], a7 = e28.values[s] ?? 0;
    r2[n30] = a7, o6[i6]++;
  }
  return r2;
}
var as = (e28, t5) => {
  let r2 = H.createTransformer(t5), o6 = Xe(e28), n30 = Xe(t5);
  return o6.indexes.var.length === n30.indexes.var.length && o6.indexes.color.length === n30.indexes.color.length && o6.indexes.number.length >= n30.indexes.number.length ? rr.has(e28) && !n30.values.length || rr.has(t5) && !o6.values.length ? tn(e28, t5) : Ie(rn(ss(o6, n30), n30.values), r2) : (ee(true, `Complex values '${e28}' and '${t5}' too different to mix. Ensure all colors are of the same type, and that each contains the same quantity of number and color values. Falling back to instant transition.`, "complex-values-different"), Je(e28, t5));
};
var on = /^(-?(?:\d+(?:\.\d*)?|\.\d+))([a-z%]*)$/iu;
function ls(e28, t5) {
  let r2 = on.exec(e28);
  if (!r2) return;
  let o6 = on.exec(t5);
  if (!o6 || r2[2] !== o6[2]) return;
  let n30 = r2[2], i6 = parseFloat(r2[1]), s = parseFloat(o6[1]);
  return (a7) => me(se(i6, s, a7)) + n30;
}
function Qe(e28, t5, r2) {
  if (typeof e28 == "number" && typeof t5 == "number" && typeof r2 == "number") return se(e28, t5, r2);
  if (typeof e28 == "string" && typeof t5 == "string") {
    let n30 = ls(e28, t5);
    if (n30) return n30;
  }
  return or(e28)(e28, t5);
}
var Tt = ["setup", "read", "resolveKeyframes", "preUpdate", "update", "preRender", "render", "postRender"];
function nn(e28) {
  let t5 = /* @__PURE__ */ new Set(), r2 = /* @__PURE__ */ new Set(), o6 = false, n30 = false, i6 = /* @__PURE__ */ new Set(), s = { delta: 0, timestamp: 0, isProcessing: false };
  function a7(m) {
    i6.has(m) && (r2.add(m), e28()), m(s);
  }
  let l = { schedule: (m, f3 = false, c = false) => {
    let h12 = c && o6 ? t5 : r2;
    return f3 && i6.add(m), h12.add(m), m;
  }, cancel: (m) => {
    r2.delete(m), i6.delete(m);
  }, process: (m) => {
    if (s = m, o6) {
      n30 = true;
      return;
    }
    o6 = true;
    let f3 = t5;
    t5 = r2, r2 = f3, t5.forEach(a7), t5.clear(), o6 = false, n30 && (n30 = false, l.process(m));
  } };
  return l;
}
var ms = 40;
function nr(e28, t5, r2 = { delta: 0, timestamp: 0, isProcessing: false }) {
  let o6 = false, n30 = true, i6 = () => o6 = true, s = Tt.reduce((F, M17) => (F[M17] = nn(i6), F), {}), { setup: a7, read: l, resolveKeyframes: m, preUpdate: f3, update: c, preRender: u, render: h12, postRender: p3 } = s, T = () => {
    let F = U.useManualTiming, M17 = F ? r2.timestamp : performance.now();
    o6 = false, F || (r2.delta = n30 ? 1e3 / 60 : Math.max(Math.min(M17 - r2.timestamp, ms), 1)), r2.timestamp = M17, r2.isProcessing = true, a7.process(r2), l.process(r2), m.process(r2), f3.process(r2), c.process(r2), u.process(r2), h12.process(r2), p3.process(r2), r2.isProcessing = false, o6 && t5 && (n30 = false, e28(T));
  }, g15 = () => {
    o6 = true, n30 = true, r2.isProcessing || e28(T);
  };
  return { schedule: Tt.reduce((F, M17) => {
    let N2 = s[M17];
    return F[M17] = (K, x22 = false, v6 = false) => (o6 || g15(), N2.schedule(K, x22, v6)), F;
  }, {}), cancel: (F) => {
    for (let M17 = 0; M17 < Tt.length; M17++) s[Tt[M17]].cancel(F);
  }, state: r2, steps: s };
}
var { schedule: Y, cancel: Mt, steps: Kf } = nr(typeof requestAnimationFrame < "u" ? requestAnimationFrame : ne, true, te);
var ir = (e28) => {
  let t5 = ({ timestamp: r2 }) => e28(r2);
  return { start: (r2 = true) => Y.update(t5, r2), stop: () => Mt(t5), now: () => te.isProcessing ? te.timestamp : L.now() };
};
var sr = (e28, t5, r2 = 10) => {
  let o6 = "", n30 = Math.max(Math.round(t5 / r2), 2);
  for (let i6 = 0; i6 < n30; i6++) o6 += Math.round(e28(i6 / (n30 - 1)) * 1e4) / 1e4 + ", ";
  return `linear(${o6.substring(0, o6.length - 2)})`;
};
function et(e28, t5 = 50, r2 = 2e4, o6) {
  let n30 = 0, i6 = e28.next(n30);
  for (o6?.push(i6.value); !i6.done && n30 < r2; ) n30 += t5, i6 = e28.next(n30), o6?.push(i6.value);
  return n30 >= r2 ? 1 / 0 : n30;
}
function sn(e28, t5 = 100, r2) {
  let { keyframes: o6, velocity: n30 } = e28, i6 = o6 && o6[o6.length - 1] - o6[0], s = r2({ ...e28, velocity: n30 && i6 ? n30 * t5 / i6 : n30, keyframes: [0, t5] }), a7 = Math.min(et(s), 2e4);
  return { type: "keyframes", ease: (l) => s.next(a7 * l).value / t5, duration: $(a7) };
}
var Z = { stiffness: 100, damping: 10, mass: 1, duration: 800, bounce: 0.3, visualDuration: 0.3, restSpeed: { granular: 0.01, default: 2 }, restDelta: { granular: 5e-3, default: 0.5 }, minDuration: 0.01, maxDuration: 10, minDamping: 0.05 };
var an = (e28) => e28 < 0 ? 1 / Math.max(1 + e28, Z.minDamping) : Math.max(1 - e28, Z.minDamping);
function ln(e28, t5) {
  if (!(e28 > 1)) return 1;
  let r2 = Math.sqrt(e28 * e28 - 1), o6 = e28 - r2, n30 = e28 + r2, i6 = 2 * r2 * Math.exp(-t5) * (1 + t5);
  return mn((s) => n30 * Math.exp(-o6 * s) - o6 * Math.exp(-n30 * s) - i6, (s) => Math.exp(-n30 * s) - Math.exp(-o6 * s), t5) / t5;
}
function io(e28, t5) {
  return e28 * Math.sqrt(1 - t5 * t5);
}
var fs = 12;
function mn(e28, t5, r2) {
  let o6 = r2;
  for (let n30 = 1; n30 < fs; n30++) o6 = o6 - e28(o6) / t5(o6);
  return o6;
}
var oo = 1e-3;
function cs({ duration: e28 = Z.duration, bounce: t5 = Z.bounce }) {
  let r2, o6;
  ee(e28 <= X(Z.maxDuration), "Spring duration must be 10 seconds or less", "spring-duration-limit");
  let n30 = an(t5);
  e28 = q(Z.minDuration, Z.maxDuration, $(e28)), n30 < 1 ? (r2 = (m) => {
    let f3 = m * n30, c = f3 * e28, u = io(m, n30), h12 = Math.exp(-c);
    return oo - f3 / u * h12;
  }, o6 = (m) => {
    let c = m * n30 * e28, u = n30 * n30 * m * m * e28, h12 = Math.exp(-c), p3 = io(m * m, n30);
    return (-r2(m) + oo > 0 ? -1 : 1) * -u * h12 / p3;
  }) : (r2 = (m) => {
    let f3 = Math.exp(-m * e28), c = m * e28 + 1;
    return -oo + f3 * c;
  }, o6 = (m) => {
    let f3 = Math.exp(-m * e28), c = -m * (e28 * e28);
    return f3 * c;
  });
  let i6 = 5 / e28, s = mn(r2, o6, i6), a7 = s * ln(n30, s * e28), l = a7 * a7;
  return { stiffness: l, damping: n30 * 2 * Math.sqrt(l), duration: X(e28) };
}
var so = (e28, t5) => (t5 ? e28 >= 0 : e28 > 0) && e28 < 1 / 0;
function no(e28, t5) {
  if (so(e28, t5)) return e28;
  ee(e28 === void 0, "Spring stiffness and mass must be positive, damping 0 or greater", "spring-invalid-physics");
}
function us(e28) {
  let t5 = no(e28.stiffness), r2 = no(e28.damping, true), o6 = no(e28.mass), n30 = { ...e28, stiffness: t5 ?? Z.stiffness, damping: r2 ?? Z.damping, mass: o6 ?? Z.mass, isResolvedFromDuration: false, isTimeDefined: (t5 ?? r2 ?? o6) === void 0 && (e28.duration !== void 0 || e28.bounce !== void 0) };
  if (n30.isTimeDefined) {
    if (e28.visualDuration) {
      let i6 = an(e28.bounce || 0), s = 2 * Math.PI / (e28.visualDuration * 1.2) * ln(i6, 2 * Math.PI / 1.2);
      n30.stiffness = s * s, n30.damping = 2 * i6 * Math.sqrt(n30.stiffness);
    } else Object.assign(n30, cs(n30)), n30.isResolvedFromDuration = true;
    (!so(n30.stiffness) || !so(n30.damping, true)) && (n30.stiffness = Z.stiffness, n30.damping = Z.damping);
  }
  return n30;
}
function tt(e28 = Z.visualDuration, t5 = Z.bounce) {
  let r2 = typeof e28 != "object" ? { visualDuration: e28, keyframes: [0, 1], bounce: t5 } : e28, o6 = r2.keyframes[0], n30 = r2.keyframes[r2.keyframes.length - 1], i6 = { done: false, value: o6 }, { stiffness: s, damping: a7, mass: l, duration: m, isResolvedFromDuration: f3, isTimeDefined: c } = us({ ...r2 }), u = (x22) => c ? 0 : -$(x22), h12 = a7 / (2 * Math.sqrt(s * l)), p3 = $(Math.sqrt(s / l)), T = h12 * p3, g15 = { target: n30, delta: n30 - o6, velocity: u(r2.velocity || 0) || 0, restSpeed: 0, restDelta: 0 }, w41 = () => {
    let x22 = Math.abs(g15.delta) < 5;
    g15.restSpeed = r2.restSpeed || (x22 ? Z.restSpeed.granular : Z.restSpeed.default), g15.restDelta = r2.restDelta || (x22 ? Z.restDelta.granular : Z.restDelta.default);
  };
  w41();
  let P11, F, M17;
  if (h12 < 1) {
    let x22 = io(p3, h12), v6 = { A: 0, sinC: 0, cosC: 0, t: -1, env: 0, sin: 0, cos: 0 };
    M17 = () => {
      v6.A = (g15.velocity + T * g15.delta) / x22, v6.sinC = T * v6.A + g15.delta * x22, v6.cosC = T * g15.delta - v6.A * x22;
    };
    let z = (O4) => {
      O4 !== v6.t && (v6.t = O4, v6.env = Math.exp(-T * O4), v6.sin = Math.sin(x22 * O4), v6.cos = Math.cos(x22 * O4));
    };
    P11 = (O4) => (z(O4), g15.target - v6.env * (v6.A * v6.sin + g15.delta * v6.cos)), F = (O4) => (z(O4), v6.env * (v6.sinC * v6.sin + v6.cosC * v6.cos));
  } else if (h12 === 1) {
    P11 = (v6) => g15.target - Math.exp(-p3 * v6) * (g15.delta + (g15.velocity + p3 * g15.delta) * v6);
    let x22 = { C: 0 };
    M17 = () => {
      x22.C = g15.velocity + p3 * g15.delta;
    }, F = (v6) => Math.exp(-p3 * v6) * (p3 * x22.C * v6 - g15.velocity);
  } else {
    let x22 = p3 * Math.sqrt(h12 * h12 - 1), v6 = T - x22, z = T + x22, O4 = c ? 1 / 0 : 300 / x22, y22 = (S9, V6) => Math.exp(V6 > O4 ? -S9 * O4 - T * (V6 - O4) : -S9 * V6), d = { S: 0, F: 0 };
    M17 = () => {
      let S9 = (g15.velocity + T * g15.delta) / x22;
      d.S = (g15.delta + S9) / 2, d.F = (g15.delta - S9) / 2;
    }, P11 = (S9) => g15.target - d.S * y22(v6, S9) - d.F * y22(z, S9), F = (S9) => v6 * d.S * y22(v6, S9) + z * d.F * y22(z, S9);
  }
  M17();
  let N2 = f3 && m || null, K = { calculatedDuration: N2, retarget: (x22, v6) => {
    g15.target = x22[x22.length - 1], g15.delta = g15.target - x22[0], g15.velocity = u(v6), r2.restSpeed && r2.restDelta || w41(), K.calculatedDuration = N2, i6.done = false, M17();
  }, velocity: (x22) => X(F(x22)), next: (x22) => {
    let v6 = P11(x22);
    if (f3) i6.done = x22 >= m;
    else {
      let z = X(F(x22));
      i6.done = Math.abs(z) <= g15.restSpeed && Math.abs(g15.target - v6) <= g15.restDelta;
    }
    return i6.value = i6.done ? g15.target : v6, i6;
  }, toString: () => {
    let x22 = Math.min(et(K), 2e4), v6 = sr((z) => K.next(x22 * z).value, x22, 30);
    return x22 + "ms " + v6;
  }, toTransition: () => {
  } };
  return K;
}
tt.applyToOptions = (e28) => {
  let t5 = sn(e28, 100, tt);
  return e28.ease = t5.ease, e28.duration = X(t5.duration), e28.type = "keyframes", e28;
};
function rt({ keyframes: e28, velocity: t5 = 0, power: r2 = 0.8, timeConstant: o6 = 325, bounceDamping: n30 = 10, bounceStiffness: i6 = 500, modifyTarget: s, min: a7, max: l, restDelta: m = 0.5, restSpeed: f3 }) {
  let c = e28[0], u = { done: false, value: c }, h12 = (x22) => x22 < a7 || x22 > l, p3 = (x22) => a7 === void 0 ? l : l === void 0 || Math.abs(a7 - x22) < Math.abs(l - x22) ? a7 : l, T = r2 * t5, g15 = c + T, w41 = s === void 0 ? g15 : s(g15);
  w41 !== g15 && (T = w41 - c);
  let P11 = (x22) => -T * Math.exp(-x22 / o6), F = (x22) => {
    let v6 = P11(x22);
    u.done = Math.abs(v6) <= m, u.value = u.done ? w41 : w41 + v6;
  }, M17, N2, K = (x22) => {
    h12(u.value) && (M17 = x22, N2 = tt({ keyframes: [u.value, p3(u.value)], velocity: -P11(x22) / o6 * 1e3, damping: n30, stiffness: i6, restDelta: m, restSpeed: f3 }));
  };
  return K(0), { calculatedDuration: null, next: (x22) => {
    let v6 = false;
    return !N2 && M17 === void 0 && (v6 = true, F(x22), K(x22)), M17 !== void 0 && x22 >= M17 ? N2.next(x22 - M17) : (!v6 && F(x22), u);
  } };
}
function ps(e28, t5, r2) {
  let o6 = [], n30 = r2 || U.mix || Qe, i6 = e28.length - 1;
  for (let s = 0; s < i6; s++) {
    let a7 = n30(e28[s], e28[s + 1]);
    if (t5) {
      let l = Array.isArray(t5) ? t5[s] || ne : t5;
      a7 = Ie(l, a7);
    }
    o6.push(a7);
  }
  return o6;
}
function fn(e28, t5, { clamp: r2 = true, ease: o6, mixer: n30 } = {}) {
  let i6 = e28.length;
  if (j(i6 === t5.length, "Both input and output ranges must be the same length", "range-length"), i6 === 1) return () => t5[0];
  if (i6 === 2 && t5[0] === t5[1]) return () => t5[1];
  let s = e28[0] === e28[1];
  e28[0] > e28[i6 - 1] && (e28 = [...e28].reverse(), t5 = [...t5].reverse());
  let a7 = ps(t5, o6, n30), l = a7.length, m = (f3) => {
    if (s && f3 < e28[0]) return t5[0];
    let c = 0;
    if (l > 1) for (; c < e28.length - 2 && !(f3 < e28[c + 1]); c++) ;
    let u = Se(e28[c], e28[c + 1], f3);
    return a7[c](u);
  };
  return r2 ? (f3) => m(q(e28[0], e28[i6 - 1], f3)) : m;
}
function cn(e28, t5) {
  let r2 = e28[e28.length - 1];
  for (let o6 = 1; o6 <= t5; o6++) {
    let n30 = Se(0, t5, o6);
    e28.push(se(r2, 1, n30));
  }
}
function ar(e28) {
  let t5 = [0];
  return cn(t5, e28.length - 1), t5;
}
function un(e28, t5) {
  return e28.map((r2) => r2 * t5);
}
function ds(e28, t5) {
  return e28.map(() => t5 || He).splice(0, e28.length - 1);
}
function oe({ duration: e28 = 300, keyframes: t5, times: r2, ease: o6 = "easeInOut" }) {
  let n30 = qr(o6) ? o6.map(Xt) : Xt(o6) || He, i6 = { done: false, value: t5[0] };
  if (t5.length === 2 && !Array.isArray(n30) && (!r2 || r2.length !== 2 || r2[0] === 0 && r2[1] === 1)) {
    let [l, m] = t5, f3 = l === m ? void 0 : (U.mix || Qe)(l, m);
    return { calculatedDuration: e28, next: (c) => (i6.value = f3 ? f3(n30(e28 > 0 ? q(0, 1, c / e28) : 1)) : m, i6.done = c >= e28, i6) };
  }
  let s = un(r2 && r2.length === t5.length ? r2 : ar(t5), e28), a7 = fn(s, t5, { ease: Array.isArray(n30) ? n30 : ds(t5, n30) });
  return { calculatedDuration: e28, next: (l) => (i6.value = a7(l), i6.done = l >= e28, i6) };
}
var hs = 5;
function gs(e28, t5, r2) {
  let o6 = Math.max(t5 - hs, 0);
  return dt(r2 - e28(o6), t5 - o6);
}
function pn(e28, t5, r2 = 0) {
  return t5 <= 0 ? r2 : e28.velocity ? e28.velocity(t5) : gs((o6) => e28.next(o6).value, t5, e28.next(t5).value);
}
var xs = (e28) => e28 !== null;
function de(e28, { repeat: t5, repeatType: r2 = "loop" }, o6, n30 = 1) {
  let i6 = e28.filter(xs), a7 = n30 < 0 || t5 && r2 !== "loop" && t5 % 2 === 1 ? 0 : i6.length - 1;
  return !a7 || o6 === void 0 ? i6[a7] : o6;
}
var ys = { decay: rt, inertia: rt, tween: oe, keyframes: oe, spring: tt };
function lr(e28) {
  typeof e28.type == "string" && (e28.type = ys[e28.type]);
}
var Vs = 40;
var mr = (e28, t5) => t5 - e28 > Vs && !U.useManualTiming ? t5 : e28;
function Ss(e28, t5) {
  return { kind: e28, animation: t5, timestamp: L.now(), frameTimestamp: te.timestamp, frameIsProcessing: te.isProcessing };
}
function fr(e28, t5, r2) {
  let o6 = globalThis.__MOTION_INSPECT__;
  if (o6) try {
    o6({ ...Ss("animation-start", e28), options: r2 ? { ...t5, ...r2 } : t5 });
  } catch {
  }
}
var Ae = class {
  constructor() {
    this.isResolved = false;
  }
  get finished() {
    return this._finished || (this._finished = this.isResolved ? Promise.resolve() : new Promise((t5) => {
      this._resolve = t5;
    })), this._finished;
  }
  updateFinished() {
    this._finished = this._resolve = void 0, this.isResolved = false;
  }
  notifyFinished() {
    this.isResolved = true, this._resolve?.();
  }
  then(t5, r2) {
    return this.finished.then(t5, r2);
  }
};
var bs = (e28) => e28 / 100;
var cr = (e28) => Math.round(e28 * 1e4) / 1e4;
var ae = class extends Ae {
  constructor(t5) {
    super(), this.state = "idle", this.startTime = null, this.isStopped = false, this.currentTime = 0, this.holdTime = null, this.playbackSpeed = 1, this.delayState = { done: false, value: void 0 }, this.stop = () => {
      let { motionValue: r2 } = this.options;
      r2 && r2.updatedAt !== L.now() && this.tick(L.now()), this.isStopped = true, this.state !== "idle" && (this.teardown(), this.options.onStop?.());
    }, this.options = t5, this.initAnimation(), this.play(), t5.autoplay === false && this.pause(), fr(this, this.options);
  }
  initAnimation() {
    let { options: t5 } = this;
    lr(t5);
    let { type: r2 = oe, repeat: o6 = 0, repeatDelay: n30 = 0, repeatType: i6, velocity: s = 0 } = t5, { keyframes: a7 } = t5, l = r2 || oe;
    l !== oe && j(a7.length <= 2, `Only two keyframes currently supported with spring and inertia animations. Trying to animate ${a7}`, "spring-two-frames"), l !== oe && typeof a7[0] != "number" && (this.mixKeyframes = Ie(bs, Qe(a7[0], a7[1])), a7 = [0, 100]);
    let m = l(a7 === t5.keyframes ? t5 : { ...t5, keyframes: a7 });
    i6 === "mirror" && (this.mirroredGenerator = l({ ...t5, keyframes: [...a7].reverse(), velocity: -s })), m.calculatedDuration === null && (m.calculatedDuration = et(m));
    let { calculatedDuration: f3 } = m;
    this.calculatedDuration = f3, this.resolvedDuration = f3 + n30, this.totalDuration = this.resolvedDuration * (o6 + 1) - n30, this.generator = m;
  }
  updateTime(t5) {
    let r2 = Math.round(t5 - this.startTime) * this.playbackSpeed;
    this.holdTime !== null ? this.currentTime = this.holdTime : this.currentTime = r2;
  }
  tick(t5, r2 = false) {
    let { generator: o6, totalDuration: n30, calculatedDuration: i6 } = this;
    if (this.startTime === null) return o6.next(0);
    let { delay: s = 0, keyframes: a7, type: l, onUpdate: m, finalKeyframe: f3 } = this.options;
    this.startTime === this.pendingStartTime && (this.startTime = mr(this.startTime, t5)), this.pendingStartTime = void 0, this.speed > 0 ? this.startTime = Math.min(this.startTime, t5) : this.speed < 0 && (this.startTime = Math.min(t5 - n30 / this.speed, this.startTime)), r2 ? this.currentTime = t5 : this.updateTime(t5);
    let c = this.currentTime - s * (this.playbackSpeed >= 0 ? 1 : -1), u = this.playbackSpeed >= 0 ? c < 0 : c > n30;
    this.currentTime = Math.max(c, 0), this.state === "finished" && this.holdTime === null && (this.currentTime = n30);
    let h12 = this.generate(this.currentTime, u), { done: p3 } = h12;
    !u && i6 !== null && (p3 = this.playbackSpeed >= 0 ? this.currentTime >= n30 : this.currentTime <= 0);
    let T = this.holdTime === null && (this.state === "finished" || this.state === "running" && p3);
    return T && l !== rt && (h12.value = de(a7, this.options, f3, this.speed)), m && m(h12.value), T && this.finish(), h12;
  }
  at(t5) {
    return this.holdTime ?? cr((t5 - this.startTime) * this.playbackSpeed);
  }
  sampleAt(t5, r2) {
    let { options: o6, totalDuration: n30 } = this, i6 = this.at(t5) - (o6.delay || 0);
    return i6 >= n30 && o6.type !== rt ? de(o6.keyframes, o6, r2 ? void 0 : o6.finalKeyframe) : this.generate(Math.max(i6, 0), i6 < 0).value;
  }
  generate(t5, r2) {
    let { generator: o6, totalDuration: n30, mixKeyframes: i6, mirroredGenerator: s, resolvedDuration: a7 } = this, { keyframes: l, repeat: m, repeatType: f3, repeatDelay: c } = this.options, u = t5, h12 = o6;
    if (m) {
      let T = Math.min(t5, n30) / a7, g15 = Math.floor(T), w41 = T % 1;
      !w41 && T >= 1 && (w41 = 1), w41 === 1 && g15--, g15 = Math.min(g15, m + 1), g15 % 2 && (f3 === "reverse" ? (w41 = 1 - w41, c && (w41 -= c / a7)) : f3 === "mirror" && (h12 = s)), u = q(0, 1, w41) * a7;
    }
    let p3;
    return r2 ? (this.delayState.value = l[0], p3 = this.delayState) : p3 = h12.next(u), i6 && !r2 && (p3.value = i6(p3.value)), p3;
  }
  then(t5, r2) {
    return this.finished.then(t5, r2);
  }
  get duration() {
    return $(this.calculatedDuration);
  }
  get iterationDuration() {
    let { delay: t5 = 0 } = this.options || {};
    return this.duration + $(t5);
  }
  get time() {
    return $(this.currentTime);
  }
  set time(t5) {
    t5 = X(t5), this.currentTime = t5, this.startTime === null || this.holdTime !== null || this.playbackSpeed === 0 ? this.holdTime = t5 : this.driver && (this.startTime = this.driver.now() - t5 / this.playbackSpeed), this.driver ? this.driver.start(false) : (this.startTime = 0, this.state = "paused", this.holdTime = t5, this.tick(t5));
  }
  getGeneratorVelocity() {
    return pn(this.generator, this.currentTime, this.options.velocity);
  }
  get speed() {
    return this.playbackSpeed;
  }
  set speed(t5) {
    let r2 = this.playbackSpeed !== t5;
    r2 && this.driver && this.updateTime(L.now()), this.playbackSpeed = t5, r2 && this.driver && (this.time = $(this.currentTime));
  }
  play() {
    if (this.isStopped) return;
    let { driver: t5 = ir, startTime: r2 } = this.options;
    this.driver || (this.driver = t5((n30) => this.tick(n30))), this.options.onPlay?.();
    let o6 = this.driver.now();
    this.state === "finished" ? (this.updateFinished(), this.startTime = o6) : this.holdTime !== null ? this.startTime = o6 - this.holdTime / (this.playbackSpeed || 1) : this.startTime || (this.startTime = r2 ?? (this.pendingStartTime = o6)), this.state === "finished" && this.speed < 0 && (this.startTime += this.calculatedDuration), this.holdTime = null, this.state = "running", this.driver.start();
  }
  pause() {
    this.state = "paused", this.updateTime(L.now()), this.holdTime = this.currentTime;
  }
  complete() {
    this.state !== "running" && this.play(), this.state = "finished", this.holdTime = null;
  }
  finish() {
    this.notifyFinished(), this.teardown(), this.state = "finished", this.options.onComplete?.();
  }
  cancel() {
    this.holdTime = null, this.startTime = 0, this.tick(0), this.teardown(), this.options.onCancel?.();
  }
  teardown() {
    this.state = "idle", this.stopDriver(), this.startTime = this.holdTime = null;
  }
  stopDriver() {
    this.driver && (this.driver.stop(), this.driver = void 0);
  }
  sample(t5) {
    return this.startTime = 0, this.tick(t5, true);
  }
  attachTimeline(t5) {
    return this.options.allowFlatten && (this.options.type = "keyframes", this.options.ease = "linear", this.initAnimation()), this.driver?.stop(), t5.observe(this);
  }
};
var Ts = /* @__PURE__ */ new Set(["brightness", "contrast", "saturate", "opacity"]);
function Ms(e28) {
  let [t5, r2] = e28.slice(0, -1).split("(");
  if (t5 === "drop-shadow") return e28;
  let [o6] = r2.match(Ze) || [];
  if (!o6) return e28;
  let n30 = r2.replace(o6, ""), i6 = Ts.has(t5) ? 1 : 0;
  return o6 !== r2 && (i6 *= 100), t5 + "(" + i6 + n30 + ")";
}
var vs = /\b([a-z-]*)\(.*?\)/gu;
var vt = { ...H, getAnimatableNone: (e28) => {
  let t5 = e28.match(vs);
  return t5 ? t5.map(Ms).join(" ") : e28;
} };
var At = { ...H, getAnimatableNone: (e28) => {
  let t5 = H.parse(e28);
  return H.createTransformer(e28)(t5.map((o6) => typeof o6 == "number" ? 0 : typeof o6 == "object" ? { ...o6, alpha: 1 } : o6));
} };
var ao = { ...fe, transform: Math.round };
var dn = { rotate: ie, pathRotation: ie, rotateX: ie, rotateY: ie, rotateZ: ie, scale: Vt, scaleX: Vt, scaleY: Vt, scaleZ: Vt, skew: ie, skewX: ie, skewY: ie, distance: b, translateX: b, translateY: b, translateZ: b, x: b, y: b, z: b, perspective: b, transformPerspective: b, opacity: pe, originX: Jr, originY: Jr, originZ: b };
var he = { borderWidth: b, borderTopWidth: b, borderRightWidth: b, borderBottomWidth: b, borderLeftWidth: b, borderRadius: b, borderTopLeftRadius: b, borderTopRightRadius: b, borderBottomRightRadius: b, borderBottomLeftRadius: b, width: b, maxWidth: b, height: b, maxHeight: b, top: b, right: b, bottom: b, left: b, inset: b, insetBlock: b, insetBlockStart: b, insetBlockEnd: b, insetInline: b, insetInlineStart: b, insetInlineEnd: b, padding: b, paddingTop: b, paddingRight: b, paddingBottom: b, paddingLeft: b, paddingBlock: b, paddingBlockStart: b, paddingBlockEnd: b, paddingInline: b, paddingInlineStart: b, paddingInlineEnd: b, margin: b, marginTop: b, marginRight: b, marginBottom: b, marginLeft: b, marginBlock: b, marginBlockStart: b, marginBlockEnd: b, marginInline: b, marginInlineStart: b, marginInlineEnd: b, fontSize: b, backgroundPositionX: b, backgroundPositionY: b, ...dn, zIndex: ao, fillOpacity: pe, strokeOpacity: pe, numOctaves: ao };
var As = { ...he, color: W, backgroundColor: W, outlineColor: W, fill: W, stroke: W, borderColor: W, borderTopColor: W, borderRightColor: W, borderBottomColor: W, borderLeftColor: W, filter: vt, WebkitFilter: vt, mask: At, WebkitMask: At };
var ur = (e28) => As[e28];
var Cs = /* @__PURE__ */ new Set([vt, At]);
function ot(e28, t5) {
  let r2 = ur(e28);
  return Cs.has(r2) || (r2 = H), r2.getAnimatableNone ? r2.getAnimatableNone(t5) : void 0;
}
function hn(e28) {
  for (let t5 = 1; t5 < e28.length; t5++) e28[t5] ?? (e28[t5] = e28[t5 - 1]);
}
var ke = (e28) => e28 * 180 / Math.PI;
var lo = (e28) => {
  let t5 = ke(Math.atan2(e28[1], e28[0]));
  return mo(t5);
};
var ws = { x: 4, y: 5, translateX: 4, translateY: 5, scaleX: 0, scaleY: 3, scaleZ: () => 1, scale: (e28) => (Math.abs(e28[0]) + Math.abs(e28[3])) / 2, rotate: lo, rotateZ: lo, skewX: (e28) => ke(Math.atan(e28[1])), skewY: (e28) => ke(Math.atan(e28[2])), skew: (e28) => (Math.abs(e28[1]) + Math.abs(e28[2])) / 2 };
var mo = (e28) => (e28 = e28 % 360, e28 < 0 && (e28 += 360), e28);
var gn = lo;
var xn = (e28) => Math.hypot(e28[0], e28[1]);
var yn = (e28) => Math.hypot(e28[4], e28[5]);
var Ps = { x: 12, y: 13, z: 14, translateX: 12, translateY: 13, translateZ: 14, scaleX: xn, scaleY: yn, scaleZ: (e28) => Math.hypot(e28[8], e28[9], e28[10]), scale: (e28) => (xn(e28) + yn(e28)) / 2, rotateX: (e28) => mo(ke(Math.atan2(e28[6], e28[5]))), rotateY: (e28) => mo(ke(Math.atan2(-e28[2], e28[0]))), rotateZ: gn, rotate: gn, skewX: (e28) => ke(Math.atan(e28[4])), skewY: (e28) => ke(Math.atan(e28[1])), skew: (e28) => (Math.abs(e28[1]) + Math.abs(e28[4])) / 2 };
function Be(e28) {
  return e28.includes("scale") ? 1 : 0;
}
function pr(e28, t5) {
  if (!e28 || e28 === "none") return Be(t5);
  let r2 = e28.match(/^matrix3d\(([-\d.e\s,]+)\)$/u), o6, n30;
  if (r2) o6 = Ps, n30 = r2;
  else {
    let a7 = e28.match(/^matrix\(([-\d.e\s,]+)\)$/u);
    o6 = ws, n30 = a7;
  }
  if (!n30) return Be(t5);
  let i6 = o6[t5], s = n30[1].split(",").map(Ds);
  return typeof i6 == "function" ? i6(s) : s[i6];
}
var Vn = (e28, t5) => {
  let { transform: r2 = "none" } = getComputedStyle(e28);
  return pr(r2, t5);
};
function Ds(e28) {
  return parseFloat(e28.trim());
}
var J = ["transformPerspective", "x", "y", "z", "translateX", "translateY", "translateZ", "scale", "scaleX", "scaleY", "scaleZ", "rotate", "rotateX", "rotateY", "rotateZ", "skew", "skewX", "skewY"];
var Q = /* @__PURE__ */ new Set([...J, "pathRotation"]);
var fo = (e28) => e28 === fe || e28 === b;
var Fs = /* @__PURE__ */ new Set(["x", "y", "z"]);
var Es = J.filter((e28) => !Fs.has(e28));
function bn(e28) {
  let t5 = [];
  return Es.forEach((r2) => {
    let o6 = e28.getValue(r2);
    if (o6 !== void 0) {
      let n30 = o6.get(), i6 = r2.startsWith("scale") ? 1 : 0;
      if (n30 === i6) return;
      t5.push([r2, n30]), o6.set(i6);
    }
  }), t5;
}
var Tn = /* @__PURE__ */ new Set(["bottom", "right"]);
function Sn(e28, t5, r2, o6, n30, i6) {
  let s = parseFloat(e28);
  if (!isNaN(s)) return s;
  let { min: a7, max: l } = t5()[r2], m = l - a7;
  return i6 === "border-box" ? m : m - parseFloat(o6) - parseFloat(n30);
}
var Ce = { width: ({ width: e28, paddingLeft: t5 = "0", paddingRight: r2 = "0", boxSizing: o6 }, n30) => Sn(e28, n30, "x", t5, r2, o6), height: ({ height: e28, paddingTop: t5 = "0", paddingBottom: r2 = "0", boxSizing: o6 }, n30) => Sn(e28, n30, "y", t5, r2, o6), top: ({ top: e28 }) => parseFloat(e28), left: ({ left: e28 }) => parseFloat(e28), bottom: ({ top: e28 }, t5) => {
  let { y: r2 } = t5();
  return parseFloat(e28) + (r2.max - r2.min);
}, right: ({ left: e28 }, t5) => {
  let { x: r2 } = t5();
  return parseFloat(e28) + (r2.max - r2.min);
}, x: ({ transform: e28 }) => pr(e28, "x"), y: ({ transform: e28 }) => pr(e28, "y") };
Ce.translateX = Ce.x;
Ce.translateY = Ce.y;
var Ne = /* @__PURE__ */ new Set();
var co = false;
var uo = false;
var po = false;
function Mn() {
  if (uo) {
    let e28 = [], t5 = /* @__PURE__ */ new Set(), r2 = /* @__PURE__ */ new Set();
    Ne.forEach((n30) => {
      n30.needsMeasurement && (e28.push(n30), t5.add(n30.element), Tn.has(n30.name) && r2.add(n30.element));
    });
    let o6 = /* @__PURE__ */ new Map();
    r2.forEach((n30) => {
      let i6 = bn(n30);
      i6.length && (o6.set(n30, i6), n30.render());
    }), e28.forEach((n30) => n30.measureInitialState()), t5.forEach((n30) => {
      n30.render();
      let i6 = o6.get(n30);
      i6 && i6.forEach(([s, a7]) => {
        n30.getValue(s)?.set(a7);
      });
    }), e28.forEach((n30) => n30.measureEndState()), e28.forEach((n30) => {
      n30.suspendedScrollY !== void 0 && window.scrollTo(0, n30.suspendedScrollY);
    });
  }
  uo = false, co = false, Ne.forEach((e28) => e28.complete(po)), Ne.clear();
}
function vn() {
  Ne.forEach((e28) => {
    e28.readKeyframes(), e28.needsMeasurement && (uo = true);
  });
}
function An() {
  po = true, vn(), Mn(), po = false;
}
function Rs(e28, t5, r2) {
  if (typeof e28 == "string") {
    if (Ee(e28) || Re(e28)) return parseFloat(e28);
    if (!H.test(e28) && H.test(r2)) return ot(t5, r2);
  }
  return e28 ?? void 0;
}
var we = class {
  constructor(t5, r2, o6, n30, i6, s = false) {
    this.state = "pending", this.isAsync = false, this.needsMeasurement = false, this.unresolvedKeyframes = [...t5], this.onComplete = r2, this.name = o6, this.motionValue = n30, this.element = i6, this.isAsync = s;
  }
  scheduleResolve() {
    this.state = "scheduled", this.isAsync ? (Ne.add(this), co || (co = true, Y.read(vn), Y.resolveKeyframes(Mn))) : (this.readKeyframes(), this.complete());
  }
  readKeyframes() {
    let { unresolvedKeyframes: t5, name: r2, element: o6, motionValue: n30 } = this;
    if (t5[0] === null) {
      let i6 = n30?.get(), s = t5[t5.length - 1];
      if (i6 !== void 0) t5[0] = i6;
      else if (o6 && r2) {
        let a7 = Rs(o6.readValue(r2, s), r2, s);
        a7 !== void 0 && (t5[0] = a7);
      }
      t5[0] === void 0 && (t5[0] = s), n30 && i6 === void 0 && n30.set(t5[0]);
    }
    hn(t5);
  }
  setFinalKeyframe() {
  }
  measureInitialState() {
  }
  renderEndStyles() {
  }
  measureEndState() {
  }
  complete(t5 = false) {
    this.state = "complete", this.onComplete(this.unresolvedKeyframes, this.finalKeyframe, t5), Ne.delete(this);
  }
  cancel() {
    this.state === "scheduled" && (Ne.delete(this), this.state = "pending");
  }
  resume() {
    this.state === "pending" && this.scheduleResolve();
  }
};
var Cn = (e28) => e28.startsWith("--");
function dr(e28, t5, r2) {
  Cn(t5) ? e28.style.setProperty(t5, r2) : e28.style[t5] = r2;
}
var wn = {};
function hr(e28, t5) {
  let r2 = pt(e28);
  return () => wn[t5] ?? r2();
}
var Pn = hr(() => window.ScrollTimeline !== void 0, "scrollTimeline");
var nt = hr(() => {
  try {
    document.createElement("div").animate({ opacity: 0 }, { easing: "linear(0, 1)" });
  } catch {
    return false;
  }
  return true;
}, "linearEasing");
var ge = ([e28, t5, r2, o6]) => `cubic-bezier(${e28}, ${t5}, ${r2}, ${o6})`;
var Ct = { linear: "linear", ease: "ease", easeIn: "ease-in", easeOut: "ease-out", easeInOut: "ease-in-out", circIn: ge([0, 0.65, 0.55, 1]), circOut: ge([0.55, 0, 1, 0.45]), backIn: ge([0.31, 0.01, 0.66, -0.59]), backOut: ge([0.33, 1.53, 0.69, 0.99]) };
function ho(e28, t5) {
  if (e28) return typeof e28 == "function" ? nt() ? sr(e28, t5) : "ease-out" : Oe(e28) ? ge(e28) : Array.isArray(e28) ? e28.map((r2) => ho(r2, t5) || Ct.easeOut) : Ct[e28];
}
function Dn(e28, t5, r2, { delay: o6 = 0, duration: n30 = 300, repeat: i6 = 0, repeatType: s = "loop", ease: a7 = "easeOut", times: l } = {}, m = void 0) {
  let f3 = { [t5]: r2 };
  l && (f3.offset = l);
  let c = ho(a7, n30);
  Array.isArray(c) && (f3.easing = c);
  let u = { delay: o6, duration: n30, easing: Array.isArray(c) ? "linear" : c, fill: "both", iterations: i6 + 1, direction: s === "reverse" ? "alternate" : "normal" };
  return m && (u.pseudoElement = m), e28.animate(f3, u);
}
function gr(e28) {
  return typeof e28 == "function" && "applyToOptions" in e28;
}
function Fn({ type: e28, ...t5 }) {
  return gr(e28) && nt() ? e28.applyToOptions(t5) : (t5.duration ?? (t5.duration = 300), t5.ease ?? (t5.ease = "easeOut"), t5);
}
var it = class extends Ae {
  constructor(t5) {
    if (super(), this.finishedTime = null, this.isStopped = false, this.manualStartTime = null, !t5) return;
    let { element: r2, name: o6, keyframes: n30, pseudoElement: i6, allowFlatten: s = false, finalKeyframe: a7, onComplete: l } = t5;
    this.isPseudoElement = !!i6, this.allowFlatten = s, this.options = t5, j(typeof t5.type != "string", `Mini animate() doesn't support "type" as a string.`, "mini-spring");
    let m = Fn(t5);
    this.animation = Dn(r2, o6, n30, m, i6), m.autoplay === false && this.animation.pause(), this.animation.onfinish = () => {
      if (this.finishedTime = this.time, !i6) {
        let f3 = de(n30, this.options, a7, this.speed);
        this.updateMotionValue && this.updateMotionValue(f3), dr(r2, o6, f3), this.animation.cancel();
      }
      l?.(), this.notifyFinished();
    }, fr(this, t5, m);
  }
  play() {
    this.isStopped || (this.manualStartTime = null, this.animation.play(), this.state === "finished" && this.updateFinished());
  }
  pause() {
    this.animation.pause();
  }
  complete() {
    this.animation.finish?.();
  }
  cancel() {
    try {
      this.animation.cancel();
    } catch {
    }
  }
  stop() {
    if (this.isStopped) return;
    this.isStopped = true;
    let { state: t5 } = this;
    t5 === "idle" || t5 === "finished" || (this.updateMotionValue ? this.updateMotionValue() : this.commitStyles(), this.isPseudoElement || this.cancel());
  }
  commitStyles() {
    let t5 = this.options?.element;
    !this.isPseudoElement && t5?.isConnected && this.animation.commitStyles?.();
  }
  get duration() {
    let t5 = this.animation.effect?.getComputedTiming?.().duration || 0;
    return $(Number(t5));
  }
  get iterationDuration() {
    let { delay: t5 = 0 } = this.options || {};
    return this.duration + $(t5);
  }
  get time() {
    return $(Number(this.animation.currentTime) || 0);
  }
  set time(t5) {
    let r2 = this.finishedTime !== null;
    this.manualStartTime = null, this.finishedTime = null, this.animation.currentTime = X(t5), r2 && this.animation.pause();
  }
  get speed() {
    return this.animation.playbackRate;
  }
  set speed(t5) {
    t5 < 0 && (this.finishedTime = null), this.animation.playbackRate = t5;
  }
  get state() {
    return this.finishedTime !== null ? "finished" : this.animation.playState;
  }
  get startTime() {
    return this.manualStartTime ?? Number(this.animation.startTime);
  }
  set startTime(t5) {
    this.manualStartTime = this.animation.startTime = t5;
  }
  attachTimeline({ timeline: t5, onAttach: r2, observe: o6 }) {
    return this.allowFlatten && this.animation.effect?.updateTiming({ easing: "linear" }), this.animation.onfinish = null, t5 && Pn() ? (this.animation.timeline = t5, r2?.(this.animation), ne) : o6(this);
  }
};
var En = { anticipate: gt, backInOut: ht, circInOut: yt };
function Is(e28) {
  return e28 in En;
}
function Rn(e28) {
  typeof e28.ease == "string" && Is(e28.ease) && (e28.ease = En[e28.ease]);
}
var wt = 10;
var xr = class extends it {
  constructor(t5) {
    Rn(t5), lr(t5), super(t5), t5.startTime !== void 0 && t5.autoplay !== false && (this.startTime = t5.startTime), this.options = t5;
  }
  elapsed() {
    return this.state === "running" ? (L.now() - this.startTime) * this.speed : this.time * 1e3;
  }
  sample(t5) {
    if (!this.sampler) {
      let { motionValue: r2, onUpdate: o6, onComplete: n30, onPlay: i6, onStop: s, element: a7, ...l } = this.options;
      this.sampler = new ae({ ...l, autoplay: false }), this.sampler.stop();
    }
    return this.sampler.sample(Math.max(0, t5)).value;
  }
  liveValue() {
    let { state: t5 } = this;
    if (t5 === "running" || t5 === "paused") return this.sample(this.elapsed());
  }
  updateMotionValue(t5) {
    let { motionValue: r2, element: o6, name: n30 } = this.options;
    if (!r2) return;
    if (t5 !== void 0) {
      r2.set(t5);
      return;
    }
    let { speed: i6 } = this, s = this.elapsed(), a7 = this.state === "running" && i6 ? q(0, wt, s) : 0, l = this.sample(s);
    o6 && n30 && dr(o6, n30, l), r2.setWithVelocity(this.sample(s - a7 * Math.sign(i6)), l, a7 / Math.abs(i6 || 1));
  }
};
var go = (e28, t5) => t5 === "zIndex" ? false : !!(typeof e28 == "number" || Array.isArray(e28) || typeof e28 == "string" && (H.test(e28) || e28 === "0") && !e28.startsWith("url("));
function Os(e28) {
  let t5 = e28[0];
  if (e28.length === 1) return true;
  for (let r2 = 0; r2 < e28.length; r2++) if (e28[r2] !== t5) return true;
}
function In(e28, t5, r2, o6) {
  let n30 = e28[0];
  if (n30 === null) return false;
  if (t5 === "display" || t5 === "visibility") return true;
  let i6 = e28[e28.length - 1], s = go(n30, t5), a7 = go(i6, t5);
  return !s || !a7 ? (s !== a7 && ee(false, `You are trying to animate ${t5} from "${n30}" to "${i6}". "${s ? i6 : n30}" is not an animatable value.`, "value-not-animatable"), false) : Os(e28) || (r2 === "spring" || gr(r2)) && o6;
}
function Pt(e28) {
  e28.duration = 0, e28.type = "keyframes";
}
var Dt = /* @__PURE__ */ new Set(["opacity", "clipPath", "filter", "transform", "backgroundColor"]);
var ks = /^(?:oklch|oklab|lab|lch|color|color-mix|light-dark)\(/;
function On(e28) {
  for (let t5 = 0; t5 < e28.length; t5++) if (typeof e28[t5] == "string" && ks.test(e28[t5])) return true;
  return false;
}
var kn = /* @__PURE__ */ new Set(["color", "backgroundColor", "outlineColor", "fill", "stroke", "borderColor", "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"]);
var xo = pt(() => Object.hasOwnProperty.call(Element.prototype, "animate"));
function Bn(e28) {
  let { motionValue: t5, name: r2, repeatDelay: o6, repeatType: n30, damping: i6, type: s, keyframes: a7 } = e28;
  if (!r2 || !(Dt.has(r2) || kn.has(r2))) return false;
  let l = t5?.owner?.current;
  if (!(l instanceof HTMLElement) && !(l instanceof SVGElement)) return false;
  let { onUpdate: m, transformTemplate: f3 } = t5.owner.getProps();
  return xo() && (Dt.has(r2) || kn.has(r2) && On(a7)) && (r2 !== "transform" || !f3) && !m && !o6 && n30 !== "mirror" && i6 !== 0 && s !== "inertia";
}
var Le = (e28, t5) => t5 && typeof e28 == "number" ? t5.transform(e28) : e28;
var yo = { x: "translateX", y: "translateY", z: "translateZ", transformPerspective: "perspective" };
var Bs = J.length;
function yr(e28, t5, r2) {
  let o6 = "", n30 = true;
  for (let s = 0; s < Bs; s++) {
    let a7 = J[s], l = e28[a7];
    if (l === void 0) continue;
    let m = true;
    if (typeof l == "number") m = l === (a7.startsWith("scale") ? 1 : 0);
    else {
      let f3 = parseFloat(l);
      m = a7.startsWith("scale") ? f3 === 1 : f3 === 0;
    }
    if (!m || r2) {
      let f3 = Le(l, he[a7]);
      if (!m) {
        n30 = false;
        let c = yo[a7] || a7;
        o6 += `${c}(${f3}) `;
      }
      r2 && (t5[a7] = f3);
    }
  }
  let i6 = e28.pathRotation;
  return i6 && (n30 = false, o6 += `rotate(${Le(i6, he.pathRotation)}) `), o6 = o6.trim(), r2 ? o6 = r2(t5, n30 ? "" : o6) : n30 && (o6 = "none"), o6;
}
var Ge = /* @__PURE__ */ new WeakMap();
var Ns = 200;
var Vo = 1e-3;
var Ls = 0.1;
var Gs = 1e-3;
var Ks = 100;
var Ws = (e28) => /^(linear|ease(In|Out|InOut))$/.test(e28);
var So = (e28, t5) => e28 - t5;
var Nn = (e28, t5, r2) => {
  let o6 = [];
  for (let n30 = 0; n30 <= r2; n30++) o6.push(se(e28, t5, n30 / r2));
  return o6;
};
var Vr = (e28) => e28.motionValue.owner;
var bo = (e28) => Ge.get(e28);
var st = (e28, t5) => e28.latestValues ? e28.latestValues[t5] : e28.getValue(t5)?.get();
var Ln = ({ name: e28, motionValue: t5 }) => e28 && J.includes(e28) && t5?.owner?.current instanceof HTMLElement && xo() && nt();
function js(e28) {
  let t5 = Vr(e28), { onUpdate: r2, transformTemplate: o6 } = t5.getProps();
  return !e28.isHandoff && !r2 && !e28.hasOnUpdate && !o6 && e28.type !== "inertia" && (st(t5, "transform") || "none") === "none" && !st(t5, "pathRotation") && !t5.projection?.isProjecting();
}
var Sr = class extends ae {
  constructor(t5) {
    let r2 = Vr(t5).current, { driver: o6 = ir } = t5, n30 = js(t5);
    t5.driver = (s) => {
      let a7 = o6(s);
      return { js: a7, now: a7.now, start: (l = true) => {
        let m = bo(r2);
        !m || m.isJS ? a7.start(l) : m.schedule(false, !l);
      }, stop: () => {
        a7.stop();
        let l = bo(r2);
        l?.schedule(!l.isFinishing);
      } };
    }, super(t5), this.canAccelerate = n30;
    let { stop: i6 } = this;
    this.stop = () => {
      this.isAccelerated() && this.sync(), i6();
    };
  }
  get group() {
    return bo(Vr(this.options).current);
  }
  get js() {
    return this.driver?.js;
  }
  get name() {
    return this.options.name;
  }
  timing() {
    let { startTime: t5, speed: r2, totalDuration: o6 } = this, { delay: n30 = 0, repeatType: i6 } = this.options;
    return this.holdTime !== null ? [1 / 0, 0] : o6 === 1 / 0 ? [t5 + n30 / r2, this.resolvedDuration * (i6 === "loop" ? 1 : 2) / r2 || 1] : [t5 + (n30 + o6) / r2, 0];
  }
  isAccelerated() {
    let { group: t5, state: r2 } = this;
    return t5?.tracks.has(this) && !t5.isJS && this.canAccelerate && (r2 === "running" || r2 === "paused");
  }
  liveValue() {
    return this.isAccelerated() ? this.sampleAt(L.now()) : void 0;
  }
  tween() {
    let { keyframes: t5, type: r2, ease: o6, times: n30, repeat: i6, delay: s = 0 } = this.options, a7 = Oe(o6) ? ge(o6) : Ws(o6) && Ct[o6];
    if (a7 && !i6 && !n30 && t5.length === 2 && r2 === oe && this.holdTime === null) {
      let l = this.startTime + s / this.speed;
      return [l, l + this.resolvedDuration / this.speed, a7];
    }
  }
  boundaries(t5, r2) {
    let { startTime: o6, speed: n30, resolvedDuration: i6, options: s } = this, { delay: a7 = 0, repeat: l = 0, repeatDelay: m = 0, repeatType: f3, times: c, keyframes: u, type: h12 } = s, p3 = (h12 || oe) === oe ? c || ar(u) : [0, 1], T = o6 + a7 / n30, g15 = [];
    if (this.holdTime !== null || !(i6 > 0)) return g15;
    for (let w41 = Math.max(0, Math.floor((t5 - T) * n30 / i6)); w41 <= l; w41++) {
      let P11 = T + w41 * i6 / n30;
      if (P11 > r2) break;
      for (let F of p3) {
        let M17 = P11 + (w41 % 2 && f3 && f3 !== "loop" ? 1 - F : F) * (i6 - m) / n30;
        M17 > t5 && M17 < r2 && g15.push(M17);
      }
    }
    return g15;
  }
  numberAt(t5) {
    return parseFloat(this.sampleAt(t5, true));
  }
  sync() {
    let t5 = L.now();
    this.options.motionValue.setWithVelocity(this.sampleAt(t5 - wt, true), this.sampleAt(t5, true), wt);
  }
  play() {
    this.isStopped || ((this.group || zs(Vr(this.options))).tracks.add(this), super.play());
  }
  pause() {
    super.pause(), this.isAccelerated() && (this.sync(), this.group.schedule(false));
  }
  complete() {
    super.complete();
    let { group: t5 } = this;
    t5 && !t5.isJS && this.canAccelerate && this.tick(L.now());
  }
  get time() {
    return this.isAccelerated() ? $(q(0, this.totalDuration, this.at(L.now()) - (this.options.delay || 0))) : super.time;
  }
  set time(t5) {
    super.time = t5;
  }
  attachTimeline(t5) {
    return this.canAccelerate = false, this.group?.demote(true), super.attachTimeline(t5);
  }
};
function zs(e28) {
  let t5 = e28.current, r2 = /* @__PURE__ */ new Set(), o6 = /* @__PURE__ */ new Map(), n30 = {}, i6 = [], s = /* @__PURE__ */ new Map(), a7 = [], l = false, m = false, f3 = false, c = -1 / 0, u = (y22) => {
    for (let d of r2) if (d.name === y22) return true;
  }, h12 = (y22, d) => {
    let S9 = {};
    for (let V6 of y22 === void 0 ? J : i6) {
      let A7 = o6.get(V6), R2 = y22 === void 0 ? st(e28, V6) : A7 ? A7.sampleAt(d > y22 && !A7.timing()[1] ? d : y22) : n30[V6];
      R2 !== void 0 && (S9[V6] = R2);
    }
    return S9;
  }, p3 = (y22, d) => {
    let S9 = "", V6 = h12(y22, d);
    for (let A7 in V6) S9 += (yo[A7] || A7) + "(" + Le(V6[A7], he[A7]) + ") ";
    return S9 || "none";
  }, T = (y22 = h12()) => {
    t5.style.transform = yr(y22, {});
  }, g15 = (y22 = true) => {
    y22 && T(), a7.forEach(({ animation: d }) => d.cancel()), a7 = [];
  }, w41 = (y22, d, S9 = 1 / 0) => {
    let V6 = { animation: y22, offset: d, end: S9 };
    y22.startTime = L.now() + d, S9 < 1 / 0 && (y22.onfinish = () => {
      V6.isDone = true, a7.some((A7) => A7.end === 1 / 0) && (y22.cancel(), a7 = a7.filter((A7) => A7 !== V6)), O4.schedule(false);
    }), y22.oncancel = () => a7.includes(V6) && O4.demote(), a7.push(V6);
  }, P11 = (y22, d, S9) => {
    let V6 = (R2, E68) => Math.abs(y22(E68) - y22(R2)), A7 = V6(d, S9);
    for (; S9 - d > 0.01; ) {
      let R2 = (d + S9) / 2;
      V6(d, R2) > V6(R2, S9) ? S9 = R2 : d = R2;
    }
    return V6(d, S9) > A7 / 2 ? [d, S9] : [];
  }, F = (y22, d, S9, V6) => {
    let A7 = Math.min(Ns, Math.max(2, Math.ceil((S9 - d) / wt)));
    if (V6.length * 4 > A7) return;
    let R2 = Nn(d, S9, A7).concat(V6).sort(So), E68 = (I30) => Se(d, S9, I30), k18, C6;
    for (let I30 of y22) {
      let _ = R2.map((le) => I30.numberAt(le)), [Ve] = _, Ht = _[_.length - 1] - Ve, Ur = _.map((le) => Ht ? (le - Ve) / Ht : le - Ve);
      if (Ht) {
        if (!k18) k18 = Ur, C6 = (le) => (I30.numberAt(le) - Ve) / Ht;
        else if (Ur.some((le, Gi) => !(Math.abs(le - k18[Gi]) <= Vo))) return;
      } else if (Ur.some((le) => !(Math.abs(le) <= Vo))) return;
    }
    if (!k18 || k18.every((I30, _) => Math.abs(I30 - E68(R2[_])) <= Vo)) return "linear";
    let D30 = [], B4 = (I30, _ = C6(I30)) => D30.push(cr(_) + " " + cr(E68(I30) * 100) + "%");
    return k18.forEach((I30, _) => {
      _ && Math.abs(I30 - k18[_ - 1]) > 0.2 && P11(C6, R2[_ - 1], R2[_]).forEach((Ve) => B4(Ve)), B4(R2[_], I30);
    }), "linear(" + D30 + ")";
  }, M17 = (y22, d, S9, V6) => {
    let A7 = [d], R2 = (D30, B4) => y22.every((I30) => !(Math.abs(I30.numberAt((D30 + B4) / 2) - (I30.numberAt(D30) + I30.numberAt(B4)) / 2) > (I30.name.startsWith("scale") ? Gs : Ls))), E68 = (D30, B4, I30) => {
      if (B4 - D30 < 1 || R2(D30, B4)) A7.push(B4);
      else if (I30 < 4) E68(D30, (D30 + B4) / 2, I30 + 1), E68((D30 + B4) / 2, B4, I30 + 1);
      else {
        for (let _ of y22) A7.push(...P11((Ve) => _.numberAt(Ve), D30, B4));
        A7.push(B4);
      }
    }, k18 = Nn(d, S9, Math.ceil((S9 - d) / 100));
    for (let D30 of V6) k18.push(D30, Math.min(D30 + 0.01, S9));
    let C6 = d;
    for (let D30 of k18.sort(So)) D30 > C6 && E68(C6, D30, 0), C6 = D30;
    return A7.sort(So);
  }, N2 = (y22) => {
    let d;
    for (let S9 of y22) {
      let V6 = S9.tween();
      if (!V6 || d?.some((A7, R2) => R2 < 2 ? Math.abs(V6[R2] - A7) > 1 : V6[R2] !== A7)) return;
      d = V6;
    }
    return d;
  }, K = (y22, d, S9, V6 = { fill: "both" }, A7, R2) => {
    let E68 = y22.flatMap((I30) => I30.boundaries(d, S9)), k18 = R2 || F(y22, d, S9, E68), C6 = k18 ? [d, S9] : M17(y22, d, S9, E68), D30 = C6.map((I30) => p3(I30, A7)), B4 = { transform: D30 };
    return k18 || (B4.offset = C6.map((I30) => Se(d, S9, I30))), D30.every((I30) => I30 === D30[0]) && (T(h12(d, A7)), B4 = null), t5.animate(B4, { ...V6, duration: S9 - d, easing: k18 || "linear" });
  }, x22 = (y22) => {
    let d = y22, S9 = 0, V6 = 0, A7 = [], R2 = [], E68 = /* @__PURE__ */ new Set();
    o6.clear(), s = /* @__PURE__ */ new Map();
    for (let C6 of r2) {
      o6.set(C6.name, C6);
      let [D30, B4] = C6.timing(), I30 = D30 === 1 / 0;
      if (s.set(C6, [C6.at(y22), C6.speed, I30]), I30) {
        C6.sync();
        continue;
      }
      if (C6.speed < 0) return;
      if (B4) {
        if (S9) {
          let _ = (D30 - V6) / B4;
          if (Math.abs(B4 - S9) > 1 || Math.abs(_ - Math.round(_)) * S9 > 1) return;
        } else S9 = B4, V6 = D30;
        R2.push(C6);
      } else E68.add(D30);
      A7.push(C6), d = Math.max(d, D30);
    }
    n30 = {}, i6 = J.filter((C6) => {
      if (o6.has(C6)) return true;
      let D30 = n30[C6] = st(e28, C6);
      return D30 !== void 0 && parseFloat(D30) !== (C6.startsWith("scale") ? 1 : 0);
    }), g15(false);
    let k18 = !S9 && N2(A7);
    try {
      if (k18 && k18[1] > y22) {
        let [C6, D30, B4] = k18;
        w41(K(A7, C6, D30, void 0, void 0, B4), C6 - y22, D30 - C6);
      } else d > y22 && (w41(K(A7, y22, d), 0, d - y22), E68.forEach((C6) => C6 < d - 1 && w41(t5.animate(null, { duration: C6 - y22 }), 0, C6 - y22)));
      if (S9) {
        let C6 = V6 + Math.floor((d - V6) / S9) * S9;
        w41(K(R2, C6, C6 + S9, { iterations: 1 / 0, iterationStart: (d - C6) / S9, fill: "forwards" }, d), d - y22);
      }
    } catch {
      return;
    }
    return a7.length || g15(), true;
  }, v6 = (y22) => {
    let d, S9 = 0;
    for (let V6 of r2) {
      let A7 = s.get(V6);
      if (!A7) return false;
      let [R2, E68, k18] = A7, C6 = V6.at(y22), D30 = V6.timing()[0] === 1 / 0;
      if (k18) {
        if (D30 && C6 === R2) continue;
        return false;
      }
      let B4 = (C6 - R2) / E68, I30 = D30 ? 0 : V6.speed / E68;
      if (d === void 0) d = B4, S9 = I30;
      else if (Math.abs(B4 - d) > 1 || I30 !== S9) return false;
    }
    if (d === void 0) return true;
    if (!a7.length) return false;
    for (let { offset: V6, end: A7, isDone: R2 } of a7) {
      let E68 = d - V6;
      if (A7 < 1 / 0 && (R2 ? E68 < A7 - 1 : E68 < 0 || E68 >= A7)) return false;
    }
    for (let { animation: V6, offset: A7, isDone: R2 } of a7) {
      if (R2) continue;
      let E68 = d - A7;
      S9 ? (V6.playbackRate = S9, V6.startTime = y22 - E68 / S9) : (V6.pause(), V6.currentTime = E68);
    }
    return true;
  }, z = () => {
    let y22 = L.now();
    if (O4.isJS || (O4.isFinishing = true, r2.forEach((V6) => {
      let [A7, R2] = V6.timing();
      V6.state === "running" && V6.speed > 0 && !R2 && A7 <= y22 + 1 && (V6.complete(), n30[V6.name] = st(e28, V6.name), s.has(V6) || (l = true));
    }), O4.isFinishing = false), m = false, r2.forEach(({ state: V6 }, A7) => {
      (V6 === "idle" || V6 === "finished") && r2.delete(A7);
    }), !r2.size) {
      Ge.delete(t5), O4.isJS || g15();
      return;
    }
    for (let V6 of r2) if (!V6.canAccelerate) return O4.demote(true);
    O4.isJS && (O4.isJS = false, l = true, r2.forEach((V6) => V6.js?.stop()));
    let d = l, S9 = f3;
    if (l = f3 = false, d || !v6(y22)) {
      if (S9) {
        if (y22 - c < Ks) return O4.demote();
        c = y22;
      }
      if (!x22(y22)) return O4.demote();
    }
  }, O4 = { tracks: r2, isJS: false, isFinishing: false, schedule(y22, d) {
    l || (l = y22), f3 || (f3 = !!d), m || (m = true, te.isProcessing ? Y.render(z, false, true) : queueMicrotask(z));
  }, check() {
    if (!O4.isJS) {
      for (let y22 in n30) if (st(e28, y22) !== n30[y22] && !u(y22)) return O4.schedule(true, true);
    }
  }, demote(y22) {
    O4.isJS || (r2.forEach((d) => {
      d.isAccelerated() && d.sync(), y22 || (d.canAccelerate = false);
    }), O4.isJS = true, s = /* @__PURE__ */ new Map(), g15(), r2.forEach((d) => d.state === "running" && d.js?.start()));
  } };
  return Ge.set(t5, O4), O4;
}
var br = class extends Ae {
  constructor(t5) {
    super(), this.stop = () => {
      this._animation && (this._animation.stop(), this.stopTimeline?.()), this.keyframeResolver?.cancel();
    }, this.createdAt = L.now();
    let { keyframes: r2, name: o6, motionValue: n30, element: i6 } = t5, s = t5;
    s.autoplay ?? (s.autoplay = true), s.delay ?? (s.delay = 0), s.type ?? (s.type = "keyframes"), s.repeat ?? (s.repeat = 0), s.repeatDelay ?? (s.repeatDelay = 0), s.repeatType ?? (s.repeatType = "loop");
    let a7 = i6?.KeyframeResolver || we;
    this.keyframeResolver = new a7(r2, (l, m, f3) => this.onKeyframesResolved(l, m, s, !f3), o6, n30, i6), this.keyframeResolver?.scheduleResolve();
  }
  onKeyframesResolved(t5, r2, o6, n30) {
    this.keyframeResolver = void 0;
    let { name: i6, type: s, velocity: a7, delay: l, isHandoff: m, onUpdate: f3 } = o6;
    this.resolvedAt = L.now();
    let c = true;
    In(t5, i6, s, a7) || (c = false, (U.instantAnimations || !l) && f3?.(de(t5, o6, r2)), t5[0] = t5[t5.length - 1], Pt(o6), o6.repeat = 0);
    let { onComplete: u } = o6;
    o6.finalKeyframe = r2, o6.keyframes = t5, o6.onComplete = () => {
      u?.(), this.notifyFinished();
    };
    let h12 = c && !m && Bn(o6), p3 = !h12 && Ln(o6);
    n30 && (h12 || p3 || this.resolvedAt !== this.createdAt) && (o6.startTime ?? (o6.startTime = mr(this.createdAt, this.resolvedAt)));
    let T;
    if (h12) {
      o6.element = o6.motionValue?.owner?.current;
      try {
        T = new xr(o6);
      } catch {
        T = new ae(o6);
      }
    } else p3 ? T = new Sr(o6) : T = new ae(o6);
    this.pendingTimeline && (this.stopTimeline = T.attachTimeline(this.pendingTimeline), this.pendingTimeline = void 0), this._animation = T;
  }
  get finished() {
    return this._animation ? this._animation.finished : super.finished;
  }
  then(t5, r2) {
    return this.finished.finally(t5).then(() => {
    });
  }
  liveValue() {
    return this._animation?.liveValue?.();
  }
  get animation() {
    return this._animation || (this.keyframeResolver?.resume(), An()), this._animation;
  }
  get duration() {
    return this.animation.duration;
  }
  get iterationDuration() {
    return this.animation.iterationDuration;
  }
  get time() {
    return this.animation.time;
  }
  set time(t5) {
    this.animation.time = t5;
  }
  get speed() {
    return this.animation.speed;
  }
  get state() {
    return this.animation.state;
  }
  set speed(t5) {
    this.animation.speed = t5;
  }
  get startTime() {
    return this.animation.startTime;
  }
  attachTimeline(t5) {
    return this._animation ? this.stopTimeline = this.animation.attachTimeline(t5) : this.pendingTimeline = t5, () => this.stop();
  }
  play() {
    this.animation.play();
  }
  pause() {
    this.animation.pause();
  }
  complete() {
    this.animation.complete();
  }
  cancel() {
    this._animation && this.animation.cancel(), this.keyframeResolver?.cancel();
  }
};
function Tr(e28, t5, r2, o6 = 0, n30 = 1) {
  let i6 = Array.from(e28).sort((m, f3) => m.sortNodePosition(f3)).indexOf(t5), s = e28.size, a7 = (s - 1) * o6;
  return typeof r2 == "function" ? r2(i6, s) : n30 === 1 ? i6 * o6 : a7 - i6 * o6;
}
var Gn = 30;
var _s = (e28) => !isNaN(parseFloat(e28));
var Kn = { current: void 0 };
var To = class {
  constructor(t5, r2 = {}) {
    this.canTrackVelocity = null, this.events = {}, this.updateAndNotify = (o6) => {
      let n30 = L.now();
      if (this.updatedAt !== n30 && this.setPrevFrameValue(), this.prev = this.current, this.setCurrent(o6), this.current !== this.prev && (this.notifyChange(), this.dependents)) for (let i6 of this.dependents) i6.dirty();
    }, this.hasAnimated = false, this.setCurrent(t5), this.owner = r2.owner;
  }
  setCurrent(t5) {
    this.current = t5, this.updatedAt = L.now(), this.canTrackVelocity === null && t5 !== void 0 && (this.canTrackVelocity = _s(this.current));
  }
  setPrevFrameValue(t5 = this.current) {
    this.prevFrameValue = t5, this.prevUpdatedAt = this.updatedAt;
  }
  onChange(t5) {
    return ue(false, 'value.onChange(callback) is deprecated. Switch to value.on("change", callback).'), this.on("change", t5);
  }
  on(t5, r2) {
    var o6;
    return t5 === "change" ? this.onChangeSubscribe(r2) : ((o6 = this.events)[t5] || (o6[t5] = new be())).add(r2);
  }
  onChangeSubscribe(t5) {
    let { events: r2 } = this;
    return !r2.change && !this.changeSubscriber ? this.changeSubscriber = t5 : (r2.change || (r2.change = new be(), r2.change.add(this.changeSubscriber), this.changeSubscriber = void 0), r2.change.add(t5)), () => {
      this.changeSubscriber === t5 ? this.changeSubscriber = void 0 : r2.change?.remove(t5), this.stopIfUnobserved();
    };
  }
  stopIfUnobserved() {
    Y.read(() => {
      !this.changeSubscriber && !this.events.change?.getSize() && this.stop();
    });
  }
  clearListeners() {
    this.changeSubscriber = void 0;
    for (let t5 in this.events) this.events[t5].clear();
  }
  attach(t5, r2) {
    this.passiveEffect = t5, this.stopPassiveEffect = r2;
  }
  set(t5) {
    this.passiveEffect ? this.passiveEffect(t5, this.updateAndNotify) : this.updateAndNotify(t5);
  }
  setWithVelocity(t5, r2, o6) {
    this.set(r2), this.prev = void 0, this.prevFrameValue = t5, this.prevUpdatedAt = this.updatedAt - o6;
  }
  jump(t5, r2 = true) {
    this.updateAndNotify(t5), this.prev = t5, this.prevUpdatedAt = this.prevFrameValue = void 0, r2 && this.stop(), this.stopPassiveEffect && this.stopPassiveEffect();
  }
  dirty() {
    this.notifyChange();
  }
  notifyChange() {
    let { current: t5, changeSubscriber: r2 } = this;
    r2 ? r2(t5) : this.events.change?.notify(t5);
  }
  addDependent(t5) {
    this.dependents || (this.dependents = /* @__PURE__ */ new Set()), this.dependents.add(t5);
  }
  removeDependent(t5) {
    this.dependents && this.dependents.delete(t5);
  }
  get() {
    Kn.current && Kn.current.push(this);
    let t5 = this.animation?.liveValue?.();
    return t5 === void 0 ? this.current : t5;
  }
  getCurrent() {
    return this.current;
  }
  getPrevious() {
    return this.prev;
  }
  getVelocity() {
    let t5 = L.now();
    if (!this.canTrackVelocity || this.prevFrameValue === void 0 || t5 - this.updatedAt > Gn) return 0;
    let r2 = Math.min(this.updatedAt - this.prevUpdatedAt, Gn);
    return dt(parseFloat(this.current) - parseFloat(this.prevFrameValue), r2);
  }
  start(t5) {
    return this.stop(), new Promise((r2) => {
      this.hasAnimated = true;
      let o6 = false, n30;
      n30 = t5(() => {
        o6 = true, this.events.animationComplete?.notify(), this.animation === n30 && this.clearAnimation(), r2();
      }), o6 || (this.animation = n30), this.events.animationStart?.notify();
    });
  }
  stop() {
    this.animation && (this.animation.stop(), this.events.animationCancel && this.events.animationCancel.notify()), this.clearAnimation();
  }
  isAnimating() {
    return !!this.animation;
  }
  clearAnimation() {
    this.animation = void 0;
  }
  destroy() {
    this.dependents?.clear(), this.events.destroy?.notify(), this.clearListeners(), this.stop(), this.stopPassiveEffect && this.stopPassiveEffect();
  }
};
function Ke(e28, t5) {
  return new To(e28, t5);
}
function Mr(e28, t5) {
  if (e28?.inherit && t5) {
    let { inherit: r2, ...o6 } = e28;
    return { ...t5, ...o6 };
  }
  return e28;
}
function vr(e28, t5) {
  let r2 = e28?.[t5] ?? e28?.default ?? e28;
  return r2 !== e28 ? Mr(r2, e28) : r2;
}
var Us = { type: "spring", stiffness: 500, damping: 25, restSpeed: 10 };
var $s = (e28) => ({ type: "spring", stiffness: 550, damping: e28 === 0 ? 2 * Math.sqrt(550) : 30, restSpeed: 10 });
var Hs = { type: "keyframes", duration: 0.8 };
var Ys = { type: "keyframes", ease: [0.25, 0.1, 0.35, 1], duration: 0.3 };
var Wn = (e28, { keyframes: t5 }) => t5.length > 2 ? Hs : Q.has(e28) ? e28.startsWith("scale") ? $s(t5[1]) : Us : Ys;
var Zs = /* @__PURE__ */ new Set(["when", "delay", "delayChildren", "staggerChildren", "staggerDirection", "repeat", "repeatType", "repeatDelay", "from", "elapsed"]);
function jn(e28) {
  for (let t5 in e28) if (!Zs.has(t5)) return true;
  return false;
}
var zn = (e28, t5, r2, o6 = {}, n30, i6) => (s) => {
  let a7 = vr(o6, e28) || {}, l = a7.delay || o6.delay || 0, { elapsed: m = 0 } = o6;
  m = m - X(l);
  let f3 = { keyframes: Array.isArray(r2) ? r2 : [null, r2], ease: "easeOut", velocity: t5.getVelocity(), ...a7, delay: -m, onUpdate: (u) => {
    t5.set(u), a7.onUpdate && a7.onUpdate(u);
  }, onComplete: () => {
    s(), a7.onComplete && a7.onComplete();
  }, name: e28, motionValue: t5, element: i6 ? void 0 : n30, hasOnUpdate: !!a7.onUpdate };
  jn(a7) || Object.assign(f3, Wn(e28, f3)), f3.duration && (f3.duration = X(f3.duration)), f3.repeatDelay && (f3.repeatDelay = X(f3.repeatDelay)), f3.from !== void 0 && (f3.keyframes[0] = f3.from);
  let c = false;
  if ((f3.type === false || f3.duration === 0 && !f3.repeatDelay) && (Pt(f3), f3.delay === 0 && (c = true)), (U.instantAnimations || U.skipAnimations || n30?.shouldSkipAnimations || a7.skipAnimations) && (c = true, Pt(f3), f3.delay = 0), f3.allowFlatten = !a7.type && !a7.ease, c && !i6 && t5.get() !== void 0) {
    let u = de(f3.keyframes, a7);
    if (u !== void 0) {
      Y.update(() => {
        f3.onUpdate(u), f3.onComplete();
      });
      return;
    }
  }
  return a7.isSync ? new ae(f3) : new br(f3);
};
var qs = /^var\(--(?:([\w-]+)|([\w-]+), ?([a-zA-Z\d ()%#.,-]+))\)/u;
function Xs(e28) {
  let t5 = qs.exec(e28);
  if (!t5) return [,];
  let [, r2, o6, n30] = t5;
  return [`--${r2 ?? o6}`, n30];
}
var Js = 4;
function Mo(e28, t5, r2 = 1) {
  j(r2 <= Js, `Max CSS variable fallback depth detected in property "${e28}". This may indicate a circular fallback dependency.`, "max-css-var-depth");
  let [o6, n30] = Xs(e28);
  if (!o6) return;
  let i6 = window.getComputedStyle(t5).getPropertyValue(o6);
  if (i6) {
    let s = i6.trim();
    return Ee(s) ? parseFloat(s) : s;
  }
  return Ye(n30) ? Mo(n30, t5, r2 + 1) : n30;
}
function Qs(e28) {
  let t5 = [{}, {}];
  return e28?.values.forEach((r2, o6) => {
    t5[0][o6] = r2.get(), t5[1][o6] = r2.getVelocity();
  }), t5;
}
function Ft(e28, t5, r2, o6) {
  let n30 = (i6) => typeof i6 == "function" ? i6(r2 !== void 0 ? r2 : e28.custom, ...Qs(o6)) : i6;
  return t5 = n30(t5), typeof t5 == "string" && (t5 = e28.variants && e28.variants[t5]), n30(t5);
}
function re(e28, t5, r2) {
  return Ft(e28.getProps(), t5, r2, e28);
}
var Ar = (e28, t5) => t5 === "exit" ? e28.presenceContext?.custom : void 0;
var Cr = /* @__PURE__ */ new Set(["width", "height", "top", "left", "right", "bottom", ...J]);
var _n = (e28) => Array.isArray(e28);
function ea(e28, t5, r2) {
  e28.hasValue(t5) ? e28.getValue(t5).set(r2) : e28.addValue(t5, Ke(r2));
}
function ta(e28) {
  return _n(e28) ? e28[e28.length - 1] || 0 : e28;
}
function at(e28, t5) {
  let r2 = re(e28, t5), { transitionEnd: o6 = {}, transition: n30 = {}, ...i6 } = r2 || {};
  i6 = { ...i6, ...o6 };
  for (let s in i6) {
    let a7 = ta(i6[s]);
    ea(e28, s, a7);
  }
}
var G = (e28) => !!(e28 && e28.getVelocity);
function Un(e28) {
  return !!(G(e28) && e28.add);
}
function $n(e28, t5) {
  let r2 = e28.getValue("willChange");
  if (Un(r2)) return r2.add(t5);
  if (!r2 && U.WillChange) {
    let o6 = new U.WillChange("auto");
    e28.addValue("willChange", o6), o6.add(t5);
  }
}
function lt(e28) {
  return e28.replace(/([A-Z])/g, (t5) => `-${t5.toLowerCase()}`);
}
var Hn = "framerAppearId";
var Et = "data-" + lt(Hn);
function Yn(e28) {
  return e28.props[Et];
}
var ra = typeof window < "u";
function oa({ protectedKeys: e28, needsAnimating: t5 }, r2) {
  let o6 = r2 in e28 && !t5[r2];
  return t5[r2] = false, o6;
}
function wr(e28, t5, { delay: r2 = 0, transitionOverride: o6, type: n30 } = {}) {
  let { transition: i6, transitionEnd: s, ...a7 } = t5, l = e28.getDefaultTransition();
  i6 = i6 ? Mr(i6, l) : l;
  let m = i6?.reduceMotion, f3 = i6?.skipAnimations;
  o6 && (i6 = o6);
  let c = [], u = n30 && e28.animationState?.getState()[n30], h12 = i6?.path;
  h12 && h12.animateVisualElement(e28, a7, i6, r2, c);
  for (let p3 in a7) {
    let T = e28.getValue(p3, e28.latestValues[p3] ?? null), g15 = a7[p3];
    if (g15 === void 0 || u && oa(u, p3)) continue;
    let w41 = { delay: r2, ...vr(i6 || {}, p3) };
    f3 && (w41.skipAnimations = true);
    let P11 = T.get();
    if (P11 !== void 0 && !T.isAnimating() && !Array.isArray(g15) && g15 === P11 && !w41.velocity) {
      Y.update(() => T.set(g15));
      continue;
    }
    let F = false;
    if (ra && window.MotionHandoffAnimation) {
      let K = Yn(e28);
      if (K) {
        let x22 = window.MotionHandoffAnimation(K, p3, Y);
        x22 !== null && (w41.startTime = x22, F = true);
      }
    }
    $n(e28, p3);
    let M17 = m ?? e28.shouldReduceMotion;
    T.start(zn(p3, T, g15, M17 && Cr.has(p3) ? { type: false } : w41, e28, F));
    let N2 = T.animation;
    N2 && c.push(N2);
  }
  if (s) {
    let p3 = () => Y.update(() => {
      s && at(e28, s);
    });
    c.length ? Promise.all(c).then(p3) : p3();
  }
  return c;
}
function Pr(e28, t5, r2 = {}) {
  let o6 = re(e28, t5, Ar(e28, r2.type)), n30 = r2.transitionOverride || (o6?.transition ?? (e28.getDefaultTransition() || {})), i6 = () => Promise.all(o6 ? wr(e28, o6, r2) : []), s = (l = 0) => {
    let { variantChildren: m } = e28, { delayChildren: f3 = 0, staggerChildren: c, staggerDirection: u } = n30, h12 = [];
    return m?.forEach((p3) => {
      p3.notify("AnimationStart", t5), h12.push(Pr(p3, t5, { ...r2, delay: l + (typeof f3 == "function" ? 0 : f3) + Tr(m, p3, f3, c, u) }).then(() => p3.notify("AnimationComplete", t5)));
    }), Promise.all(h12);
  }, { when: a7 } = n30;
  return a7 ? a7 === "beforeChildren" ? i6().then(() => s()) : s().then(i6) : Promise.all([i6(), s(r2.delay)]);
}
function Rt(e28, t5, r2 = {}) {
  return e28.notify("AnimationStart", t5), (Array.isArray(t5) ? Promise.all(t5.map((n30) => Pr(e28, n30, r2))) : typeof t5 == "string" ? Pr(e28, t5, r2) : Promise.all(wr(e28, re(e28, t5, r2.custom), r2))).then(() => {
    e28.notify("AnimationComplete", t5);
  });
}
var Zn = { test: (e28) => e28 === "auto", parse: (e28) => e28 };
var qn = (e28) => (t5) => t5.test(e28);
var na = [fe, b, Me, ie, _o, zo, Zn];
var vo = (e28) => na.find(qn(e28));
function Xn(e28) {
  return typeof e28 == "number" ? e28 === 0 : e28 !== null ? e28 === "none" || e28 === "0" || Re(e28) : true;
}
var ia = /* @__PURE__ */ new Set(["auto", "none", "0"]);
function Jn(e28, t5, r2) {
  let o6 = 0, n30;
  for (; o6 < e28.length && !n30; ) {
    let i6 = e28[o6];
    typeof i6 == "string" && !ia.has(i6) && Xo(i6) && (n30 = e28[o6]), o6++;
  }
  if (n30 && r2) for (let i6 of t5) e28[i6] !== n30 && (e28[i6] = ot(r2, n30));
}
var Dr = class extends we {
  constructor(t5, r2, o6, n30, i6) {
    super(t5, r2, o6, n30, i6, true);
  }
  scheduleResolve() {
    if (this.canReadNow() && (this.readKeyframes(), !this.needsMeasurement)) return this.complete();
    super.scheduleResolve();
  }
  canReadNow() {
    let { unresolvedKeyframes: t5, element: r2, motionValue: o6 } = this, n30 = t5[0] ?? o6?.get();
    if (!r2?.current || n30 === void 0) return false;
    for (let i6 = 0; i6 < t5.length; i6++) if (er(i6 ? t5[i6] : n30)) return false;
    return true;
  }
  readKeyframes() {
    let { unresolvedKeyframes: t5, element: r2, name: o6 } = this;
    if (!r2 || !r2.current) return;
    super.readKeyframes();
    for (let f3 = 0; f3 < t5.length; f3++) {
      let c = t5[f3];
      if (typeof c == "string" && (c = c.trim(), Ye(c))) {
        let u = Mo(c, r2.current);
        u !== void 0 && (t5[f3] = u), f3 === t5.length - 1 && (this.finalKeyframe = c);
      }
    }
    if (this.resolveNoneKeyframes(), !Cr.has(o6) || t5.length !== 2) return;
    let [n30, i6] = t5;
    if (typeof n30 == "number" && typeof i6 == "number") return;
    let s = vo(n30), a7 = vo(i6), l = er(n30), m = er(i6);
    if (l !== m && Ce[o6]) {
      this.needsMeasurement = true;
      return;
    }
    if (s !== a7) if (fo(s) && fo(a7)) for (let f3 = 0; f3 < t5.length; f3++) {
      let c = t5[f3];
      typeof c == "string" && (t5[f3] = parseFloat(c));
    }
    else Ce[o6] && (this.needsMeasurement = true);
  }
  resolveNoneKeyframes() {
    let { unresolvedKeyframes: t5, name: r2 } = this, o6 = [];
    for (let n30 = 0; n30 < t5.length; n30++) (t5[n30] === null || Xn(t5[n30])) && o6.push(n30);
    o6.length && Jn(t5, o6, r2);
  }
  measure() {
    let { element: t5, name: r2 } = this;
    return Ce[r2](window.getComputedStyle(t5.current), () => t5.measureViewportBox());
  }
  measureInitialState() {
    let { element: t5, unresolvedKeyframes: r2, name: o6 } = this;
    if (!t5 || !t5.current) return;
    o6 === "height" && (this.suspendedScrollY = window.pageYOffset), this.measuredOrigin = this.measure(), r2[0] = this.measuredOrigin;
    let n30 = r2[r2.length - 1];
    n30 !== void 0 && this.motionValue?.jump(n30, false);
  }
  measureEndState() {
    let { element: t5, unresolvedKeyframes: r2 } = this;
    if (!t5 || !t5.current) return;
    this.motionValue?.jump(this.measuredOrigin, false);
    let o6 = r2.length - 1, n30 = r2[o6];
    r2[o6] = this.measure(), n30 !== null && this.finalKeyframe === void 0 && (this.finalKeyframe = n30), this.removedTransforms?.length && this.removedTransforms.forEach(([i6, s]) => {
      t5.getValue(i6).set(s);
    }), this.resolveNoneKeyframes();
  }
};
function We(e28, t5, r2) {
  let { style: o6, vars: n30, transformOrigin: i6 } = e28, s = false, a7 = false;
  for (let l in t5) {
    let m = t5[l];
    if (Q.has(l)) {
      s = true;
      continue;
    } else if (Qt(l)) {
      n30[l] = m;
      continue;
    } else {
      let f3 = Le(m, he[l]);
      l.startsWith("origin") ? (a7 = true, i6[l] = f3) : o6[l] = f3;
    }
  }
  if (t5.transform || (s || r2 ? o6.transform = yr(t5, e28.transform, r2) : o6.transform && (o6.transform = "none")), a7) {
    let { originX: l = "50%", originY: m = "50%", originZ: f3 = 0 } = i6;
    o6.transformOrigin = `${l} ${m} ${f3}`;
  }
}
var sa = { offset: "stroke-dashoffset", array: "stroke-dasharray" };
var aa = { offset: "strokeDashoffset", array: "strokeDasharray" };
function Qn(e28, t5, r2 = 1, o6 = 0, n30 = true) {
  e28.pathLength = 1;
  let i6 = n30 ? sa : aa;
  e28[i6.offset] = `${-o6}`, e28[i6.array] = `${t5} ${r2}`;
}
var Ao = ["transform", "opacity", "clipPath", "filter", "offsetDistance", "offsetPath", "offsetRotate", "offsetAnchor"];
function It(e28, { attrX: t5, attrY: r2, attrScale: o6, pathLength: n30, pathSpacing: i6 = 1, pathOffset: s = 0, ...a7 }, l, m, f3) {
  if (We(e28, a7, m), l) {
    e28.style.viewBox && (e28.attrs.viewBox = e28.style.viewBox);
    return;
  }
  e28.attrs = e28.style, e28.style = {};
  let { attrs: c, style: u } = e28;
  for (let h12 of Ao) c[h12] !== void 0 && (u[h12] = c[h12], delete c[h12]);
  (u.transform || c.transformOrigin) && (u.transformOrigin = c.transformOrigin ?? "50% 50%", delete c.transformOrigin), u.transform && (u.transformBox = f3?.transformBox ?? "fill-box", delete c.transformBox), t5 !== void 0 && (c.x = t5), r2 !== void 0 && (c.y = r2), o6 !== void 0 && (c.scale = o6), n30 !== void 0 && Qn(c, n30, i6, s, false);
}
function ei({ top: e28, left: t5, right: r2, bottom: o6 }) {
  return { x: { min: t5, max: r2 }, y: { min: e28, max: o6 } };
}
function ti(e28, t5) {
  if (!t5) return e28;
  let r2 = t5({ x: e28.left, y: e28.top }), o6 = t5({ x: e28.right, y: e28.bottom });
  return { top: r2.y, left: r2.x, bottom: o6.y, right: o6.x };
}
function ri(e28, t5) {
  return ei(ti(e28.getBoundingClientRect(), t5));
}
var { schedule: oi, cancel: fg } = nr(queueMicrotask, false);
var ni = () => ({ min: 0, max: 0 });
var Fr = () => ({ x: ni(), y: ni() });
var ii = /* @__PURE__ */ new WeakMap();
function xe(e28) {
  return e28 !== null && typeof e28 == "object" && typeof e28.start == "function";
}
function ye(e28) {
  return typeof e28 == "string" || Array.isArray(e28);
}
var Er = ["animate", "whileInView", "whileFocus", "whileHover", "whileTap", "whileDrag", "exit"];
var Co = ["initial", ...Er];
function Pe(e28) {
  if (xe(e28.animate)) return true;
  for (let t5 = 0; t5 < Co.length; t5++) if (ye(e28[Co[t5]])) return true;
  return false;
}
function Ot(e28) {
  return !!(Pe(e28) || e28.variants);
}
function si(e28, t5, r2) {
  for (let o6 in t5) {
    let n30 = t5[o6], i6 = r2[o6];
    if (G(n30)) e28.addValue(o6, n30);
    else if (G(i6)) e28.addValue(o6, Ke(n30, { owner: e28 }));
    else if (i6 !== n30) if (e28.hasValue(o6)) {
      let s = e28.getValue(o6);
      s.liveStyle === true ? s.jump(n30) : s.hasAnimated || s.set(n30);
    } else {
      let s = e28.getStaticValue(o6);
      e28.addValue(o6, Ke(s !== void 0 ? s : n30, { owner: e28 }));
    }
  }
  for (let o6 in r2) t5[o6] === void 0 && e28.removeValue(o6);
  return t5;
}
var De = { current: null };
var je = { current: false };
var la = typeof window < "u";
function kt() {
  if (je.current = true, !!la) if (window.matchMedia) {
    let e28 = window.matchMedia("(prefers-reduced-motion)"), t5 = () => De.current = e28.matches;
    e28.addEventListener("change", t5), t5();
  } else De.current = false;
}
var ai = ["AnimationStart", "AnimationComplete", "Update", "BeforeLayoutMeasure", "LayoutMeasure", "LayoutAnimationStart", "LayoutAnimationComplete"];
var Rr = {};
function Nt(e28) {
  Rr = e28;
}
function wo() {
  return Rr;
}
var Bt = class {
  scrapeMotionValuesFromProps(t5, r2, o6) {
    return {};
  }
  constructor({ parent: t5, props: r2, presenceContext: o6, reducedMotionConfig: n30, skipAnimations: i6, blockInitialAnimation: s, visualState: a7 }, l = {}) {
    this.current = null, this.children = /* @__PURE__ */ new Set(), this.isVariantNode = false, this.isControllingVariants = false, this.shouldReduceMotion = null, this.shouldSkipAnimations = false, this.values = /* @__PURE__ */ new Map(), this.KeyframeResolver = we, this.features = {}, this.valueSubscriptions = /* @__PURE__ */ new Map(), this.prevMotionValues = {}, this.hasBeenMounted = false, this.events = {}, this.propEventSubscriptions = {}, this.notifyUpdate = () => this.notify("Update", this.latestValues), this.render = () => {
      this.current && (this.triggerBuild(), this.renderInstance(this.current, this.renderState, this.props.style, this.projection));
    }, this.renderScheduledAt = 0, this.scheduleRender = () => {
      let h12 = L.now();
      this.renderScheduledAt < h12 && (this.renderScheduledAt = h12, Y.render(this.render, false, true));
    };
    let { latestValues: m, renderState: f3 } = a7;
    this.latestValues = m, this.baseTarget = { ...m }, this.initialValues = r2.initial ? { ...m } : {}, this.renderState = f3, this.parent = t5, this.props = r2, this.presenceContext = o6, this.depth = t5 ? t5.depth + 1 : 0, this.reducedMotionConfig = n30, this.skipAnimationsConfig = i6, this.options = l, this.blockInitialAnimation = !!s, this.isControllingVariants = Pe(r2), this.isVariantNode = Ot(r2), this.isVariantNode && (this.variantChildren = /* @__PURE__ */ new Set()), this.manuallyAnimateOnMount = !!(t5 && t5.current);
    let { willChange: c, ...u } = this.scrapeMotionValuesFromProps(r2, {}, this);
    for (let h12 in u) {
      let p3 = u[h12];
      m[h12] !== void 0 && G(p3) && p3.set(m[h12]);
    }
  }
  mount(t5) {
    if (this.hasBeenMounted) for (let r2 in this.initialValues) this.values.get(r2)?.jump(this.initialValues[r2]), this.latestValues[r2] = this.initialValues[r2];
    if (this.current = t5, ii.set(t5, this), this.projection && !this.projection.instance && this.projection.mount(t5), this.isVariantNode && !this.isControllingVariants) {
      let r2 = this;
      do
        r2 = r2.props.inherit !== false && r2.parent;
      while (r2 && !r2.isVariantNode);
      if (r2) {
        let { variantChildren: o6 } = r2;
        o6.add(this), this.removeFromVariantTree = () => o6.delete(this);
      }
    }
    this.values.forEach((r2, o6) => this.bindToMotionValue(o6, r2)), this.reducedMotionConfig === "never" ? this.shouldReduceMotion = false : this.reducedMotionConfig === "always" ? this.shouldReduceMotion = true : (je.current || kt(), this.shouldReduceMotion = De.current), ue(this.shouldReduceMotion !== true, "You have Reduced Motion enabled on your device. Animations may not appear as expected.", "reduced-motion-disabled"), this.shouldSkipAnimations = this.skipAnimationsConfig ?? false, this.parent?.addChild(this), this.update(this.props, this.presenceContext), this.hasBeenMounted = true;
  }
  unmount() {
    this.projection && this.projection.unmount(), Mt(this.notifyUpdate), Mt(this.render), this.valueSubscriptions.forEach((t5) => t5()), this.valueSubscriptions.clear(), this.removeFromVariantTree && this.removeFromVariantTree(), this.parent?.removeChild(this);
    for (let t5 in this.events) this.events[t5].clear();
    for (let t5 in this.features) {
      let r2 = this.features[t5];
      r2 && (r2.unmount(), r2.isMounted = false);
    }
    this.current = null;
  }
  addChild(t5) {
    this.children.add(t5), this.enteringChildren ?? (this.enteringChildren = /* @__PURE__ */ new Set()), this.enteringChildren.add(t5);
  }
  removeChild(t5) {
    this.children.delete(t5), this.enteringChildren && this.enteringChildren.delete(t5);
  }
  bindToMotionValue(t5, r2) {
    if (this.valueSubscriptions.has(t5) && this.valueSubscriptions.get(t5)(), r2.accelerate && Dt.has(t5) && this.current instanceof HTMLElement) {
      let { factory: s, keyframes: a7, times: l, ease: m, duration: f3 } = r2.accelerate, c = new it({ element: this.current, name: t5, keyframes: a7, times: l, ease: m, duration: X(f3) }), u = s(c);
      this.valueSubscriptions.set(t5, () => {
        u(), c.cancel();
      });
      return;
    }
    let o6 = Q.has(t5);
    o6 && this.onBindTransform && this.onBindTransform();
    let n30 = r2.on("change", (s) => {
      this.latestValues[t5] = s, this.props.onUpdate && Y.preRender(this.notifyUpdate), o6 && (this.projection && (this.projection.isTransformDirty = true), Ge.get(this.current)?.check()), this.scheduleRender();
    }), i6;
    typeof window < "u" && window.MotionCheckAppearSync && (i6 = window.MotionCheckAppearSync(this, t5, r2)), this.valueSubscriptions.set(t5, () => {
      n30(), i6 && i6();
    });
  }
  sortNodePosition(t5) {
    return !this.current || !t5.current || !this.sortInstanceNodePosition || this.type !== t5.type ? 0 : this.sortInstanceNodePosition(this.current, t5.current);
  }
  updateFeatures() {
    let t5 = "animation";
    for (t5 in Rr) {
      let r2 = Rr[t5];
      if (!r2) continue;
      let { isEnabled: o6, Feature: n30 } = r2;
      if (!this.features[t5] && n30 && o6(this.props) && (this.features[t5] = new n30(this)), this.features[t5]) {
        let i6 = this.features[t5];
        i6.isMounted ? i6.update() : (i6.mount(), i6.isMounted = true);
      }
    }
  }
  triggerBuild() {
    this.build(this.renderState, this.latestValues, this.props);
  }
  measureViewportBox() {
    return this.current ? this.measureInstanceViewportBox(this.current, this.props) : Fr();
  }
  getStaticValue(t5) {
    return this.latestValues[t5];
  }
  setStaticValue(t5, r2) {
    this.latestValues[t5] = r2;
  }
  update(t5, r2) {
    let { transformTemplate: o6, onUpdate: n30 } = this.props;
    (t5.transformTemplate || o6) && this.scheduleRender(), (t5.transformTemplate && !o6 || t5.onUpdate && !n30) && Ge.get(this.current)?.demote(), this.prevProps = this.props, this.props = t5, this.prevPresenceContext = this.presenceContext, this.presenceContext = r2;
    for (let i6 = 0; i6 < ai.length; i6++) {
      let s = ai[i6];
      this.propEventSubscriptions[s] && (this.propEventSubscriptions[s](), delete this.propEventSubscriptions[s]);
      let a7 = "on" + s, l = t5[a7];
      l && (this.propEventSubscriptions[s] = this.on(s, l));
    }
    this.prevMotionValues = si(this, this.scrapeMotionValuesFromProps(t5, this.prevProps || {}, this), this.prevMotionValues), this.handleChildMotionValue && this.handleChildMotionValue();
  }
  getProps() {
    return this.props;
  }
  getVariant(t5) {
    return this.props.variants ? this.props.variants[t5] : void 0;
  }
  getDefaultTransition() {
    return this.props.transition;
  }
  getTransformPagePoint() {
    return this.props.transformPagePoint;
  }
  addValue(t5, r2) {
    let o6 = this.values.get(t5);
    if (r2 !== o6) {
      o6 && this.removeValue(t5), this.bindToMotionValue(t5, r2), this.values.set(t5, r2);
      let n30 = r2.get();
      n30 !== void 0 && (this.latestValues[t5] = n30);
    }
  }
  removeValue(t5) {
    this.values.delete(t5);
    let r2 = this.valueSubscriptions.get(t5);
    r2 && (r2(), this.valueSubscriptions.delete(t5)), delete this.latestValues[t5], this.removeValueFromRenderState(t5, this.renderState);
  }
  hasValue(t5) {
    return this.values.has(t5);
  }
  getValue(t5, r2) {
    if (this.props.values && this.props.values[t5]) return this.props.values[t5];
    let o6 = this.values.get(t5);
    return o6 === void 0 && r2 !== void 0 && (o6 = Ke(r2 ?? this.getDefaultValue?.(t5), { owner: this }), this.addValue(t5, o6)), o6;
  }
  readValue(t5, r2) {
    let o6 = this.latestValues[t5] !== void 0 || !this.current ? this.latestValues[t5] : this.getBaseTargetFromProps(this.props, t5) ?? this.readValueFromInstance(this.current, t5, this.options);
    return o6 != null && (typeof o6 == "string" && (Ee(o6) || Re(o6)) ? o6 = parseFloat(o6) : typeof o6 != "number" && !H.test(o6) && H.test(r2) && (o6 = ot(t5, r2)), this.setBaseTarget(t5, G(o6) ? o6.get() : o6)), G(o6) ? o6.get() : o6;
  }
  setBaseTarget(t5, r2) {
    this.baseTarget[t5] = r2;
  }
  on(t5, r2) {
    return this.events[t5] || (this.events[t5] = new be()), this.events[t5].add(r2);
  }
  notify(t5, ...r2) {
    this.events[t5] && this.events[t5].notify(...r2);
  }
  scheduleRenderMicrotask() {
    oi.render(this.render);
  }
};
var mt = class extends Bt {
  constructor() {
    super(...arguments), this.KeyframeResolver = Dr;
  }
  sortInstanceNodePosition(t5, r2) {
    return t5.compareDocumentPosition(r2) & 2 ? 1 : -1;
  }
  getBaseTargetFromProps(t5, r2) {
    let o6 = t5.style;
    return o6 ? o6[r2] : void 0;
  }
  removeValueFromRenderState(t5, { vars: r2, style: o6 }) {
    delete r2[t5], delete o6[t5];
  }
  handleChildMotionValue() {
    this.childSubscription && (this.childSubscription(), delete this.childSubscription);
    let { children: t5 } = this.props;
    G(t5) && (this.childSubscription = t5.on("change", (r2) => {
      this.current && (this.current.textContent = `${r2}`);
    }));
  }
};
var ze = class {
  constructor(t5) {
    this.isMounted = false, this.node = t5;
  }
  update() {
  }
};
function Ir(e28, { style: t5, vars: r2 }, o6, n30) {
  let i6 = e28.style, s;
  for (s in t5) i6[s] = t5[s];
  n30?.applyProjectionStyles(i6, o6);
  for (s in r2) i6.setProperty(s, r2[s]);
}
var li = {};
function Lt(e28, { layout: t5, layoutId: r2 }) {
  return Q.has(e28) || e28.startsWith("origin") || (t5 || r2 !== void 0) && (!!li[e28] || e28 === "opacity");
}
function _e(e28, t5, r2) {
  let o6 = e28.style, n30 = t5?.style, i6 = {};
  if (!o6) return i6;
  for (let s in o6) (G(o6[s]) || n30 && G(n30[s]) || Lt(s, e28) || r2?.getValue(s)?.liveStyle !== void 0) && (i6[s] = o6[s]);
  return i6;
}
function ma(e28) {
  return window.getComputedStyle(e28);
}
var Gt = class extends mt {
  constructor() {
    super(...arguments), this.type = "html", this.renderInstance = Ir;
  }
  mount(t5) {
    j(!!t5.style, "motion.create() components must forward their ref to a HTML or SVG element", "custom-component-ref"), super.mount(t5);
  }
  readValueFromInstance(t5, r2) {
    if (Q.has(r2)) return this.projection?.isProjecting ? Be(r2) : Vn(t5, r2);
    {
      let o6 = ma(t5), n30 = (Qt(r2) ? o6.getPropertyValue(r2) : o6[r2]) || 0;
      return typeof n30 == "string" ? n30.trim() : n30;
    }
  }
  measureInstanceViewportBox(t5, { transformPagePoint: r2 }) {
    return ri(t5, r2);
  }
  build(t5, r2, o6) {
    We(t5, r2, o6.transformTemplate);
  }
  scrapeMotionValuesFromProps(t5, r2, o6) {
    return _e(t5, r2, o6);
  }
};
var Or = /* @__PURE__ */ new Set(["baseFrequency", "diffuseConstant", "kernelMatrix", "kernelUnitLength", "keySplines", "keyTimes", "limitingConeAngle", "markerHeight", "markerWidth", "numOctaves", "targetX", "targetY", "surfaceScale", "specularConstant", "specularExponent", "stdDeviation", "tableValues", "viewBox", "gradientTransform", "pathLength", "startOffset", "textLength", "lengthAdjust"]);
var Kt = (e28) => typeof e28 == "string" && e28.toLowerCase() === "svg";
function mi(e28, t5, r2, o6) {
  Ir(e28, t5, void 0, o6);
  for (let n30 in t5.attrs) e28.setAttribute(Or.has(n30) ? n30 : lt(n30), t5.attrs[n30]);
}
function Wt(e28, t5, r2) {
  let o6 = _e(e28, t5, r2);
  for (let n30 in e28) if (n30 !== "children" && (G(e28[n30]) || G(t5[n30]))) {
    let i6 = J.indexOf(n30) !== -1 ? "attr" + n30.charAt(0).toUpperCase() + n30.substring(1) : n30;
    o6[i6] = e28[n30];
  }
  return o6;
}
var jt = class extends mt {
  constructor() {
    super(...arguments), this.type = "svg", this.isSVGTag = false, this.measureInstanceViewportBox = Fr;
  }
  getBaseTargetFromProps(t5, r2) {
    return Q.has(r2) ? super.getBaseTargetFromProps(t5, r2) ?? Be(r2) : t5[r2];
  }
  getDefaultValue(t5) {
    return Q.has(t5) ? this.latestValues[t5] ?? Be(t5) : void 0;
  }
  readValueFromInstance(t5, r2) {
    if (Q.has(r2)) {
      let o6 = ur(r2);
      return o6 && o6.default || 0;
    }
    if (Ao.includes(r2)) {
      let n30 = getComputedStyle(t5)[r2];
      if (typeof n30 == "string" && n30) return n30.trim();
    }
    return r2 = Or.has(r2) ? r2 : lt(r2), t5.getAttribute(r2);
  }
  scrapeMotionValuesFromProps(t5, r2, o6) {
    return Wt(t5, r2, o6);
  }
  build(t5, r2, o6) {
    It(t5, r2, this.isSVGTag, o6.transformTemplate, o6.style);
  }
  renderInstance(t5, r2, o6, n30) {
    mi(t5, r2, o6, n30);
  }
  mount(t5) {
    this.isSVGTag = Kt(t5.tagName), super.mount(t5);
  }
};
function Po(e28, t5) {
  if (!Array.isArray(t5)) return false;
  let r2 = t5.length;
  if (r2 !== e28.length) return false;
  for (let o6 = 0; o6 < r2; o6++) if (t5[o6] !== e28[o6]) return false;
  return true;
}
var fa = [...Er].reverse();
function Do(e28) {
  let t5 = (a7) => Promise.all(a7.map(({ animation: l, options: m }) => Rt(e28, l, m))), r2 = fi(), o6 = true, n30 = false;
  function i6(a7) {
    let { props: l, parent: m, manuallyAnimateOnMount: f3 } = e28, c = o6 || n30, u = [], h12 = /* @__PURE__ */ new Set(), p3 = {}, T = 1 / 0, g15 = e28;
    do
      g15 = g15.props.inherit !== false && g15.parent;
    while (g15 && !g15.isControllingVariants);
    if (fa.forEach((P11, F) => {
      let M17 = r2[P11], N2 = l[P11], K = g15 && g15.props[P11], x22 = N2 !== void 0 ? N2 : ye(K) || K === false ? K : void 0, v6 = ye(x22), z = P11 === a7 ? M17.isActive : null;
      z === false && (T = F);
      let O4 = v6 && N2 === void 0 && !(c && f3);
      if (M17.protectedKeys = { ...p3 }, !M17.isActive && z === null || !x22 && !M17.prevProp || xe(x22) || typeof x22 == "boolean") return;
      if (P11 === "exit" && M17.isActive && z !== true) {
        p3 = { ...p3, ...M17.prevResolvedValues };
        return;
      }
      let y22 = ci(M17.prevProp, x22), d = y22 || v6 && (z && !O4 || F > T), S9 = false, V6 = Array.isArray(x22) ? x22 : [x22], A7 = {};
      if (z !== false) for (let E68 of V6) {
        let { transition: k18, transitionEnd: C6, ...D30 } = re(e28, E68, Ar(e28, P11)) || {};
        A7 = { ...A7, ...D30, ...C6 };
      }
      let { prevResolvedValues: R2 } = M17;
      for (let E68 in { ...R2, ...A7 }) {
        if (E68 in p3) continue;
        let k18 = A7[E68], C6 = R2[E68], D30 = Array.isArray(k18) && Array.isArray(C6) ? !Po(k18, C6) || y22 : k18 !== C6;
        if (D30 && k18 == null) h12.add(E68);
        else if (D30 || k18 !== void 0 && h12.has(E68)) {
          d = true, h12.delete(E68) && (S9 = true), M17.needsAnimating[E68] = true;
          let B4 = e28.getValue(E68);
          B4 && (B4.liveStyle = false);
        } else M17.protectedKeys[E68] = true;
      }
      if (M17.prevProp = x22, M17.prevResolvedValues = A7, M17.isActive && (p3 = { ...p3, ...A7 }), d && (!(O4 && y22) || S9)) for (let E68 of V6) {
        let k18 = { type: P11 };
        if (typeof E68 == "string" && c && f3 && m?.enteringChildren) {
          let C6 = re(m, E68)?.transition?.delayChildren;
          k18.delay = Tr(m.enteringChildren, e28, C6);
        }
        u.push({ animation: E68, options: k18 });
      }
    }), h12.size) {
      let { initial: P11 } = l, F = {}, M17 = typeof P11 != "boolean" && re(e28, Array.isArray(P11) ? P11[0] : P11, e28.presenceContext?.custom);
      M17 && M17.transition && (F.transition = M17.transition), h12.forEach((N2) => {
        let K = e28.getValue(N2);
        K && (K.liveStyle = true);
        let x22 = M17 && !Array.isArray(P11) ? M17[N2] : void 0, v6 = e28.getBaseTargetFromProps(l, N2);
        F[N2] = (x22 !== void 0 ? x22 : v6 !== void 0 && !G(v6) ? v6 : e28.initialValues[N2] === void 0 ? e28.baseTarget[N2] : void 0) ?? null, F[N2] === null && e28.initialValues[N2] !== void 0 && (delete e28.initialValues[N2], K?.stop(), e28.baseTarget[N2] = K?.get());
      }), u.push({ animation: F });
    }
    let w41 = c && e28.blockInitialAnimation || o6 && !f3 && (l.initial === false || l.initial === l.animate);
    return o6 = n30 = false, !w41 && u.length ? t5(u) : Promise.resolve();
  }
  function s(a7, l) {
    if (r2[a7].isActive === l) return Promise.resolve();
    e28.variantChildren?.forEach((f3) => f3.animationState?.setActive(a7, l)), r2[a7].isActive = l;
    let m = i6(a7);
    for (let f3 in r2) r2[f3].protectedKeys = {};
    return m;
  }
  return { animateChanges: i6, setActive: s, setAnimateFunction: (a7) => {
    t5 = a7(e28);
  }, getState: () => r2, reset: () => {
    r2 = fi(), n30 = true;
  } };
}
function ci(e28, t5) {
  return typeof t5 == "string" ? t5 !== e28 : Array.isArray(t5) ? !Po(t5, e28) : false;
}
function fi() {
  let e28 = {};
  for (let t5 of Er) e28[t5] = { isActive: t5 === "animate", protectedKeys: {}, needsAnimating: {}, prevResolvedValues: {} };
  return e28;
}
function Fo(e28) {
  return G(e28) ? e28.get() : e28;
}
var ui = { animation: ["animate", "variants", "whileHover", "whileTap", "exit", "whileInView", "whileFocus", "whileDrag"], exit: ["exit"], drag: ["drag", "dragControls"], focus: ["whileFocus"], hover: ["whileHover", "onHoverStart", "onHoverEnd"], tap: ["whileTap", "onTap", "onTapStart", "onTapCancel"], pan: ["onPan", "onPanStart", "onPanSessionStart", "onPanEnd"], inView: ["whileInView", "onViewportEnter", "onViewportLeave"], layout: ["layout", "layoutId"] };
var pi = false;
function ca() {
  if (pi) return;
  let e28 = {};
  for (let t5 in ui) e28[t5] = { isEnabled: (r2) => ui[t5].some((o6) => !!r2[o6]) };
  Nt(e28), pi = true;
}
function kr() {
  return ca(), wo();
}
function zt(e28) {
  let t5 = kr();
  for (let r2 in e28) t5[r2] = { ...t5[r2], ...e28[r2] };
  Nt(t5);
}
function ga({ children: e28, features: t5, strict: r2 = false }) {
  let [, o6] = pa(!Eo(t5)), n30 = da(void 0);
  if (!Eo(t5)) {
    let { renderer: i6, ...s } = t5;
    n30.current = i6, zt(s);
  }
  return ha(() => {
    Eo(t5) && t5().then(({ renderer: i6, ...s }) => {
      zt(s), n30.current = i6, o6(true);
    });
  }, []), ua(Ue.Provider, { value: { renderer: n30.current, strict: r2 }, children: e28 });
}
function Eo(e28) {
  return typeof e28 == "function";
}
var Br = class extends ze {
  constructor(t5) {
    super(t5), t5.animationState || (t5.animationState = Do(t5));
  }
  updateAnimationControlsSubscription() {
    let { animate: t5 } = this.node.getProps();
    xe(t5) && (this.unmountControls = t5.subscribe(this.node));
  }
  mount() {
    this.updateAnimationControlsSubscription();
  }
  update() {
    let { animate: t5 } = this.node.getProps(), { animate: r2 } = this.node.prevProps || {};
    t5 !== r2 && this.updateAnimationControlsSubscription();
  }
  unmount() {
    this.node.animationState.reset(), this.unmountControls?.();
  }
};
var xa = 0;
var Nr = class extends ze {
  constructor() {
    super(...arguments), this.id = xa++;
  }
  update() {
    let { presenceContext: t5, prevPresenceContext: r2, animationState: o6 } = this.node;
    if (!t5 || !o6) return;
    let { isPresent: n30, onExitComplete: i6 } = t5, s = r2?.isPresent;
    if (n30 === s) return;
    if (n30 && s === false) {
      if (this.exit === true) {
        let { initial: l } = this.node.getProps();
        if (l && !Array.isArray(l)) {
          let { transition: m, transitionEnd: f3, ...c } = re(this.node, l) || {};
          for (let u in c) this.node.getValue(u)?.jump(c[u]);
        }
        this.node.blockInitialAnimation = false, o6.reset(), o6.animateChanges();
      } else o6.setActive("exit", false);
      this.exit = void 0;
      return;
    }
    let a7 = this.exit = o6.setActive("exit", !n30);
    i6 && !n30 && a7.then(() => {
      this.exit === a7 && (this.exit = true, i6(this.id));
    });
  }
  mount() {
    let { register: t5, onExitComplete: r2 } = this.node.presenceContext || {};
    r2 && r2(this.id), t5 && (this.unmount = t5(this.id));
  }
  unmount() {
  }
};
var di = { animation: { Feature: Br }, exit: { Feature: Nr } };
var hi = ["animate", "circle", "defs", "desc", "ellipse", "g", "image", "line", "filter", "marker", "mask", "metadata", "path", "pattern", "polygon", "polyline", "rect", "stop", "switch", "symbol", "svg", "text", "tspan", "use", "view"];
function ft(e28) {
  return typeof e28 != "string" || e28.includes("-") ? false : !!(hi.indexOf(e28) > -1 || /[A-Z]/u.test(e28));
}
var gi = (e28, t5) => t5.isSVG ?? ft(e28) ? new jt(t5) : new Gt(t5, { allowProjection: e28 !== ya });
var Va = { renderer: gi, ...di };
function ba() {
  !je.current && kt();
  let [e28] = Sa(De.current);
  return ue(e28 !== true, "You have Reduced Motion enabled on your device. Animations may not appear as expected.", "reduced-motion-disabled"), e28;
}
function Lr(e28) {
  let t5 = Ta(null);
  return t5.current === null && (t5.current = e28()), t5.current;
}
var xi = typeof window < "u";
var _t = xi ? Ma : va;
function Aa(e28) {
  e28.values.forEach((t5) => t5.stop());
}
function Ro(e28, t5) {
  [...t5].reverse().forEach((o6) => {
    let n30 = e28.getVariant(o6);
    n30 && at(e28, n30), e28.variantChildren && e28.variantChildren.forEach((i6) => {
      Ro(i6, t5);
    });
  });
}
function Ca(e28, t5) {
  if (Array.isArray(t5)) return Ro(e28, t5);
  if (typeof t5 == "string") return Ro(e28, [t5]);
  at(e28, t5);
}
function yi() {
  let e28 = false, t5 = /* @__PURE__ */ new Set(), r2 = { subscribe(o6) {
    return t5.add(o6), () => {
      t5.delete(o6);
    };
  }, start(o6, n30) {
    j(e28, "controls.start() should only be called after a component has mounted. Consider calling within a useEffect hook.");
    let i6 = [];
    return t5.forEach((s) => {
      i6.push(Rt(s, o6, { transitionOverride: n30 }));
    }), Promise.all(i6);
  }, set(o6) {
    return j(e28, "controls.set() should only be called after a component has mounted. Consider calling within a useEffect hook."), t5.forEach((n30) => {
      Ca(n30, o6);
    });
  }, stop() {
    t5.forEach((o6) => {
      Aa(o6);
    });
  }, mount() {
    return e28 = true, () => {
      e28 = false, r2.stop();
    };
  } };
  return r2;
}
function Vi() {
  let e28 = Lr(yi);
  return _t(e28.mount, []), e28;
}
var wa = Vi;
var Si = Pa({});
var Gr = Da(null);
var Kr = Fa({ transformPagePoint: (e28) => e28, isStatic: false, reducedMotion: "never" });
var Fe = Ea({});
function bi(e28, t5) {
  if (Pe(e28)) {
    let { initial: r2, animate: o6 } = e28;
    return { initial: r2 === false || ye(r2) ? r2 : void 0, animate: ye(o6) ? o6 : void 0 };
  }
  return e28.inherit !== false ? t5 : {};
}
function Mi(e28) {
  let { initial: t5, animate: r2 } = bi(e28, Ra(Fe));
  return Ia(() => ({ initial: t5, animate: r2 }), [Ti(t5), Ti(r2)]);
}
function Ti(e28) {
  return Array.isArray(e28) ? e28.join(" ") : e28;
}
var ct = () => ({ style: {}, transform: {}, transformOrigin: {}, vars: {} });
function Io(e28, t5, r2) {
  for (let o6 in t5) !G(t5[o6]) && !Lt(o6, r2) && (e28[o6] = t5[o6]);
}
function ka({ transformTemplate: e28 }, t5) {
  return Oa(() => {
    let r2 = ct();
    return We(r2, t5, e28), Object.assign({}, r2.vars, r2.style);
  }, [t5]);
}
function Ba(e28, t5) {
  let r2 = e28.style || {}, o6 = {};
  return Io(o6, r2, e28), Object.assign(o6, ka(e28, t5)), o6;
}
function vi(e28, t5) {
  let r2 = {}, o6 = Ba(e28, t5);
  return e28.drag && e28.dragListener !== false && (r2.draggable = false, o6.userSelect = o6.WebkitUserSelect = o6.WebkitTouchCallout = "none", o6.touchAction = e28.drag === true ? "none" : `pan-${e28.drag === "x" ? "y" : "x"}`), e28.tabIndex === void 0 && (e28.onTap || e28.onTapStart || e28.whileTap) && (r2.tabIndex = 0), r2.style = o6, r2;
}
var Wr = () => ({ ...ct(), attrs: {} });
function Ai(e28, t5, r2, o6) {
  let n30 = Na(() => {
    let i6 = Wr();
    return It(i6, t5, Kt(o6), e28.transformTemplate, e28.style), { ...i6.attrs, style: { ...i6.style } };
  }, [t5]);
  if (e28.style) {
    let i6 = {};
    Io(i6, e28.style, e28), n30.style = { ...i6, ...n30.style };
  }
  return n30;
}
var La = /* @__PURE__ */ new Set(["animate", "exit", "variants", "initial", "style", "values", "transition", "transformTemplate", "custom", "inherit", "onBeforeLayoutMeasure", "onAnimationStart", "onAnimationComplete", "onUpdate", "onDragStart", "onDrag", "onDragEnd", "onMeasureDragConstraints", "onDirectionLock", "onDragTransitionEnd", "_dragX", "_dragY", "onHoverStart", "onHoverEnd", "onViewportEnter", "onViewportLeave", "globalTapTarget", "propagate", "ignoreStrict", "viewport"]);
function Ut(e28) {
  return e28.startsWith("while") || e28.startsWith("drag") && e28 !== "draggable" || e28.startsWith("layout") || e28.startsWith("onTap") || e28.startsWith("onPan") || e28.startsWith("onLayout") || La.has(e28);
}
function Ga(e28, t5) {
  return e28.startsWith("on") ? !Ut(e28) : t5?.(e28) ?? !Ut(e28);
}
function Ci(e28, t5, r2, o6) {
  let n30 = {};
  for (let i6 in e28) i6 === "values" && typeof e28.values == "object" || G(e28[i6]) || (Ga(i6, o6) || r2 === true && Ut(i6) || !t5 && !Ut(i6) || e28.draggable && i6.startsWith("onDrag")) && (n30[i6] = e28[i6]);
  return n30;
}
function wi(e28, t5, r2, { latestValues: o6 }, n30, i6 = false, s, a7) {
  let m = (s ?? ft(e28) ? Ai : vi)(t5, o6, n30, e28), f3 = Ci(t5, typeof e28 == "string", i6, a7), c = e28 !== Ka ? { ...f3, ...m, ref: r2 } : {}, { children: u } = t5, h12 = Wa(() => G(u) ? u.get() : u, [u]);
  return ja(e28, { ...c, children: h12 });
}
function za({ scrapeMotionValuesFromProps: e28, createRenderState: t5 }, r2, o6, n30) {
  return { latestValues: _a(r2, o6, n30, e28), renderState: t5() };
}
function _a(e28, t5, r2, o6) {
  let n30 = {}, i6 = o6(e28, {});
  for (let u in i6) n30[u] = Fo(i6[u]);
  let { initial: s, animate: a7 } = e28, l = Pe(e28), m = Ot(e28);
  t5 && m && !l && e28.inherit !== false && (s === void 0 && (s = t5.initial), a7 === void 0 && (a7 = t5.animate));
  let f3 = r2 ? r2.initial === false : false;
  f3 = f3 || s === false;
  let c = f3 ? a7 : s;
  if (c && typeof c != "boolean" && !xe(c)) {
    let u = Array.isArray(c) ? c : [c];
    for (let h12 = 0; h12 < u.length; h12++) {
      let p3 = Ft(e28, u[h12]);
      if (p3) {
        let { transitionEnd: T, transition: g15, ...w41 } = p3;
        for (let P11 in w41) {
          let F = w41[P11];
          if (Array.isArray(F)) {
            let M17 = f3 ? F.length - 1 : 0;
            F = F[M17];
          }
          F !== null && (n30[P11] = F);
        }
        for (let P11 in T) n30[P11] = T[P11];
      }
    }
  }
  return n30;
}
var jr = (e28) => (t5, r2) => {
  let o6 = Pi(Fe), n30 = Pi(Gr), i6 = () => za(e28, t5, o6, n30);
  return r2 ? i6() : Lr(i6);
};
var Di = jr({ scrapeMotionValuesFromProps: _e, createRenderState: ct });
var Fi = jr({ scrapeMotionValuesFromProps: Wt, createRenderState: Wr });
var Ei = /* @__PURE__ */ Symbol.for("motionComponentSymbol");
function Ii(e28, t5, r2) {
  let o6 = Ri(r2);
  Ua(() => {
    o6.current = r2;
  });
  let n30 = Ri(null);
  return $a((i6) => {
    i6 && e28.onMount?.(i6), t5 && (i6 ? t5.mount(i6) : t5.unmount());
    let s = o6.current;
    if (typeof s == "function") if (i6) {
      let a7 = s(i6);
      typeof a7 == "function" && (n30.current = a7);
    } else n30.current ? (n30.current(), n30.current = null) : s(i6);
    else s && (s.current = i6);
  }, [t5]);
}
var Oi = Ha({});
function ki(e28) {
  return e28 && typeof e28 == "object" && Object.prototype.hasOwnProperty.call(e28, "current");
}
function Bi(e28, t5, r2, o6, n30, i6) {
  let { visualElement: s } = $t(Fe), a7 = $t(Ue), l = $t(Gr), m = $t(Kr), f3 = m.reducedMotion, c = m.skipAnimations, u = zr(null), h12 = zr(false);
  o6 = o6 || a7.renderer, !u.current && o6 && (u.current = o6(e28, { visualState: t5, parent: s, props: r2, presenceContext: l, blockInitialAnimation: l ? l.initial === false : false, reducedMotionConfig: f3, skipAnimations: c, isSVG: i6 }), h12.current && u.current && (u.current.manuallyAnimateOnMount = true));
  let p3 = u.current, T = $t(Oi);
  p3 && !p3.projection && n30 && (p3.type === "html" || p3.type === "svg") && qa(u.current, r2, n30, T);
  let g15 = zr(false);
  Ya(() => {
    p3 && g15.current && p3.update(r2, l);
  });
  let w41 = r2[Et], P11 = zr(!!w41 && typeof window < "u" && !window.MotionHandoffIsComplete?.(w41) && window.MotionHasOptimisedAnimation?.(w41));
  return _t(() => {
    !h12.current || !p3 || (p3.animationState?.animateChanges(), p3.enteringChildren = void 0);
  }, []), _t(() => {
    h12.current = true, p3 && (g15.current = true, window.MotionIsMounted = true, p3.updateFeatures(), p3.scheduleRenderMicrotask(), P11.current && p3.animationState && p3.animationState.animateChanges());
  }), Za(() => {
    p3 && (!P11.current && p3.animationState && p3.animationState.animateChanges(), P11.current && (queueMicrotask(() => {
      window.MotionHandoffMarkAsComplete?.(w41);
    }), P11.current = false), p3.enteringChildren = void 0);
  }), p3;
}
function qa(e28, t5, r2, o6) {
  let { layoutId: n30, layout: i6, drag: s, dragConstraints: a7, layoutScroll: l, layoutRoot: m, layoutAnchor: f3, layoutCrossfade: c } = t5;
  e28.projection = new r2(e28.latestValues, t5["data-framer-portal-id"] ? void 0 : Ni(e28.parent)), e28.projection.setOptions({ layoutId: n30, layout: i6, alwaysMeasureLayout: !!s || a7 && ki(a7), visualElement: e28, animationType: typeof i6 == "string" ? i6 : "both", initialPromotionConfig: o6, crossfade: c, layoutScroll: l, layoutRoot: m, layoutAnchor: f3 });
}
function Ni(e28) {
  if (e28) return e28.options.allowProjection !== false ? e28.projection : Ni(e28.parent);
}
function _r(e28, { forwardMotionProps: t5 = false, type: r2 } = {}, o6, n30) {
  o6 && zt(o6);
  let i6 = r2 ? r2 === "svg" : ft(e28), s = i6 ? Fi : Di;
  function a7(m, f3) {
    let c, u = { ...Oo(Kr), ...m, layoutId: el(m) }, { isStatic: h12, isValidProp: p3 } = u, T = Mi(m), g15 = s(m, h12);
    if (!h12 && typeof window < "u") {
      tl(u, o6);
      let w41 = rl(u);
      c = w41.MeasureLayout, T.visualElement = Bi(e28, g15, u, n30, w41.ProjectionNode, i6);
    }
    return Xa(Fe.Provider, { value: T, children: [c && T.visualElement ? Ja(c, { visualElement: T.visualElement, ...u }) : null, wi(e28, m, Ii(g15, T.visualElement, f3), g15, h12, t5, i6, p3)] });
  }
  a7.displayName = `motion.${typeof e28 == "string" ? e28 : `create(${e28.displayName ?? e28.name ?? ""})`}`;
  let l = Qa(a7);
  return l[Ei] = e28, l;
}
function el({ layoutId: e28 }) {
  let t5 = Oo(Si).id;
  return t5 && e28 !== void 0 ? t5 + "-" + e28 : e28;
}
function tl(e28, t5) {
  let r2 = Oo(Ue).strict;
  if (t5 && r2) {
    let o6 = "You have rendered a `motion` component within a `LazyMotion` component. This will break tree shaking. Import and render a `m` component instead.";
    e28.ignoreStrict ? ee(false, o6, "lazy-strict-mode") : j(false, o6, "lazy-strict-mode");
  }
}
function rl(e28) {
  let t5 = kr(), { drag: r2, layout: o6 } = t5;
  if (!r2 && !o6) return {};
  let n30 = { ...r2, ...o6 };
  return { MeasureLayout: r2?.isEnabled(e28) || o6?.isEnabled(e28) ? n30.MeasureLayout : void 0, ProjectionNode: n30.ProjectionNode };
}
function Li(e28, t5) {
  if (typeof Proxy > "u") return _r;
  let r2 = /* @__PURE__ */ new Map(), o6 = (i6, s) => _r(i6, s, e28, t5), n30 = (i6, s) => (ue(false, "motion() is deprecated. Use motion.create() instead."), o6(i6, s));
  return new Proxy(n30, { get: (i6, s) => s === "create" ? o6 : (r2.has(s) || r2.set(s, _r(s, void 0, e28, t5)), r2.get(s)) });
}
var ko = Li();
var eb = ko;

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-KD4FQY6E.js
import { forwardRef as E, useCallback as M, useImperativeHandle as H2, useRef as b2 } from "react";
import { jsx as t, jsxs as y } from "react/jsx-runtime";
var w = E(({ onMouseEnter: s, onMouseLeave: m, className: g15, size: f3 = 24, duration: e28 = 1, isAnimated: l = true, color: A7, ...c }, D30) => {
  let n30 = wa(), o6 = ba(), i6 = b2(false);
  H2(D30, () => (i6.current = true, { startAnimation: () => o6 ? n30.start("normal") : n30.start("animate"), stopAnimation: () => n30.start("normal") }));
  let I30 = M((r2) => {
    !l || o6 || (i6.current ? s?.(r2) : n30.start("animate"));
  }, [n30, o6, l, s]), L13 = M((r2) => {
    i6.current ? m?.(r2) : n30.start("normal");
  }, [n30, m]), k18 = { normal: { opacity: 1 }, animate: { opacity: [1, 0.4, 1], transition: { duration: 0.7 * e28, ease: "easeInOut" } } }, O4 = { normal: { strokeDashoffset: 0 }, animate: { strokeDashoffset: [32, 0], transition: { duration: 0.45 * e28, ease: "easeInOut", delay: 0.1 * e28 } } };
  return t(ga, { features: Va, strict: true, children: t(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: I30, onMouseLeave: L13, ...c, style: { color: A7, ...c.style }, children: y(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: f3, height: f3, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: n30, initial: "normal", children: [y(eb.g, { variants: k18, children: [t("path", { d: "M12 20h.01" }), t("path", { d: "M8.5 16.429a5 5 0 0 1 7 0" }), t("path", { d: "M5 12.859a10 10 0 0 1 5.17-2.69" }), t("path", { d: "M19 12.859a10 10 0 0 0-2.007-1.523" }), t("path", { d: "M2 8.82a15 15 0 0 1 4.177-2.643" }), t("path", { d: "M22 8.82a15 15 0 0 0-11.288-3.764" })] }), t(eb.path, { d: "m2 2 20 20", strokeDasharray: "30 200", strokeDashoffset: "0", variants: O4 })] }) }) });
});
w.displayName = "WifiOffIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-XYN3ZQHZ.js
import { forwardRef as H3, useCallback as M2, useImperativeHandle as I, useRef as E2 } from "react";
import { jsx as t2, jsxs as o } from "react/jsx-runtime";
var S = H3(({ onMouseEnter: l, onMouseLeave: c, className: h12, size: d = 24, duration: r2 = 1, isAnimated: p3 = true, color: k18, ...u }, w41) => {
  let n30 = wa(), i6 = ba(), s = E2(false);
  I(w41, () => (s.current = true, { startAnimation: () => i6 ? n30.start("normal") : n30.start("animate"), stopAnimation: () => n30.start("normal") }));
  let L13 = M2((e28) => {
    !p3 || i6 || (s.current ? l?.(e28) : n30.start("animate"));
  }, [n30, i6, p3, l]), b46 = M2((e28) => {
    s.current ? c?.(e28) : n30.start("normal");
  }, [n30, c]), A7 = { normal: { rotate: 0 }, animate: { rotate: [0, -8, 5, -2, 0], transition: { duration: 0.7 * r2, ease: "easeInOut" } } }, m = { normal: { scale: 1, opacity: 1 }, animate: (e28) => ({ scale: [1, 0, 1.3, 1], opacity: [1, 0, 1, 1], transition: { duration: 0.5 * r2, ease: "easeOut", times: [0, 0.25, 0.65, 1], delay: (0.15 + e28 * 0.12) * r2 } }) };
  return t2(ga, { features: Va, strict: true, children: t2(eb.div, { className: nl("inline-flex items-center justify-center", h12), onMouseEnter: L13, onMouseLeave: b46, ...u, style: { color: k18, ...u.style }, children: o(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: d, height: d, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: n30, initial: "normal", children: [o(eb.g, { variants: A7, style: { transformBox: "view-box", originX: "3px", originY: "21px" }, children: [t2("path", { d: "m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72" }), t2("path", { d: "m14 7 3 3" })] }), o(eb.g, { variants: m, custom: 0, style: { transformBox: "view-box", originX: "5px", originY: "8px" }, children: [t2("path", { d: "M5 6v4" }), t2("path", { d: "M7 8H3" })] }), o(eb.g, { variants: m, custom: 1, style: { transformBox: "view-box", originX: "10px", originY: "3px" }, children: [t2("path", { d: "M10 2v2" }), t2("path", { d: "M11 3H9" })] }), o(eb.g, { variants: m, custom: 2, style: { transformBox: "view-box", originX: "19px", originY: "16px" }, children: [t2("path", { d: "M19 14v4" }), t2("path", { d: "M21 16h-4" })] })] }) }) });
});
S.displayName = "WandSparklesIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-D45LFROI.js
import { forwardRef as w2, useCallback as g, useImperativeHandle as I2, useRef as E3 } from "react";
import { jsx as n, jsxs as b3 } from "react/jsx-runtime";
var H4 = w2(({ onMouseEnter: a7, onMouseLeave: s, className: y22, size: m = 24, duration: h12 = 1, isAnimated: l = true, color: x22, ...c }, L13) => {
  let t5 = wa(), o6 = ba(), i6 = E3(false);
  I2(L13, () => (i6.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let M17 = g((r2) => {
    !l || o6 || (i6.current ? a7?.(r2) : t5.start("animate"));
  }, [t5, o6, l, a7]), A7 = g((r2) => {
    i6.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), V6 = { normal: { scaleY: 1 }, animate: { scaleY: [1, 0.1, 1, 0.1, 1], transition: { duration: 0.7 * h12, ease: "easeInOut" } } };
  return n(ga, { features: Va, strict: true, children: n(eb.div, { className: nl("inline-flex items-center justify-center", y22), onMouseEnter: M17, onMouseLeave: A7, ...c, style: { color: x22, ...c.style }, children: b3(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n(eb.path, { d: "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5", variants: V6, style: { transformBox: "view-box", originX: "19px", originY: "12px" } }), n("rect", { x: "2", y: "6", width: "14", height: "12", rx: "2" })] }) }) });
});
H4.displayName = "VideoIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-ZOXFL77F.js
import { forwardRef as L2, useCallback as g2, useImperativeHandle as b4, useRef as E4 } from "react";
import { jsx as n2, jsxs as k } from "react/jsx-runtime";
var H5 = L2(({ onMouseEnter: i6, onMouseLeave: s, className: M17, size: m = 24, duration: l = 1, isAnimated: c = true, color: x22, ...u }, h12) => {
  let t5 = wa(), o6 = ba(), a7 = E4(false);
  b4(h12, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let w41 = g2((r2) => {
    !c || o6 || (a7.current ? i6?.(r2) : t5.start("animate"));
  }, [t5, o6, c, i6]), T = g2((r2) => {
    a7.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), A7 = { normal: { skewX: 0 }, animate: { skewX: [0, -8, 3, 0], transition: { duration: 0.6 * l, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, I30 = { normal: { scaleX: 1 }, animate: { scaleX: [1, 1.3, 0.95, 1], transition: { duration: 0.6 * l, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } };
  return n2(ga, { features: Va, strict: true, children: n2(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: w41, onMouseLeave: T, ...u, style: { color: x22, ...u.style }, children: n2(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: k(eb.g, { variants: A7, style: { transformBox: "view-box", originX: "12px", originY: "20px" }, children: [n2("path", { d: "M12 4v16" }), n2("path", { d: "M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2" }), n2(eb.path, { d: "M9 20h6", variants: I30, style: { transformBox: "view-box", originX: "12px", originY: "20px" } })] }) }) }) });
});
H5.displayName = "TypeIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-XKRB56WK.js
import { forwardRef as L3, useCallback as g3, useImperativeHandle as E5, useRef as H6 } from "react";
import { jsx as e, jsxs as D } from "react/jsx-runtime";
var V = L3(({ onMouseEnter: l, onMouseLeave: m, className: k18, size: c = 24, duration: a7 = 1, isAnimated: x22 = true, color: w41, ...u }, b46) => {
  let t5 = wa(), r2 = ba(), s = H6(false);
  E5(b46, () => (s.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let I30 = g3((i6) => {
    !x22 || r2 || (s.current ? l?.(i6) : t5.start("animate"));
  }, [t5, r2, x22, l]), M17 = g3((i6) => {
    s.current ? m?.(i6) : t5.start("normal");
  }, [t5, m]), h12 = { normal: { x: 0, y: 0 }, animate: { x: [0, 1, -0.3, 0], y: [0, -1, 0.3, 0], transition: { duration: 0.6 * a7, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, A7 = { normal: { x: 0, y: 0 }, animate: { x: [0, -1, 0.3, 0], y: [0, 1, -0.3, 0], transition: { duration: 0.6 * a7, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, o6 = (i6) => ({ normal: { scale: 1 }, animate: { scale: [1, 1.4, 0.92, 1], transition: { duration: 0.5 * a7, ease: "easeInOut", times: [0, 0.35, 0.7, 1], delay: i6 * a7 } } });
  return e(ga, { features: Va, strict: true, children: e(eb.div, { className: nl("inline-flex items-center justify-center", k18), onMouseEnter: I30, onMouseLeave: M17, ...u, style: { color: w41, ...u.style }, children: D(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: c, height: c, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e(eb.path, { d: "m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71", variants: h12 }), e(eb.path, { d: "m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71", variants: A7 }), e(eb.line, { x1: "8", x2: "8", y1: "2", y2: "5", variants: o6(0.05), style: { transformBox: "view-box", originX: "8px", originY: "3.5px" } }), e(eb.line, { x1: "2", x2: "5", y1: "8", y2: "8", variants: o6(0.05), style: { transformBox: "view-box", originX: "3.5px", originY: "8px" } }), e(eb.line, { x1: "16", x2: "16", y1: "19", y2: "22", variants: o6(0.1), style: { transformBox: "view-box", originX: "16px", originY: "20.5px" } }), e(eb.line, { x1: "19", x2: "22", y1: "16", y2: "16", variants: o6(0.1), style: { transformBox: "view-box", originX: "20.5px", originY: "16px" } })] }) }) });
});
V.displayName = "UnlinkIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-TAJABBB6.js
import { forwardRef as E6, useCallback as x, useImperativeHandle as C, useRef as D2 } from "react";
import { jsx as e2, jsxs as b5 } from "react/jsx-runtime";
var k2 = E6(({ onMouseEnter: c, onMouseLeave: d, className: T, size: u = 24, duration: o6 = 1, isAnimated: p3 = true, color: A7, ...v6 }, I30) => {
  let n30 = wa(), r2 = wa(), t5 = wa(), s = ba(), m = D2(false);
  C(I30, () => (m.current = true, { startAnimation: () => {
    s ? (n30.start("normal"), r2.start("normal"), t5.start("normal")) : (n30.start("animate"), r2.start("animate"), t5.start("animate"));
  }, stopAnimation: () => {
    n30.start("normal"), r2.start("normal"), t5.start("normal");
  } }));
  let L13 = x((l) => {
    !p3 || s || (m.current ? c?.(l) : (n30.start("animate"), r2.start("animate"), t5.start("animate")));
  }, [n30, r2, t5, s, c, p3]), w41 = x((l) => {
    m.current ? d?.(l) : (n30.start("normal"), r2.start("normal"), t5.start("normal"));
  }, [n30, r2, t5, d]), H57 = { normal: { scaleY: 1, y: 0 }, animate: { y: [0, 0, 1, 0], scaleY: [1, 1, 0.94, 1], transition: { duration: 0.9 * o6, times: [0, 0.55, 0.75, 1], ease: "easeOut" } } }, V6 = { normal: { rotate: 0 }, animate: { rotate: [0, -24, -24, 0], transition: { duration: 0.9 * o6, times: [0, 0.2, 0.55, 1], ease: "easeInOut" } } }, f3 = { normal: { y: 0, opacity: 1 }, animate: { y: [0, 5, 5, 0], opacity: [1, 0, 0, 1], transition: { duration: 0.9 * o6, times: [0, 0.35, 0.6, 1], ease: "easeInOut" } } };
  return e2(ga, { features: Va, strict: true, children: e2(eb.div, { className: nl("inline-flex items-center justify-center", T), onMouseEnter: L13, onMouseLeave: w41, ...v6, style: { color: A7, ...v6.style }, children: b5(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: u, height: u, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: [e2(eb.path, { d: "M10 11v6", animate: t5, initial: "normal", variants: f3 }), e2(eb.path, { d: "M14 11v6", animate: t5, initial: "normal", variants: f3 }), e2(eb.path, { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", animate: n30, initial: "normal", variants: H57, style: { transformBox: "view-box", originX: "12px", originY: "22px" } }), b5(eb.g, { animate: r2, initial: "normal", variants: V6, style: { transformBox: "view-box", originX: "3px", originY: "6px" }, children: [e2(eb.path, { d: "M3 6h18" }), e2(eb.path, { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" })] })] }) }) });
});
k2.displayName = "Trash2Icon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-C4MELPP3.js
import { forwardRef as b6, useCallback as A, useImperativeHandle as E7, useRef as H7 } from "react";
import { jsx as e3, jsxs as h } from "react/jsx-runtime";
var k3 = b6(({ onMouseEnter: i6, onMouseLeave: s, className: x22, size: l = 24, duration: m = 1, isAnimated: c = true, color: M17, ...u }, y22) => {
  let t5 = wa(), a7 = ba(), r2 = H7(false);
  E7(y22, () => (r2.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let T = A((o6) => {
    !c || a7 || (r2.current ? i6?.(o6) : t5.start("animate"));
  }, [t5, a7, c, i6]), I30 = A((o6) => {
    r2.current ? s?.(o6) : t5.start("normal");
  }, [t5, s]), L13 = { normal: { scale: 1 }, animate: { scale: [1, 1.07, 0.97, 1], transition: { duration: 0.6 * m, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, w41 = { normal: { rotate: 0 }, animate: { rotate: [0, -14, 12, -6, 0], transition: { duration: 0.6 * m, ease: "easeInOut" } } };
  return e3(ga, { features: Va, strict: true, children: e3(eb.div, { className: nl("inline-flex items-center justify-center", x22), onMouseEnter: T, onMouseLeave: I30, ...u, style: { color: M17, ...u.style }, children: h(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e3(eb.path, { d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3", variants: L13, style: { transformBox: "view-box", originX: "12px", originY: "13px" } }), h(eb.g, { variants: w41, style: { transformBox: "view-box", originX: "12px", originY: "13px" }, children: [e3("path", { d: "M12 9v4" }), e3("path", { d: "M12 17h.01" })] })] }) }) });
});
k3.displayName = "TriangleAlertIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-DVW72AQE.js
import { forwardRef as I3, useCallback as y2, useImperativeHandle as E8, useRef as H8 } from "react";
import { jsx as r, jsxs as k4 } from "react/jsx-runtime";
var h2 = I3(({ onMouseEnter: s, onMouseLeave: c, className: M17, size: m = 24, duration: l = 1, isAnimated: u = true, color: T, ...d }, b46) => {
  let t5 = wa(), o6 = ba(), a7 = H8(false);
  E8(b46, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let w41 = y2((n30) => {
    !u || o6 || (a7.current ? s?.(n30) : t5.start("animate"));
  }, [t5, o6, u, s]), A7 = y2((n30) => {
    a7.current ? c?.(n30) : t5.start("normal");
  }, [t5, c]), L13 = [1.7, 1.22, 1.08], i6 = { normal: { scale: 1 }, animate: (n30) => ({ scale: [1, L13[n30], 1], transition: { duration: 0.5 * l, ease: "easeInOut", delay: n30 * 0.1 * l } }) };
  return r(ga, { features: Va, strict: true, children: r(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: w41, onMouseLeave: A7, ...d, style: { color: T, ...d.style }, children: k4(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [r(eb.circle, { cx: "12", cy: "12", r: "10", variants: i6, custom: 2, style: { transformBox: "view-box", originX: "12px", originY: "12px" } }), r(eb.circle, { cx: "12", cy: "12", r: "6", variants: i6, custom: 1, style: { transformBox: "view-box", originX: "12px", originY: "12px" } }), r(eb.circle, { cx: "12", cy: "12", r: "2", variants: i6, custom: 0, style: { transformBox: "view-box", originX: "12px", originY: "12px" } })] }) }) });
});
h2.displayName = "TargetIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-U7SHYQ5Q.js
import { forwardRef as I4, useCallback as v, useImperativeHandle as E9, useRef as S2 } from "react";
import { jsx as e4, jsxs as x2 } from "react/jsx-runtime";
var w3 = I4(({ onMouseEnter: i6, onMouseLeave: s, className: M17, size: c = 24, duration: y22 = 1, isAnimated: m = true, color: g15, ...l }, H57) => {
  let t5 = wa(), r2 = ba(), a7 = S2(false);
  E9(H57, () => (a7.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let T = v((o6) => {
    !m || r2 || (a7.current ? i6?.(o6) : t5.start("animate"));
  }, [t5, r2, m, i6]), A7 = v((o6) => {
    a7.current ? s?.(o6) : t5.start("normal");
  }, [t5, s]), L13 = { normal: { x: 0, y: 0 }, animate: { x: [0, -1.4, -0.4, 0.7, 0], y: [0, 0.3, -1.3, -0.4, 0], transition: { duration: 0.8 * y22, ease: "easeInOut" } } };
  return e4(ga, { features: Va, strict: true, children: e4(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: T, onMouseLeave: A7, ...l, style: { color: g15, ...l.style }, children: x2(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: c, height: c, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e4("path", { d: "M21 5H3" }), e4("path", { d: "M10 12H3" }), e4("path", { d: "M10 19H3" }), x2(eb.g, { variants: L13, children: [e4("circle", { cx: "17", cy: "15", r: "3" }), e4("path", { d: "m21 19-1.9-1.9" })] })] }) }) });
});
w3.displayName = "TextSearchIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-QW3YNXYO.js
import { forwardRef as w4, useCallback as M3, useImperativeHandle as x3, useRef as E10 } from "react";
import { jsx as e5, jsxs as D3 } from "react/jsx-runtime";
var H9 = w4(({ onMouseEnter: s, onMouseLeave: l, className: b46, size: m = 24, duration: o6 = 1, isAnimated: c = true, color: T, ...u }, g15) => {
  let t5 = wa(), r2 = ba(), i6 = E10(false);
  x3(g15, () => (i6.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = M3((a7) => {
    !c || r2 || (i6.current ? s?.(a7) : t5.start("animate"));
  }, [t5, r2, c, s]), I30 = M3((a7) => {
    i6.current ? l?.(a7) : t5.start("normal");
  }, [t5, l]), d = (a7) => ({ normal: { y: 0 }, animate: { y: [0, a7, 0], transition: { duration: 0.5 * o6, ease: "easeInOut" } } }), L13 = { normal: { x: 0 }, animate: { x: [0, 2.5, -1.2, 0], transition: { duration: 0.6 * o6, ease: "easeInOut", delay: 0.25 * o6, times: [0, 0.4, 0.75, 1] } } };
  return e5(ga, { features: Va, strict: true, children: e5(eb.div, { className: nl("inline-flex items-center justify-center", b46), onMouseEnter: A7, onMouseLeave: I30, ...u, style: { color: T, ...u.style }, children: D3(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e5(eb.path, { d: "M12 3v18", variants: L13 }), e5("rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }), e5(eb.path, { d: "M3 9h18", variants: d(-1.5) }), e5(eb.path, { d: "M3 15h18", variants: d(1.5) })] }) }) });
});
H9.displayName = "TableIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-6CJHNHEV.js
import { forwardRef as E11, useCallback as v2, useImperativeHandle as S3, useRef as w5 } from "react";
import { jsx as n3, jsxs as y3 } from "react/jsx-runtime";
var x4 = E11(({ onMouseEnter: s, onMouseLeave: m, className: k18, size: l = 24, duration: o6 = 1, isAnimated: c = true, color: M17, ...u }, A7) => {
  let t5 = wa(), r2 = ba(), a7 = w5(false);
  S3(A7, () => (a7.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let D30 = v2((i6) => {
    !c || r2 || (a7.current ? s?.(i6) : t5.start("animate"));
  }, [t5, r2, c, s]), H57 = v2((i6) => {
    a7.current ? m?.(i6) : t5.start("normal");
  }, [t5, m]), I30 = { normal: { opacity: 1 }, animate: { opacity: [1, 0.45, 1], transition: { duration: 0.7 * o6, ease: "easeInOut" } } }, L13 = { normal: { strokeDashoffset: 0 }, animate: { strokeDashoffset: [16, 0], transition: { duration: 0.45 * o6, ease: "easeInOut", delay: 0.1 * o6 } } };
  return n3(ga, { features: Va, strict: true, children: n3(eb.div, { className: nl("inline-flex items-center justify-center", k18), onMouseEnter: D30, onMouseLeave: H57, ...u, style: { color: M17, ...u.style }, children: y3(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [y3(eb.g, { variants: I30, children: [n3("path", { d: "M16 4H9a3 3 0 0 0-2.83 4" }), n3("path", { d: "M14 12a4 4 0 0 1 0 8H6" })] }), n3(eb.line, { x1: "4", x2: "20", y1: "12", y2: "12", strokeDasharray: "16", strokeDashoffset: "0", variants: L13 })] }) }) });
});
x4.displayName = "StrikethroughIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-WQPJ6N7W.js
import { forwardRef as w6, useCallback as L4, useImperativeHandle as E12, useRef as H10 } from "react";
import { jsx as e6 } from "react/jsx-runtime";
var S4 = w6(({ onMouseEnter: i6, onMouseLeave: s, className: M17, size: l = 24, duration: g15 = 1, isAnimated: m = true, color: y22, ...c }, A7) => {
  let t5 = wa(), a7 = ba(), o6 = H10(false);
  E12(A7, () => (o6.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let x22 = L4((r2) => {
    !m || a7 || (o6.current ? i6?.(r2) : t5.start("animate"));
  }, [t5, a7, m, i6]), I30 = L4((r2) => {
    o6.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), h12 = { normal: { rotate: 0, scale: 1 }, animate: { rotate: [0, -12, 10, -5, 0], scale: [1, 1.06, 0.97, 1.02, 1], transition: { duration: 0.8 * g15, ease: "easeInOut" } } };
  return e6(ga, { features: Va, strict: true, children: e6(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: x22, onMouseLeave: I30, ...c, style: { color: y22, ...c.style }, children: e6(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: e6(eb.path, { d: "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z", variants: h12, style: { transformBox: "view-box", originX: "12px", originY: "12.5px" } }) }) }) });
});
S4.displayName = "StarIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-OT5MIGJC.js
import { forwardRef as L5, useCallback as y4, useImperativeHandle as k5, useRef as w7 } from "react";
import { jsx as n4, jsxs as H11 } from "react/jsx-runtime";
var E13 = L5(({ onMouseEnter: i6, onMouseLeave: l, className: S9, size: m = 24, duration: a7 = 1, isAnimated: c = true, color: x22, ...u }, g15) => {
  let t5 = wa(), r2 = ba(), o6 = w7(false);
  k5(g15, () => (o6.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let M17 = y4((s) => {
    !c || r2 || (o6.current ? i6?.(s) : t5.start("animate"));
  }, [t5, r2, c, i6]), A7 = y4((s) => {
    o6.current ? l?.(s) : t5.start("normal");
  }, [t5, l]), D30 = { normal: { scale: 1 }, animate: { scale: [1, 1.06, 0.97, 1], transition: { duration: 0.6 * a7, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, I30 = { normal: { strokeDashoffset: 0 }, animate: { strokeDashoffset: [10, 0], transition: { duration: 0.45 * a7, ease: "easeInOut", delay: 0.1 * a7 } } };
  return n4(ga, { features: Va, strict: true, children: n4(eb.div, { className: nl("inline-flex items-center justify-center", S9), onMouseEnter: M17, onMouseLeave: A7, ...u, style: { color: x22, ...u.style }, children: H11(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n4(eb.rect, { width: "18", height: "18", x: "3", y: "3", rx: "2", variants: D30, style: { transformBox: "view-box", originX: "12px", originY: "12px" } }), n4(eb.line, { x1: "9", x2: "15", y1: "15", y2: "9", strokeDasharray: "9 20", strokeDashoffset: "0", variants: I30 })] }) }) });
});
E13.displayName = "SquareSlashIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-WMMR53TM.js
import { forwardRef as w8, useCallback as h3, useImperativeHandle as C2, useRef as E14 } from "react";
import { jsx as a, jsxs as S5 } from "react/jsx-runtime";
var H12 = w8(({ onMouseEnter: i6, onMouseLeave: s, className: y22, size: m = 24, duration: c = 1, isAnimated: l = true, color: M17, ...u }, A7) => {
  let t5 = wa(), o6 = ba(), r2 = E14(false);
  C2(A7, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let I30 = h3((e28) => {
    !l || o6 || (r2.current ? i6?.(e28) : t5.start("animate"));
  }, [t5, o6, l, i6]), L13 = h3((e28) => {
    r2.current ? s?.(e28) : t5.start("normal");
  }, [t5, s]), b46 = { normal: { scale: 1 }, animate: { scale: [1, 1.06, 0.97, 1], transition: { duration: 0.6 * c, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, d = { normal: { x: 0 }, animate: (e28) => ({ x: [0, 1.2 * e28, -0.3 * e28, 0], transition: { duration: 0.6 * c, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } }) };
  return a(ga, { features: Va, strict: true, children: a(eb.div, { className: nl("inline-flex items-center justify-center", y22), onMouseEnter: I30, onMouseLeave: L13, ...u, style: { color: M17, ...u.style }, children: S5(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [a(eb.path, { d: "m10 9-3 3 3 3", variants: d, custom: -1 }), a(eb.path, { d: "m14 15 3-3-3-3", variants: d, custom: 1 }), a(eb.rect, { x: "3", y: "3", width: "18", height: "18", rx: "2", variants: b46, style: { transformBox: "view-box", originX: "12px", originY: "12px" } })] }) }) });
});
H12.displayName = "SquareCodeIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-6DLCWXX2.js
import { forwardRef as I5, useCallback as y5, useImperativeHandle as b7, useRef as E15 } from "react";
import { jsx as n5 } from "react/jsx-runtime";
var H13 = I5(({ onMouseEnter: i6, onMouseLeave: s, className: g15, size: m = 24, duration: x22 = 1, isAnimated: l = true, color: M17, ...c }, h12) => {
  let t5 = wa(), r2 = ba(), o6 = E15(false);
  b7(h12, () => (o6.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = y5((a7) => {
    !l || r2 || (o6.current ? i6?.(a7) : t5.start("animate"));
  }, [t5, r2, l, i6]), L13 = y5((a7) => {
    o6.current ? s?.(a7) : t5.start("normal");
  }, [t5, s]), w41 = { normal: { rotate: 0, scale: 1, y: 0, transition: { duration: 0 } }, animate: { rotate: [0, 90], scale: [1, 0.8, 1], y: [0, -1, 0], transition: { duration: 0.6 * x22, ease: "easeInOut" } } };
  return n5(ga, { features: Va, strict: true, children: n5(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: A7, onMouseLeave: L13, ...c, style: { color: M17, ...c.style }, children: n5(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: n5(eb.rect, { width: "18", height: "18", x: "3", y: "3", rx: "2", variants: w41, style: { transformBox: "view-box", originX: "12px", originY: "12px" } }) }) }) });
});
H13.displayName = "SquareIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-CE4OLRZQ.js
import { forwardRef as b8, useCallback as x5, useImperativeHandle as E16, useRef as H14 } from "react";
import { jsx as e7, jsxs as D4 } from "react/jsx-runtime";
var S6 = b8(({ onMouseEnter: i6, onMouseLeave: s, className: g15, size: m = 24, duration: l = 1, isAnimated: c = true, color: y22, ...u }, M17) => {
  let t5 = wa(), o6 = ba(), r2 = H14(false);
  E16(M17, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let w41 = x5((a7) => {
    !c || o6 || (r2.current ? i6?.(a7) : t5.start("animate"));
  }, [t5, o6, c, i6]), A7 = x5((a7) => {
    r2.current ? s?.(a7) : t5.start("normal");
  }, [t5, s]), I30 = { normal: { x: 0, rotate: 0 }, animate: { x: [0, -1, 1, -0.5, 0], rotate: [0, -4, 4, -2, 0], transition: { duration: 0.6 * l, ease: "easeInOut" } } }, L13 = { normal: { scale: 1 }, animate: { scale: [1, 1.6, 0.9, 1], transition: { duration: 0.5 * l, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } };
  return e7(ga, { features: Va, strict: true, children: e7(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: w41, onMouseLeave: A7, ...u, style: { color: y22, ...u.style }, children: e7(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: D4(eb.g, { variants: I30, style: { transformBox: "view-box", originX: "12px", originY: "12px" }, children: [e7("rect", { width: "14", height: "20", x: "5", y: "2", rx: "2", ry: "2" }), e7(eb.path, { d: "M12 18h.01", variants: L13, style: { transformBox: "view-box", originX: "12px", originY: "18px" } })] }) }) }) });
});
S6.displayName = "SmartphoneIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-ONBH5RAL.js
import { forwardRef as I6, useCallback as g4, useImperativeHandle as E17, useRef as H15 } from "react";
import { jsx as e8, jsxs as w9 } from "react/jsx-runtime";
var S7 = I6(({ onMouseEnter: i6, onMouseLeave: s, className: y22, size: m = 24, duration: c = 1, isAnimated: l = true, color: M17, ...u }, k18) => {
  let t5 = wa(), a7 = ba(), o6 = H15(false);
  E17(k18, () => (o6.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = g4((r2) => {
    !l || a7 || (o6.current ? i6?.(r2) : t5.start("animate"));
  }, [t5, a7, l, i6]), D30 = g4((r2) => {
    o6.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), L13 = { normal: { strokeDashoffset: 0, opacity: 1 }, animate: { strokeDashoffset: [-54, 0], opacity: [0, 1], transition: { strokeDashoffset: { duration: 0.9 * c, ease: "easeInOut" }, opacity: { duration: 0.25 * c } } } };
  return e8(ga, { features: Va, strict: true, children: e8(eb.div, { className: nl("inline-flex items-center justify-center", y22), onMouseEnter: A7, onMouseLeave: D30, ...u, style: { color: M17, ...u.style }, children: w9(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e8(eb.path, { d: "m21 17-2.156-1.868A.5.5 0 0 0 18 15.5v.5a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1c0-2.545-3.991-3.97-8.5-4a1 1 0 0 0 0 5c4.153 0 4.745-11.295 5.708-13.5a2.5 2.5 0 1 1 3.31 3.284", strokeDasharray: "54", strokeDashoffset: "0", variants: L13 }), e8("path", { d: "M3 21h18" })] }) }) });
});
S7.displayName = "SignatureIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-S7DC3TRT.js
import { forwardRef as b9, useCallback as h4, useImperativeHandle as w10, useRef as E18 } from "react";
import { jsx as n6 } from "react/jsx-runtime";
var H16 = b9(({ onMouseEnter: a7, onMouseLeave: s, className: g15, size: l = 24, duration: M17 = 1, isAnimated: m = true, color: x22, ...c }, y22) => {
  let t5 = wa(), o6 = ba(), i6 = E18(false);
  w10(y22, () => (i6.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = h4((r2) => {
    !m || o6 || (i6.current ? a7?.(r2) : t5.start("animate"));
  }, [t5, o6, m, a7]), L13 = h4((r2) => {
    i6.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), I30 = { normal: { rotate: 0, x: 0 }, animate: { rotate: [0, -7, 4, -1.5, 0], x: [0, -0.6, 0.25, -0.1, 0], transition: { duration: 0.7 * M17, ease: "easeInOut", times: [0, 0.2, 0.5, 0.78, 1] } } };
  return n6(ga, { features: Va, strict: true, children: n6(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: A7, onMouseLeave: L13, ...c, style: { color: x22, ...c.style }, children: n6(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: n6(eb.g, { variants: I30, style: { transformBox: "view-box", originX: "12px", originY: "22px" }, children: n6("path", { d: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" }) }) }) }) });
});
H16.displayName = "ShieldIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-AWX24MXH.js
import { forwardRef as L6, useCallback as y6, useImperativeHandle as b10, useRef as w11 } from "react";
import { jsx as n7, jsxs as E19 } from "react/jsx-runtime";
var I7 = L6(({ onMouseEnter: i6, onMouseLeave: s, className: M17, size: l = 24, duration: m = 1, isAnimated: c = true, color: g15, ...d }, T) => {
  let t5 = wa(), r2 = ba(), a7 = w11(false);
  b10(T, () => (a7.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = y6((e28) => {
    !c || r2 || (a7.current ? i6?.(e28) : t5.start("animate"));
  }, [t5, r2, c, i6]), H57 = y6((e28) => {
    a7.current ? s?.(e28) : t5.start("normal");
  }, [t5, s]), u = (e28) => ({ normal: { y: 0, scaleX: 1 }, animate: { y: [0, -2, 0.5, 0], scaleX: [1, 0.7, 1.05, 1], transition: { duration: 0.6 * m, ease: "easeInOut", delay: e28 * m, times: [0, 0.35, 0.7, 1] } } });
  return n7(ga, { features: Va, strict: true, children: n7(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: A7, onMouseLeave: H57, ...d, style: { color: g15, ...d.style }, children: E19(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n7(eb.path, { d: "M15 12h-5", variants: u(0.1), style: { transformBox: "view-box", originX: "10px", originY: "12px" } }), n7(eb.path, { d: "M15 8h-5", variants: u(0), style: { transformBox: "view-box", originX: "10px", originY: "8px" } }), n7("path", { d: "M19 17V5a2 2 0 0 0-2-2H4" }), n7("path", { d: "M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3" })] }) }) });
});
I7.displayName = "ScrollTextIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-2B43YG6Y.js
import { forwardRef as L7, useCallback as M4, useImperativeHandle as I8, useRef as E20 } from "react";
import { jsx as o2, jsxs as x6 } from "react/jsx-runtime";
var b11 = L7(({ onMouseEnter: i6, onMouseLeave: s, className: h12, size: m = 24, duration: l = 1, isAnimated: c = true, color: R2, ...u }, g15) => {
  let t5 = wa(), r2 = ba(), a7 = E20(false);
  I8(g15, () => (a7.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = M4((n30) => {
    !c || r2 || (a7.current ? i6?.(n30) : t5.start("animate"));
  }, [t5, r2, c, i6]), H57 = M4((n30) => {
    a7.current ? s?.(n30) : t5.start("normal");
  }, [t5, s]), d = { normal: { y: 0 }, animate: (n30) => ({ y: [0, 2, -0.5, 0], transition: { duration: 0.6 * l, ease: "easeInOut", times: [0, 0.35, 0.7, 1], delay: n30 * 0.08 * l } }) };
  return o2(ga, { features: Va, strict: true, children: o2(eb.div, { className: nl("inline-flex items-center justify-center", h12), onMouseEnter: A7, onMouseLeave: H57, ...u, style: { color: R2, ...u.style }, children: x6(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [o2("rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }), o2(eb.path, { d: "M21 9H3", variants: d, custom: 0 }), o2(eb.path, { d: "M21 15H3", variants: d, custom: 1 })] }) }) });
});
b11.displayName = "Rows3Icon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-NEKQPLWI.js
import { forwardRef as b12, useCallback as M5, useImperativeHandle as E21, useRef as H17 } from "react";
import { jsx as n8, jsxs as i } from "react/jsx-runtime";
var k6 = b12(({ onMouseEnter: s, onMouseLeave: m, className: x22, size: l = 24, duration: c = 1, isAnimated: d = true, color: y22, ...u }, w41) => {
  let t5 = wa(), o6 = ba(), a7 = H17(false);
  E21(w41, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let R2 = M5((r2) => {
    !d || o6 || (a7.current ? s?.(r2) : t5.start("animate"));
  }, [t5, o6, d, s]), A7 = M5((r2) => {
    a7.current ? m?.(r2) : t5.start("normal");
  }, [t5, m]), I30 = { normal: { skewX: 0 }, animate: { skewX: [0, -14, 4, 0], transition: { duration: 0.6 * c, ease: "easeInOut", times: [0, 0.4, 0.75, 1] } } }, L13 = { normal: { rotate: 0, scale: 1, transition: { duration: 0 } }, animate: { rotate: [0, 90], scale: [1, 1.2, 1], transition: { duration: 0.5 * c, ease: "easeInOut" } } };
  return n8(ga, { features: Va, strict: true, children: n8(eb.div, { className: nl("inline-flex items-center justify-center", x22), onMouseEnter: R2, onMouseLeave: A7, ...u, style: { color: y22, ...u.style }, children: i(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [i(eb.g, { variants: I30, style: { transformBox: "view-box", originX: "12px", originY: "12px" }, children: [n8("path", { d: "M4 7V4h16v3" }), n8("path", { d: "M5 20h6" }), n8("path", { d: "M13 4 8 20" })] }), i(eb.g, { variants: L13, style: { transformBox: "view-box", originX: "17.5px", originY: "17.5px" }, children: [n8("path", { d: "m15 15 5 5" }), n8("path", { d: "m20 15-5 5" })] })] }) }) });
});
k6.displayName = "RemoveFormattingIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-MOYJD6DK.js
import { forwardRef as H18, useCallback as h5, useImperativeHandle as E22, useRef as b13 } from "react";
import { jsx as e9, jsxs as i2 } from "react/jsx-runtime";
var k7 = H18(({ onMouseEnter: s, onMouseLeave: m, className: R2, size: l = 24, duration: c = 1, isAnimated: d = true, color: y22, ...u }, A7) => {
  let t5 = wa(), a7 = ba(), o6 = b13(false);
  E22(A7, () => (o6.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let I30 = h5((r2) => {
    !d || a7 || (o6.current ? s?.(r2) : t5.start("animate"));
  }, [t5, a7, d, s]), L13 = h5((r2) => {
    o6.current ? m?.(r2) : t5.start("normal");
  }, [t5, m]), w41 = { normal: { x: 0 }, animate: { x: [0, 1.5, -0.45, 0], transition: { duration: 0.6 * c, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, x22 = { normal: { x: 0 }, animate: { x: [0, -1.5, 0.45, 0], transition: { duration: 0.6 * c, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } };
  return e9(ga, { features: Va, strict: true, children: e9(eb.div, { className: nl("inline-flex items-center justify-center", R2), onMouseEnter: I30, onMouseLeave: L13, ...u, style: { color: y22, ...u.style }, children: i2(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [i2(eb.g, { variants: w41, children: [e9("path", { d: "m17 2 4 4-4 4" }), e9("path", { d: "M3 11v-1a4 4 0 0 1 4-4h14" })] }), i2(eb.g, { variants: x22, children: [e9("path", { d: "m7 22-4-4 4-4" }), e9("path", { d: "M21 13v1a4 4 0 0 1-4 4H3" })] })] }) }) });
});
k7.displayName = "RepeatIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-EOWYXS2U.js
import { forwardRef as I9, useCallback as y7, useImperativeHandle as E23, useRef as w12 } from "react";
import { jsx as n9, jsxs as b14 } from "react/jsx-runtime";
var x7 = I9(({ onMouseEnter: i6, onMouseLeave: s, className: g15, size: m = 24, duration: M17 = 1, isAnimated: l = true, color: R2, ...c }, A7) => {
  let t5 = wa(), o6 = ba(), a7 = w12(false);
  E23(A7, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = y7((r2) => {
    !l || o6 || (a7.current ? i6?.(r2) : t5.start("animate"));
  }, [t5, o6, l, i6]), h12 = y7((r2) => {
    a7.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), H57 = { normal: { x: 0 }, animate: { x: [0, -2, 0.6, 0], transition: { duration: 0.6 * M17, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } };
  return n9(ga, { features: Va, strict: true, children: n9(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: L13, onMouseLeave: h12, ...c, style: { color: R2, ...c.style }, children: n9(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: b14(eb.g, { variants: H57, children: [n9("path", { d: "M20 18v-2a4 4 0 0 0-4-4H4" }), n9("path", { d: "m9 17-5-5 5-5" })] }) }) }) });
});
x7.displayName = "ReplyIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-PFNGSEDB.js
import { forwardRef as w13, useCallback as y8, useImperativeHandle as I10, useRef as E24 } from "react";
import { jsx as o3, jsxs as D5 } from "react/jsx-runtime";
var H19 = w13(({ onMouseEnter: i6, onMouseLeave: s, className: M17, size: m = 24, duration: l = 1, isAnimated: c = true, color: A7, ...u }, L13) => {
  let t5 = wa(), a7 = ba(), r2 = E24(false);
  I10(L13, () => (r2.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let b46 = y8((n30) => {
    !c || a7 || (r2.current ? i6?.(n30) : t5.start("animate"));
  }, [t5, a7, c, i6]), h12 = y8((n30) => {
    r2.current ? s?.(n30) : t5.start("normal");
  }, [t5, s]), d = { normal: { scale: 1 }, animate: (n30) => ({ scale: [1, 1.2, 1], transition: { duration: 0.45 * l, delay: n30 * 0.15 * l, ease: "easeInOut" } }) };
  return o3(ga, { features: Va, strict: true, children: o3(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: b46, onMouseLeave: h12, ...u, style: { color: A7, ...u.style }, children: D5(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [o3(eb.path, { d: "M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z", custom: 0, variants: d, style: { transformBox: "view-box", originX: "6.5px", originY: "12px" } }), o3(eb.path, { d: "M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z", custom: 1, variants: d, style: { transformBox: "view-box", originX: "17.5px", originY: "12px" } })] }) }) });
});
H19.displayName = "QuoteIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-JQMBSIFV.js
import { forwardRef as H20, useCallback as x8, useImperativeHandle as E25, useRef as P } from "react";
import { jsx as e10, jsxs as y9 } from "react/jsx-runtime";
var D6 = H20(({ onMouseEnter: s, onMouseLeave: m, className: M17, size: l = 24, duration: a7 = 1, isAnimated: c = true, color: h12, ...d }, A7) => {
  let t5 = wa(), o6 = ba(), r2 = P(false);
  E25(A7, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let I30 = x8((i6) => {
    !c || o6 || (r2.current ? s?.(i6) : t5.start("animate"));
  }, [t5, o6, c, s]), L13 = x8((i6) => {
    r2.current ? m?.(i6) : t5.start("normal");
  }, [t5, m]), b46 = { normal: { rotate: 0 }, animate: { rotate: [0, -3, 2.5, -1, 0], transition: { duration: 0.7 * a7, ease: "easeInOut" } } }, w41 = { normal: { scaleX: 1 }, animate: { scaleX: [1, 1.15, 0.97, 1], transition: { duration: 0.6 * a7, ease: "easeInOut", times: [0, 0.35, 0.7, 1], delay: 0.05 * a7 } } };
  return e10(ga, { features: Va, strict: true, children: e10(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: I30, onMouseLeave: L13, ...d, style: { color: h12, ...d.style }, children: y9(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [y9(eb.g, { variants: b46, style: { transformBox: "view-box", originX: "12px", originY: "16px" }, children: [e10("path", { d: "M2 3h20" }), e10("path", { d: "M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3" })] }), e10(eb.path, { d: "m7 21 5-5 5 5", variants: w41, style: { transformBox: "view-box", originX: "12px", originY: "16px" } })] }) }) });
});
D6.displayName = "PresentationIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-BM4TRUKQ.js
import { forwardRef as x9, useCallback as y10, useImperativeHandle as H21, useRef as w14 } from "react";
import { jsx as n10, jsxs as M6 } from "react/jsx-runtime";
var E26 = x9(({ onMouseEnter: s, onMouseLeave: m, className: g15, size: l = 24, duration: a7 = 1, isAnimated: c = true, color: A7, ...f3 }, I30) => {
  let t5 = wa(), o6 = ba(), r2 = w14(false);
  H21(I30, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let D30 = y10((i6) => {
    !c || o6 || (r2.current ? s?.(i6) : t5.start("animate"));
  }, [t5, o6, c, s]), L13 = y10((i6) => {
    r2.current ? m?.(i6) : t5.start("normal");
  }, [t5, m]), O4 = { normal: { rotate: 0, opacity: 1 }, animate: { rotate: [0, -8, 6, -3, 0], opacity: [1, 0.45, 1], transition: { rotate: { duration: 0.6 * a7, ease: "easeInOut" }, opacity: { duration: 0.7 * a7, ease: "easeInOut" } } } }, k18 = { normal: { strokeDashoffset: 0 }, animate: { strokeDashoffset: [29, 0], transition: { duration: 0.45 * a7, ease: "easeInOut", delay: 0.1 * a7 } } };
  return n10(ga, { features: Va, strict: true, children: n10(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: D30, onMouseLeave: L13, ...f3, style: { color: A7, ...f3.style }, children: M6(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [M6(eb.g, { variants: O4, style: { transformBox: "view-box", originX: "12px", originY: "22px" }, children: [n10("path", { d: "M12 17v5" }), n10("path", { d: "M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89" }), n10("path", { d: "M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11" })] }), n10(eb.path, { d: "m2 2 20 20", strokeDasharray: "29 200", strokeDashoffset: "0", variants: k18 })] }) }) });
});
E26.displayName = "PinOffIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-AR3DC43A.js
import { forwardRef as H22, useCallback as M7, useImperativeHandle as P2, useRef as V2 } from "react";
import { jsx as n11, jsxs as y11 } from "react/jsx-runtime";
var b15 = H22(({ onMouseEnter: i6, onMouseLeave: s, className: h12, size: l = 24, duration: m = 1, isAnimated: c = true, color: A7, ...u }, I30) => {
  let t5 = wa(), a7 = ba(), o6 = V2(false);
  P2(I30, () => (o6.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = M7((r2) => {
    !c || a7 || (o6.current ? i6?.(r2) : t5.start("animate"));
  }, [t5, a7, c, i6]), x22 = M7((r2) => {
    o6.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), w41 = { normal: { y: 0 }, animate: { y: [0, 1.5, -0.5, 0], transition: { duration: 0.6 * m, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, E68 = { normal: { scaleY: 1 }, animate: { scaleY: [1, 0.7, 1.1, 1], transition: { duration: 0.6 * m, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } };
  return n11(ga, { features: Va, strict: true, children: n11(eb.div, { className: nl("inline-flex items-center justify-center", h12), onMouseEnter: L13, onMouseLeave: x22, ...u, style: { color: A7, ...u.style }, children: y11(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n11(eb.path, { d: "M12 22v-5", variants: E68, style: { transformBox: "view-box", originX: "12px", originY: "22px" } }), y11(eb.g, { variants: w41, children: [n11("path", { d: "M15 8V2" }), n11("path", { d: "M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z" }), n11("path", { d: "M9 8V2" })] })] }) }) });
});
b15.displayName = "PlugIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-DRCEUSKH.js
import { forwardRef as H23, useCallback as g5, useImperativeHandle as w15, useRef as E27 } from "react";
import { jsx as n12, jsxs as b16 } from "react/jsx-runtime";
var P3 = H23(({ onMouseEnter: r2, onMouseLeave: s, className: M17, size: m = 24, duration: l = 1, isAnimated: c = true, color: A7, ...u }, h12) => {
  let t5 = wa(), o6 = ba(), a7 = E27(false);
  w15(h12, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let I30 = g5((i6) => {
    !c || o6 || (a7.current ? r2?.(i6) : t5.start("animate"));
  }, [t5, o6, c, r2]), L13 = g5((i6) => {
    a7.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), x22 = { normal: { y: 0, rotate: 0 }, animate: { y: [0, 1, 0.3, 0], rotate: [0, -9, 7, -3, 0], transition: { y: { duration: 0.5 * l, ease: "easeInOut", times: [0, 0.3, 0.6, 1] }, rotate: { duration: 0.7 * l, ease: "easeInOut" } } } };
  return n12(ga, { features: Va, strict: true, children: n12(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: I30, onMouseLeave: L13, ...u, style: { color: A7, ...u.style }, children: n12(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: b16(eb.g, { variants: x22, style: { transformBox: "view-box", originX: "12px", originY: "22px" }, children: [n12("path", { d: "M12 17v5" }), n12("path", { d: "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" })] }) }) }) });
});
P3.displayName = "PinIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-L22ZMPSW.js
import { forwardRef as w16, useCallback as g6, useImperativeHandle as E28, useRef as H24 } from "react";
import { jsx as e11 } from "react/jsx-runtime";
var P4 = w16(({ onMouseEnter: i6, onMouseLeave: s, className: y22, size: l = 24, duration: M17 = 1, isAnimated: m = true, color: A7, ...c }, L13) => {
  let t5 = wa(), o6 = ba(), r2 = H24(false);
  E28(L13, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let x22 = g6((a7) => {
    !m || o6 || (r2.current ? i6?.(a7) : t5.start("animate"));
  }, [t5, o6, m, i6]), I30 = g6((a7) => {
    r2.current ? s?.(a7) : t5.start("normal");
  }, [t5, s]), h12 = { normal: { rotate: 0 }, animate: { rotate: [0, 9, -8, 5, -3, 1.5, 0], transition: { duration: 1 * M17, ease: "easeInOut", times: [0, 0.18, 0.4, 0.58, 0.74, 0.88, 1] } } };
  return e11(ga, { features: Va, strict: true, children: e11(eb.div, { className: nl("inline-flex items-center justify-center", y22), onMouseEnter: x22, onMouseLeave: I30, ...c, style: { color: A7, ...c.style }, children: e11(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: e11(eb.path, { d: "m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551", variants: h12, style: { transformBox: "view-box", originX: "17px", originY: "4px" } }) }) }) });
});
P4.displayName = "PaperclipIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-4OQQKV72.js
import { forwardRef as I11, useCallback as g7, useImperativeHandle as E29, useRef as H25 } from "react";
import { jsx as n13, jsxs as b17 } from "react/jsx-runtime";
var P5 = I11(({ onMouseEnter: i6, onMouseLeave: s, className: M17, size: l = 24, duration: y22 = 1, isAnimated: m = true, color: L13, ...c }, A7) => {
  let t5 = wa(), o6 = ba(), r2 = H25(false);
  E29(A7, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let h12 = g7((a7) => {
    !m || o6 || (r2.current ? i6?.(a7) : t5.start("animate"));
  }, [t5, o6, m, i6]), w41 = g7((a7) => {
    r2.current ? s?.(a7) : t5.start("normal");
  }, [t5, s]), x22 = { normal: { rotate: 0 }, animate: { rotate: [0, -4.5, 4, -2, 0], transition: { duration: 0.7 * y22, ease: "easeInOut" } } };
  return n13(ga, { features: Va, strict: true, children: n13(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: h12, onMouseLeave: w41, ...c, style: { color: L13, ...c.style }, children: n13(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: b17(eb.g, { variants: x22, style: { transformBox: "view-box", originX: "3px", originY: "21px" }, children: [n13("path", { d: "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" }), n13("path", { d: "m15 5 4 4" })] }) }) }) });
});
P5.displayName = "PencilIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-BPYN7VHD.js
import { forwardRef as I12, useCallback as g8, useImperativeHandle as w17, useRef as E30 } from "react";
import { jsx as e12, jsxs as P6 } from "react/jsx-runtime";
var H26 = I12(({ onMouseEnter: r2, onMouseLeave: s, className: p3, size: l = 24, duration: M17 = 1, isAnimated: m = true, color: y22, ...c }, R2) => {
  let t5 = wa(), o6 = ba(), i6 = E30(false);
  w17(R2, () => (i6.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = g8((a7) => {
    !m || o6 || (i6.current ? r2?.(a7) : t5.start("animate"));
  }, [t5, o6, m, r2]), L13 = g8((a7) => {
    i6.current ? s?.(a7) : t5.start("normal");
  }, [t5, s]), x22 = { normal: { x: 0 }, animate: { x: [0, 4, -1, 0], transition: { duration: 0.7 * M17, ease: "easeInOut", times: [0, 0.45, 0.8, 1] } } };
  return e12(ga, { features: Va, strict: true, children: e12(eb.div, { className: nl("inline-flex items-center justify-center", p3), onMouseEnter: A7, onMouseLeave: L13, ...c, style: { color: y22, ...c.style }, children: P6(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e12("rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }), e12(eb.path, { d: "M15 3v18", variants: x22 })] }) }) });
});
H26.displayName = "PanelRightIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-775ABWEB.js
import { forwardRef as w18, useCallback as p, useImperativeHandle as E31, useRef as H27 } from "react";
import { jsx as n14, jsxs as b18 } from "react/jsx-runtime";
var P7 = w18(({ onMouseEnter: i6, onMouseLeave: s, className: M17, size: l = 24, duration: h12 = 1, isAnimated: m = true, color: y22, ...c }, g15) => {
  let t5 = wa(), o6 = ba(), a7 = H27(false);
  E31(g15, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = p((r2) => {
    !m || o6 || (a7.current ? i6?.(r2) : t5.start("animate"));
  }, [t5, o6, m, i6]), x22 = p((r2) => {
    a7.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), I30 = { normal: { x: 0 }, animate: { x: [0, -4, 1, 0], transition: { duration: 0.7 * h12, ease: "easeInOut", times: [0, 0.45, 0.8, 1] } } };
  return n14(ga, { features: Va, strict: true, children: n14(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: A7, onMouseLeave: x22, ...c, style: { color: y22, ...c.style }, children: b18(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n14("rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }), n14(eb.path, { d: "M9 3v18", variants: I30 })] }) }) });
});
P7.displayName = "PanelLeftIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-5MLPIPSB.js
import { forwardRef as I13, useCallback as b19, useImperativeHandle as L8, useRef as H28 } from "react";
import { jsx as o4, jsxs as N } from "react/jsx-runtime";
var E32 = I13(({ onMouseEnter: m, onMouseLeave: l, className: h12, size: c = 24, duration: r2 = 1, isAnimated: u = true, color: y22, ...d }, M17) => {
  let t5 = wa(), i6 = ba(), s = H28(false);
  L8(M17, () => (s.current = true, { startAnimation: () => i6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let w41 = b19((e28) => {
    !u || i6 || (s.current ? m?.(e28) : t5.start("animate"));
  }, [t5, i6, u, m]), k18 = b19((e28) => {
    s.current ? l?.(e28) : t5.start("normal");
  }, [t5, l]), A7 = { normal: { x: 0, y: 0, rotate: 0 }, animate: { x: [0, -1.5, 1, -1, 0], y: [0, 1, -0.5, 0.8, 0], rotate: [0, -8, 4, -4, 0], transition: { duration: 0.8 * r2, ease: "easeInOut" } } }, a7 = { normal: { scaleX: 1 }, animate: (e28) => ({ scaleX: [1, 0.3, 1], transition: { duration: 0.3 * r2, ease: "easeInOut", delay: e28 * 0.08 * r2 } }) };
  return o4(ga, { features: Va, strict: true, children: o4(eb.div, { className: nl("inline-flex items-center justify-center", h12), onMouseEnter: w41, onMouseLeave: k18, ...d, style: { color: y22, ...d.style }, children: N(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: c, height: c, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [o4("path", { d: "M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4" }), o4(eb.path, { d: "M2 6h4", variants: a7, custom: 0, style: { transformBox: "view-box", originX: "4px", originY: "6px" } }), o4(eb.path, { d: "M2 10h4", variants: a7, custom: 1, style: { transformBox: "view-box", originX: "4px", originY: "10px" } }), o4(eb.path, { d: "M2 14h4", variants: a7, custom: 2, style: { transformBox: "view-box", originX: "4px", originY: "14px" } }), o4(eb.path, { d: "M2 18h4", variants: a7, custom: 3, style: { transformBox: "view-box", originX: "4px", originY: "18px" } }), o4(eb.path, { d: "M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z", variants: A7, style: { transformBox: "view-box", originX: "13px", originY: "11px" } })] }) }) });
});
E32.displayName = "NotebookPenIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-4FUTZK62.js
import { forwardRef as I14, useCallback as p2, useImperativeHandle as E33, useRef as H29 } from "react";
import { jsx as n15, jsxs as D7 } from "react/jsx-runtime";
var b20 = I14(({ onMouseEnter: a7, onMouseLeave: s, className: y22, size: m = 24, duration: x22 = 1, isAnimated: l = true, color: g15, ...c }, h12) => {
  let t5 = wa(), o6 = ba(), r2 = H29(false);
  E33(h12, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = p2((i6) => {
    !l || o6 || (r2.current ? a7?.(i6) : t5.start("animate"));
  }, [t5, o6, l, a7]), L13 = p2((i6) => {
    r2.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), w41 = { normal: { rotate: 0 }, animate: { rotate: [0, -5, 4, -2, 0], transition: { duration: 0.7 * x22, ease: "easeInOut" } } };
  return n15(ga, { features: Va, strict: true, children: n15(eb.div, { className: nl("inline-flex items-center justify-center", y22), onMouseEnter: A7, onMouseLeave: L13, ...c, style: { color: g15, ...c.style }, children: D7(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n15(eb.rect, { width: "20", height: "14", x: "2", y: "3", rx: "2", variants: w41, style: { transformBox: "view-box", originX: "12px", originY: "17px" } }), n15("line", { x1: "8", x2: "16", y1: "21", y2: "21" }), n15("line", { x1: "12", x2: "12", y1: "17", y2: "21" })] }) }) });
});
b20.displayName = "MonitorIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-2YGJBFR3.js
import { forwardRef as E34, useCallback as y12, useImperativeHandle as H30, useRef as x10 } from "react";
import { jsx as e13, jsxs as a2 } from "react/jsx-runtime";
var D8 = E34(({ onMouseEnter: s, onMouseLeave: m, className: A7, size: l = 24, duration: L13 = 1, isAnimated: c = true, color: I30, ...u }, b46) => {
  let t5 = wa(), o6 = ba(), r2 = x10(false);
  H30(b46, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let w41 = y12((n30) => {
    !c || o6 || (r2.current ? s?.(n30) : t5.start("animate"));
  }, [t5, o6, c, s]), z = y12((n30) => {
    r2.current ? m?.(n30) : t5.start("normal");
  }, [t5, m]), d = (n30, M17) => ({ normal: { x: 0, y: 0 }, animate: { x: [0, n30, -n30 * 0.2, 0], y: [0, M17, -M17 * 0.2, 0], transition: { duration: 0.6 * L13, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } });
  return e13(ga, { features: Va, strict: true, children: e13(eb.div, { className: nl("inline-flex items-center justify-center", A7), onMouseEnter: w41, onMouseLeave: z, ...u, style: { color: I30, ...u.style }, children: a2(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [a2(eb.g, { variants: d(-1.5, 1.5), children: [e13("path", { d: "m14 10 7-7" }), e13("path", { d: "M20 10h-6V4" })] }), a2(eb.g, { variants: d(1.5, -1.5), children: [e13("path", { d: "m3 21 7-7" }), e13("path", { d: "M4 14h6v6" })] })] }) }) });
});
D8.displayName = "Minimize2Icon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-WVKNYMUK.js
import { forwardRef as w19, useCallback as v3, useImperativeHandle as E35, useRef as H31 } from "react";
import { jsx as e14 } from "react/jsx-runtime";
var b21 = w19(({ onMouseEnter: a7, onMouseLeave: s, className: g15, size: m = 24, duration: y22 = 1, isAnimated: l = true, color: A7, ...c }, L13) => {
  let t5 = wa(), o6 = ba(), i6 = H31(false);
  E35(L13, () => (i6.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let h12 = v3((r2) => {
    !l || o6 || (i6.current ? a7?.(r2) : t5.start("animate"));
  }, [t5, o6, l, a7]), x22 = v3((r2) => {
    i6.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), I30 = { normal: { rotate: 0, scale: 1, transition: { duration: 0 } }, animate: { rotate: [0, 180], scale: [1, 0.7, 1], transition: { duration: 0.5 * y22, ease: "easeInOut" } } };
  return e14(ga, { features: Va, strict: true, children: e14(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: h12, onMouseLeave: x22, ...c, style: { color: A7, ...c.style }, children: e14(eb.svg, { xmlns: "http://www.w3.org/2000/svg", viewBox: "0 0 24 24", width: m, height: m, fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", initial: "normal", animate: t5, children: e14(eb.path, { d: "M5 12h14", variants: I30, style: { transformBox: "view-box", originX: "12px", originY: "12px" } }) }) }) });
});
b21.displayName = "MinusIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-RRJHIPZO.js
import { forwardRef as L9, useCallback as x11, useImperativeHandle as w20, useRef as I15 } from "react";
import { jsx as a3, jsxs as S8 } from "react/jsx-runtime";
var E36 = L9(({ onMouseEnter: s, onMouseLeave: i6, className: y22, size: m = 24, duration: l = 1, isAnimated: c = true, color: b46, ...u }, A7) => {
  let e28 = wa(), o6 = ba(), r2 = I15(false);
  w20(A7, () => (r2.current = true, { startAnimation: () => o6 ? e28.start("normal") : e28.start("animate"), stopAnimation: () => e28.start("normal") }));
  let h12 = x11((t5) => {
    !c || o6 || (r2.current ? s?.(t5) : e28.start("animate"));
  }, [e28, o6, c, s]), H57 = x11((t5) => {
    r2.current ? i6?.(t5) : e28.start("normal");
  }, [e28, i6]), d = { normal: { scale: 1 }, animate: (t5) => ({ scale: [1, 0.85, 1.08, 1], transition: { duration: 0.55 * l, ease: "easeInOut", times: [0, 0.35, 0.7, 1], delay: t5 * 0.25 * l } }) };
  return a3(ga, { features: Va, strict: true, children: a3(eb.div, { className: nl("inline-flex items-center justify-center", y22), onMouseEnter: h12, onMouseLeave: H57, ...u, style: { color: b46, ...u.style }, children: S8(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: e28, initial: "normal", children: [a3(eb.path, { d: "M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z", variants: d, custom: 0, style: { transformBox: "view-box", originX: "9px", originY: "7px" } }), a3(eb.path, { d: "M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1", variants: d, custom: 1, style: { transformBox: "view-box", originX: "15px", originY: "14px" } })] }) }) });
});
E36.displayName = "MessagesSquareIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-2ZF3W3D3.js
import { forwardRef as w21, useCallback as f, useImperativeHandle as C3, useRef as E37 } from "react";
import { jsx as n16, jsxs as V3 } from "react/jsx-runtime";
var H32 = w21(({ onMouseEnter: s, onMouseLeave: l, className: y22, size: m = 24, duration: a7 = 1, isAnimated: c = true, color: x22, ...u }, b46) => {
  let t5 = wa(), r2 = ba(), o6 = E37(false);
  C3(b46, () => (o6.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let h12 = f((i6) => {
    !c || r2 || (o6.current ? s?.(i6) : t5.start("animate"));
  }, [t5, r2, c, s]), k18 = f((i6) => {
    o6.current ? l?.(i6) : t5.start("normal");
  }, [t5, l]), I30 = { normal: { scale: 1 }, animate: { scale: [1, 0.7, 1.05, 1], transition: { duration: 0.65 * a7, ease: "easeInOut", times: [0, 0.35, 0.75, 1] } } }, A7 = { normal: { rotate: 0 }, animate: { rotate: [0, -14, 12, -6, 0], transition: { duration: 0.7 * a7, ease: "easeInOut" } } }, L13 = { normal: { y: 0 }, animate: { y: [0, -2, 0.6, 0], transition: { duration: 0.6 * a7, ease: "easeInOut", times: [0, 0.35, 0.7, 1], delay: 0.08 * a7 } } };
  return n16(ga, { features: Va, strict: true, children: n16(eb.div, { className: nl("inline-flex items-center justify-center", y22), onMouseEnter: h12, onMouseLeave: k18, ...u, style: { color: x22, ...u.style }, children: n16(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: V3(eb.g, { variants: I30, style: { transformBox: "view-box", originX: "4px", originY: "20px" }, children: [n16("path", { d: "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" }), n16(eb.path, { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", variants: A7, style: { transformBox: "view-box", originX: "12px", originY: "13px" } }), n16(eb.path, { d: "M12 17h.01", variants: L13 })] }) }) }) });
});
H32.displayName = "MessageCircleQuestionMarkIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-3XZNS4EB.js
import { forwardRef as I16, useCallback as v4, useImperativeHandle as w22, useRef as E38 } from "react";
import { jsx as n17, jsxs as D9 } from "react/jsx-runtime";
var b22 = I16(({ onMouseEnter: i6, onMouseLeave: s, className: f3, size: m = 24, duration: h12 = 1, isAnimated: l = true, color: A7, ...c }, x22) => {
  let t5 = wa(), o6 = ba(), a7 = E38(false);
  w22(x22, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let y22 = v4((r2) => {
    !l || o6 || (a7.current ? i6?.(r2) : t5.start("animate"));
  }, [t5, o6, l, i6]), L13 = v4((r2) => {
    a7.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), H57 = { normal: { rotate: 0, x: 0 }, animate: { rotate: [0, -8, 6, -3, 0], x: [0, 1.2, -0.5, 0.3, 0], transition: { duration: 0.8 * h12, ease: "easeInOut" } } };
  return n17(ga, { features: Va, strict: true, children: n17(eb.div, { className: nl("inline-flex items-center justify-center", f3), onMouseEnter: y22, onMouseLeave: L13, ...c, style: { color: A7, ...c.style }, children: n17(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: D9(eb.g, { variants: H57, style: { transformBox: "view-box", originX: "5px", originY: "11px" }, children: [n17("path", { d: "M11 6a13 13 0 0 0 8.4-2.8A1 1 0 0 1 21 4v12a1 1 0 0 1-1.6.8A13 13 0 0 0 11 14H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" }), n17("path", { d: "M6 14a12 12 0 0 0 2.4 7.2 2 2 0 0 0 3.2-2.4A8 8 0 0 1 10 14" }), n17("path", { d: "M8 6v8" })] }) }) }) });
});
b22.displayName = "MegaphoneIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-77M4I4RI.js
import { forwardRef as E39, useCallback as g9, useImperativeHandle as b23, useRef as D10 } from "react";
import { jsx as e15, jsxs as y13 } from "react/jsx-runtime";
var k8 = E39(({ onMouseEnter: r2, onMouseLeave: s, className: h12, size: l = 24, duration: m = 1, isAnimated: c = true, color: x22, ...u }, L13) => {
  let t5 = wa(), a7 = ba(), i6 = D10(false);
  b23(L13, () => (i6.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = g9((o6) => {
    !c || a7 || (i6.current ? r2?.(o6) : t5.start("animate"));
  }, [t5, a7, c, r2]), I30 = g9((o6) => {
    i6.current ? s?.(o6) : t5.start("normal");
  }, [t5, s]), w41 = { normal: { y: 0 }, animate: { y: [0, -1.2, 0.4, 0], transition: { duration: 0.7 * m, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, H57 = { normal: { scaleY: 1 }, animate: { scaleY: [1, -0.6, -0.6, 1], transition: { duration: 0.8 * m, ease: "easeInOut", times: [0, 0.4, 0.65, 1] } } };
  return e15(ga, { features: Va, strict: true, children: e15(eb.div, { className: nl("inline-flex items-center justify-center", h12), onMouseEnter: A7, onMouseLeave: I30, ...u, style: { color: x22, ...u.style }, children: y13(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e15("path", { d: "M17 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 1-1.732" }), y13(eb.g, { variants: w41, children: [e15(eb.path, { d: "m22 5.5-6.419 4.179a2 2 0 0 1-2.162 0L7 5.5", variants: H57, style: { transformBox: "view-box", originX: "14.5px", originY: "5.5px" } }), e15("rect", { x: "7", y: "3", width: "15", height: "12", rx: "2" })] })] }) }) });
});
k8.displayName = "MailsIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-DZGQ46KM.js
import { forwardRef as I17, useCallback as M8, useImperativeHandle as E40, useRef as H33 } from "react";
import { jsx as e16, jsxs as D11 } from "react/jsx-runtime";
var b24 = I17(({ onMouseEnter: r2, onMouseLeave: s, className: g15, size: l = 24, duration: y22 = 1, isAnimated: m = true, color: h12, ...c }, x22) => {
  let t5 = wa(), o6 = ba(), a7 = H33(false);
  E40(x22, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = M8((i6) => {
    !m || o6 || (a7.current ? r2?.(i6) : t5.start("animate"));
  }, [t5, o6, m, r2]), A7 = M8((i6) => {
    a7.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), w41 = { normal: { scaleY: 1 }, animate: { scaleY: [1, -0.8, -0.8, 1], transition: { duration: 0.8 * y22, ease: "easeInOut", times: [0, 0.4, 0.65, 1] } } };
  return e16(ga, { features: Va, strict: true, children: e16(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: L13, onMouseLeave: A7, ...c, style: { color: h12, ...c.style }, children: D11(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e16(eb.path, { d: "m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7", variants: w41, style: { transformBox: "view-box", originX: "12px", originY: "7px" } }), e16("rect", { x: "2", y: "4", width: "20", height: "16", rx: "2" })] }) }) });
});
b24.displayName = "MailIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-OPLWQWLN.js
import { forwardRef as E41, useCallback as y14, useImperativeHandle as x12, useId as b25, useRef as k9 } from "react";
import { jsx as t3, jsxs as g10 } from "react/jsx-runtime";
var D12 = E41(({ onMouseEnter: r2, onMouseLeave: s, className: L13, size: l = 24, duration: c = 1, isAnimated: m = true, color: H57, ...d }, I30) => {
  let p3 = b25().replace(/:/g, ""), e28 = wa(), a7 = ba(), i6 = k9(false);
  x12(I30, () => (i6.current = true, { startAnimation: () => a7 ? e28.start("normal") : e28.start("animate"), stopAnimation: () => e28.start("normal") }));
  let A7 = y14((o6) => {
    !m || a7 || (i6.current ? r2?.(o6) : e28.start("animate"));
  }, [e28, a7, m, r2]), O4 = y14((o6) => {
    i6.current ? s?.(o6) : e28.start("normal");
  }, [e28, s]), w41 = { normal: { y: 14, opacity: 0, transition: { duration: 0 } }, animate: { y: [-9, 0, 14], opacity: [0, 1, 1], transition: { y: { duration: 0.8 * c, ease: "easeInOut", times: [0, 0.4, 1] }, opacity: { duration: 0.8 * c, ease: "easeOut", times: [0, 0.25, 1] } } } };
  return t3(ga, { features: Va, strict: true, children: t3(eb.div, { className: nl("inline-flex items-center justify-center", L13), onMouseEnter: A7, onMouseLeave: O4, ...d, style: { color: H57, ...d.style }, children: g10(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: e28, initial: "normal", children: [t3("defs", { children: t3("clipPath", { id: p3, children: t3("path", { d: "M-2 -20H26V10H22l-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10H-2Z" }) }) }), t3("g", { clipPath: `url(#${p3})`, children: g10(eb.g, { variants: w41, strokeWidth: "1.5", children: [t3("rect", { x: "7", y: "4", width: "10", height: "9.5", rx: "1" }), t3("path", { d: "M9.5 7.3h5" }), t3("path", { d: "M9.5 10.3h3" })] }) }), t3("path", { d: "M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6" }), t3("path", { d: "m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10" }), t3("path", { d: "M2.8 8.4 10.8 2.4a2 2 0 0 1 2.4 0L21.2 8.4" })] }) }) });
});
D12.displayName = "MailOpenIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-6GTYXME3.js
import { forwardRef as H34, useCallback as g11, useImperativeHandle as E42, useRef as P8 } from "react";
import { jsx as a4, jsxs as V4 } from "react/jsx-runtime";
var D13 = H34(({ onMouseEnter: r2, onMouseLeave: s, className: x22, size: l = 24, duration: m = 1, isAnimated: c = true, color: h12, ...u }, y22) => {
  let t5 = wa(), o6 = ba(), i6 = P8(false);
  E42(y22, () => (i6.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = g11((n30) => {
    !c || o6 || (i6.current ? r2?.(n30) : t5.start("animate"));
  }, [t5, o6, c, r2]), b46 = g11((n30) => {
    i6.current ? s?.(n30) : t5.start("normal");
  }, [t5, s]), A7 = { normal: { scaleY: 1 }, animate: { scaleY: [1, -0.8, -0.8, 1], transition: { duration: 0.8 * m, ease: "easeInOut", times: [0, 0.4, 0.65, 1] } } }, I30 = (n30, w41) => ({ normal: { rotate: 0, scale: 1, transition: { duration: 0 } }, animate: { rotate: [0, n30], scale: [1, w41, 1], transition: { duration: 0.5 * m, ease: "easeInOut" } } });
  return a4(ga, { features: Va, strict: true, children: a4(eb.div, { className: nl("inline-flex items-center justify-center", x22), onMouseEnter: L13, onMouseLeave: b46, ...u, style: { color: h12, ...u.style }, children: V4(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [a4("path", { d: "M22 13V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h8" }), a4(eb.path, { d: "m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7", variants: A7, style: { transformBox: "view-box", originX: "12px", originY: "7px" } }), a4(eb.path, { d: "M19 16v6M16 19h6", variants: I30(90, 1.2), style: { transformBox: "view-box", originX: "19px", originY: "19px" } })] }) }) });
});
D13.displayName = "MailPlusIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-QIIUPKZY.js
import { forwardRef as A2, useCallback as L10, useImperativeHandle as I18, useRef as E43 } from "react";
import { jsx as i3, jsxs as D14 } from "react/jsx-runtime";
var H35 = A2(({ onMouseEnter: s, onMouseLeave: l, className: g15, size: m = 24, duration: c = 1, isAnimated: d = true, color: M17, ...u }, h12) => {
  let t5 = wa(), o6 = ba(), r2 = E43(false);
  I18(h12, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let b46 = L10((e28) => {
    !d || o6 || (r2.current ? s?.(e28) : t5.start("animate"));
  }, [t5, o6, d, s]), w41 = L10((e28) => {
    r2.current ? l?.(e28) : t5.start("normal");
  }, [t5, l]), a7 = (e28) => ({ normal: { scaleX: 1, opacity: 1 }, animate: { scaleX: [1, 0.35, 1], opacity: [1, 0.6, 1], transition: { duration: 0.5 * c, ease: "easeInOut", delay: e28 * c } } });
  return i3(ga, { features: Va, strict: true, children: i3(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: b46, onMouseLeave: w41, ...u, style: { color: M17, ...u.style }, children: D14(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [i3(eb.path, { d: "M2 5h20", variants: a7(0), style: { transformBox: "view-box", originX: "12px", originY: "5px" } }), i3(eb.path, { d: "M6 12h12", variants: a7(0.1), style: { transformBox: "view-box", originX: "12px", originY: "12px" } }), i3(eb.path, { d: "M9 19h6", variants: a7(0.2), style: { transformBox: "view-box", originX: "12px", originY: "19px" } })] }) }) });
});
H35.displayName = "ListFilterIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-NT6R4XVN.js
import { forwardRef as I19, useCallback as y15, useImperativeHandle as E44, useRef as H36 } from "react";
import { jsx as e17, jsxs as B } from "react/jsx-runtime";
var X2 = I19(({ onMouseEnter: l, onMouseLeave: c, className: M17, size: d = 24, duration: i6 = 1, isAnimated: p3 = true, color: L13, ...u }, b46) => {
  let n30 = wa(), r2 = ba(), a7 = H36(false);
  E44(b46, () => (a7.current = true, { startAnimation: () => r2 ? n30.start("normal") : n30.start("animate"), stopAnimation: () => n30.start("normal") }));
  let w41 = y15((o6) => {
    !p3 || r2 || (a7.current ? l?.(o6) : n30.start("animate"));
  }, [n30, r2, p3, l]), A7 = y15((o6) => {
    a7.current ? c?.(o6) : n30.start("normal");
  }, [n30, c]), s = (o6) => ({ normal: { scaleX: 1 }, animate: { scaleX: [1, 0.55, 1], transition: { duration: 0.5 * i6, ease: "easeInOut", delay: o6 * i6 } } }), m = (o6) => ({ normal: { scale: 1 }, animate: { scale: [1, 1.7, 1], transition: { duration: 0.4 * i6, ease: "easeInOut", delay: o6 * i6 } } });
  return e17(ga, { features: Va, strict: true, children: e17(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: w41, onMouseLeave: A7, ...u, style: { color: L13, ...u.style }, children: B(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: d, height: d, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: n30, initial: "normal", children: [e17(eb.path, { d: "M3 5h.01", variants: m(0), style: { transformBox: "view-box", originX: "3px", originY: "5px" } }), e17(eb.path, { d: "M3 12h.01", variants: m(0.12), style: { transformBox: "view-box", originX: "3px", originY: "12px" } }), e17(eb.path, { d: "M3 19h.01", variants: m(0.24), style: { transformBox: "view-box", originX: "3px", originY: "19px" } }), e17(eb.path, { d: "M8 5h13", variants: s(0.05), style: { transformBox: "view-box", originX: "8px", originY: "5px" } }), e17(eb.path, { d: "M8 12h13", variants: s(0.17), style: { transformBox: "view-box", originX: "8px", originY: "12px" } }), e17(eb.path, { d: "M8 19h13", variants: s(0.29), style: { transformBox: "view-box", originX: "8px", originY: "19px" } })] }) }) });
});
X2.displayName = "ListIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-SSXIUJRN.js
import { forwardRef as H37, useCallback as y16, useImperativeHandle as O, useRef as E45 } from "react";
import { jsx as e18, jsxs as M9 } from "react/jsx-runtime";
var X3 = H37(({ onMouseEnter: m, onMouseLeave: l, className: L13, size: d = 24, duration: o6 = 1, isAnimated: c = true, color: b46, ...u }, w41) => {
  let t5 = wa(), i6 = ba(), a7 = E45(false);
  O(w41, () => (a7.current = true, { startAnimation: () => i6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = y16((r2) => {
    !c || i6 || (a7.current ? m?.(r2) : t5.start("animate"));
  }, [t5, i6, c, m]), I30 = y16((r2) => {
    a7.current ? l?.(r2) : t5.start("normal");
  }, [t5, l]), s = (r2) => ({ normal: { scaleX: 1 }, animate: { scaleX: [1, 0.55, 1], transition: { duration: 0.5 * o6, ease: "easeInOut", delay: r2 * o6 } } }), p3 = (r2) => ({ normal: { scale: 1 }, animate: { scale: [1, 1.25, 1], transition: { duration: 0.4 * o6, ease: "easeInOut", delay: r2 * o6 } } });
  return e18(ga, { features: Va, strict: true, children: e18(eb.div, { className: nl("inline-flex items-center justify-center", L13), onMouseEnter: A7, onMouseLeave: I30, ...u, style: { color: b46, ...u.style }, children: M9(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: d, height: d, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e18(eb.path, { d: "M11 5h10", variants: s(0.05), style: { transformBox: "view-box", originX: "11px", originY: "5px" } }), e18(eb.path, { d: "M11 12h10", variants: s(0.17), style: { transformBox: "view-box", originX: "11px", originY: "12px" } }), e18(eb.path, { d: "M11 19h10", variants: s(0.29), style: { transformBox: "view-box", originX: "11px", originY: "19px" } }), M9(eb.g, { variants: p3(0), style: { transformBox: "view-box", originX: "4.5px", originY: "6.5px" }, children: [e18("path", { d: "M4 4h1v5" }), e18("path", { d: "M4 9h2" })] }), e18(eb.path, { d: "M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02", variants: p3(0.24), style: { transformBox: "view-box", originX: "4.7px", originY: "17.5px" } })] }) }) });
});
X3.displayName = "ListOrderedIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-6XTSBST7.js
import { forwardRef as w23, useCallback as x13, useImperativeHandle as A3, useRef as C4 } from "react";
import { jsx as a5, jsxs as E46 } from "react/jsx-runtime";
var I20 = w23(({ onMouseEnter: m, onMouseLeave: c, className: L13, size: l = 24, duration: o6 = 1, isAnimated: d = true, color: g15, ...f3 }, M17) => {
  let t5 = wa(), r2 = ba(), s = C4(false);
  A3(M17, () => (s.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let D30 = x13((e28) => {
    !d || r2 || (s.current ? m?.(e28) : t5.start("animate"));
  }, [t5, r2, d, m]), b46 = x13((e28) => {
    s.current ? c?.(e28) : t5.start("normal");
  }, [t5, c]), i6 = (e28) => ({ normal: { scaleX: 1 }, animate: { scaleX: [1, 0.55, 1], transition: { duration: 0.5 * o6, ease: "easeInOut", delay: e28 * o6 } } }), h12 = (e28) => ({ normal: { strokeDashoffset: 0, opacity: 1 }, animate: { strokeDashoffset: [9, 0], opacity: [0, 1], transition: { strokeDashoffset: { duration: 0.4 * o6, ease: "easeOut", delay: e28 * o6 }, opacity: { duration: 0.25 * o6, delay: e28 * o6 } } } });
  return a5(ga, { features: Va, strict: true, children: a5(eb.div, { className: nl("inline-flex items-center justify-center", L13), onMouseEnter: D30, onMouseLeave: b46, ...f3, style: { color: g15, ...f3.style }, children: E46(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [a5(eb.path, { d: "M13 5h8", variants: i6(0.05), style: { transformBox: "view-box", originX: "13px", originY: "5px" } }), a5(eb.path, { d: "M13 12h8", variants: i6(0.17), style: { transformBox: "view-box", originX: "13px", originY: "12px" } }), a5(eb.path, { d: "M13 19h8", variants: i6(0.29), style: { transformBox: "view-box", originX: "13px", originY: "19px" } }), a5(eb.path, { d: "m3 17 2 2 4-4", strokeDasharray: "9", strokeDashoffset: "0", variants: h12(0.25) }), a5(eb.path, { d: "m3 7 2 2 4-4", strokeDasharray: "9", strokeDashoffset: "0", variants: h12(0) })] }) }) });
});
I20.displayName = "ListChecksIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-S3RRGXOD.js
import { forwardRef as M10, useCallback as v5, useImperativeHandle as A4, useRef as I21 } from "react";
import { jsx as n18, jsxs as H38 } from "react/jsx-runtime";
var E47 = M10(({ onMouseEnter: s, onMouseLeave: l, className: b46, size: m = 24, duration: c = 1, isAnimated: u = true, color: L13, ...d }, p3) => {
  let t5 = wa(), a7 = ba(), i6 = I21(false);
  A4(p3, () => (i6.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let D30 = v5((e28) => {
    !u || a7 || (i6.current ? s?.(e28) : t5.start("animate"));
  }, [t5, a7, u, s]), w41 = v5((e28) => {
    i6.current ? l?.(e28) : t5.start("normal");
  }, [t5, l]), r2 = { normal: { scale: 1 }, animate: (e28) => ({ scale: [1, 0.78, 1.1, 1], transition: { duration: 0.51 * c, ease: "easeInOut", times: [0, 0.35, 0.75, 1], delay: e28 * 0.048 * c } }) };
  return n18(ga, { features: Va, strict: true, children: n18(eb.div, { className: nl("inline-flex items-center justify-center", b46), onMouseEnter: D30, onMouseLeave: w41, ...d, style: { color: L13, ...d.style }, children: H38(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n18(eb.rect, { width: "7", height: "9", x: "3", y: "3", rx: "1", variants: r2, custom: 0, style: { transformBox: "fill-box", originX: "50%", originY: "50%" } }), n18(eb.rect, { width: "7", height: "5", x: "14", y: "3", rx: "1", variants: r2, custom: 1, style: { transformBox: "fill-box", originX: "50%", originY: "50%" } }), n18(eb.rect, { width: "7", height: "9", x: "14", y: "12", rx: "1", variants: r2, custom: 2, style: { transformBox: "fill-box", originX: "50%", originY: "50%" } }), n18(eb.rect, { width: "7", height: "5", x: "3", y: "16", rx: "1", variants: r2, custom: 3, style: { transformBox: "fill-box", originX: "50%", originY: "50%" } })] }) }) });
});
E47.displayName = "LayoutDashboardIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-6CWQ3A3R.js
import { forwardRef as E48, useCallback as y17, useImperativeHandle as H39, useRef as b26 } from "react";
import { jsx as e19, jsxs as k10 } from "react/jsx-runtime";
var D15 = E48(({ onMouseEnter: s, onMouseLeave: m, className: M17, size: l = 24, duration: o6 = 1, isAnimated: c = true, color: g15, ...d }, h12) => {
  let t5 = wa(), a7 = ba(), r2 = b26(false);
  H39(h12, () => (r2.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let x22 = y17((i6) => {
    !c || a7 || (r2.current ? s?.(i6) : t5.start("animate"));
  }, [t5, a7, c, s]), A7 = y17((i6) => {
    r2.current ? m?.(i6) : t5.start("normal");
  }, [t5, m]), L13 = { normal: { scale: 1 }, animate: { scale: [1, 1.08, 0.97, 1], transition: { duration: 0.6 * o6, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, w41 = { normal: { y: 0 }, animate: { y: [0, -2, 0.6, 0], transition: { duration: 0.6 * o6, ease: "easeInOut", times: [0, 0.35, 0.7, 1], delay: 0.08 * o6 } } };
  return e19(ga, { features: Va, strict: true, children: e19(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: x22, onMouseLeave: A7, ...d, style: { color: g15, ...d.style }, children: k10(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e19(eb.circle, { cx: "12", cy: "12", r: "10", variants: L13, style: { transformBox: "view-box", originX: "12px", originY: "12px" } }), e19("path", { d: "M12 16v-4" }), e19(eb.path, { d: "M12 8h.01", variants: w41 })] }) }) });
});
D15.displayName = "InfoIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-PJH75GED.js
import { forwardRef as b27, useCallback as x14, useImperativeHandle as E49, useRef as H40 } from "react";
import { jsx as n19, jsxs as k11 } from "react/jsx-runtime";
var D16 = b27(({ onMouseEnter: s, onMouseLeave: m, className: y22, size: l = 24, duration: a7 = 1, isAnimated: c = true, color: I30, ...u }, h12) => {
  let t5 = wa(), o6 = ba(), r2 = H40(false);
  E49(h12, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = x14((i6) => {
    !c || o6 || (r2.current ? s?.(i6) : t5.start("animate"));
  }, [t5, o6, c, s]), M17 = x14((i6) => {
    r2.current ? m?.(i6) : t5.start("normal");
  }, [t5, m]), w41 = { normal: { scale: 1 }, animate: { scale: [1, 1.35, 0.9, 1], transition: { duration: 0.6 * a7, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, A7 = { normal: { scaleY: 1 }, animate: { scaleY: [1, 1.15, 0.97, 1], transition: { duration: 0.6 * a7, ease: "easeInOut", times: [0, 0.35, 0.7, 1], delay: 0.08 * a7 } } };
  return n19(ga, { features: Va, strict: true, children: n19(eb.div, { className: nl("inline-flex items-center justify-center", y22), onMouseEnter: L13, onMouseLeave: M17, ...u, style: { color: I30, ...u.style }, children: k11(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n19("rect", { width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2" }), n19(eb.circle, { cx: "9", cy: "9", r: "2", variants: w41, style: { transformBox: "view-box", originX: "9px", originY: "9px" } }), n19(eb.path, { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21", variants: A7, style: { transformBox: "view-box", originX: "12px", originY: "21px" } })] }) }) });
});
D16.displayName = "ImageIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-P4Y7EW75.js
import { forwardRef as h6, useCallback as x15, useImperativeHandle as H41, useRef as w24 } from "react";
import { jsx as e20, jsxs as D17 } from "react/jsx-runtime";
var E50 = h6(({ onMouseEnter: i6, onMouseLeave: s, className: I30, size: l = 24, duration: b46 = 1, isAnimated: m = true, color: y22, ...c }, M17) => {
  let t5 = wa(), o6 = ba(), a7 = w24(false);
  H41(M17, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let g15 = x15((r2) => {
    !m || o6 || (a7.current ? i6?.(r2) : t5.start("animate"));
  }, [t5, o6, m, i6]), A7 = x15((r2) => {
    a7.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), L13 = { normal: { scaleY: 1 }, animate: { scaleY: [1, 1.7, 0.9, 1], transition: { duration: 0.6 * b46, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } };
  return e20(ga, { features: Va, strict: true, children: e20(eb.div, { className: nl("inline-flex items-center justify-center", I30), onMouseEnter: g15, onMouseLeave: A7, ...c, style: { color: y22, ...c.style }, children: D17(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e20(eb.polyline, { points: "22 12 16 12 14 15 10 15 8 12 2 12", variants: L13, style: { transformBox: "view-box", originX: "12px", originY: "12px" } }), e20("path", { d: "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" })] }) }) });
});
E50.displayName = "InboxIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-2XJMZQV7.js
import { forwardRef as x16, useCallback as f2, useImperativeHandle as I22, useRef as E51 } from "react";
import { jsx as n20, jsxs as D18 } from "react/jsx-runtime";
var b28 = x16(({ onMouseEnter: a7, onMouseLeave: s, className: v6, size: l = 24, duration: H57 = 1, isAnimated: m = true, color: y22, ...c }, L13) => {
  let t5 = wa(), o6 = ba(), i6 = E51(false);
  I22(L13, () => (i6.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let M17 = f2((r2) => {
    !m || o6 || (i6.current ? a7?.(r2) : t5.start("animate"));
  }, [t5, o6, m, a7]), A7 = f2((r2) => {
    i6.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), w41 = { normal: { rotate: 0 }, animate: { rotate: [0, 10, -6, 4, 0], transition: { duration: 0.8 * H57, ease: "easeInOut" } } };
  return n20(ga, { features: Va, strict: true, children: n20(eb.div, { className: nl("inline-flex items-center justify-center", v6), onMouseEnter: M17, onMouseLeave: A7, ...c, style: { color: y22, ...c.style }, children: n20(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: D18(eb.g, { variants: w41, style: { transformBox: "view-box", originX: "5px", originY: "19px" }, children: [n20("path", { d: "m9 11-6 6v3h9l3-3" }), n20("path", { d: "m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" })] }) }) }) });
});
b28.displayName = "HighlighterIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-M2UZYYKW.js
import { forwardRef as E52, useCallback as g12, useImperativeHandle as b29, useRef as w25 } from "react";
import { jsx as n21, jsxs as k12 } from "react/jsx-runtime";
var D19 = E52(({ onMouseEnter: r2, onMouseLeave: s, className: H57, size: m = 24, duration: M17 = 1, isAnimated: l = true, color: y22, ...d }, h12) => {
  let t5 = wa(), a7 = ba(), o6 = w25(false);
  b29(h12, () => (o6.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = g12((i6) => {
    !l || a7 || (o6.current ? r2?.(i6) : t5.start("animate"));
  }, [t5, a7, l, r2]), L13 = g12((i6) => {
    o6.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), I30 = { normal: { y: 0 }, animate: { y: [0, -2.5, 0.8, 0], transition: { duration: 0.6 * M17, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } };
  return n21(ga, { features: Va, strict: true, children: n21(eb.div, { className: nl("inline-flex items-center justify-center", H57), onMouseEnter: A7, onMouseLeave: L13, ...d, style: { color: y22, ...d.style }, children: k12(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n21(eb.path, { d: "M6 12h12", variants: I30 }), n21("path", { d: "M6 20V4" }), n21("path", { d: "M18 20V4" })] }) }) });
});
D19.displayName = "HeadingIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-TJHUEIPL.js
import { forwardRef as E53, useCallback as h7, useImperativeHandle as w26, useRef as D20 } from "react";
import { jsx as a6, jsxs as R } from "react/jsx-runtime";
var k13 = E53(({ onMouseEnter: s, onMouseLeave: m, className: M17, size: l = 24, duration: c = 1, isAnimated: u = true, color: A7, ...d }, L13) => {
  let t5 = wa(), r2 = ba(), i6 = D20(false);
  w26(L13, () => (i6.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let b46 = h7((e28) => {
    !u || r2 || (i6.current ? s?.(e28) : t5.start("animate"));
  }, [t5, r2, u, s]), g15 = h7((e28) => {
    i6.current ? m?.(e28) : t5.start("normal");
  }, [t5, m]), o6 = (e28, y22, I30) => ({ normal: { x: 0, y: 0 }, animate: { x: [0, e28, e28 * -0.27, 0], y: [0, y22, y22 * -0.27, 0], transition: { duration: 0.5 * c, ease: "easeInOut", times: [0, 0.35, 0.7, 1], delay: I30 * c } } });
  return a6(ga, { features: Va, strict: true, children: a6(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: b46, onMouseLeave: g15, ...d, style: { color: A7, ...d.style }, children: R(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [a6(eb.line, { x1: "4", x2: "20", y1: "9", y2: "9", variants: o6(1.5, 0, 0) }), a6(eb.line, { x1: "4", x2: "20", y1: "15", y2: "15", variants: o6(-1.5, 0, 0.07) }), a6(eb.line, { x1: "10", x2: "8", y1: "3", y2: "21", variants: o6(0, -1.5, 0.14) }), a6(eb.line, { x1: "16", x2: "14", y1: "3", y2: "21", variants: o6(0, 1.5, 0.21) })] }) }) });
});
k13.displayName = "HashIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-PECZ7HXG.js
import { forwardRef as I23, useCallback as b30, useImperativeHandle as w27, useRef as E54 } from "react";
import { jsx as n22, jsxs as D21 } from "react/jsx-runtime";
var H42 = I23(({ onMouseEnter: i6, onMouseLeave: s, className: M17, size: l = 24, duration: y22 = 1, isAnimated: m = true, color: g15, ...c }, h12) => {
  let t5 = wa(), o6 = ba(), r2 = E54(false);
  w27(h12, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let x22 = b30((a7) => {
    !m || o6 || (r2.current ? i6?.(a7) : t5.start("animate"));
  }, [t5, o6, m, i6]), A7 = b30((a7) => {
    r2.current ? s?.(a7) : t5.start("normal");
  }, [t5, s]), L13 = { normal: { scaleX: 1 }, animate: { scaleX: [1, -1, 1], transition: { duration: 0.9 * y22, ease: "easeInOut" } } };
  return n22(ga, { features: Va, strict: true, children: n22(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: x22, onMouseLeave: A7, ...c, style: { color: g15, ...c.style }, children: D21(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n22("circle", { cx: "12", cy: "12", r: "10" }), n22(eb.path, { d: "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20", variants: L13, style: { transformBox: "view-box", originX: "12px", originY: "12px" } }), n22("path", { d: "M2 12h20" })] }) }) });
});
H42.displayName = "GlobeIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-HZZJ6PGU.js
import { forwardRef as b31, useCallback as y18, useImperativeHandle as w28, useRef as k14 } from "react";
import { jsx as n23, jsxs as M11 } from "react/jsx-runtime";
var D22 = b31(({ onMouseEnter: r2, onMouseLeave: s, className: g15, size: m = 24, duration: l = 1, isAnimated: c = true, color: A7, ...u }, I30) => {
  let t5 = wa(), a7 = ba(), o6 = k14(false);
  w28(I30, () => (o6.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = y18((i6) => {
    !c || a7 || (o6.current ? r2?.(i6) : t5.start("animate"));
  }, [t5, a7, c, r2]), x22 = y18((i6) => {
    o6.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), E68 = { normal: { x: 0, y: 0 }, animate: { x: [0, 1, -0.2, 0], y: [0, -1, 0.2, 0], transition: { duration: 0.6 * l, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, H57 = { normal: { x: 0, y: 0 }, animate: { x: [0, -1, 0.2, 0], y: [0, 1, -0.2, 0], transition: { duration: 0.6 * l, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } };
  return n23(ga, { features: Va, strict: true, children: n23(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: L13, onMouseLeave: x22, ...u, style: { color: A7, ...u.style }, children: M11(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n23(eb.g, { variants: H57, children: n23("path", { d: "M5 7a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 1.732-1" }) }), M11(eb.g, { variants: E68, children: [n23("path", { d: "M15 2h-4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8" }), n23("path", { d: "M16.706 2.706A2.4 2.4 0 0 0 15 2v5a1 1 0 0 0 1 1h5a2.4 2.4 0 0 0-.706-1.706z" })] })] }) }) });
});
D22.displayName = "FilesIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-3I4H22WM.js
import { forwardRef as I24, useCallback as y19, useImperativeHandle as b32, useRef as w29 } from "react";
import { jsx as t4, jsxs as H43 } from "react/jsx-runtime";
var E55 = I24(({ onMouseEnter: l, onMouseLeave: m, className: D30, size: c = 24, duration: o6 = 1, isAnimated: d = true, color: k18, ...h12 }, g15) => {
  let e28 = wa(), s = ba(), i6 = w29(false);
  b32(g15, () => (i6.current = true, { startAnimation: () => s ? e28.start("normal") : e28.start("animate"), stopAnimation: () => e28.start("normal") }));
  let A7 = y19((n30) => {
    !d || s || (i6.current ? l?.(n30) : e28.start("animate"));
  }, [e28, s, d, l]), L13 = y19((n30) => {
    i6.current ? m?.(n30) : e28.start("normal");
  }, [e28, m]), r2 = { normal: { strokeDashoffset: 0 }, animate: (n30) => ({ strokeDashoffset: [3, 0], transition: { duration: 0.3 * o6, ease: "easeOut", delay: n30 * o6 } }) }, x22 = { normal: { scale: 1 }, animate: { scale: [1, 1.08, 0.98, 1], transition: { duration: 0.6 * o6, ease: "easeInOut", times: [0, 0.4, 0.75, 1] } } };
  return t4(ga, { features: Va, strict: true, children: t4(eb.div, { className: nl("inline-flex items-center justify-center", D30), onMouseEnter: A7, onMouseLeave: L13, ...h12, style: { color: k18, ...h12.style }, children: t4(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: c, height: c, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: e28, initial: "normal", children: H43(eb.g, { variants: x22, style: { transformBox: "view-box", originX: "12px", originY: "12px" }, children: [t4("path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }), t4("path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }), t4(eb.path, { d: "M8 13h2", strokeDasharray: "3", strokeDashoffset: "0", variants: r2, custom: 0 }), t4(eb.path, { d: "M14 13h2", strokeDasharray: "3", strokeDashoffset: "0", variants: r2, custom: 0.15 }), t4(eb.path, { d: "M8 17h2", strokeDasharray: "3", strokeDashoffset: "0", variants: r2, custom: 0.3 }), t4(eb.path, { d: "M14 17h2", strokeDasharray: "3", strokeDashoffset: "0", variants: r2, custom: 0.45 })] }) }) }) });
});
E55.displayName = "FileSpreadsheetIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-QFQIHDPM.js
import { forwardRef as w30, useCallback as g13, useImperativeHandle as E56, useRef as H44 } from "react";
import { jsx as n24, jsxs as D23 } from "react/jsx-runtime";
var b33 = w30(({ onMouseEnter: r2, onMouseLeave: s, className: M17, size: l = 24, duration: h12 = 1, isAnimated: m = true, color: y22, ...c }, A7) => {
  let t5 = wa(), o6 = ba(), a7 = H44(false);
  E56(A7, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = g13((i6) => {
    !m || o6 || (a7.current ? r2?.(i6) : t5.start("animate"));
  }, [t5, o6, m, r2]), x22 = g13((i6) => {
    a7.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), I30 = { normal: { scale: 1 }, animate: { scale: [1, 1.08, 0.98, 1], transition: { duration: 0.6 * h12, ease: "easeInOut", times: [0, 0.4, 0.75, 1] } } };
  return n24(ga, { features: Va, strict: true, children: n24(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: L13, onMouseLeave: x22, ...c, style: { color: y22, ...c.style }, children: n24(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: D23(eb.g, { variants: I30, style: { transformBox: "view-box", originX: "12px", originY: "12px" }, children: [n24("path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }), n24("path", { d: "M14 2v5a1 1 0 0 0 1 1h5" })] }) }) }) });
});
b33.displayName = "FileIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-22KI6FE6.js
import { forwardRef as w31, useCallback as x17, useImperativeHandle as b34, useRef as E57 } from "react";
import { jsx as n25, jsxs as D24 } from "react/jsx-runtime";
var P9 = w31(({ onMouseEnter: r2, onMouseLeave: s, className: y22, size: l = 24, duration: m = 1, isAnimated: c = true, color: M17, ...u }, h12) => {
  let t5 = wa(), a7 = ba(), o6 = E57(false);
  b34(h12, () => (o6.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let A7 = x17((i6) => {
    !c || a7 || (o6.current ? r2?.(i6) : t5.start("animate"));
  }, [t5, a7, c, r2]), L13 = x17((i6) => {
    o6.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), H57 = { normal: { x: 0, y: 0, rotate: 0 }, animate: { x: [0, -1.5, 1, -1, 0], y: [0, 1, -0.5, 0.8, 0], rotate: [0, -8, 4, -4, 0], transition: { duration: 0.8 * m, ease: "easeInOut" } } }, I30 = { normal: { scale: 1 }, animate: { scale: [1, 1.08, 0.98, 1], transition: { duration: 0.6 * m, ease: "easeInOut", times: [0, 0.4, 0.75, 1] } } };
  return n25(ga, { features: Va, strict: true, children: n25(eb.div, { className: nl("inline-flex items-center justify-center", y22), onMouseEnter: A7, onMouseLeave: L13, ...u, style: { color: M17, ...u.style }, children: n25(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: D24(eb.g, { variants: I30, style: { transformBox: "view-box", originX: "12px", originY: "12px" }, children: [n25("path", { d: "M12.659 22H18a2 2 0 0 0 2-2V8a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v9.34" }), n25("path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }), n25(eb.path, { d: "M10.378 12.622a1 1 0 0 1 3 3.003L8.36 20.637a2 2 0 0 1-.854.506l-2.867.837a.5.5 0 0 1-.62-.62l.836-2.869a2 2 0 0 1 .506-.853z", variants: H57, style: { transformBox: "view-box", originX: "4.8px", originY: "21.6px" } })] }) }) }) });
});
P9.displayName = "FilePenIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-WXOQ4FSA.js
import { forwardRef as H45, useCallback as M12, useImperativeHandle as b35, useRef as h8 } from "react";
import { jsx as i4, jsxs as D25 } from "react/jsx-runtime";
var w32 = H45(({ onMouseEnter: s, onMouseLeave: l, className: A7, size: c = 24, duration: m = 1, isAnimated: u = true, color: L13, ...d }, g15) => {
  let t5 = wa(), o6 = ba(), r2 = h8(false);
  b35(g15, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let I30 = M12((e28) => {
    !u || o6 || (r2.current ? s?.(e28) : t5.start("animate"));
  }, [t5, o6, u, s]), x22 = M12((e28) => {
    r2.current ? l?.(e28) : t5.start("normal");
  }, [t5, l]), a7 = { normal: { y: 0 }, animate: (e28) => ({ y: [0, -3, 0], transition: { duration: 0.55 * m, delay: e28 * 0.12 * m, ease: "easeInOut" } }) };
  return i4(ga, { features: Va, strict: true, children: i4(eb.div, { className: nl("inline-flex items-center justify-center", A7), onMouseEnter: I30, onMouseLeave: x22, ...d, style: { color: L13, ...d.style }, children: D25(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: c, height: c, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", initial: "normal", animate: t5, children: [i4(eb.circle, { cx: "5", cy: "12", r: "1", variants: a7, custom: 0 }), i4(eb.circle, { cx: "12", cy: "12", r: "1", variants: a7, custom: 1 }), i4(eb.circle, { cx: "19", cy: "12", r: "1", variants: a7, custom: 2 })] }) }) });
});
w32.displayName = "EllipsisIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-IRA57FIF.js
import { forwardRef as H46, useCallback as E58, useImperativeHandle as I25, useRef as b36 } from "react";
import { jsx as n26, jsxs as D26 } from "react/jsx-runtime";
var w33 = H46(({ onMouseEnter: i6, onMouseLeave: s, className: g15, size: m = 24, duration: M17 = 1, isAnimated: l = true, color: x22, ...c }, y22) => {
  let t5 = wa(), r2 = ba(), o6 = b36(false);
  I25(y22, () => (o6.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = E58((a7) => {
    !l || r2 || (o6.current ? i6?.(a7) : t5.start("animate"));
  }, [t5, r2, l, i6]), A7 = E58((a7) => {
    o6.current ? s?.(a7) : t5.start("normal");
  }, [t5, s]), h12 = { normal: { x: 0, rotate: 0 }, animate: { x: [0, -1.5, 1.5, -1.5, 0], rotate: [0, -4, 4, -4, 0], transition: { duration: 0.7 * M17, ease: "easeInOut" } } };
  return n26(ga, { features: Va, strict: true, children: n26(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: L13, onMouseLeave: A7, ...c, style: { color: x22, ...c.style }, children: n26(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: D26(eb.g, { variants: h12, style: { transformBox: "view-box", originX: "12px", originY: "21px" }, children: [n26("path", { d: "M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21" }), n26("path", { d: "m5.082 11.09 8.828 8.828" })] }) }) }) });
});
w33.displayName = "EraserIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-RZWTCXDU.js
import { forwardRef as w34, useCallback as b37, useImperativeHandle as E59, useRef as H47 } from "react";
import { jsx as e21, jsxs as k15 } from "react/jsx-runtime";
var O2 = w34(({ onMouseEnter: s, onMouseLeave: m, className: g15, size: c = 24, duration: n30 = 1, isAnimated: l = true, color: I30, ...u }, x22) => {
  let t5 = wa(), i6 = ba(), r2 = H47(false);
  E59(x22, () => (r2.current = true, { startAnimation: () => i6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let M17 = b37((o6) => {
    !l || i6 || (r2.current ? s?.(o6) : t5.start("animate"));
  }, [t5, i6, l, s]), A7 = b37((o6) => {
    r2.current ? m?.(o6) : t5.start("normal");
  }, [t5, m]), D30 = { normal: { y: 0, opacity: 0 }, animate: { y: [-11, 0, 0.6, 0], opacity: [0, 1, 1, 0, 0], transition: { y: { duration: 0.8 * n30, times: [0, 0.4, 0.5, 1], ease: ["easeIn", "easeOut", "easeInOut"] }, opacity: { duration: 0.8 * n30, times: [0, 0.1, 0.4, 0.5, 1], ease: "easeInOut" } } } }, V6 = { normal: { y: 0 }, animate: { y: [0, 0, 1, -0.3, 0], transition: { duration: 0.8 * n30, ease: "easeInOut", times: [0, 0.4, 0.58, 0.8, 1] } } }, L13 = { normal: { y: 0 }, animate: { y: [0, 0, 1.4, -0.35, 0], transition: { duration: 0.8 * n30, ease: "easeInOut", times: [0, 0.45, 0.63, 0.84, 1] } } }, h12 = { normal: { scaleY: 1 }, animate: { scaleY: [1, 1, 0.96, 1.01, 1], transition: { duration: 0.8 * n30, ease: "easeInOut", times: [0, 0.4, 0.6, 0.82, 1] } } };
  return e21(ga, { features: Va, strict: true, children: e21(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: M17, onMouseLeave: A7, ...u, style: { color: I30, ...u.style }, children: k15(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: c, height: c, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e21(eb.ellipse, { cx: "12", cy: "5", rx: "4", ry: "1.3", variants: D30 }), e21(eb.ellipse, { cx: "12", cy: "5", rx: "9", ry: "3", variants: V6 }), e21(eb.g, { variants: h12, style: { transformBox: "view-box", originX: "12px", originY: "22px" }, children: e21("path", { d: "M3 5V19A9 3 0 0 0 21 19V5" }) }), e21(eb.path, { d: "M3 12A9 3 0 0 0 21 12", variants: L13 })] }) }) });
});
O2.displayName = "DatabaseIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-RVJTXXFC.js
import { forwardRef as w35, useCallback as h9, useImperativeHandle as C5, useRef as E60 } from "react";
import { jsx as n27, jsxs as b38 } from "react/jsx-runtime";
var H48 = w35(({ onMouseEnter: s, onMouseLeave: c, className: M17, size: m = 24, duration: o6 = 1, isAnimated: l = true, color: g15, ...d }, x22) => {
  let t5 = wa(), a7 = ba(), r2 = E60(false);
  C5(x22, () => (r2.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let R2 = h9((i6) => {
    !l || a7 || (r2.current ? s?.(i6) : t5.start("animate"));
  }, [t5, a7, l, s]), A7 = h9((i6) => {
    r2.current ? c?.(i6) : t5.start("normal");
  }, [t5, c]), I30 = { normal: { y: 0 }, animate: { y: [0, -1.2, 0.4, 0], transition: { duration: 0.6 * o6, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, L13 = { normal: { scaleY: 1 }, animate: { scaleY: [1, 0.8, 1.05, 1], transition: { duration: 0.5 * o6, ease: "easeInOut", times: [0, 0.4, 0.75, 1], delay: 0.3 * o6 } } };
  return n27(ga, { features: Va, strict: true, children: n27(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: R2, onMouseLeave: A7, ...d, style: { color: g15, ...d.style }, children: b38(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n27("path", { d: "M16 2v2" }), n27(eb.path, { d: "M17.915 21a6 6 0 10-12 0", variants: L13, style: { transformBox: "view-box", originX: "12px", originY: "21px" } }), n27("path", { d: "M8 2v2" }), n27(eb.circle, { cx: "12", cy: "11", r: "4", variants: I30 }), n27("rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" })] }) }) });
});
H48.displayName = "ContactRoundIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-BPLU3OWR.js
import { forwardRef as I26, useCallback as g14, useImperativeHandle as k16, useRef as w36 } from "react";
import { jsx as e22, jsxs as D27 } from "react/jsx-runtime";
var b39 = I26(({ onMouseEnter: s, onMouseLeave: m, className: M17, size: l = 24, duration: a7 = 1, isAnimated: c = true, color: h12, ...d }, A7) => {
  let t5 = wa(), o6 = ba(), i6 = w36(false);
  k16(A7, () => (i6.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = g14((r2) => {
    !c || o6 || (i6.current ? s?.(r2) : t5.start("animate"));
  }, [t5, o6, c, s]), x22 = g14((r2) => {
    i6.current ? m?.(r2) : t5.start("normal");
  }, [t5, m]), C6 = { normal: { scaleX: 1 }, animate: { scaleX: [1, 0.75, 1], transition: { duration: 0.48 * a7, ease: "easeOut" } } }, E68 = { normal: { x: 0, opacity: 1 }, animate: { x: [0, 3, 0], opacity: [1, 0.6, 1], transition: { duration: 0.55 * a7, ease: "easeOut" } } }, H57 = { normal: { x: 0, opacity: 1 }, animate: { x: [0, -3, 0], opacity: [1, 0.6, 1], transition: { duration: 0.55 * a7, delay: 0.09 * a7, ease: "easeOut" } } };
  return e22(ga, { features: Va, strict: true, children: e22(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: L13, onMouseLeave: x22, ...d, style: { color: h12, ...d.style }, children: e22(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", children: D27(eb.g, { variants: C6, initial: "normal", animate: t5, children: [e22(eb.path, { d: "m8 6-6 6 6 6", variants: E68, initial: "normal", animate: t5 }), e22(eb.path, { d: "m16 18 6-6-6-6", variants: H57, initial: "normal", animate: t5 })] }) }) }) });
});
b39.displayName = "CodeIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-JIX6DWMP.js
import { forwardRef as w37, useCallback as x18, useImperativeHandle as E61, useRef as H49 } from "react";
import { jsx as e23, jsxs as b40 } from "react/jsx-runtime";
var P10 = w37(({ onMouseEnter: o6, onMouseLeave: s, className: M17, size: l = 24, duration: c = 1, isAnimated: m = true, color: g15, ...u }, A7) => {
  let t5 = wa(), a7 = ba(), r2 = H49(false);
  E61(A7, () => (r2.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let I30 = x18((i6) => {
    !m || a7 || (r2.current ? o6?.(i6) : t5.start("animate"));
  }, [t5, a7, m, o6]), L13 = x18((i6) => {
    r2.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), h12 = { normal: { scale: 1 }, animate: { scale: [1, 1.1, 0.96, 1], transition: { duration: 0.6 * c, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, C6 = { normal: { x: 0, y: 0 }, animate: { x: [0, 1.5, -0.375, 0], y: [0, 0, 0, 0], transition: { duration: 0.6 * c, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } };
  return e23(ga, { features: Va, strict: true, children: e23(eb.div, { className: nl("inline-flex items-center justify-center", M17), onMouseEnter: I30, onMouseLeave: L13, ...u, style: { color: g15, ...u.style }, children: b40(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e23(eb.path, { d: "M9 9.003a1 1 0 0 1 1.517-.859l4.997 2.997a1 1 0 0 1 0 1.718l-4.997 2.997A1 1 0 0 1 9 14.996z", variants: C6 }), e23(eb.circle, { cx: "12", cy: "12", r: "10", variants: h12, style: { transformBox: "view-box", originX: "12px", originY: "12px" } })] }) }) });
});
P10.displayName = "CirclePlayIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-SGA6Z433.js
import { forwardRef as b41, useCallback as y20, useImperativeHandle as w38, useRef as E62 } from "react";
import { jsx as n28 } from "react/jsx-runtime";
var H50 = b41(({ onMouseEnter: a7, onMouseLeave: s, className: g15, size: c = 24, duration: M17 = 1, isAnimated: l = true, color: x22, ...m }, A7) => {
  let t5 = wa(), o6 = ba(), r2 = E62(false);
  w38(A7, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = y20((i6) => {
    !l || o6 || (r2.current ? a7?.(i6) : t5.start("animate"));
  }, [t5, o6, l, a7]), C6 = y20((i6) => {
    r2.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), I30 = { normal: { y: 0, scaleX: 1, scaleY: 1 }, animate: { y: [0, -1.5, 0, -0.5, 0], scaleX: [1, 0.9, 1.08, 0.98, 1], scaleY: [1, 0.96, 0.88, 1, 1], transition: { duration: 0.8 * M17, ease: "easeInOut", times: [0, 0.3, 0.55, 0.75, 1] } } };
  return n28(ga, { features: Va, strict: true, children: n28(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: L13, onMouseLeave: C6, ...m, style: { color: x22, ...m.style }, children: n28(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: c, height: c, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: n28(eb.circle, { cx: "12", cy: "12", r: "10", variants: I30, style: { transformBox: "view-box", originX: "12px", originY: "22px" } }) }) }) });
});
H50.displayName = "CircleIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-2C7U6DQR.js
import { forwardRef as h10, useCallback as y21, useImperativeHandle as E63, useRef as H51 } from "react";
import { jsx as n29, jsxs as A5 } from "react/jsx-runtime";
var k17 = h10(({ onMouseEnter: a7, onMouseLeave: s, className: g15, size: l = 24, duration: c = 1, isAnimated: m = true, color: M17, ...u }, I30) => {
  let t5 = wa(), r2 = ba(), o6 = H51(false);
  E63(I30, () => (o6.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = y21((i6) => {
    !m || r2 || (o6.current ? a7?.(i6) : t5.start("animate"));
  }, [t5, r2, m, a7]), w41 = y21((i6) => {
    o6.current ? s?.(i6) : t5.start("normal");
  }, [t5, s]), C6 = { normal: { scale: 1 }, animate: { scale: [1, 1.08, 0.96, 1], transition: { duration: 0.6 * c, ease: "easeInOut", times: [0, 0.35, 0.7, 1] } } }, b46 = { normal: { rotate: 0 }, animate: { rotate: [0, -14, 10, -5, 0], transition: { duration: 0.6 * c, ease: "easeInOut" } } };
  return n29(ga, { features: Va, strict: true, children: n29(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: L13, onMouseLeave: w41, ...u, style: { color: M17, ...u.style }, children: A5(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [n29(eb.circle, { cx: "12", cy: "12", r: "10", variants: C6, style: { transformBox: "view-box", originX: "12px", originY: "12px" } }), A5(eb.g, { variants: b46, style: { transformBox: "view-box", originX: "12px", originY: "12px" }, children: [n29("line", { x1: "12", x2: "12", y1: "8", y2: "12" }), n29("line", { x1: "12", x2: "12.01", y1: "16", y2: "16" })] })] }) }) });
});
k17.displayName = "CircleAlertIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-MYQ2H766.js
import { forwardRef as w39, useCallback as A6, useImperativeHandle as L11, useRef as I27 } from "react";
import { jsx as o5, jsxs as H52 } from "react/jsx-runtime";
var E64 = w39(({ onMouseEnter: s, onMouseLeave: m, className: g15, size: l = 24, duration: c = 1, isAnimated: u = true, color: C6, ...d }, y22) => {
  let t5 = wa(), r2 = ba(), a7 = I27(false);
  L11(y22, () => (a7.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let M17 = A6((e28) => {
    !u || r2 || (a7.current ? s?.(e28) : t5.start("animate"));
  }, [t5, r2, u, s]), b46 = A6((e28) => {
    a7.current ? m?.(e28) : t5.start("normal");
  }, [t5, m]), i6 = (e28) => ({ normal: { scaleY: 1 }, animate: { scaleY: [1, 0.4, 1.05, 1], transition: { duration: 0.6 * c, ease: "easeInOut", times: [0, 0.35, 0.75, 1], delay: e28 * 0.1 * c } } });
  return o5(ga, { features: Va, strict: true, children: o5(eb.div, { className: nl("inline-flex items-center justify-center", g15), onMouseEnter: M17, onMouseLeave: b46, ...d, style: { color: C6, ...d.style }, children: H52(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [o5(eb.path, { d: "M5 21v-6", variants: i6(0), style: { transformBox: "view-box", originX: "12px", originY: "21px" } }), o5(eb.path, { d: "M12 21V3", variants: i6(1), style: { transformBox: "view-box", originX: "12px", originY: "21px" } }), o5(eb.path, { d: "M19 21V9", variants: i6(2), style: { transformBox: "view-box", originX: "12px", originY: "21px" } })] }) }) });
});
E64.displayName = "ChartNoAxesColumnIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-5TYLKEYB.js
import { forwardRef as b42, useCallback as h11, useImperativeHandle as E65, useRef as H53 } from "react";
import { jsx as e24, jsxs as M13 } from "react/jsx-runtime";
var D28 = b42(({ onMouseEnter: i6, onMouseLeave: s, className: x22, size: l = 24, duration: m = 1, isAnimated: c = true, color: A7, ...d }, I30) => {
  let t5 = wa(), a7 = ba(), r2 = H53(false);
  E65(I30, () => (r2.current = true, { startAnimation: () => a7 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = h11((o6) => {
    !c || a7 || (r2.current ? i6?.(o6) : t5.start("animate"));
  }, [t5, a7, c, i6]), w41 = h11((o6) => {
    r2.current ? s?.(o6) : t5.start("normal");
  }, [t5, s]), u = { normal: { y: 0 }, animate: { y: [0, 1.6, -0.3, 0], transition: { duration: 0.6 * m, ease: "easeInOut", times: [0, 0.4, 0.75, 1] } } }, C6 = { normal: { scaleY: 1 }, animate: { scaleY: [1, 1, 0.96, 1], transition: { duration: 0.6 * m, ease: "easeInOut", times: [0, 0.4, 0.65, 1] } } };
  return e24(ga, { features: Va, strict: true, children: e24(eb.div, { className: nl("inline-flex items-center justify-center", x22), onMouseEnter: L13, onMouseLeave: w41, ...d, style: { color: A7, ...d.style }, children: M13(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: l, height: l, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e24(eb.path, { d: "M8 2v3", variants: u }), e24(eb.path, { d: "M16 2v3", variants: u }), M13(eb.g, { variants: C6, style: { transformBox: "view-box", originX: "12px", originY: "21px" }, children: [e24("rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }), e24("path", { d: "M3 9h18" })] })] }) }) });
});
D28.displayName = "CalendarIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-LTJP6RAX.js
import { forwardRef as x19, useCallback as M14, useImperativeHandle as I28, useRef as b43 } from "react";
import { jsx as e25, jsxs as B2 } from "react/jsx-runtime";
var w40 = x19(({ onMouseEnter: i6, onMouseLeave: s, className: k18, size: m = 24, duration: A7 = 1, isAnimated: l = true, color: g15, ...c }, y22) => {
  let t5 = wa(), o6 = ba(), a7 = b43(false);
  I28(y22, () => (a7.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = M14((r2) => {
    !l || o6 || (a7.current ? i6?.(r2) : t5.start("animate"));
  }, [t5, o6, l, i6]), H57 = M14((r2) => {
    a7.current ? s?.(r2) : t5.start("normal");
  }, [t5, s]), h12 = { normal: { scaleX: 1 }, animate: { scaleX: [1, 0.8, 1.05, 1], transition: { duration: 0.8 * A7, ease: "easeInOut", times: [0, 0.3, 0.72, 1] } } };
  return e25(ga, { features: Va, strict: true, children: e25(eb.div, { className: nl("inline-flex items-center justify-center", k18), onMouseEnter: L13, onMouseLeave: H57, ...c, style: { color: g15, ...c.style }, children: B2(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e25("path", { d: "M12 5v16" }), e25(eb.path, { d: "M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z", variants: h12, style: { transformBox: "view-box", originX: "12px", originY: "12px" } })] }) }) });
});
w40.displayName = "BookOpenIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-GIGIWVTE.js
import { forwardRef as H54, useCallback as M15, useImperativeHandle as b44, useRef as x20 } from "react";
import { jsx as e26, jsxs as O3 } from "react/jsx-runtime";
var B3 = H54(({ onMouseEnter: s, onMouseLeave: l, className: h12, size: m = 24, duration: a7 = 1, isAnimated: c = true, color: A7, ...d }, R2) => {
  let t5 = wa(), r2 = ba(), i6 = x20(false);
  b44(R2, () => (i6.current = true, { startAnimation: () => r2 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let I30 = M15((o6) => {
    !c || r2 || (i6.current ? s?.(o6) : t5.start("animate"));
  }, [t5, r2, c, s]), L13 = M15((o6) => {
    i6.current ? l?.(o6) : t5.start("normal");
  }, [t5, l]), w41 = { normal: { rotate: 0 }, animate: { rotate: [0, -12, 10.2, -6, 3, 0], transition: { duration: 1.1 * a7, ease: "easeInOut" } } }, E68 = { normal: { x: 0 }, animate: { x: [0, 1.7, -1.4, 0.8, -0.4, 0], transition: { duration: 1.1 * a7, ease: "easeInOut" } } }, u = { normal: { opacity: 1, scale: 1 }, animate: { opacity: [1, 0.5, 1, 0.25, 1, 1], scale: [1, 0.6, 1.15, 0.7, 1.15, 1], transition: { duration: 1.1 * a7, ease: "easeOut", times: [0, 0.18, 0.385, 0.59, 0.795, 1], delay: 0.07 * a7 } } };
  return e26(ga, { features: Va, strict: true, children: e26(eb.div, { className: nl("relative inline-flex", h12), onMouseEnter: I30, onMouseLeave: L13, ...d, style: { color: A7, ...d.style }, children: O3(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", variants: w41, style: { transformOrigin: "top center" }, children: [e26(eb.path, { d: "M10.268 21a2 2 0 0 0 3.464 0", variants: E68 }), e26(eb.path, { d: "M22 8c0-2.3-.8-4.3-2-6", variants: u, style: { transformOrigin: "0% 100%" } }), e26("path", { d: "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" }), e26(eb.path, { d: "M4 2C2.8 3.7 2 5.7 2 8", variants: u, style: { transformOrigin: "100% 100%" } })] }) }) });
});
B3.displayName = "BellRingIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-NQSRW5TO.js
import { forwardRef as E66, useCallback as M16, useImperativeHandle as H55, useRef as b45 } from "react";
import { jsx as e27, jsxs as V5 } from "react/jsx-runtime";
var U2 = E66(({ onMouseEnter: i6, onMouseLeave: s, className: D30, size: m = 24, duration: l = 1, isAnimated: c = true, color: h12, ...d }, I30) => {
  let t5 = wa(), o6 = ba(), r2 = b45(false);
  H55(I30, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let L13 = M16((a7) => {
    !c || o6 || (r2.current ? i6?.(a7) : t5.start("animate"));
  }, [t5, o6, c, i6]), g15 = M16((a7) => {
    r2.current ? s?.(a7) : t5.start("normal");
  }, [t5, s]), u = { normal: { y: 0 }, animate: { y: [0, -3, 0], transition: { duration: 0.6 * l, times: [0, 0.5, 1], ease: "easeInOut" } } }, p3 = { normal: { y: 0 }, animate: { y: [0, 3, 0], transition: { duration: 0.6 * l, times: [0, 0.5, 1], ease: "easeInOut" } } };
  return e27(ga, { features: Va, strict: true, children: e27(eb.div, { className: nl("inline-flex items-center justify-center", D30), onMouseEnter: L13, onMouseLeave: g15, ...d, style: { color: h12, ...d.style }, children: V5(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [e27(eb.path, { d: "m21 16-4 4-4-4", variants: p3 }), e27(eb.path, { d: "M17 20V4", variants: p3 }), e27(eb.path, { d: "m3 8 4-4 4 4", variants: u }), e27(eb.path, { d: "M7 4v16", variants: u })] }) }) });
});
U2.displayName = "ArrowUpDownIcon";

// ../../../../../../../../private/tmp/claude-501/s/376186278235/scratchpad/pk/ai/package/dist/chunk-KFCJNRXL.js
import { forwardRef as L12, useCallback as x21, useImperativeHandle as I29, useRef as E67 } from "react";
import { jsx as i5, jsxs as D29 } from "react/jsx-runtime";
var H56 = L12(({ onMouseEnter: s, onMouseLeave: l, className: A7, size: m = 24, duration: c = 1, isAnimated: u = true, color: M17, ...d }, h12) => {
  let t5 = wa(), o6 = ba(), r2 = E67(false);
  I29(h12, () => (r2.current = true, { startAnimation: () => o6 ? t5.start("normal") : t5.start("animate"), stopAnimation: () => t5.start("normal") }));
  let w41 = x21((e28) => {
    !u || o6 || (r2.current ? s?.(e28) : t5.start("animate"));
  }, [t5, o6, u, s]), b46 = x21((e28) => {
    r2.current ? l?.(e28) : t5.start("normal");
  }, [t5, l]), a7 = (e28) => ({ normal: { scaleX: 1 }, animate: { scaleX: [1, 0.6, 1], transition: { duration: 0.55 * c, ease: "easeInOut", delay: e28 * c } } });
  return i5(ga, { features: Va, strict: true, children: i5(eb.div, { className: nl("inline-flex items-center justify-center", A7), onMouseEnter: w41, onMouseLeave: b46, ...d, style: { color: M17, ...d.style }, children: D29(eb.svg, { xmlns: "http://www.w3.org/2000/svg", width: m, height: m, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round", animate: t5, initial: "normal", children: [i5(eb.path, { d: "M3 5h18", variants: a7(0.1), style: { transformBox: "view-box", originX: "12px", originY: "5px" } }), i5(eb.path, { d: "M3 12h18", variants: a7(0), style: { transformBox: "view-box", originX: "12px", originY: "12px" } }), i5(eb.path, { d: "M3 19h18", variants: a7(0.1), style: { transformBox: "view-box", originX: "12px", originY: "19px" } })] }) }) });
});
H56.displayName = "AlignJustifyIcon";
export {
  H56 as AlignJustifyIcon,
  U2 as ArrowUpDownIcon,
  B3 as BellRingIcon,
  w40 as BookOpenIcon,
  D28 as CalendarIcon,
  E64 as ChartNoAxesColumnIcon,
  k17 as CircleAlertIcon,
  H50 as CircleIcon,
  P10 as CirclePlayIcon,
  b39 as CodeIcon,
  H48 as ContactRoundIcon,
  O2 as DatabaseIcon,
  w32 as EllipsisIcon,
  w33 as EraserIcon,
  b33 as FileIcon,
  P9 as FilePenIcon,
  E55 as FileSpreadsheetIcon,
  D22 as FilesIcon,
  H42 as GlobeIcon,
  k13 as HashIcon,
  D19 as HeadingIcon,
  b28 as HighlighterIcon,
  D16 as ImageIcon,
  E50 as InboxIcon,
  D15 as InfoIcon,
  E47 as LayoutDashboardIcon,
  I20 as ListChecksIcon,
  H35 as ListFilterIcon,
  X2 as ListIcon,
  X3 as ListOrderedIcon,
  b24 as MailIcon,
  D12 as MailOpenIcon,
  D13 as MailPlusIcon,
  k8 as MailsIcon,
  b22 as MegaphoneIcon,
  H32 as MessageCircleQuestionMarkIcon,
  E36 as MessagesSquareIcon,
  D8 as Minimize2Icon,
  b21 as MinusIcon,
  b20 as MonitorIcon,
  E32 as NotebookPenIcon,
  P7 as PanelLeftIcon,
  H26 as PanelRightIcon,
  P4 as PaperclipIcon,
  P5 as PencilIcon,
  P3 as PinIcon,
  E26 as PinOffIcon,
  b15 as PlugIcon,
  D6 as PresentationIcon,
  H19 as QuoteIcon,
  k6 as RemoveFormattingIcon,
  k7 as RepeatIcon,
  x7 as ReplyIcon,
  b11 as Rows3Icon,
  I7 as ScrollTextIcon,
  H16 as ShieldIcon,
  S7 as SignatureIcon,
  S6 as SmartphoneIcon,
  H12 as SquareCodeIcon,
  H13 as SquareIcon,
  E13 as SquareSlashIcon,
  S4 as StarIcon,
  x4 as StrikethroughIcon,
  H9 as TableIcon,
  h2 as TargetIcon,
  w3 as TextSearchIcon,
  k2 as Trash2Icon,
  k3 as TriangleAlertIcon,
  H5 as TypeIcon,
  V as UnlinkIcon,
  H4 as VideoIcon,
  S as WandSparklesIcon,
  w as WifiOffIcon
};
