// 纯情の助手，jinsb 版。源自 cpdd18/chunqing-ios 2.8 (MIT)，见 LICENSE。
// 对照微信 8.0.81 日志。只通过 jinsb 公开的脚本接口工作。
(function () {
  "use strict";

  var cfg = {}, entries = [], seen = {}, counts = {};
  var stopRetry = null, stopReport = null, active = true;
  var keys = ["antiRevoke", "revokeNotice", "hideTypingState", "multiSelectLimit", "forwardLimit",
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
    if (!cfg.antiRevoke || !cfg.revokeNotice) { messageManager = null; recentTips = []; }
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
  // 灰字仅通过微信本地消息接口写入。提示失败不能改变防撤回的返回值。
  var messageManager = null, recentTips = [], insertingTip = false;
  var local4 = "AddLocalMsg:MsgWrap:fixTime:NewMsgArriveNotify:";
  var local2 = "AddLocalMsg:MsgWrap:";

  function sessionId(value) {
    return typeof value === "string" && /^[A-Za-z0-9_.@-]{1,256}$/.test(value) ? value : "";
  }
  function field(xml, tag) {
    var match = new RegExp("<" + tag + ">\\s*(?:<!\\[CDATA\\[([^\\]]{1,256})\\]\\]>|([^<>]{1,256}))\\s*</" + tag + ">", "i").exec(xml);
    return match ? (match[1] || match[2]).trim() : "";
  }
  function localWriter() {
    function writer(m) {
      if (supports(m, local4)) return { manager: m, method: local4 };
      if (supports(m, local2)) return { manager: m, method: local2 };
      return null;
    }
    var result = writer(messageManager);
    if (result) return result;
    // 注入后还没有经过 AsyncOnAddMsg 时，尝试使用当前微信会话的服务。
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
  function insertTip(session, recipient) {
    var writer = localWriter();
    if (!writer) return "消息管理器不可用";
    var allocated = get(cls("CMessageWrap"), "alloc");
    if (!supports(allocated, "initWithMsgType:")) return "无法创建提示";
    var tip = allocated.call("initWithMsgType:", 10000);
    var fields = [
      ["setM_nsFromUsr:", session],
      ["setM_uiStatus:", 4],
      ["setM_nsContent:", "已拦截一条撤回，原消息已保留"],
      ["setM_uiCreateTime:", Math.floor(Date.now() / 1000)]
    ];
    if (recipient && recipient !== session) fields.push(["setM_nsToUsr:", recipient]);
    for (var i = 0; i < fields.length; i++) {
      var pair = fields[i];
      if (!supports(tip, pair[0])) return "系统消息字段不可用";
      tip.call(pair[0], pair[1]);
    }
    var result = writer.method === local4
      ? writer.manager.call(local4, session, tip, false, false)
      : writer.manager.call(local2, session, tip);
    return result === false ? "微信拒绝写入" : "";
  }
  function blocked(xml, wrap, chat) {
    tick("防撤回已拦截");
    if (!cfg.revokeNotice || insertingTip) return;
    try {
      // 不在昵称或撤回文案中查找标签。会话不明确时不向当前可见聊天写提示。
      var header = xml.split(/<replacemsg\b/i, 1)[0];
      var session = sessionId(chat) || sessionId(field(header, "session")) || sessionId(get(wrap, "m_nsFromUsr"));
      if (!session) { once("noChat", "撤回提示跳过：未识别会话"); return; }
      // 服务器 ID 保留为字符串，以免 64 位整数在 JS 中丢失精度。
      var id = field(header, "newmsgid") || field(header, "msgid");
      var exact = /^[1-9]\d{0,19}$/.test(id);
      var key = session + "/" + (exact ? id : "?");
      var now = Date.now();
      recentTips = recentTips.filter(function (t) { return t.until > now; });
      if (recentTips.some(function (t) { return t.key === key; })) return;

      var recipient = sessionId(get(wrap, "m_nsToUsr"));
      if (!recipient || recipient === session) recipient = sessionId(get(cls("MMContext"), "currentUserName"));
      insertingTip = true;
      var error = insertTip(session, recipient);
      if (error) { once("tip:" + error, "撤回提示跳过：" + error); return; }
      recentTips.push({ key: key, until: now + (exact ? 60000 : 1000) });
      if (recentTips.length > 64) recentTips.shift();
      tick("已请求本地灰字提示");
    } catch (_) {
      once("tipError", "撤回提示写入异常，继续保留原消息");
    } finally {
      insertingTip = false;
    }
  }
  function protect(self, orig, wrap, chat) {
    var xml = xmlOf(wrap);
    if (ownRecall(xml)) return orig();
    blocked(xml, wrap, chat);
    // 8.0.81 onRevokeMsg: 为 void；兼容 BOOL 形式的入口。
    return true;
  }
  register("antiRevoke", "MessageRevokeMgr", "onRevokeMsg:", protect);
  register("antiRevoke", "MessageBatchRevokeMgr", "onRevokeMsg:", protect);
  ["addRevokeWrap:toChat:originMsgWrap:", "addRevokeWrapLegacy:toChat:originMsgWrap:",
   "addRevokeWrapNewFormat:toChat:originMsgWrap:"].forEach(function (sel) {
    register("antiRevoke", "MessageRevokeMgr", sel, protect);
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

  info("2.8.0-jinsb.3 / 微信 8.0.81");
  onPrefs(sync);
  onSwitch(function (on) {
    active = !!on;
    if (active) sync();
    else { messageManager = null; recentTips = []; }
  });
  sync();
})();
