// 纯情の助手，jinsb 版。源自 cpdd18/chunqing-ios 2.8 (MIT)，见 LICENSE。
// 对照微信 8.0.81 日志。只通过 jinsb 公开的脚本接口工作。
(function () {
  "use strict";

  var cfg = {}, entries = [], seen = {}, counts = {};
  var stopRetry = null, stopReport = null, active = true;
  var keys = ["antiRevoke", "revokeNotice", "revokeBanner", "hideTypingState", "multiSelectLimit", "forwardLimit",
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
    if (key === "revokeBanner" && !enabled("revokeNotice")) return false;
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
    if (!supports(obj, sel)) return undefined;
    try { return obj.call(sel); } catch (_) { return undefined; }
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
    if (cfg.diagnostics && !stopReport) {
      stopReport = every(30, function () {
        if (active) info("累计触发 " + JSON.stringify(counts));
      });
    } else if (!cfg.diagnostics && stopReport) { stopReport(); stopReport = null; }
  }

  // 撤回指令。不要把一般系统通知当成撤回。
  function xmlOf(wrap) {
    var text = typeof wrap === "string" ? wrap : get(wrap, "m_nsContent");
    return typeof text === "string" ? text : "";
  }
  function ownRecall(xml) {
    return /<replacemsg[^>]*>\s*(?:<!\[CDATA\[\s*)?(?:你|妳|You)\s*(?:撤回了|已撤回|已收回|recalled a message)/i.test(xml);
  }
  // 先完成撤回拦截，在下一轮事件循环中写本地提示，不在微信处理消息的栈上重复写入。
  var messageManager = null, recentTips = [], insertingTip = false, noticeGeneration = 0;
  var local2 = "AddLocalMsg:MsgWrap:";
  var local4 = "AddLocalMsg:MsgWrap:fixTime:NewMsgArriveNotify:";
  var local5 = local4 + "Unique:";
  var noticeText = "已拦截一条撤回，原消息已保留";

  function sessionId(value) {
    return typeof value === "string" && /^[A-Za-z0-9_.@-]{1,256}$/.test(value.trim()) ? value.trim() : "";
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

  // 浮条独立于聊天记录，只在微信前台显示，不显示联系人或消息内容。
  var banner = null;
  function removeBanner() {
    var old = banner;
    banner = null;
    if (old) try { old.call("removeFromSuperview"); } catch (_) {}
  }
  function showBanner() {
    if (!cfg.revokeBanner || typeof after !== "function") return;
    try {
      var app = get(cls("UIApplication"), "sharedApplication");
      if (!app || Number(get(app, "applicationState")) !== 0) return;
      var win = get(app, "keyWindow");
      if (!win) {
        var windows = get(app, "windows");
        if (Array.isArray(windows)) win = windows.filter(function (w) { return get(w, "isKeyWindow"); })[0];
      }
      var bounds = get(win, "bounds"), safe = get(win, "safeAreaInsets");
      if (!Array.isArray(bounds) || bounds[2] < 180) return;
      var width = Math.min(216, bounds[2] - 28);
      var top = (Array.isArray(safe) ? safe[0] : 44) + 52;
      var label = cls("UILabel").call("alloc").call("initWithFrame:", [(bounds[2] - width) / 2, top, width, 34]);
      label.call("setText:", "已拦截一条撤回");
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
      if (!retry) showBanner();
      if (!context.session) { info("撤回提示 未识别会话，跳过写入"); return; }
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
      var session = sessionId(chat) || sessionId(field(header, "session"));
      if (!session || session === me) {
        var candidates = [sessionId(get(origin, "m_nsFromUsr")), sessionId(get(origin, "m_nsToUsr")),
          sessionId(get(wrap, "m_nsFromUsr")), to];
        session = candidates.filter(function (v) { return /@chatroom$/.test(v); })[0] ||
          candidates.filter(function (v) { return v && v !== me; })[0] || "";
      }
      var id = field(header, "newmsgid") || field(header, "msgid");
      var exact = /^[1-9]\d{0,19}$/.test(id);
      var key = session + "/" + (exact ? id : "?");
      var now = Date.now();
      recentTips = recentTips.filter(function (t) { return t.until > now; });
      if (recentTips.some(function (t) { return t.key === key; })) return;
      // 先去重，再异步排队。只保留路由所需的字符串，不跨回调保存原始消息。
      var context = { key: key, session: session, owner: me, generation: noticeGeneration,
        recipient: me || (to !== session ? to : ""), time: Math.floor(now / 1000),
        created: now, until: now + (exact ? 60000 : 1000) };
      recentTips.push(context);
      if (recentTips.length > 64) recentTips.shift();
      later(0.12, function () { deliver(context, false); });
    } catch (_) { info("撤回提示 排队异常，继续保留原消息"); }
  }
  function protect(self, orig, wrap, chat, origin) {
    var xml = xmlOf(wrap);
    if (ownRecall(xml)) return orig();
    blocked(xml, wrap, chat, origin);
    return true;
  }
  register("antiRevoke", "MessageRevokeMgr", "onRevokeMsg:", protect);
  register("antiRevoke", "MessageBatchRevokeMgr", "onRevokeMsg:", protect);
  ["addRevokeWrap:toChat:originMsgWrap:", "addRevokeWrapLegacy:toChat:originMsgWrap:",
   "addRevokeWrapNewFormat:toChat:originMsgWrap:"].forEach(function (sel) {
    register("antiRevoke", "MessageRevokeMgr", sel, protect);
  });
  register("revokeNotice", "CMessageMgr", "AsyncOnAddMsgForSession:MsgWrap:NewMsgArriveNotify:", function (self, orig) {
    if (!insertingTip) messageManager = self;
    return orig();
  });
  register("antiRevoke", "CMessageMgr", "AsyncOnAddMsg:MsgWrap:", function (self, orig, session, wrap) {
    if (cfg.revokeNotice && !insertingTip) messageManager = self;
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

  info("2.8.0-jinsb.4 / 微信 8.0.81");
  onPrefs(sync);
  onSwitch(function (on) {
    active = !!on;
    if (active) sync();
    else clearNotices();
  });
  sync();
})();
