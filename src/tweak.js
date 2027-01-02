// 纯情の助手，jinsb 版。源自 cpdd18/chunqing-ios 2.8 (MIT)，见 LICENSE。
(function () {
  "use strict";
  if (typeof __memory !== "undefined") throw new Error("anti-revoke needs jinsb host engine");

  var cfg = {}, strCfg = {}, entries = [], seen = {}, counts = {}, active = true, stopRetry = null, stopReport = null;
  var boolKeys = ["antiRevoke", "revokeNotice", "revokeInlineRed", "revokeBanner", "revokeLocalNotice",
    "openColorPicker", "hideTypingState", "multiSelectLimit", "forwardLimit", "scanRearCameraEnabled",
    "adBlockEnabled", "ads.timeline", "ads.mini", "ads.list", "ads.article", "diagnostics"];
  var textKeys = ["revokeTipText", "revokeTipColor"];
  var info = function (s) { log("[chunqing] " + s); };
  var once = function (k, m) { if (!seen[k]) { seen[k] = true; info(m); } };
  var tick = function (k) { counts[k] = (counts[k] || 0) + 1; once("hit:" + k, "首次触发 " + k); };

  function enabled(k) {
    if ((k === "revokeBanner" || k === "revokeLocalNotice" || k === "revokeNotice" || k === "revokeInlineRed") && !cfg.antiRevoke) return false;
    if (k === "visualMarks") return active && cfg.antiRevoke && (cfg.revokeNotice || cfg.revokeInlineRed);
    return active && cfg[k] && (k.indexOf("ads.") !== 0 || cfg.adBlockEnabled);
  }
  function readPrefs() {
    var next = {}, nextStr = {};
    boolKeys.forEach(function (k) {
      try { var v = pref(k); next[k] = v === true || v === 1 || v === "1"; } catch (_) { next[k] = false; }
    });
    textKeys.forEach(function (k) {
      try { var v = pref(k); nextStr[k] = v != null ? String(v) : ""; } catch (_) { nextStr[k] = ""; }
    });
    cfg = next; strCfg = nextStr;
  }
  function supports(obj, sel) {
    try { return !!obj && !!obj.call("respondsToSelector:", sel); } catch (_) { return false; }
  }
  function fastGet(obj, sel) {
    if (obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, sel) && typeof obj[sel] !== "function") return obj[sel];
    if (!obj || typeof obj.call !== "function") return undefined;
    try { return obj.call(sel); } catch (_) { return undefined; }
  }
  function get(obj, sel) {
    if (obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, sel) && typeof obj[sel] !== "function") return obj[sel];
    if (!obj || typeof obj.call !== "function") return undefined;
    if (supports(obj, sel) || !supports(obj, "respondsToSelector:")) { try { return obj.call(sel); } catch (_) {} }
  }
  function first(obj, names) {
    for (var i = 0; obj && i < names.length; i++) { var v = get(obj, names[i]); if (v != null && v !== "") return v; }
  }
  function register(key, name, sel, handler, constant) {
    entries.push({ key: key, name: name, sel: sel, handler: handler, constant: constant, state: "idle", tries: 0, turn: null });
  }
  function install(e) {
    var label = e.name + " " + e.sel;
    if (e.turn) { e.turn(!!enabled(e.key)); return; }
    if (e.state !== "idle" && e.state !== "pending") return;
    if (!enabled(e.key)) { e.state = "idle"; e.tries = 0; return; }
    if (!cls(e.name.replace(/^\+/, ""))) { e.state = ++e.tries < 6 ? "pending" : "failed"; return; }
    if (!e.handler && typeof always === "function") {
      try { var turn = always(e.name, e.sel, e.constant ? 1 : 0); if (typeof turn === "function") { e.turn = turn; e.state = "requested"; return; } } catch (_) {}
    }
    var ok = hook(e.name, e.sel, function () {
      if (!enabled(e.key)) return arguments[1]();
      tick(label);
      return e.handler ? e.handler.apply(null, arguments) : e.constant;
    });
    e.state = ok ? "hooked" : "failed";
    if (!ok) info("未注册 " + label);
  }
  function update(retry) {
    var stats = { hooked: 0, requested: 0, failed: 0, pending: 0, idle: 0 };
    entries.forEach(function (e) {
      if (!retry || e.state === "pending") { try { install(e); } catch (_) { e.state = "failed"; } }
      stats[e.state]++;
    });
    if (stats.pending && !stopRetry) stopRetry = every(3, function () { update(true); });
    if (!stats.pending && stopRetry) { stopRetry(); stopRetry = null; }
    if (!retry || !stats.pending) info("注册汇总 " + JSON.stringify(stats));
  }
  function sync() {
    readPrefs();
    if (!enabled("visualMarks")) clearMarksOnly();
    if (!enabled("revokeLocalNotice") && !enabled("visualMarks")) clearNotices();
    else if (!cfg.revokeBanner) removeBanner();
    if (cfg.openColorPicker) launchColorPicker();
    info("已启用 " + boolKeys.filter(enabled).join(","));
    update(false);
    if (cfg.diagnostics && !stopReport) stopReport = every(30, function () { if (active) info("累计触发 " + JSON.stringify(counts)); });
    else if (!cfg.diagnostics && stopReport) { stopReport(); stopReport = null; }
  }

  function textValue(v) {
    if (typeof v === "string") return v;
    if (!v || typeof v !== "object") return "";
    var out = first(v, ["string", "stringValue", "UTF8String"]);
    return typeof out === "string" ? out : "";
  }
  function xmlOf(wrap) {
    if (typeof wrap === "string") return wrap;
    var names = ["m_nsContent", "msgContent", "content", "m_nsText", "text", "xml"];
    for (var i = 0; i < names.length; i++) {
      var t = textValue(get(wrap, names[i]));
      if (/<revokemsg\b|<replacemsg\b|<newmsgid\b/i.test(t)) return t;
    }
    var sec = /<revokemsg\b[^>]*>[\s\S]*?<\/revokemsg\s*>/i.exec(textValue(get(wrap, "description")));
    return sec ? sec[0] : "";
  }
  function ownRecall(xml, wrap) {
    var re = /(?:你|妳|You)\s*(?:撤回了|已撤回|已收回|recalled a message)/i;
    if (/<replacemsg[^>]*>\s*(?:<!\[CDATA\[\s*)?(?:你|妳|You)\s*(?:撤回了|已撤回|已收回|recalled a message)/i.test(xml)) return true;
    if (!wrap || typeof wrap !== "object") return false;
    var sys = get(wrap, "sysmsg"), data = get(wrap, "revokemsg") || (sys && get(sys, "revokemsg")) || wrap;
    return re.test(textValue(get(data, "replacemsg") || get(data, "replaceMsg")));
  }

  // 颜色解析与系统原生调色器
  var colorMap = { "红": "#FF3B30", "红色": "#FF3B30", "橙": "#FF9500", "橙色": "#FF9500",
    "黄": "#FFCC00", "黄色": "#FFCC00", "绿": "#34C759", "绿色": "#34C759", "青": "#32ADE6",
    "青色": "#32ADE6", "蓝": "#007AFF", "蓝色": "#007AFF", "紫": "#AF52DE", "紫色": "#AF52DE",
    "粉": "#FF2D55", "粉色": "#FF2D55", "黑": "#000000", "黑色": "#000000", "白": "#FFFFFF", "白色": "#FFFFFF" };
  function normalizeHex(raw) {
    var s = String(raw || "").trim();
    if (colorMap[s]) return colorMap[s];
    var m = /^#?([0-9a-fA-F]{6})$/.exec(s);
    return m ? "#" + m[1].toUpperCase() : "";
  }
  function keyWindow() {
    var app = get(cls("UIApplication"), "sharedApplication"), win = get(app, "keyWindow");
    if (!app) return null;
    if (!win && Array.isArray(get(app, "windows"))) win = get(app, "windows").filter(function (w) { return get(w, "isKeyWindow"); })[0] || get(app, "windows")[0];
    if (!win && Array.isArray(get(get(app, "connectedScenes"), "allObjects"))) {
      get(get(app, "connectedScenes"), "allObjects").some(function (sc) {
        var sw = get(sc, "windows");
        if (Array.isArray(sw) && sw.length) win = sw.filter(function (w) { return get(w, "isKeyWindow"); })[0] || sw[0];
        return !!win;
      });
    }
    return win;
  }
  var pickerWaiting = false;
  function launchColorPicker() {
    if (typeof setPref === "function") try { setPref("openColorPicker", false); } catch (_) {}
    if (pickerWaiting || typeof every !== "function") return;
    pickerWaiting = true;
    var stopWait = null, ticks = 0;
    function openNow() {
      var pickerCls = cls("UIColorPickerViewController"), ciCls = cls("CIColor"), win = keyWindow();
      var root = win && get(win, "rootViewController");
      if (!pickerCls || !root) return false;
      while (get(root, "presentedViewController")) root = get(root, "presentedViewController");
      var picker = pickerCls.call("alloc").call("init");
      if (supports(picker, "setSupportsAlpha:")) picker.call("setSupportsAlpha:", false);
      var hex = normalizeHex(strCfg.revokeTipColor);
      if (hex && cls("UIColor")) {
        var n = parseInt(hex.slice(1), 16);
        picker.call("setSelectedColor:", cls("UIColor").call("colorWithRed:green:blue:alpha:",
          ((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1));
      }
      root.call("presentViewController:animated:completion:", picker, true, null);
      var lastHex = hex, stopPoll = null;
      stopPoll = every(0.4, function () {
        try {
          var col = get(picker, "selectedColor");
          if (col && ciCls) {
            var ci = ciCls.call("alloc").call("initWithColor:", col);
            if (ci) {
              var to2 = function (v) { var x = Math.max(0, Math.min(255, Math.round(Number(v) * 255))); return ("0" + x.toString(16)).slice(-2); };
              lastHex = ("#" + to2(get(ci, "red")) + to2(get(ci, "green")) + to2(get(ci, "blue"))).toUpperCase();
            }
          }
          if (!get(picker, "presentingViewController")) {
            stopPoll();
            if (lastHex && typeof setPref === "function") {
              setPref("revokeTipColor", lastHex);
              info("已保存提示颜色 " + lastHex);
            }
          }
        } catch (_) { if (stopPoll) stopPoll(); }
      });
      return true;
    }
    stopWait = every(0.5, function () {
      if (++ticks > 120) { pickerWaiting = false; stopWait(); return; }
      var app = get(cls("UIApplication"), "sharedApplication");
      if (app && Number(get(app, "applicationState")) === 0) {
        pickerWaiting = false; stopWait();
        try { openNow(); } catch (_) {}
      }
    });
  }

  var messageManager = null, recentTips = [], insertingTip = false, noticeGeneration = 0;
  var local2 = "AddLocalMsg:MsgWrap:", local4 = local2 + "fixTime:NewMsgArriveNotify:", local5 = local4 + "Unique:";
  var defaultNoticeText = "已拦截一条撤回，原消息已保留";
  function sessionId(v) { var s = textValue(v).trim(); return /^[A-Za-z0-9_.@-]{1,256}$/.test(s) ? s : ""; }
  function field(xml, tag) {
    var m = new RegExp("<" + tag + ">\\s*(?:<!\\[CDATA\\[([^\\]]{1,256})\\]\\]>|([^<>]{1,256}))\\s*</" + tag + ">", "i").exec(xml);
    return m ? (m[1] || m[2]).trim() : "";
  }
  var cachedMe = "";
  function account() {
    if (cachedMe) return cachedMe;
    cachedMe = sessionId(get(cls("MMContext"), "currentUserName")) || sessionId(get(cls("SettingUtil"), "getCurUsrName"));
    return cachedMe;
  }
  function localWriter() {
    var pick = function (m) {
      return supports(m, local2) ? { manager: m, method: local2 } :
        supports(m, local4) ? { manager: m, method: local4 } :
        supports(m, local5) ? { manager: m, method: local5 } : null;
    };
    var res = pick(messageManager), kind = cls("CMessageMgr");
    if (res || !kind) return res;
    var srcs = [["MMContext", "currentContext"], ["MMServiceCenter", "defaultCenter"]];
    for (var i = 0; i < srcs.length; i++) {
      try {
        var src = get(cls(srcs[i][0]), srcs[i][1]);
        if (supports(src, "getService:") && (res = pick(src.call("getService:", kind)))) return res;
      } catch (_) {}
    }
    return null;
  }
  function newTip() {
    var raw = cls("CMessageWrap") && cls("CMessageWrap").call("alloc");
    if (!raw) return null;
    if (supports(raw, "initWithMsgType:")) return raw.call("initWithMsgType:", 10000);
    var init = supports(raw, "init") ? raw.call("init") : null;
    if (init && supports(init, "setM_uiMessageType:")) init.call("setM_uiMessageType:", 10000);
    else if (init && supports(init, "setM_uiType:")) init.call("setM_uiType:", 10000);
    return init;
  }
  function buildTipContent() {
    var text = String(strCfg.revokeTipText || "").trim() || defaultNoticeText;
    var hex = normalizeHex(strCfg.revokeTipColor);
    if (!hex) return text;
    var esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return '<_wc_custom_link_ color="' + hex + '" href="">' + esc + "</_wc_custom_link_>";
  }
  function insertTip(writer, ctx) {
    var tip = newTip();
    if (!tip) return "构造系统消息失败";
    var pairs = [["setM_nsFromUsr:", ctx.session], ["setM_nsContent:", buildTipContent()], ["setM_uiCreateTime:", ctx.time]];
    if (ctx.recipient) pairs.push(["setM_nsToUsr:", ctx.recipient]);
    for (var i = 0; i < pairs.length; i++) {
      if (!supports(tip, pairs[i][0])) return "缺少字段 " + pairs[i][0];
      tip.call(pairs[i][0], pairs[i][1]);
    }
    if (supports(tip, "setM_uiStatus:")) tip.call("setM_uiStatus:", 4);
    var m = writer.manager, s = ctx.session;
    var res = writer.method === local2 ? m.call(local2, s, tip) :
      writer.method === local4 ? m.call(local4, s, tip, true, false) : m.call(local5, s, tip, true, false, false);
    if (res === false) return "微信拒绝写入";
    tick("已请求本地灰字提示");
    return "";
  }

  // 可选的逐行视觉标记（头像变淡 / 红字时间，关闭时不注册滑动钩子）
  var marks = [], labels = [], markStoreKey = "com.chunqing.jinsb.revokedMarks", dimAlpha = 0.38, badgeTag = 0x43515235;
  var dimmedCells = new WeakSet(), dimmedCount = 0;
  var markNumSet = new Set(), markLocalSet = new Set(), markTokenSet = new Set();
  var svrGetter = "", avatarGetter = "", cellWrapGetter = "";
  var originalKeys = new WeakMap(), nextObject = 0, serverFields = ["m_n64MesSvrID", "m_ui64MesSvrID", "m_n64SvrID"];

  function rebuildMarkIndex() {
    markNumSet.clear(); markLocalSet.clear(); markTokenSet.clear();
    for (var i = 0; i < marks.length; i++) {
      var m = marks[i];
      if (m.id) markNumSet.add(Number(m.id));
      if (m.local) markLocalSet.add(m.local);
      if (m.token) markTokenSet.add(m.token);
    }
  }
  function digits(v) {
    if (typeof v === "number" && !Number.isSafeInteger(v)) return "";
    var s = typeof v === "string" || typeof v === "number" ? String(v).replace(/^0+/, "") : "";
    return /^[1-9]\d{0,19}$/.test(s) ? s : "";
  }
  function serverField(wrap) {
    for (var i = 0; wrap && i < serverFields.length; i++) {
      var name = serverFields[i], raw = get(wrap, name);
      if (raw && typeof raw === "object") raw = textValue(raw);
      if (digits(raw) || (typeof raw === "number" && Number.isInteger(raw) && raw > 0)) return { name: name, raw: raw };
    }
    return { name: "", raw: null };
  }
  function serverId(wrap, fi) {
    if (typeof fi.raw === "number" && !Number.isSafeInteger(fi.raw) && supports(wrap, fi.name) && supports(wrap, "valueForKeyPath:")) {
      try { return digits(textValue(wrap.call("valueForKeyPath:", fi.name + ".stringValue"))); } catch (_) { return ""; }
    }
    return digits(fi.raw);
  }
  function objectKey(obj, create) {
    if (!obj || typeof obj !== "object") return 0;
    var k = originalKeys.get(obj);
    if (!k && create) { k = ++nextObject; originalKeys.set(obj, k); }
    return k || 0;
  }
  function routeOf(wrap) {
    var from = sessionId(get(wrap, "m_nsFromUsr")), to = sessionId(get(wrap, "m_nsToUsr"));
    return { from: from, to: to, room: /@chatroom$/.test(to) ? to : from };
  }
  function loadMarks() {
    try {
      var ud = get(cls("NSUserDefaults"), "standardUserDefaults");
      var raw = ud && supports(ud, "objectForKey:") ? textValue(ud.call("objectForKey:", markStoreKey)) : "";
      var arr = raw ? JSON.parse(raw) : null;
      if (Array.isArray(arr)) { marks = arr.filter(function (m) { return m && m.session && (m.id || m.local); }).slice(-200); rebuildMarkIndex(); }
    } catch (_) {}
  }
  function saveMarks() {
    try {
      var ud = get(cls("NSUserDefaults"), "standardUserDefaults");
      if (!ud || !supports(ud, "setObject:forKey:")) return;
      var keep = marks.filter(function (m) { return m.session && (m.id || m.local); }).slice(-200).map(function (m) {
        return { id: m.id, local: m.local, owner: m.owner, sent: m.sent, recipient: m.recipient, session: m.session, clock: m.clock };
      });
      ud.call("setObject:forKey:", JSON.stringify(keep), markStoreKey);
    } catch (_) {}
  }
  function markFor(wrap) {
    if (!wrap || !marks.length) return null;
    var token = markTokenSet.size ? objectKey(wrap, false) : 0;
    var raw = svrGetter ? fastGet(wrap, svrGetter) : null, name = svrGetter;
    if (raw == null || raw === 0) {
      var data = serverField(wrap);
      raw = data.raw; name = data.name;
      if (name && !svrGetter) svrGetter = name;
    }
    var hitId = raw != null && markNumSet.has(Number(raw));
    var local = (!hitId && !token && markLocalSet.size) ? digits(fastGet(wrap, "m_uiMesLocalID")) : "";
    if (!(token && markTokenSet.has(token)) && !(local && markLocalSet.has(local)) && !hitId) return null;
    var id = serverId(wrap, { name: name, raw: raw }), r = routeOf(wrap), me = account();
    if (me && (r.from === me || sessionId(fastGet(wrap, "m_nsRealChatUsr")) === me)) return null;
    for (var i = marks.length - 1; i >= 0; i--) {
      var m = marks[i], same = token && token === m.token;
      if ((m.owner && me && m.owner !== me) || (m.session && r.room && r.room !== m.session) ||
          (m.id && id && m.id !== id) || (m.local && local && m.local !== local) ||
          (m.recipient && r.to && r.to !== m.recipient)) continue;
      if (!same && (!r.room || r.room !== m.session || ((!id || !m.id) &&
          (!local || local !== m.local || !m.owner || (me !== m.owner && r.to !== m.owner) ||
           (m.sent && digits(fastGet(wrap, "m_uiCreateTime")) && digits(fastGet(wrap, "m_uiCreateTime")) !== m.sent))))) continue;
      return m;
    }
    return null;
  }
  function messageOf(cell) {
    if (!cell) return null;
    if (cellWrapGetter) {
      var cached = cellWrapGetter === "vm" ? fastGet(fastGet(cell, "viewModel"), "messageWrap") : fastGet(cell, cellWrapGetter);
      if (cached) return cached;
    }
    var model = fastGet(cell, "viewModel"), direct = fastGet(model, "messageWrap");
    if (direct) { cellWrapGetter = "vm"; return direct; }
    var names = ["getMessageWrap", "messageWrap", "msgWrap", "m_messageWrap", "m_msgWrap", "msgData", "m_msgData"];
    for (var i = 0; i < names.length; i++) {
      if ((direct = fastGet(cell, names[i]))) { cellWrapGetter = names[i]; return direct; }
    }
    model = model || first(cell, ["messageViewModel", "m_viewModel", "m_messageViewModel", "cellData", "m_cellData"]);
    if (!model) return null;
    if (supports(model, "m_uiMesLocalID") || serverFields.some(function (k) { return supports(model, k); })) return model;
    return first(model, names) || first(first(model, ["parentViewModel", "parentModel"]), names);
  }
  function resolveCell(cell, row, canvas) {
    var wrap = (cell && messageOf(cell)) || (row && row !== cell && messageOf(row));
    if (wrap) return { cell: cell || row, wrap: wrap };
    var children = get(canvas, "subviews"), type = cls("BaseMessageCellView");
    if (!Array.isArray(children)) return null;
    for (var i = 0; i < children.length && i < 6; i++) {
      var c = children[i];
      if (c === cell || get(c, "isHidden")) continue;
      if (!supports(c, "getMessageWrap") && !(type && supports(c, "isKindOfClass:") && c.call("isKindOfClass:", type))) continue;
      if ((wrap = messageOf(c))) return { cell: c, wrap: wrap };
    }
    return null;
  }
  function dimAvatar(cell, faded) {
    if (!cell) return false;
    if (!faded && !dimmedCells.has(cell)) return false;
    var avatar = avatarGetter ? fastGet(cell, avatarGetter) : null;
    if (!avatar) {
      var names = ["getHeadImageView", "m_headImageView", "headImageView"];
      for (var i = 0; i < names.length; i++) {
        if ((avatar = fastGet(cell, names[i]))) { avatarGetter = names[i]; break; }
      }
    }
    if (!avatar) return false;
    try { avatar.call("setAlpha:", faded ? dimAlpha : 1); } catch (_) { return false; }
    if (faded) { if (!dimmedCells.has(cell)) { dimmedCells.add(cell); dimmedCount++; } }
    else if (dimmedCells.delete(cell)) dimmedCount--;
    return true;
  }
  function detachBadge(canvas) {
    var old = canvas && labels.length ? fastGet(canvas, "viewWithTag:", badgeTag) : null;
    if (!old) return;
    try { old.call("removeFromSuperview"); } catch (_) {}
    labels = labels.filter(function (v) { return v !== old; });
  }
  function placeBadge(canvas, m) {
    var b = fastGet(canvas, "bounds");
    if (!Array.isArray(b) || b[2] < 80 || b[3] < 20) return;
    var old = labels.length ? canvas.call("viewWithTag:", badgeTag) : null;
    var title = "对方撤回了一条消息 " + (m.clock || "");
    var frame = [6, b[3] - 20, Math.min(176, b[2] - 12), 18];
    var label = old;
    if (!label) {
      label = cls("UILabel").call("alloc").call("initWithFrame:", frame);
      label.call("setTag:", badgeTag); label.call("setTextAlignment:", 1); label.call("setUserInteractionEnabled:", false);
      var c = cls("UIColor");
      label.call("setTextColor:", c.call("colorWithRed:green:blue:alpha:", 0.76, 0.25, 0.29, 1));
      label.call("setBackgroundColor:", c.call("colorWithWhite:alpha:", 1, 0.78));
      label.call("setFont:", cls("UIFont").call("boldSystemFontOfSize:", 11));
      if (get(label, "layer")) { get(label, "layer").call("setCornerRadius:", 9); label.call("setClipsToBounds:", true); }
      labels.push(label);
      canvas.call("addSubview:", label);
    } else {
      label.call("setFrame:", frame);
    }
    label.call("setText:", title);
  }
  function paint(cell, row) {
    var wrap = (cell && messageOf(cell)) || (row && row !== cell && messageOf(row));
    var targetCell = cell || row, canvas = (row && fastGet(row, "contentView")) || targetCell;
    if (!wrap && row) {
      var src = canvas && resolveCell(cell, row, canvas);
      if (src) { targetCell = src.cell; wrap = src.wrap; }
    }
    if (!wrap) return false;
    var m = marks.length ? markFor(wrap) : null;
    if (m) {
      if (cfg.revokeNotice) dimAvatar(targetCell, true);
      if (cfg.revokeInlineRed && canvas) placeBadge(canvas, m);
      return true;
    }
    if (dimmedCells.has(targetCell)) dimAvatar(targetCell, false);
    if (labels.length && canvas) detachBadge(canvas);
    return false;
  }
  register("visualMarks", "BaseMsgContentViewController", "tableView:willDisplayCell:forRowAtIndexPath:", function (self, orig, tv, row, ip) {
    var r = orig(); if (marks.length && row) try { paint(fastGet(row, "cellView") || row, row); } catch (_) {} return r;
  });
  register("visualMarks", "ChatTableViewCell", "prepareForReuse", function (row, orig) {
    if (dimmedCount > 0) try { var c = fastGet(row, "cellView"); if (c && dimmedCells.has(c)) dimAvatar(c, false); } catch (_) {}
    if (labels.length) try { detachBadge(fastGet(row, "contentView")); } catch (_) {}
    return orig();
  });

  function refreshVisible(target) {
    if (typeof views !== "function") return false;
    var hit = false;
    try {
      views("ChatTableViewCell").forEach(function (row) { if (paint(get(row, "cellView"), row) && target) hit = true; });
    } catch (_) {}
    return hit;
  }
  function remember(ctx) {
    if (!enabled("visualMarks")) return false;
    if (!ctx.token && (!ctx.session || (!ctx.id && !ctx.local))) return false;
    for (var i = 0; i < marks.length; i++) {
      var p = marks[i];
      if (p.owner === ctx.owner && p.session === ctx.session &&
          ((ctx.id && p.id === ctx.id) || (ctx.token && p.token === ctx.token))) {
        ctx.mark = p; return refreshVisible(p);
      }
    }
    var d = new Date(ctx.created), clock = ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
    var m = { id: ctx.id, local: ctx.local, owner: ctx.owner, sent: ctx.sent, token: ctx.token,
      recipient: ctx.peer || (/@chatroom$/.test(ctx.session) ? "" : ctx.owner), session: ctx.session, clock: clock };
    ctx.mark = m; marks.push(m);
    if (marks.length > 200) marks.shift();
    rebuildMarkIndex();
    saveMarks();
    return refreshVisible(m);
  }

  var banner = null;
  function removeBanner() { var old = banner; banner = null; if (old) try { old.call("removeFromSuperview"); } catch (_) {} }
  function showBanner() {
    if (!cfg.revokeBanner || typeof after !== "function") return;
    try {
      var app = get(cls("UIApplication"), "sharedApplication"), win = keyWindow();
      if (!app || Number(get(app, "applicationState")) !== 0 || !win) return;
      var b = get(win, "bounds"), safe = get(win, "safeAreaInsets");
      if (!Array.isArray(b) || b[2] < 180) return;
      var w = Math.min(216, b[2] - 28), top = (Array.isArray(safe) ? safe[0] : 44) + 52;
      var label = cls("UILabel").call("alloc").call("initWithFrame:", [(b[2] - w) / 2, top, w, 34]);
      label.call("setText:", "已拦截一条撤回"); label.call("setTextAlignment:", 1); label.call("setUserInteractionEnabled:", false);
      label.call("setTextColor:", cls("UIColor").call("whiteColor"));
      label.call("setBackgroundColor:", cls("UIColor").call("colorWithWhite:alpha:", 0.18, 0.87));
      if (get(label, "layer")) { get(label, "layer").call("setCornerRadius:", 12); label.call("setClipsToBounds:", true); }
      removeBanner();
      after(3, function () { if (banner === label) removeBanner(); });
      win.call("addSubview:", label);
      banner = label;
    } catch (_) {}
  }
  function clearMarksOnly() {
    labels.forEach(function (v) { try { v.call("removeFromSuperview"); } catch (_) {} });
    labels = [];
    if (dimmedCount > 0) refreshVisible(null);
  }
  function clearNotices() {
    noticeGeneration++; recentTips = []; marks = []; rebuildMarkIndex(); originalKeys = new WeakMap(); messageManager = null;
    removeBanner(); clearMarksOnly();
  }
  function later(sec, fn) { if (typeof after !== "function") fn(); else after(sec, fn); }
  function deliver(ctx, retry) {
    if (ctx.generation !== noticeGeneration || !enabled("antiRevoke") || Date.now() - ctx.created > 10000) return;
    var err = "";
    try {
      var me = account();
      if (ctx.owner && me && me !== ctx.owner) return;
      if (!retry) {
        var found = false; try { found = remember(ctx); } catch (_) {}
        if (found) removeBanner(); else showBanner();
      }
      if (!enabled("revokeLocalNotice") || !ctx.session) return;
      var writer = localWriter();
      if (!writer && !retry) { later(0.65, function () { deliver(ctx, true); }); return; }
      if (!writer) err = "消息管理器不可用";
      else { insertingTip = true; err = insertTip(writer, ctx); }
    } catch (_) { err = "本地消息接口异常"; }
    finally { insertingTip = false; }
    if (err) { recentTips = recentTips.filter(function (t) { return t !== ctx; }); info("撤回提示 " + err); }
  }
  function blocked(xml, wrap, chat, origin) {
    tick("防撤回已拦截");
    if ((!enabled("revokeLocalNotice") && !enabled("visualMarks") && !enabled("revokeBanner")) || insertingTip) return;
    try {
      var header = xml.replace(/<replacemsg\b[^>]*>[\s\S]*?<\/replacemsg\s*>/ig, "");
      var me = account(), to = sessionId(get(wrap, "m_nsToUsr"));
      var sys = wrap && typeof wrap === "object" ? get(wrap, "sysmsg") : null;
      var data = (wrap && typeof wrap === "object" && (get(wrap, "revokemsg") || (sys && get(sys, "revokemsg")))) || wrap;
      var source = (origin && (get(origin, "messageWrap") || origin)) ||
        (wrap && typeof wrap === "object" && first(wrap, ["originMsgWrap", "msgWrap", "m_msgWrap", "messageWrap"]));
      if (source && get(source, "messageWrap")) source = get(source, "messageWrap");
      var r = routeOf(source);
      var session = sessionId(chat) || sessionId(get(chat, "m_nsUsrName")) || sessionId(field(header, "session")) ||
        sessionId(get(data, "session")) || sessionId(get(wrap, "session")) || sessionId(get(wrap, "chatName"));
      if (r.room && r.room !== me && !/@chatroom$/.test(session)) session = r.room;
      if (!session || session === me) {
        var cands = [r.from, r.to, sessionId(get(wrap, "m_nsFromUsr")), to, sessionId(get(data, "fromusr"))];
        session = cands.filter(function (v) { return /@chatroom$/.test(v); })[0] || cands.filter(function (v) { return v && v !== me; })[0] || "";
      }
      var id = serverId(source, serverField(source)) || digits(field(header, "newmsgid"));
      if (!id && data && typeof data === "object") {
        var oid = get(data, "newmsgid") || get(data, "newMsgId") || get(data, "originMsgSvrId");
        id = digits(oid) || digits(textValue(oid));
      }
      var local = digits(get(source, "m_uiMesLocalID")), sent = digits(get(source, "m_uiCreateTime"));
      var recipient = r.to && r.to !== session && r.from === session ? r.to : "", owner = me || recipient;
      var token = objectKey(source, true), exact = id || local || token, now = Date.now();
      var key = owner + "/" + session + "/" + (id || (local ? "L" + local : token ? "O" + token : "?"));
      recentTips = recentTips.filter(function (t) { return t.until > now; });
      var prev = recentTips.filter(function (t) { return t.key === key; })[0];
      if (prev) {
        if (token && (!prev.token || (local && !prev.local))) {
          prev.token = token; prev.local = local || prev.local; prev.sent = sent || prev.sent; prev.peer = recipient || prev.peer;
          if (prev.mark) {
            prev.mark.token = token; prev.mark.local = prev.local; prev.mark.sent = prev.sent; prev.mark.recipient = prev.peer || prev.mark.recipient;
            saveMarks(); rebuildMarkIndex(); later(0.12, function () { refreshVisible(prev.mark); });
          }
        }
        return;
      }
      var ctx = { key: key, id: id, local: local, token: token, sent: sent, peer: recipient, session: session, owner: owner,
        generation: noticeGeneration, recipient: owner || (to !== session ? to : ""), time: Math.floor(now / 1000),
        created: now, until: now + (exact ? 60000 : 1000) };
      recentTips.push(ctx); if (recentTips.length > 64) recentTips.shift();
      later(0.12, function () { deliver(ctx, false); });
    } catch (_) {}
  }
  function protect(self, orig, wrap, chat, origin) {
    if (Array.isArray(wrap)) {
      if (!wrap.length) return true;
      var items = wrap.map(function (it) { var x = xmlOf(it); return { item: it, xml: x, own: ownRecall(x, it) }; });
      if (items.every(function (it) { return it.own; })) return orig();
      items.forEach(function (it) { if (!it.own) blocked(it.xml, it.item, chat, origin); });
      return true;
    }
    var xml = xmlOf(wrap);
    if (ownRecall(xml, wrap)) return orig();
    blocked(xml, wrap, chat, origin);
    return true;
  }

  ["MessageRevokeMgr", "MessageBatchRevokeMgr"].forEach(function (c) { register("antiRevoke", c, "onRevokeMsg:", protect); });
  ["addRevokeWrap:toChat:originMsgWrap:", "addRevokeWrapLegacy:toChat:originMsgWrap:",
   "addRevokeWrapNewFormat:toChat:originMsgWrap:"].forEach(function (s) { register("antiRevoke", "MessageRevokeMgr", s, protect); });
  register("revokeLocalNotice", "CMessageMgr", "AsyncOnAddMsgForSession:MsgWrap:NewMsgArriveNotify:", function (self, orig) {
    if (!insertingTip) messageManager = self; return orig();
  });
  register("antiRevoke", "CMessageMgr", "AsyncOnAddMsg:MsgWrap:", function (self, orig, session, wrap) {
    if (enabled("revokeLocalNotice") && !insertingTip) messageManager = self;
    if (Number(get(wrap, "m_uiMessageType")) !== 10002) return orig();
    var xml = xmlOf(wrap);
    if (!/<revokemsg(?:\s|>)/i.test(xml) || ownRecall(xml, wrap)) return orig();
    blocked(xml, wrap, session);
  });

  register("hideTypingState", "TypingController", "sendChatStatusInternal:", function (self, orig, st) {
    if (Number(st) !== 1) return orig(); tick("隐藏文字输入"); return false;
  });
  register("hideTypingState", "TypingController", "trySendTyping:", function (self, orig, st) {
    if (Number(st) !== 1) return orig(); tick("隐藏文字输入");
  });

  function multi(self, orig) { var n = orig(); return typeof n === "number" && n >= 100 && n < 500 ? 500 : n; }
  register("multiSelectLimit", "BaseMsgContentViewController", "getMultiSelectMaxCount", multi);
  register("multiSelectLimit", "BaseMsgContentViewController", "uiMultiSelectMaxCount", multi);
  register("multiSelectLimit", "BaseMsgContentViewMultiSelectLogic", "getMultiSelectMaxCount", multi);

  function raiseLimit(picker) {
    if (!supports(picker, "setMaxSelectionCount:")) return;
    var n = get(picker, "maxSelectionCount");
    if (typeof n === "number" && (n <= 0 || n >= 50)) return;
    try { picker.call("setMaxSelectionCount:", 50); tick("请求转发上限 50"); } catch (_) {}
  }
  ["SessionSelectController", "MultiSelectContactsViewController"].forEach(function (name) {
    register("forwardLimit", name, "viewDidLoad", function (self, orig) { var r = orig(); raiseLimit(self); return r; });
  });
  register("forwardLimit", "SessionSelectController", "checkAndAllowNewSelect:", function (self, orig) { raiseLimit(self); return orig(); });

  register("scanRearCameraEnabled", "CameraScannerView", "defaultCaptureDevice", function (self, orig) {
    var cur = orig();
    if (Number(get(cur, "position")) !== 2 || !supports(self, "wideAngleCameraDeviceWithPosition:")) return cur;
    try { var rear = self.call("wideAngleCameraDeviceWithPosition:", 1); if (Number(get(rear, "position")) === 1) { tick("扫码切换后置"); return rear; } } catch (_) {}
    return cur;
  });

  [
    ["ads.timeline", "WCAdvertiseDataHelper", "IsAdvertiseDataValid:dataItem:", false],
    ["ads.timeline", "WCAdDynamicCanvasServerData", "isValid", false],
    ["ads.timeline", "WCAdvertisePushService", "handlePushMsg:"],
    ["ads.timeline", "WCAdvertiseDataHelper", "addAdvertiseDataList:"],
    ["ads.timeline", "WCCanvasDynamicDataLoader", "handleAdCanvasInfoResponse:"],
    ["ads.mini", "WAAppTask", "splashAD_sendShouldShowIfAllowed", false],
    ["ads.mini", "WAAppTask", "isSplashADFinished", true],
    ["ads.mini", "WAAppTaskSplashADConfig", "canShowSplashADWindow", false],
    ["ads.mini", "WAAppTaskSplashADConfig", "canHotStartShowSplashAD", false],
    ["ads.mini", "WAAppTaskSplashADConfig", "splashADHasContent", false],
    ["ads.mini", "WAJSCoreService", "preloadMagicAdMiniProgramServiceIfNeeded"],
    ["ads.mini", "WAJSCoreService", "initMagicAdMiniProgramServiceIfNeeded"],
    ["ads.list", "BrandTLExptConfig", "isExptNotShowAd", true],
    ["ads.list", "BrandTLFlutterViewController", "enableAd", false],
    ["ads.list", "_TtC6WeChat19MagicAdBrandService", "shouldPreLayoutWhenExpose", false],
    ["ads.list", "BrandTLCanvasCardMgr", "handleBizAdNotifyNewXml:"],
    ["ads.list", "MagicAdPushMgrService", "handleAdMsg:"],
    ["ads.article", "WebviewJSEventHandler_getAdIdInfo", "checkUrlValid", false]
  ].forEach(function (item) { register(item[0], item[1], item[2], null, item[3]); });

  register("ads.list", "+BrandTimelineMsgMgr", "canTimlineMsgDiscard:", function (self, orig, message) {
    var content = get(message, "m_nsContent");
    if (typeof content !== "string" || !content) return orig();
    var parser = cls("BrandAdDataParser"), sels = ["aidForContent:", "traceIdForContent:"];
    for (var i = 0; i < sels.length; i++) {
      if (!supports(parser, sels[i])) continue;
      try {
        var v = parser.call(sels[i], content);
        if ((typeof v === "string" && v.length) || (typeof v === "number" && v > 0)) { tick("公众号广告已过滤"); return true; }
      } catch (_) {}
    }
    return orig();
  });
  register("ads.article", "JSEvent", "initWithDelegate:parameters:", function (self, orig, delegate, params) {
    var url = params && params.reqUrl;
    if (typeof url === "string" && /^(?:https?:\/\/mp\.weixin\.qq\.com(?::\d+)?\/|\/?)mp\/getappmsgad(?:[?#]|$)/i.test(url)) {
      tick("公众号文章广告已过滤"); return null;
    }
    return orig();
  });

  loadMarks();
  info("2.8.0-jinsb.19 / 微信 8.0.81");
  onPrefs(sync);
  onSwitch(function (on) { active = !!on; if (active) { loadMarks(); sync(); } else clearNotices(); });
  sync();
})();
