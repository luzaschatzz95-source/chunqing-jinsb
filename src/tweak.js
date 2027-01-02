// 纯情の助手，jinsb 版。源自 cpdd18/chunqing-ios 2.8 (MIT)，见 LICENSE。
// 对照微信 8.0.81 日志。只通过 jinsb 公开的脚本接口工作。
(function () {
  "use strict";
  if (typeof __memory !== "undefined") throw new Error("anti-revoke needs jinsb host engine");

  var cfg = {}, entries = [], seen = {}, counts = {};
  var stopRetry = null, stopReport = null, active = true;
  var keys = ["antiRevoke", "revokeNotice", "revokeBanner", "revokeLocalNotice", "hideTypingState", "multiSelectLimit", "forwardLimit",
    "scanRearCameraEnabled", "adBlockEnabled", "ads.timeline", "ads.mini",
    "ads.list", "ads.article", "diagnostics"];

  function info(s) { log("[chunqing] " + s); }
  function once(key, message) {
    if (!seen[key]) { seen[key] = true; info(message); }
  }
  function tick(key) {
    counts[key] = (counts[key] || 0) + 1;
    once("hit:" + key, "首次触发 " + key);
  }
  function enabled(key) {
    if ((key === "revokeBanner" || key === "revokeLocalNotice") && !enabled("revokeNotice")) return false;
    if (key === "revokeNotice" && !cfg.antiRevoke) return false;
    return active && cfg[key] && (key.indexOf("ads.") !== 0 || cfg.adBlockEnabled);
  }
  function readPrefs() {
    var next = {};
    keys.forEach(function (key) {
      try {
        var value = pref(key);
        next[key] = value === true || value === 1 || value === "1";
        if (value == null) once("missing:" + key, "未读到设置 " + key);
      } catch (_) {
        next[key] = false;
        once("pref:" + key, "读取设置失败 " + key);
      }
    });
    cfg = next;
  }

  // 全部使用已声明的方法。未知键不交给 valueForKey:，远端的异常可能使微信退出。
  function supports(obj, sel) {
    try { return !!obj && !!obj.call("respondsToSelector:", sel); } catch (_) { return false; }
  }
  function get(obj, sel) {
    if (obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, sel) &&
        typeof obj[sel] !== "function") return obj[sel];
    if (!obj || typeof obj.call !== "function") return undefined;
    if (supports(obj, sel) || !supports(obj, "respondsToSelector:")) {
      try { return obj.call(sel); } catch (_) { return undefined; }
    }
    return undefined;
  }
  function register(key, name, sel, handler, constant) {
    entries.push({ key: key, name: name, sel: sel, handler: handler,
      constant: constant, state: "idle", tries: 0, turn: null });
  }
  function fixed(key, name, sel, value) {
    register(key, name, sel, null, value);
  }
  function install(e) {
    var label = e.name + " " + e.sel;
    if (e.turn) { e.turn(!!enabled(e.key)); return; }
    if (e.state !== "idle" && e.state !== "pending") return;
    if (!enabled(e.key)) { e.state = "idle"; e.tries = 0; return; }
    if (!cls(e.name.replace(/^\+/, ""))) {
      e.state = ++e.tries < 6 ? "pending" : "failed";
      if (e.state === "failed") info("未加载 " + label);
      return;
    }
    if (!e.handler && typeof always === "function") {
      // 2.2.2 即使注册失败也可能返回空操作函数。单独计数，不宣称已命中。
      try {
        var turn = always(e.name, e.sel, e.constant ? 1 : 0);
        if (typeof turn === "function") {
          e.turn = turn;
          e.state = "requested";
          return;
        }
      } catch (_) { once("fallback:" + label, "改用主线程回调 " + label); }
    }
    var ok = hook(e.name, e.sel, function (self, orig) {
      if (!enabled(e.key)) return orig();
      tick(label);
      if (!e.handler) return e.constant;
      return e.handler.apply(null, arguments);
    });
    e.state = ok ? "hooked" : "failed";
    if (!ok) info("未注册 " + label);
  }
  function update(retry) {
    var stats = { hooked: 0, requested: 0, failed: 0, pending: 0, idle: 0 };
    entries.forEach(function (e) {
      if (!retry || e.state === "pending") {
        try { install(e); }
        catch (_) { e.state = "failed"; info("注册或切换失败 " + e.name + " " + e.sel); }
      }
      stats[e.state]++;
    });
    if (stats.pending && !stopRetry) stopRetry = every(3, function () { update(true); });
    if (!stats.pending && stopRetry) { stopRetry(); stopRetry = null; }
    if (!retry || !stats.pending) info("注册汇总 " + JSON.stringify(stats));
  }
  function sync() {
    readPrefs();
    if (!enabled("revokeNotice")) clearNotices();
    else if (!cfg.revokeBanner) removeBanner();
    info("已启用 " + keys.filter(enabled).join(","));
    update(false);
    if (cfg.diagnostics && lastStatus) info("最近一次撤回提示 " + lastStatus);
    if (cfg.diagnostics && lastProbe) info("最近一次撤回参数结构 " + lastProbe);
    if (cfg.diagnostics && !stopReport) {
      stopReport = every(30, function () {
        if (active) info("累计触发 " + JSON.stringify(counts));
      });
    } else if (!cfg.diagnostics && stopReport) { stopReport(); stopReport = null; }
  }

  // 撤回指令。不要把一般系统通知当成撤回。
  function textValue(value) {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object") return "";
    var keys = ["string", "stringValue", "UTF8String"];
    for (var i = 0; i < keys.length; i++) {
      var text = get(value, keys[i]);
      if (typeof text === "string" && text.length) return text;
    }
    return "";
  }
  function dataText(value) {
    if (!value || typeof value !== "object" || !supports(value, "bytes") || !supports(value, "length")) return "";
    var len = Number(get(value, "length"));
    if (!len || len > 65536) return "";
    var strCls = cls("NSString");
    if (!strCls) return "";
    try {
      var s = strCls.call("alloc").call("initWithData:encoding:", value, 4);
      return typeof s === "string" ? s : textValue(s);
    } catch (_) { return ""; }
  }
  function xmlOf(wrap) {
    if (typeof wrap === "string") return wrap;
    var rawData = dataText(wrap);
    if (/<revokemsg\b|<replacemsg\b|<newmsgid\b/i.test(rawData)) return rawData;
    var names = ["m_nsContent", "msgContent", "content", "m_nsText", "text", "xml", "revokeXml", "data"];
    for (var i = 0; i < names.length; i++) {
      var raw = get(wrap, names[i]);
      var text = textValue(raw) || dataText(raw);
      if (/<revokemsg\b|<replacemsg\b|<newmsgid\b/i.test(text)) return text;
    }
    // 对象描述只接受完整的撤回段，避免把其他字段当作会话或消息编号。
    var description = textValue(get(wrap, "description"));
    var section = /<revokemsg\b[^>]*>[\s\S]*?<\/revokemsg\s*>/i.exec(description);
    return section ? section[0] : "";
  }
  function ownRecallText(text) {
    return /^(?:你|妳|You)\s*(?:撤回了|已撤回|已收回|recalled a message)/i.test(String(text || "").trim());
  }
  function ownRecall(xml) {
    return /<replacemsg[^>]*>\s*(?:<!\[CDATA\[\s*)?(?:你|妳|You)\s*(?:撤回了|已撤回|已收回|recalled a message)/i.test(xml);
  }
  function ownRecallWrap(wrap) {
    if (!wrap || typeof wrap !== "object") return false;
    var sys = get(wrap, "sysmsg");
    var data = get(wrap, "revokemsg") || (sys && get(sys, "revokemsg")) || wrap;
    var replace = textValue(get(data, "replacemsg") || get(data, "replaceMsg"));
    return ownRecallText(replace);
  }
  // 先完成撤回拦截，在下一轮事件循环中写本地提示，不在微信处理消息的栈上重复写入。
  var messageManager = null, recentTips = [], insertingTip = false, noticeGeneration = 0;
  var local2 = "AddLocalMsg:MsgWrap:";
  var local4 = "AddLocalMsg:MsgWrap:fixTime:NewMsgArriveNotify:";
  var local5 = local4 + "Unique:";
  var noticeText = "已拦截一条撤回，原消息已保留";

  function sessionId(value) {
    var s = textValue(value).trim();
    return /^[A-Za-z0-9_.@-]{1,256}$/.test(s) ? s : "";
  }
  function field(xml, tag) {
    var match = new RegExp("<" + tag + ">\\s*(?:<!\\[CDATA\\[([^\\]]{1,256})\\]\\]>|([^<>]{1,256}))\\s*</" + tag + ">", "i").exec(xml);
    return match ? (match[1] || match[2]).trim() : "";
  }
  function account() {
    return sessionId(get(cls("MMContext"), "currentUserName")) ||
           sessionId(get(cls("SettingUtil"), "getCurUsrName"));
  }
  function localWriter() {
    function writer(m) {
      // 与原版纯情相同，优先走微信默认的本地消息插入路径。
      if (supports(m, local2)) return { manager: m, method: local2 };
      if (supports(m, local4)) return { manager: m, method: local4 };
      if (supports(m, local5)) return { manager: m, method: local5 };
      return null;
    }
    var result = writer(messageManager);
    if (result) return result;
    var kind = cls("CMessageMgr");
    if (!kind) return null;
    var sources = [["MMContext", "currentContext"], ["MMServiceCenter", "defaultCenter"]];
    for (var i = 0; i < sources.length; i++) {
      try {
        var source = get(cls(sources[i][0]), sources[i][1]);
        if (!supports(source, "getService:")) continue;
        result = writer(source.call("getService:", kind));
        if (result) return result;
      } catch (_) {}
    }
    return null;
  }
  function newTip() {
    var type = cls("CMessageWrap");
    if (!type) return null;
    var raw = type.call("alloc");
    if (!raw) return null;
    if (supports(raw, "initWithMsgType:")) return raw.call("initWithMsgType:", 10000);
    if (!supports(raw, "init") || !supports(raw, "setM_uiMessageType:")) return null;
    var initialized = raw.call("init");
    if (initialized) initialized.call("setM_uiMessageType:", 10000);
    return initialized;
  }
  function insertTip(writer, context) {
    var tip = newTip();
    if (!tip) return "构造系统消息失败";
    var fields = [
      ["setM_nsFromUsr:", context.session],
      ["setM_nsContent:", noticeText],
      ["setM_uiCreateTime:", context.time]
    ];
    if (context.recipient) fields.push(["setM_nsToUsr:", context.recipient]);
    for (var i = 0; i < fields.length; i++) {
      var pair = fields[i];
      if (!supports(tip, pair[0])) return "缺少字段 " + pair[0];
      tip.call(pair[0], pair[1]);
    }
    if (supports(tip, "setM_uiStatus:")) tip.call("setM_uiStatus:", 4);
    var m = writer.manager, session = context.session, result;
    if (writer.method === local2) result = m.call(local2, session, tip);
    else if (writer.method === local4) result = m.call(local4, session, tip, true, false);
    else result = m.call(local5, session, tip, true, false, false);
    if (result === false) return "微信拒绝写入";
    var assigned = Number(get(tip, "m_uiMesLocalID")) > 0;
    info("撤回提示 " + writer.method + (assigned ? " 已分配本地编号" : " 已调用，未确认本地编号"));
    tick("已请求本地灰字提示");
    return "";
  }

  // 行内标记。仅保留本次运行的标识和时间，不保存正文、对象或索引路径。
  var marks = [], labels = [], badgeTag = 0x43515235, extra = 25;
  function digits(v) {
    if (typeof v === "number" && !Number.isSafeInteger(v)) return "";
    var s = typeof v === "string" || typeof v === "number" ? String(v).replace(/^0+/, "") : "";
    return /^[1-9]\d{0,19}$/.test(s) ? s : "";
  }
  // 参考 007over 合集里 YY 与微信增强 Lite 使用的不同字段名。
  var serverFields = ["m_n64MesSvrID", "m_ui64MesSvrID", "m_n64SvrID"];
  function serverField(wrap) {
    for (var i = 0; wrap && i < serverFields.length; i++) {
      var name = serverFields[i], raw = get(wrap, name);
      if (raw && typeof raw === "object") raw = textValue(raw);
      if (digits(raw) || (typeof raw === "number" && Number.isInteger(raw) && raw > 0))
        return { name: name, raw: raw };
    }
    return { name: "", raw: null };
  }
  function serverId(wrap, fieldInfo) {
    var raw = fieldInfo.raw;
    // JS 数字可能已舍入。只对已存在的数值属性在原生侧读取完整十进制字符串。
    if (typeof raw === "number" && !Number.isSafeInteger(raw) &&
        supports(wrap, fieldInfo.name) && supports(wrap, "valueForKeyPath:")) {
      try { return digits(textValue(wrap.call("valueForKeyPath:", fieldInfo.name + ".stringValue"))); }
      catch (_) { return ""; }
    }
    return digits(raw);
  }
  // 仅给原消息对象分配弱引用编号。列表重建对象后仍要核对完整编号和会话。
  var originalKeys = new WeakMap(), nextObject = 0;
  function objectKey(obj, create) {
    if (!obj || typeof obj !== "object") return 0;
    var key = originalKeys.get(obj);
    if (!key && create) { key = ++nextObject; originalKeys.set(obj, key); }
    return key || 0;
  }
  function routeOf(wrap) {
    var from = sessionId(get(wrap, "m_nsFromUsr")), to = sessionId(get(wrap, "m_nsToUsr"));
    return { from: from, to: to, room: /@chatroom$/.test(to) ? to : from };
  }
  function markFor(wrap, stats, target) {
    if (!wrap || !marks.length) return null;
    var data = serverField(wrap), raw = data.raw, token = objectKey(wrap, false);
    var local = marks.some(function (m) { return !!m.local; }) ? digits(get(wrap, "m_uiMesLocalID")) : "";
    if (stats && (raw != null || local)) stats.ids++;
    if (!marks.some(function (m) {
      return (token && m.token === token) || (local && m.local === local) || (m.id && Number(m.id) === Number(raw));
    })) return null;
    var id = serverId(wrap, data);
    if (stats && id && target.id === id) stats.exact++;
    var r = routeOf(wrap), me = account();
    if (me && (r.from === me || sessionId(get(wrap, "m_nsRealChatUsr")) === me)) return null;
    for (var i = marks.length - 1; i >= 0; i--) {
      var m = marks[i], same = token && token === m.token;
      if (m.owner && me && m.owner !== me) continue;
      if (m.session && r.room && r.room !== m.session) continue;
      if (m.id && id && m.id !== id) continue;
      if (m.local && local && m.local !== local) continue;
      if (m.recipient && r.to && r.to !== m.recipient) continue;
      if (!same) {
        if (!r.room || r.room !== m.session) continue;
        if (!id || !m.id) {
          // 仅本地编号时需要独立核对账号，且原消息时间不得冲突。
          if (!local || local !== m.local || !m.owner || (me !== m.owner && r.to !== m.owner)) continue;
          var when = digits(get(wrap, "m_uiCreateTime"));
          if (when && m.sent && when !== m.sent) continue;
        }
      }
      if (stats && target === m) stats.via = same ? "object" : (m.id && id ? "server" : "local");
      return m;
    }
    return null;
  }
  // 只读界面已提供的属性。部分行直接持有消息，部分行通过子视图或模型提供。
  function first(obj, names) {
    for (var i = 0; obj && i < names.length; i++) {
      var v = get(obj, names[i]);
      if (v != null && v !== "") return v;
    }
  }
  function messageOf(cell) {
    var model = get(cell, "viewModel");
    var direct = get(model, "messageWrap");
    if (direct) return direct;
    var names = ["getMessageWrap", "messageWrap", "msgWrap", "m_messageWrap", "m_msgWrap", "msgData", "m_msgData"];
    direct = first(cell, names);
    if (direct) return direct;
    model = model || first(cell, ["messageViewModel", "m_viewModel", "m_messageViewModel", "cellData", "m_cellData"]);
    if (!model) return null;
    if (supports(model, "m_uiMesLocalID") || serverFields.some(function (k) { return supports(model, k); })) return model;
    return first(model, names) || first(first(model, ["parentViewModel", "parentModel"]), names);
  }
  function resolveCell(cell, row, canvas) {
    var wrap = cell && messageOf(cell);
    if (!wrap && row && row !== cell) wrap = messageOf(row);
    if (wrap) return { cell: cell || row, wrap: wrap };
    if (!row) return null;
    // 限定在当前聊天行，避免遍历头像、引用卡片和其他消息的内容。
    var children = get(canvas, "subviews");
    if (!Array.isArray(children)) return null;
    for (var i = 0; i < children.length && i < 6; i++) {
      var child = children[i];
      if (child === cell || get(child, "isHidden")) continue;
      var type = cls("BaseMessageCellView");
      if (!supports(child, "getMessageWrap") &&
          !(type && supports(child, "isKindOfClass:") && child.call("isKindOfClass:", type))) continue;
      wrap = messageOf(child);
      if (wrap) return { cell: child, wrap: wrap };
    }
    return null;
  }
  function ancestor(view, name) {
    var type = cls(name);
    if (!type) return null;
    for (var i = 0; view && i < 12; i++, view = get(view, "superview")) {
      if (supports(view, "isKindOfClass:") && view.call("isKindOfClass:", type)) return view;
    }
    return null;
  }
  function badge(canvas) {
    if (!canvas || !labels.length) return null;
    return canvas.call("viewWithTag:", badgeTag);
  }
  function detach(label) {
    if (!label) return;
    label.call("removeFromSuperview");
    labels = labels.filter(function (v) { return v !== label; });
  }
  function frameOf(cell, canvas, names) {
    for (var i = 0; i < names.length; i++) {
      var v = get(cell, names[i]), r = get(v, "bounds");
      if (!Array.isArray(r) || r[2] < 12 || r[3] < 12 || get(v, "isHidden")) continue;
      if (!supports(v, "convertRect:toView:") || !v.call("isDescendantOfView:", canvas)) continue;
      var frame = v.call("convertRect:toView:", r, canvas);
      if (Array.isArray(frame)) return frame;
    }
    return null;
  }
  function place(cell, canvas, m, label) {
    var b = get(canvas, "bounds");
    if (!Array.isArray(b) || b[2] < 50 || b[3] < 18) { detach(label); return; }
    var bubble = frameOf(cell, canvas, ["m_backgroundImageView", "backgroundImageView", "m_bubbleView", "bubbleView", "m_bgView"]);
    var avatar = frameOf(cell, canvas, ["getHeadImageView", "m_headImageView", "headImageView"]);
    var width = Math.min(176, b[2] - 12), height = 22, size = 12;
    var x = avatar ? Math.max(4, avatar[0] - 8) : 5, y = b[3] - height - 1;
    var bottom = bubble ? bubble[1] + bubble[3] : 0;
    if (avatar) bottom = Math.max(bottom, avatar[1] + avatar[3]);
    var title = "对方撤回了一条消息 " + m.clock;
    if (bubble && bottom <= y) y = Math.min(y, bottom + 1);
    else if (width < 152 || (bubble ? bottom > y : !m.height || b[3] < m.height - 1)) {
      // 行高被缓存或由其他消息类型独立计算时，避开正文，不跨到下一行。
      if (bubble && bubble[0] + bubble[2] + width + 10 <= b[2]) {
        x = bubble[0] + bubble[2] + 5;
        y = Math.max(0, Math.min(y, bubble[1] + bubble[3] - height));
      } else {
        title = "已撤回";
        width = 42; height = 16; size = 10;
        x = Math.max(1, (avatar ? avatar[0] + avatar[2] / 2 : 30) - width / 2);
        y = Math.max(0, Math.min(b[3] - height, avatar ? avatar[1] + avatar[3] : b[3] - height));
      }
    }
    var frame = [Math.min(x, b[2] - width - 2), y, width, height];
    if (!label) {
      label = cls("UILabel").call("alloc").call("initWithFrame:", frame);
      label.call("setTag:", badgeTag);
      label.call("setTextAlignment:", 1);
      label.call("setUserInteractionEnabled:", false);
      var color = cls("UIColor");
      label.call("setTextColor:", color.call("colorWithRed:green:blue:alpha:", 0.76, 0.25, 0.29, 1));
      label.call("setBackgroundColor:", color.call("colorWithWhite:alpha:", 1, 0.72));
      label.call("setClipsToBounds:", true);
    } else {
      var before = get(label, "frame");
      if (!Array.isArray(before) || frame.some(function (v, i) { return Math.abs(v - before[i]) > 0.25; }))
        label.call("setFrame:", frame);
      if (get(label, "text") === title) { m.shown = true; return; }
    }
    label.call("setText:", title);
    label.call("setFont:", cls("UIFont").call("boldSystemFontOfSize:", size));
    var layer = get(label, "layer");
    if (layer) {
      layer.call("setCornerRadius:", height / 2);
      if (supports(layer, "setZPosition:")) layer.call("setZPosition:", 10);
    }
    if (!get(label, "superview")) {
      labels = labels.filter(function (v) { return !!get(v, "superview"); });
      labels.push(label);
      canvas.call("addSubview:", label);
    }
    m.shown = true;
    once("position:" + size, "撤回提示 " + (size === 12 ? "已添加行内时间标记" : "已添加紧凑标记"));
  }
  function paint(cell, row, stats, target) {
    if (!marks.length && !labels.length) return null;
    var canvas = get(row, "contentView") || cell;
    if (!canvas) return null;
    var source = resolveCell(cell, row, canvas);
    if (stats && source) stats.wraps++;
    var old = badge(canvas);
    var m = source && markFor(source.wrap, stats, target);
    if (!m) { if (old && (source || !cell || (row && get(row, "cellView") === cell))) detach(old); return null; }
    place(source.cell, canvas, m, old);
    return m;
  }
  function layout(self, orig) {
    var result = orig();
    if (marks.length || labels.length) {
      try { paint(get(self, "cellView"), self); }
      catch (_) { once("layoutError", "撤回提示 行布局不可用"); }
    }
    return result;
  }
  register("revokeNotice", "ChatTableViewCell", "layoutSubviews", layout);
  register("revokeNotice", "ChatTableViewCell", "prepareForReuse", function (row, orig) {
    try { detach(badge(get(row, "contentView"))); } catch (_) {}
    return orig();
  });
  register("revokeNotice", "BaseMessageCellView", "layoutSubviews", function (cell, orig) {
    var result = orig();
    if (marks.length || labels.length) {
      try {
        paint(cell, ancestor(cell, "ChatTableViewCell"));
      } catch (_) { once("cellError", "撤回提示 气泡布局不可用"); }
    }
    return result;
  });
  register("revokeNotice", "BaseMessageViewModel", "rowHeight", function (model, orig) {
    var h = orig();
    if (marks.length && typeof h === "number" && h > 0) {
      var m = markFor(get(model, "messageWrap"));
      if (m) { m.height = h + extra; return m.height; }
    }
    return h;
  });
  var lastStatus = "";
  function reportMark(status) {
    lastStatus = status;
    info("撤回提示 " + status);
  }
  function refreshMarks(target, retry) {
    if (typeof views !== "function") return "等待消息行布局";
    var tables = [], visited = [], stats = { rows: 0, wraps: 0, ids: 0, exact: 0, matched: 0, errors: 0 };
    function check(cell, row) {
      try {
        var host = row || cell;
        if (!host || visited.indexOf(cell || host) >= 0) return;
        visited.push(cell || host);
        stats.rows++;
        var m = paint(cell, row, stats, target);
        if (m === target && m.shown) {
          stats.matched++;
          var table = ancestor(host, "UITableView");
          if (table && tables.indexOf(table) < 0) tables.push(table);
        }
      } catch (_) { stats.errors++; }
    }
    function each(name, fn) {
      try { views(name).forEach(fn); } catch (_) { stats.errors++; }
    }
    each("ChatTableViewCell", function (row) { check(get(row, "cellView"), row); });
    if (!stats.matched) each("BaseMessageCellView", function (cell) {
      check(cell, ancestor(cell, "ChatTableViewCell"));
    });
    if (!stats.matched) each("UITableView", function (table) {
      var rows = get(table, "visibleCells");
      if (!Array.isArray(rows)) return;
      rows.forEach(function (row) {
        var type = cls("ChatTableViewCell");
        if (type && supports(row, "isKindOfClass:") && row.call("isKindOfClass:", type))
          check(get(row, "cellView"), row);
      });
    });
    if (!retry) try {
      tables.forEach(function (table) {
        if (get(table, "isDragging") || get(table, "isDecelerating") || get(table, "hasUncommittedUpdates")) return;
        // 原先已在底部才跟随行高变化。用户正在翻看历史时不主动滚动。
        var offset = get(table, "contentOffset"), size = get(table, "contentSize");
        var bounds = get(table, "bounds"), inset = get(table, "adjustedContentInset");
        var pinned = [offset, size, bounds, inset].every(Array.isArray) &&
          Math.abs(offset[1] + bounds[3] - inset[2] - size[1]) < 3;
        table.call("reloadData");
        if (pinned) {
          table.call("layoutIfNeeded");
          var next = get(table, "contentSize");
          if (!Array.isArray(next)) return;
          var delta = next[1] - size[1];
          if (delta > 0 && delta <= extra + 1)
            table.call("setContentOffset:animated:", [offset[0], offset[1] + delta], false);
        }
      });
    } catch (_) { stats.errors++; }
    return (stats.matched ? "已匹配" : "未匹配") + " " + JSON.stringify(stats);
  }
  function recheck(m, generation) {
    if (generation !== noticeGeneration || !enabled("revokeNotice") || marks.indexOf(m) < 0) return;
    var me = account();
    if (m.owner && me && me !== m.owner) return;
    m.shown = false;
    var result = refreshMarks(m, true);
    reportMark("复查 " + result);
    if (m.shown) removeBanner();
    if (cfg.diagnostics && !m.shown && !cfg.revokeBanner) showBanner("未定位到原消息行");
  }
  // 仅为界面标记恢复会话。完整编号须对应唯一的可见收件行。
  function visibleSession(context) {
    if (!context.id || typeof views !== "function") return "";
    var matches = [], me = account() || context.owner;
    function inspect(cell, row) {
      var source = resolveCell(cell, row, get(row, "contentView") || cell);
      if (!source) return;
      var wrap = source.wrap;
      if (serverId(wrap, serverField(wrap)) !== context.id) return;
      var route = routeOf(wrap);
      var own = me && (route.from === me || sessionId(get(wrap, "m_nsRealChatUsr")) === me);
      var wrongAccount = me && route.to && route.to !== me && route.to !== route.room;
      matches.push(own || wrongAccount ? "" : route.room);
    }
    try {
      var rows = views("ChatTableViewCell");
      rows.forEach(function (row) { inspect(get(row, "cellView"), row); });
      if (!rows.length) views("BaseMessageCellView").forEach(function (cell) {
        inspect(cell, ancestor(cell, "ChatTableViewCell"));
      });
    } catch (_) { return ""; }
    return matches.length === 1 ? matches[0] : "";
  }
  function remember(context) {
    if (!context.session && context.id) {
      var room = visibleSession(context);
      if (room) {
        info("撤回提示 完整编号唯一匹配可见行");
        context = Object.assign({}, context, { session: room });
      }
    }
    if (!context.token && (!context.session || (!context.id && !context.local))) {
      reportMark(!context.session ? "缺少会话" : "缺少原消息编号");
      if (cfg.diagnostics && !cfg.revokeBanner) showBanner(!context.session ? "未识别会话" : "缺少原消息编号");
      return;
    }
    for (var i = 0; i < marks.length; i++) {
      var prior = marks[i];
      if (prior.owner === context.owner && prior.session === context.session &&
          ((context.id && prior.id === context.id) || (context.token && prior.token === context.token))) {
        context.mark = prior;
        return prior.shown;
      }
    }
    var date = new Date(context.created);
    var clock = ("0" + date.getHours()).slice(-2) + ":" + ("0" + date.getMinutes()).slice(-2);
    var m = { id: context.id, local: context.local, owner: context.owner,
      sent: context.sent, token: context.token, recipient: context.peer || (/@chatroom$/.test(context.session) ? "" : context.owner),
      session: context.session, clock: clock, shown: false };
    context.mark = m;
    marks.push(m);
    if (marks.length > 128) marks.shift();
    reportMark("初查 " + refreshMarks(m, false));
    // 重新加载消息列表会销毁旧行，下一轮从当前视图重新查找，不保留旧行引用。
    if (typeof after === "function" && typeof views === "function")
      after(0.55, function () { recheck(m, context.generation); });
    return m.shown;
  }
  function clearMarks() {
    var tables = [];
    marks = [];
    originalKeys = new WeakMap();
    lastStatus = "";
    labels.forEach(function (v) {
      try {
        var table = ancestor(v, "UITableView");
        if (table && tables.indexOf(table) < 0) tables.push(table);
        v.call("removeFromSuperview");
      } catch (_) {}
    });
    labels = [];
    tables.forEach(function (t) { try { t.call("reloadData"); } catch (_) {} });
  }

  // 浮条独立于聊天记录，只在微信前台显示，不显示联系人或消息内容。
  var banner = null;
  function removeBanner() {
    var old = banner;
    banner = null;
    if (old) try { old.call("removeFromSuperview"); } catch (_) {}
  }
  function showBanner(status) {
    if ((!cfg.revokeBanner && !status) || typeof after !== "function") return;
    try {
      var app = get(cls("UIApplication"), "sharedApplication");
      if (!app || Number(get(app, "applicationState")) !== 0) return;
      var win = get(app, "keyWindow");
      if (!win) {
        var windows = get(app, "windows");
        if (Array.isArray(windows)) win = windows.filter(function (w) { return get(w, "isKeyWindow"); })[0] || windows[0];
      }
      if (!win) {
        var scenes = get(app, "connectedScenes");
        var list = scenes && get(scenes, "allObjects");
        if (Array.isArray(list)) {
          for (var i = 0; i < list.length && !win; i++) {
            var sw = get(list[i], "windows");
            if (Array.isArray(sw) && sw.length)
              win = sw.filter(function (w) { return get(w, "isKeyWindow"); })[0] || sw[0];
          }
        }
      }
      var bounds = get(win, "bounds"), safe = get(win, "safeAreaInsets");
      if (!Array.isArray(bounds) || bounds[2] < 180) return;
      var width = Math.min(216, bounds[2] - 28);
      var top = (Array.isArray(safe) ? safe[0] : 44) + 52;
      var label = cls("UILabel").call("alloc").call("initWithFrame:", [(bounds[2] - width) / 2, top, width, 34]);
      label.call("setText:", status || "已拦截一条撤回");
      label.call("setTextAlignment:", 1);
      label.call("setUserInteractionEnabled:", false);
      label.call("setTextColor:", cls("UIColor").call("whiteColor"));
      label.call("setBackgroundColor:", cls("UIColor").call("colorWithWhite:alpha:", 0.18, 0.87));
      var layer = get(label, "layer");
      if (layer) { layer.call("setCornerRadius:", 12); label.call("setClipsToBounds:", true); }
      removeBanner();
      after(3, function () { if (banner === label) removeBanner(); });
      win.call("addSubview:", label);
      banner = label;
    } catch (_) { once("noBanner", "撤回提示 浮条不可用"); }
  }
  function clearNotices() {
    noticeGeneration++;
    recentTips = [];
    clearMarks();
    messageManager = null;
    removeBanner();
  }
  function later(seconds, fn) {
    if (typeof after !== "function") { fn(); return; }
    after(seconds, fn);
  }
  function deliver(context, retry) {
    if (context.generation !== noticeGeneration || !enabled("revokeNotice")) return;
    if (Date.now() - context.created > 10000) return;
    var error = "";
    try {
      var me = account();
      if (context.owner && me && me !== context.owner) return;
      if (!retry) {
        var found = false;
        try { found = remember(context); } catch (_) { once("markError", "撤回提示 标记暂不可用"); }
        if (found) removeBanner();
        else showBanner();
      }
      if (!cfg.revokeLocalNotice) return;
      if (!context.session) { info("撤回提示 通知缺少会话，跳过额外灰字写入"); return; }
      var writer = localWriter();
      if (!writer && !retry) {
        later(0.65, function () { deliver(context, true); });
        return;
      }
      if (!writer) error = "消息管理器不可用";
      else {
        insertingTip = true;
        error = insertTip(writer, context);
      }
    } catch (_) {
      error = "本地消息接口异常";
    } finally { insertingTip = false; }
    if (error) {
      recentTips = recentTips.filter(function (t) { return t !== context; });
      info("撤回提示 " + error);
    }
  }
  function blocked(xml, wrap, chat, origin) {
    tick("防撤回已拦截");
    if (!cfg.revokeNotice || insertingTip) return;
    try {
      // 仅去掉撤回文案，不丢弃排在文案之后的 session 和 newmsgid。
      var header = xml.replace(/<replacemsg\b[^>]*>[\s\S]*?<\/replacemsg\s*>/ig, "");
      var me = account(), to = sessionId(get(wrap, "m_nsToUsr"));
      var sys = wrap && typeof wrap === "object" ? get(wrap, "sysmsg") : null;
      var data = (wrap && typeof wrap === "object" && (get(wrap, "revokemsg") || (sys && get(sys, "revokemsg")))) || wrap;
      var source = (origin && (get(origin, "messageWrap") || origin)) ||
        (wrap && typeof wrap === "object" && first(wrap, ["originMsgWrap", "msgWrap", "m_msgWrap", "messageWrap"]));
      if (source && get(source, "messageWrap")) source = get(source, "messageWrap");
      var r = routeOf(source);
      var session = sessionId(chat) || sessionId(get(chat, "m_nsUsrName")) ||
        sessionId(field(header, "session")) ||
        sessionId(get(data, "session")) || sessionId(get(wrap, "session")) ||
        sessionId(get(wrap, "chatName")) || sessionId(get(wrap, "m_nsChatName")) ||
        sessionId(get(data, "chatName"));
      if (r.room && r.room !== me && !/@chatroom$/.test(session)) session = r.room;
      if (!session || session === me) {
        var direct = sessionId(get(wrap, "GetChatName"));
        if (!direct || direct === me) direct = sessionId(get(wrap, "m_fromChatUserName"));
        var candidates = [direct, r.from, r.to, sessionId(get(wrap, "m_nsFromUsr")), to,
          sessionId(get(data, "fromusr")), sessionId(get(data, "fromUser")), sessionId(get(data, "toUser"))];
        session = candidates.filter(function (v) { return /@chatroom$/.test(v); })[0] ||
          candidates.filter(function (v) { return v && v !== me; })[0] || "";
      }
      // 只采用原消息的本地编号。撤回通知本身有另一个编号。
      var id = serverId(source, serverField(source)) || digits(field(header, "newmsgid"));
      // 有些通知已转换为字段字典。只读取明确指向原消息的编号。
      if (!id && data && typeof data === "object") {
        var originalId = get(data, "newmsgid") || get(data, "newMsgId") || get(data, "originMsgSvrId");
        id = digits(originalId) || digits(textValue(originalId));
      }
      var local = digits(get(source, "m_uiMesLocalID")), sent = digits(get(source, "m_uiCreateTime"));
      var recipient = r.to && r.to !== session && r.from === session ? r.to : "";
      var owner = me || recipient;
      var token = objectKey(source, true);
      var exact = id || local || token;
      var key = owner + "/" + session + "/" + (id || (local ? "L" + local : token ? "O" + token : "?"));
      var now = Date.now();
      recentTips = recentTips.filter(function (t) { return t.until > now; });
      if (cfg.diagnostics || !session || !exact) info("撤回提示 线索 " + JSON.stringify({
        xml: !!xml, origin: !!source, session: !!session, server: !!id, local: !!local, owner: !!owner
      }));
      var previous = recentTips.filter(function (t) { return t.key === key; })[0];
      if (previous) {
        // 同一条消息的后续回调可能才有原消息对象。只按完整键补充，不按时间拼接。
        if (token && (!previous.token || (local && !previous.local))) {
          previous.token = token;
          previous.local = local || previous.local;
          previous.sent = sent || previous.sent;
          previous.peer = recipient || previous.peer;
          if (previous.mark) {
            var mark = previous.mark;
            mark.token = token;
            mark.local = previous.local;
            mark.sent = previous.sent;
            mark.recipient = previous.peer || mark.recipient;
            later(0.12, function () { recheck(mark, previous.generation); });
          }
        }
        return;
      }
      var context = { key: key, id: id, local: local, token: token, sent: sent, peer: recipient,
        session: session, owner: owner, generation: noticeGeneration,
        recipient: owner || (to !== session ? to : ""), time: Math.floor(now / 1000),
        created: now, until: now + (exact ? 60000 : 1000) };
      recentTips.push(context);
      if (recentTips.length > 64) recentTips.shift();
      later(0.12, function () { deliver(context, false); });
    } catch (_) { info("撤回提示 排队异常，继续保留原消息"); }
  }
  // 读不出撤回内容时只记录参数结构：类型、类名、可用字段名。不记录任何字段值。
  var probes = 0, lastProbe = "";
  var probeFields = ["m_nsContent", "m_nsFromUsr", "m_nsToUsr", "m_nsRealChatUsr", "m_uiMessageType", "m_uiMesLocalID",
    "m_uiCreateTime", "msgContent", "content", "revokemsg", "sysmsg", "session", "newmsgid", "newMsgId", "msgWrap",
    "m_msgWrap", "messageWrap", "originMsgWrap", "chatName", "m_nsChatName", "svrId", "msgId", "bytes", "length",
    "fromUserName", "toUserName", "createTime", "msgSource", "clientMsgId", "revokeContent", "revokeMsg",
    "msgList", "items", "wraps", "count"].concat(serverFields);
  function shape(value) {
    if (value == null) return { type: "空" };
    if (typeof value === "string")
      return { type: "string", length: value.length, revoke: /<revokemsg\b/i.test(value) };
    if (typeof value !== "object") return { type: typeof value };
    if (Array.isArray(value))
      return { type: "array", length: value.length, items: value.slice(0, 3).map(shape) };
    var isProxy = typeof value.call === "function";
    var clsName = "";
    if (isProxy) {
      try { clsName = String(value.call("class") || ""); } catch (_) {}
    }
    var desc = textValue(get(value, "description"));
    if (!clsName) {
      var name = /^<([A-Za-z_][A-Za-z0-9_.]{0,80})[:>]/.exec(desc);
      clsName = name ? name[1] : "";
    }
    var keys = Object.keys(value).filter(function (k) {
      return k !== "call" && /^[A-Za-z0-9_.-]{1,40}$/.test(k);
    }).slice(0, 20);
    var out = { type: "object", proxy: isProxy, "class": clsName,
      responds: isProxy ? supports(value, "respondsToSelector:") : false,
      keys: keys,
      fields: isProxy ? probeFields.filter(function (k) { return supports(value, k); }) : [] };
    if (isProxy && !out.fields.length) {
      var direct = [];
      ["description", "m_nsContent", "msgContent", "content", "revokemsg", "session", "newmsgid", "originMsgWrap", "msgWrap"].forEach(function (k) {
        try {
          var v = value.call(k);
          if (v !== undefined) direct.push(k + ":" + (v === null ? "null" : typeof v));
        } catch (e) {
          if (k === "m_nsContent") out.err = String(e).slice(0, 80);
        }
      });
      if (direct.length) out.direct = direct;
    }
    if (desc) out.desc = { len: desc.length, head: desc.slice(0, 1), revoke: /<revokemsg\b/i.test(desc) };
    return out;
  }
  function logProbe(wrap, chat, origin) {
    try { lastProbe = JSON.stringify([wrap, chat, origin].map(shape)); } catch (_) {}
    if (!cfg.diagnostics || probes >= 6 || !lastProbe) return;
    probes++;
    info("撤回提示 参数结构 " + lastProbe);
  }
  function protect(self, orig, wrap, chat, origin) {
    if (Array.isArray(wrap)) {
      if (!wrap.length) { logProbe(wrap, chat, origin); return true; }
      var items = wrap.map(function (item) {
        var itemXml = xmlOf(item);
        return { item: item, xml: itemXml, own: ownRecall(itemXml) || ownRecallWrap(item) };
      });
      if (items.every(function (entry) { return entry.own; })) return orig();
      var logged = false;
      items.forEach(function (entry) {
        if (entry.own) return;
        if (!entry.xml && !logged) { logged = true; logProbe(wrap, chat, origin); }
        blocked(entry.xml, entry.item, chat, origin);
      });
      return true;
    }
    var xml = xmlOf(wrap);
    if (ownRecall(xml) || ownRecallWrap(wrap)) return orig();
    if (!xml) logProbe(wrap, chat, origin);
    blocked(xml, wrap, chat, origin);
    return true;
  }
  register("antiRevoke", "MessageRevokeMgr", "onRevokeMsg:", protect);
  register("antiRevoke", "MessageBatchRevokeMgr", "onRevokeMsg:", protect);
  ["addRevokeWrap:toChat:originMsgWrap:", "addRevokeWrapLegacy:toChat:originMsgWrap:",
   "addRevokeWrapNewFormat:toChat:originMsgWrap:"].forEach(function (sel) {
    register("antiRevoke", "MessageRevokeMgr", sel, protect);
  });
  register("revokeLocalNotice", "CMessageMgr", "AsyncOnAddMsgForSession:MsgWrap:NewMsgArriveNotify:", function (self, orig) {
    if (!insertingTip) messageManager = self;
    return orig();
  });
  register("antiRevoke", "CMessageMgr", "AsyncOnAddMsg:MsgWrap:", function (self, orig, session, wrap) {
    if (enabled("revokeLocalNotice") && !insertingTip) messageManager = self;
    if (Number(get(wrap, "m_uiMessageType")) !== 10002) return orig();
    var xml = xmlOf(wrap);
    if (!/<revokemsg(?:\s|>)/i.test(xml) || ownRecall(xml)) return orig();
    blocked(xml, wrap, session);
  });

  register("hideTypingState", "TypingController", "sendChatStatusInternal:", function (self, orig, status) {
    if (Number(status) !== 1) return orig();
    tick("隐藏文字输入");
    return false;
  });
  register("hideTypingState", "TypingController", "trySendTyping:", function (self, orig, status) {
    if (Number(status) !== 1) return orig();
    tick("隐藏文字输入");
  });

  function multi(self, orig) {
    var n = orig();
    if (typeof n !== "number") return n;
    var result = n >= 100 && n < 500 ? 500 : n;
    once("multi:" + n, "多选上限 " + n + " -> " + result);
    return result;
  }
  register("multiSelectLimit", "BaseMsgContentViewController", "getMultiSelectMaxCount", multi);
  register("multiSelectLimit", "BaseMsgContentViewController", "uiMultiSelectMaxCount", multi);
  register("multiSelectLimit", "BaseMsgContentViewMultiSelectLogic", "getMultiSelectMaxCount", multi);

  // 只调整已公开的上限，不把联系人不可选等其他拒绝原因改成允许。
  function raiseLimit(picker) {
    if (!supports(picker, "setMaxSelectionCount:")) {
      once("noSetter", "当前选择器没有上限设置方法，保留微信规则");
      return;
    }
    var n = get(picker, "maxSelectionCount");
    if (typeof n === "number" && (n <= 0 || n >= 50)) return;
    try { picker.call("setMaxSelectionCount:", 50); tick("请求转发上限 50"); }
    catch (_) { once("limitError", "转发上限设置失败"); }
  }
  ["SessionSelectController", "MultiSelectContactsViewController"].forEach(function (name) {
    register("forwardLimit", name, "viewDidLoad", function (self, orig) {
      var result = orig();
      raiseLimit(self);
      return result;
    });
  });
  register("forwardLimit", "SessionSelectController", "checkAndAllowNewSelect:", function (self, orig) {
    raiseLimit(self);
    return orig();
  });

  register("scanRearCameraEnabled", "CameraScannerView", "defaultCaptureDevice", function (self, orig) {
    var current = orig();
    var BACK = 1, FRONT = 2;
    if (Number(get(current, "position")) !== FRONT ||
        !supports(self, "wideAngleCameraDeviceWithPosition:")) return current;
    try {
      var rear = self.call("wideAngleCameraDeviceWithPosition:", BACK);
      if (Number(get(rear, "position")) === BACK) { tick("扫码切换后置"); return rear; }
    } catch (_) {}
    return current;
  });

  // 只处理广告专用入口，不再遍历 WCContentItem 或修改所有动态的 isAd 标志。
  // 值固定的入口由 jinsb 管理，可覆盖后台调用。布尔值与 void 需要分开。
  fixed("ads.timeline", "WCAdvertiseDataHelper", "IsAdvertiseDataValid:dataItem:", false);
  fixed("ads.timeline", "WCAdDynamicCanvasServerData", "isValid", false);
  fixed("ads.timeline", "WCAdvertisePushService", "handlePushMsg:");
  fixed("ads.timeline", "WCAdvertiseDataHelper", "addAdvertiseDataList:");
  fixed("ads.timeline", "WCCanvasDynamicDataLoader", "handleAdCanvasInfoResponse:");

  fixed("ads.mini", "WAAppTask", "splashAD_sendShouldShowIfAllowed", false);
  fixed("ads.mini", "WAAppTask", "isSplashADFinished", true);
  fixed("ads.mini", "WAAppTaskSplashADConfig", "canShowSplashADWindow", false);
  fixed("ads.mini", "WAAppTaskSplashADConfig", "canHotStartShowSplashAD", false);
  fixed("ads.mini", "WAAppTaskSplashADConfig", "splashADHasContent", false);
  fixed("ads.mini", "WAJSCoreService", "preloadMagicAdMiniProgramServiceIfNeeded");
  fixed("ads.mini", "WAJSCoreService", "initMagicAdMiniProgramServiceIfNeeded");

  fixed("ads.list", "BrandTLExptConfig", "isExptNotShowAd", true);
  fixed("ads.list", "BrandTLFlutterViewController", "enableAd", false);
  fixed("ads.list", "_TtC6WeChat19MagicAdBrandService", "shouldPreLayoutWhenExpose", false);
  fixed("ads.list", "BrandTLCanvasCardMgr", "handleBizAdNotifyNewXml:");
  fixed("ads.list", "MagicAdPushMgrService", "handleAdMsg:");
  register("ads.list", "+BrandTimelineMsgMgr", "canTimlineMsgDiscard:", function (self, orig, message) {
    var content = get(message, "m_nsContent");
    if (typeof content !== "string" || !content) return orig();
    var parser = cls("BrandAdDataParser");
    var selectors = ["aidForContent:", "traceIdForContent:"];
    for (var i = 0; i < selectors.length; i++) {
      if (!supports(parser, selectors[i])) continue;
      try {
        var v = parser.call(selectors[i], content);
        if ((typeof v === "string" && v.length) || (typeof v === "number" && v > 0)) {
          tick("公众号广告已过滤");
          return true;
        }
      } catch (_) {}
    }
    return orig();
  });

  fixed("ads.article", "WebviewJSEventHandler_getAdIdInfo", "checkUrlValid", false);
  register("ads.article", "JSEvent", "initWithDelegate:parameters:", function (self, orig, delegate, params) {
    var url = params && params.reqUrl;
    if (typeof url === "string" &&
        /^(?:https?:\/\/mp\.weixin\.qq\.com(?::\d+)?\/|\/?)mp\/getappmsgad(?:[?#]|$)/i.test(url)) {
      tick("公众号文章广告已过滤");
      return null;
    }
    return orig();
  });

  info("2.8.0-jinsb.15 / 微信 8.0.81");
  onPrefs(sync);
  onSwitch(function (on) {
    active = !!on;
    if (active) sync();
    else clearNotices();
  });
  sync();
})();
