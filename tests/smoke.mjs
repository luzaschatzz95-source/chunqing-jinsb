// Run with node tests/smoke.mjs. No private messages or device logs in fixtures.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createHash } from 'node:crypto';
const read = path => readFileSync(path, 'utf8');
const entry = JSON.parse(read('repo.json')).packages.find(p => p.id === 'com.chunqing.jinsb');
const data = read(entry.file);
assert.equal(createHash('sha256').update(data).digest('hex'), entry.sha256);
const pkg = JSON.parse(data);
assert.equal(pkg.app, 'com.tencent.xin');
assert.equal(pkg.id, entry.id);
assert.equal(pkg.version, entry.version);
assert.equal(pkg.script, read('src/tweak.js'));
assert.ok(pkg.script.includes(pkg.version));
assert.doesNotMatch(pkg.script, /\.call\(["'](?:setValue:forKey:|valueForKey:)/);
const defaults = Object.fromEntries(pkg.prefs.filter(p => p.key).map(p => [p.key, p.default]));
function setup(override = {}, options = {}) {
  const cfg = {...defaults, ...override}, logs = [], hooks = {}, fixed = {}, timers = new Map();
  let changed, switchOn, reads = 0, duplicate = 0;
  const api = {
    log: s => logs.push(s), pref(k) { reads++; return cfg[k]; },
    onPrefs(fn) { changed = fn; }, onSwitch(fn) { switchOn = fn; },
    cls: name => options.absent?.has(name) ? null : options.classes?.[name] || {},
    hook(name, sel, fn) {
      const id = name + ' ' + sel;
      if (options.failed?.has(id)) return false;
      if (hooks[id]) duplicate++;
      hooks[id] = fn;
      return true;
    },
    always(name, sel, n) {
      const id = name + ' ' + sel;
      if (fixed[id]) duplicate++;
      fixed[id] = { n, on: true };
      return on => { fixed[id].on = on; };
    },
    every(sec, fn) { timers.set(sec, fn); return () => timers.delete(sec); }
  };
  if (options.views) api.views=options.views;
  if (options.later) api.after = options.later;
  if (options.noAlways) delete api.always;
  runInNewContext(pkg.script, api, {timeout: 2000});
  return { logs, hooks, fixed, timers, switchOn,
    reads: () => reads, duplicate: () => duplicate,
    change(patch) { Object.assign(cfg, patch); changed(); },
    invoke(id, original, args = [], self = {}) {
      let calls = 0;
      const result = hooks[id](self, () => { calls++; return original; }, ...args);
      return { result, calls };
    }
  };
}
function obj(methods) {
  return {call(sel, ...args) {
    if (sel === 'respondsToSelector:') return Object.hasOwn(methods, args[0]);
    if (!Object.hasOwn(methods, sel)) throw Error('Unsupported selector');
    return typeof methods[sel] === 'function' ? methods[sel](...args) : methods[sel];
  }};
}
const a = setup();
assert.equal(Object.keys(a.fixed).length, 0);
assert.ok(!Object.keys(a.hooks).some(k => /Camera|SelectController|WCDataItem/.test(k)));
const revoke = 'MessageRevokeMgr onRevokeMsg:';
const asyncMsg = 'CMessageMgr AsyncOnAddMsg:MsgWrap:';
const wrap = (type, text) => obj({m_uiMessageType: type, m_nsContent: text});
const xml = '<sysmsg><revokemsg><replacemsg><![CDATA[测试用户撤回了一条消息]]></replacemsg></revokemsg></sysmsg>';
const own = xml.replace('测试用户', '你');
const checks = [
  [revoke, 'ok', [wrap(10002, xml)], 0],
  [revoke, 'ok', [wrap(10002, own)], 1],
  ['MessageBatchRevokeMgr onRevokeMsg:', 'ok', [xml], 0],
  ['MessageRevokeMgr addRevokeWrapNewFormat:toChat:originMsgWrap:', 'ok', [xml], 0],
  [asyncMsg, 'ok', ['privateChat', wrap(1, xml)], 1],
  [asyncMsg, 'ok', ['privateChat', wrap(10002, '<normal/>')], 1],
  [asyncMsg, 'ok', ['privateChat', wrap(10002, own)], 1],
  [asyncMsg, 'ok', ['privateChat', wrap(10002, xml)], 0],
  [asyncMsg, 'ok', ['privateChat', obj({})], 1]
];
for (const [id, orig, args, calls] of checks) assert.equal(a.invoke(id, orig, args).calls, calls, id);
const typing = 'TypingController sendChatStatusInternal:';
const reads = a.reads();
for (const id of [typing, 'TypingController trySendTyping:']) {
  for (const status of [1, 2, 3, 4]) assert.equal(a.invoke(id, true, [status]).calls, status === 1 ? 0 : 1);
}
assert.equal(a.invoke(typing, true, [1]).result, false);
for (const id of Object.keys(a.hooks).filter(k => k.includes('MultiSelectMaxCount'))) {
  for (const [n, result] of [[0,0],[99,99],[100,500],[499,500],[500,500],[700,700]]) {
    assert.deepEqual(a.invoke(id, n), {result, calls: 1});
  }
}
assert.equal(a.reads(), reads);
a.change({antiRevoke:false, multiSelectLimit:false, hideTypingState:false, diagnostics:true});
assert.equal(a.invoke(revoke, 42, [xml]).result, 42);
assert.equal(a.invoke(typing, true, [1]).result, true);
assert.equal(a.invoke('BaseMsgContentViewController getMultiSelectMaxCount',100).result,100);
a.timers.get(30)();
assert.ok(a.logs.some(s => s.includes('累计触发')));
assert.doesNotMatch(a.logs.join(' '), /privateChat|测试用户|<sysmsg>/);
a.change({diagnostics:false, scanRearCameraEnabled:true, forwardLimit:true});
assert.ok(!a.timers.has(30));
const camera = 'CameraScannerView defaultCaptureDevice';
const rear = obj({position:1}), front = obj({position:2});
const scanner = obj({'wideAngleCameraDeviceWithPosition:': n => n === 1 ? rear : null});
assert.equal(a.invoke(camera,front,[],scanner).result,rear);
assert.equal(a.invoke(camera,rear,[],scanner).result,rear);
assert.equal(a.invoke(camera,front,[],obj({})).result,front);
let limit = 9;
const picker = obj({maxSelectionCount:()=>limit,'setMaxSelectionCount:': n => {limit=n;}});
assert.equal(a.invoke('SessionSelectController checkAndAllowNewSelect:',false,[],picker).result,false);
assert.equal(limit,50);
const ad = 'WCAdvertiseDataHelper addAdvertiseDataList:';
const jsEvent = 'JSEvent initWithDelegate:parameters:';
a.change({adBlockEnabled:true});
assert.equal(a.fixed[ad].on,true);
assert.equal(a.fixed['WAAppTask isSplashADFinished'].n,1);
assert.ok(!Object.keys(a.hooks).some(k=>/^WCDataItem |^\+NSURL /.test(k)));
assert.equal(a.invoke(jsEvent, 'original', [null,{reqUrl:'https://mp.weixin.qq.com/mp/getappmsgad?a=1'}]).result,null);
assert.equal(a.invoke(jsEvent, 'original', [null,{reqUrl:'https://example.com/mp/getappmsgad'}]).result,'original');
a.change({'ads.timeline':false});
assert.equal(a.fixed[ad].on,false);
a.change({adBlockEnabled:false, 'ads.timeline':true});
assert.equal(a.invoke(jsEvent, 'original', [null,{reqUrl:'mp/getappmsgad'}]).result,'original');
assert.ok(Object.values(a.fixed).every(x => !x.on));
a.switchOn(false); a.switchOn(true);
a.change({adBlockEnabled:true});
assert.equal(a.fixed[ad].on,true);
assert.equal(a.duplicate(),0);
const b = setup({adBlockEnabled:true}, {noAlways:true});
assert.equal(b.invoke(ad,'original').calls,0);
b.change({adBlockEnabled:false});
assert.equal(b.invoke(ad,'original').calls,1);
const absent = new Set(['MessageBatchRevokeMgr', 'CameraScannerView']);
const c = setup({scanRearCameraEnabled:true}, {absent, failed:new Set([revoke])});
absent.delete('CameraScannerView');
for (let i=0; i<5; i++) c.timers.get(3)();
assert.ok(c.hooks[camera]);
assert.ok(!c.timers.has(3));
assert.match(c.logs.at(-1), /"failed":2,"pending":0/);
assert.equal(c.duplicate(),0);
const d = setup({}, {absent:new Set(['MessageBatchRevokeMgr'])});
d.change({antiRevoke:false});
assert.equal(d.timers.has(3),false);
d.change({antiRevoke:true});
assert.equal(d.timers.has(3),true);
const e = setup({adBlockEnabled:true}, {classes:{BrandAdDataParser:obj({'aidForContent:': content=>content === 'ad' ? 123 : 0})}});
const discard = '+BrandTimelineMsgMgr canTimlineMsgDiscard:';
assert.equal(e.invoke(discard,false,[wrap(1,'news')]).result,false);
assert.equal(e.invoke(discard,false,[wrap(1,'ad')]).result,true);
e.change({'ads.list':false});
assert.equal(e.invoke(discard,false,[wrap(1,'ad')]).result,false);
console.log('PASS: package, recall, typing, limits, camera, ads, preference changes, timers, privacy and failures');

// Synthetic local notice writer. No outbound send method is available in this mock.
const add4 = 'AddLocalMsg:MsgWrap:fixTime:NewMsgArriveNotify:';
const add2 = 'AddLocalMsg:MsgWrap:';
const payload = (chat, id) => '<sysmsg><revokemsg><session><![CDATA['+chat+']]></session>' +
  '<newmsgid>'+id+'</newmsgid><replacemsg><![CDATA[测试用户撤回了一条消息]]></replacemsg></revokemsg></sysmsg>';
const id1 = '9007199254740992', id2 = '9007199254740993';
const msg = payload('privateChat',id1);
const tipClasses = {
  CMessageWrap:obj({alloc:()=>obj({'initWithMsgType:':type=>{
    const fields = {type};
    const setters = {};
    for (const k of ['FromUsr','ToUsr','Status','Content','CreateTime']) {
      const prefix = k === 'Status' || k === 'CreateTime' ? 'ui' : 'ns';
      setters['setM_'+prefix+k+':'] = v => { fields[k] = v; };
    }
    return {fields, ...obj(setters)};
  }})}),
  MMContext:obj({currentUserName:'account'})
};
const tips = [], manager = obj({[add4]:(...args)=>tips.push(args)});
const notify = setup({revokeLocalNotice:true}, {classes:tipClasses});
assert.equal(notify.invoke(asyncMsg,null,['privateChat',wrap(1,'hello')],manager).calls,1);
assert.equal(tips.length,0);
assert.equal(notify.invoke(revoke,null,[wrap(10002,msg)]).calls,0);
assert.equal(tips.length,1);
const [chat,tip,fix,alert] = tips[0];
assert.equal(chat,'privateChat');
assert.equal(tip.fields.type,10000);
assert.equal(tip.fields.FromUsr,'privateChat');
assert.equal(tip.fields.ToUsr,'account');
assert.equal(tip.fields.Status,4);
assert.equal(tip.fields.Content,'已拦截一条撤回，原消息已保留');
assert.ok(tip.fields.CreateTime > 0);
assert.equal(fix,true);
assert.equal(alert,false);
notify.invoke(asyncMsg,null,['privateChat',wrap(10002,msg)],manager);
notify.invoke('MessageRevokeMgr addRevokeWrap:toChat:originMsgWrap:',null,[msg,'privateChat']);
assert.equal(tips.length,1);
notify.invoke(revoke,null,[payload('privateChat',id2)]);
notify.invoke(revoke,null,[payload('groupA@chatroom',id1)]);
assert.equal(tips.length,3);
assert.equal(tips[2][0],'groupA@chatroom');
assert.equal(notify.invoke(revoke,null,[payload('other', '56').replace('测试用户','你')]).calls,1);
assert.equal(notify.invoke(revoke,null,[xml]).calls,0);
assert.equal(tips.length,3);
notify.change({revokeNotice:false});
assert.equal(notify.invoke(asyncMsg,null,['privateChat',wrap(10002,payload('privateChat','99'))],manager).calls,0);
assert.equal(tips.length,3);
notify.change({revokeNotice:true,antiRevoke:false});
assert.equal(notify.invoke(revoke,null,[msg]).calls,1);
assert.equal(tips.length,3);
assert.doesNotMatch(notify.logs.join(' '), /privateChat|groupA@chatroom|测试用户|account|900719925474099/);
const alt = setup({revokeLocalNotice:true}, {classes:{...tipClasses, MMServiceCenter: obj({
  defaultCenter:obj({'getService:':()=>obj({[add2]:(...args)=>tips.push(args)})})
})}});
alt.invoke(revoke,null,[msg]);
assert.equal(tips.length,4);

// Batch array, dictionary payload, and array diagnostic shape checks.
const batchRevoke = 'MessageBatchRevokeMgr onRevokeMsg:';
const dictNotify = setup({revokeLocalNotice:true, revokeNotice:true, diagnostics:true}, {classes:tipClasses});
dictNotify.invoke(asyncMsg,null,['privateChat',wrap(1,'hello')],manager);
assert.equal(dictNotify.invoke(batchRevoke,null,[[wrap(10002,payload('privateChat','9007199254740995'))]]).calls,0);
assert.equal(tips.length,5);
assert.equal(dictNotify.invoke(batchRevoke,null,[[{revokemsg:{session:'privateChat',newmsgid:'9007199254740996',replacemsg:'测试用户撤回了一条消息'}}]]).calls,0);
assert.equal(tips.length,6);
assert.equal(dictNotify.invoke(batchRevoke,null,[[{revokemsg:{session:'privateChat',newmsgid:'9007199254740997',replacemsg:'你撤回了一条消息'}}]]).calls,1);
assert.equal(tips.length,6);
let alpha = 1;
const avatar = obj({'setAlpha:': v => { alpha = v; }});
const msgWrap = obj({m_nsFromUsr:'privateChat',m_nsToUsr:'account',m_n64MesSvrID:'9007199254740996'});
const cell = obj({getHeadImageView:avatar, getMessageWrap:msgWrap});
const row = obj({cellView:cell, contentView:obj({subviews:[]})});
dictNotify.invoke('BaseMsgContentViewController tableView:willDisplayCell:forRowAtIndexPath:', null, [null, row, null]);
assert.equal(alpha, 0.38);
dictNotify.invoke('ChatTableViewCell prepareForReuse', null, [], row);
assert.equal(alpha, 1);
dictNotify.change({revokeTipText:'对方撤回了一条消息', revokeTipColor:'红色'});
dictNotify.invoke(revoke, null, [payload('privateChat', '9007199254740998')]);
assert.equal(tips.at(-1)[1].fields.Content, '<_wc_custom_link_ color="#FF3B30" href="">对方撤回了一条消息</_wc_custom_link_>');
assert.equal(tips[3].length,2);
const beforeFault = tips.length;
const fault = setup({revokeLocalNotice:true}, {classes:tipClasses});
const broken = obj({[add4]:()=>{throw Error('privateChat');}});
assert.equal(fault.invoke(asyncMsg,null,['privateChat',wrap(10002,msg)],broken).calls,0);
assert.doesNotMatch(fault.logs.join(' '),/privateChat/);
assert.equal(fault.invoke(asyncMsg,null,['privateChat',wrap(10002,msg)],manager).calls,0);
assert.equal(tips.length,beforeFault+1);
console.log('PASS: local recall notices, preferences, duplicate callbacks, 64-bit IDs, groups, fallback and failures');

// Resident-style delayed handlers. Verify local-only dispatch and UI lifetimes independently.
const jobs = [];
const later = (sec, fn) => jobs.push({sec,fn});
function fire(sec) {
  const i = jobs.findIndex(job=>job.sec===sec);
  assert.notEqual(i,-1,'missing timer ' + sec);
  jobs.splice(i,1)[0].fn();
}
const emitted = [], banners = [];
let signedIn = 'account';
const windowMock = obj({
  bounds:[0,0,393,852], safeAreaInsets:[56,0,34,0],
  'addSubview:': label=>banners.push(label)
});
const ui = {
  ...tipClasses,
  MMContext:obj({currentUserName:()=>signedIn}),
  UIApplication:obj({sharedApplication:obj({applicationState:0,keyWindow:windowMock})}),
  UIColor:obj({whiteColor:'white','colorWithWhite:alpha:':()=> 'dark'}),
  UILabel:obj({alloc:()=>obj({'initWithFrame:':frame=>{
    const label={frame};
    return Object.assign(label,obj({'setText:':v=>label.text=v,'setTextAlignment:':()=>{},
      'setUserInteractionEnabled:':()=>{},'setTextColor:':()=>{},'setBackgroundColor:':()=>{},
      removeFromSuperview:()=>{label.removed=true;}
    }));
  }})})
};
const dual = obj({[add2]:(...args)=>emitted.push(args),[add4]:(...args)=>emitted.push(args)});
const resident = setup({revokeLocalNotice:true,revokeBanner:true}, {classes:ui, later});
const late = '<revokemsg><replacemsg><![CDATA[<session>wrong</session>]]></replacemsg><session>group@chatroom</session><newmsgid>99</newmsgid></revokemsg>';
resident.invoke(revoke,null,[late]);
resident.invoke(revoke,null,[late]);
assert.equal(jobs.length,1);
assert.equal(emitted.length,0);
fire(0.12);
assert.equal(banners.length,1);
assert.equal(banners[0].text,'已拦截一条撤回');
const secondPath = 'CMessageMgr AsyncOnAddMsgForSession:MsgWrap:NewMsgArriveNotify:';
assert.equal(resident.invoke(secondPath,null,['group@chatroom',{},true],dual).calls,1);
fire(0.65);
assert.equal(emitted.length,1);
assert.equal(emitted[0].length,2);
assert.equal(emitted[0][0],'group@chatroom');
assert.equal(emitted[0][1].fields.ToUsr,'account');
fire(3);
assert.equal(banners[0].removed,true);
resident.invoke(revoke,null,[msg]);
resident.change({revokeNotice:false});
resident.change({revokeNotice:true});
fire(0.12);
assert.equal(emitted.length,1);
resident.change({revokeBanner:false});
resident.invoke(asyncMsg,null,['privateChat',wrap(10002,msg)],dual);
fire(0.12);
assert.equal(emitted.length,2);
assert.equal(banners.length,1);
resident.invoke(revoke,null,[payload('privateChat',id2)]);
signedIn = 'another';
fire(0.12);
assert.equal(emitted.length,2);
signedIn = 'account';
const fallback = setup({revokeLocalNotice:true,revokeBanner:true}, {classes:ui, later});
fallback.invoke(revoke,null,[msg]);
fire(0.12);
fire(0.65);
assert.equal(banners.length,2);
assert.match(fallback.logs.join('\n'),/消息管理器不可用/);
fallback.switchOn(false);
assert.equal(banners[1].removed,true);
fire(3);
assert.equal(jobs.length,0);
assert.doesNotMatch(resident.logs.join(' '),/group@chatroom|privateChat|account|wrong|900719925474099/);
console.log('PASS: deferred local delivery, updated service, gray notice, cancellation, account switch and banner cleanup');

const localFive = add4 + 'Unique:';
const altFields = {};
const minimal = obj(Object.fromEntries(['MessageType','FromUsr','ToUsr','Content','CreateTime'].map(k=>
  ['setM_'+(['MessageType','CreateTime'].includes(k)?'ui':'ns')+k+':',v=>{altFields[k]=v;}])));
const plain = setup({revokeLocalNotice:true,revokeBanner:false},{classes:{CMessageWrap:obj({alloc:()=>obj({
  init:()=>minimal,'setM_uiMessageType:':()=>{}
})})},later});
const writes = [];
const fiveManager = obj({[localFive]:(...args)=>{writes.push(args);}});
plain.invoke(asyncMsg,null,['privateChat',wrap(10002,msg)],fiveManager);
fire(0.12);
assert.equal(altFields.MessageType,10000);
assert.equal(altFields.FromUsr,'privateChat');
assert.equal(altFields.Content,tip.fields.Content);
assert.equal(writes.length,1);
assert.deepEqual(writes[0].slice(2),[true,false,false]);
assert.equal(jobs.length,0);
console.log('PASS: secondary initializer, optional status setter and five-argument local writer');

// Message rows are recycled. Simulate two adjacent integer IDs with identical JS Numbers.
assert.equal(defaults.revokeNotice,true);
assert.equal(defaults.revokeBanner,false);
assert.equal(defaults.revokeLocalNotice,false);
const rowLayout = 'ChatTableViewCell layoutSubviews';
const reuse = 'ChatTableViewCell prepareForReuse';
const rowHeight = 'BaseMessageViewModel rowHeight';
const cellLayout = 'BaseMessageCellView layoutSubviews';
const rowClass = {}, tableClass = {};
const inlineUI = {...ui, ChatTableViewCell:rowClass, UITableView:tableClass,
  UIFont:obj({'boldSystemFontOfSize:':size=>size}),
  UIColor:obj({whiteColor:'white','colorWithRed:green:blue:alpha:':(...values)=>values,'colorWithWhite:alpha:':(...v)=>v}),
  UILabel:obj({alloc:()=>obj({'initWithFrame:':frame=>{
    const v = {frame};
    return Object.assign(v,obj({
      text:()=>v.text,frame:()=>v.frame,'setTag:':t=>v.tag=t,'setFrame:':r=>v.frame=r,'setText:':s=>v.text=s,
      'setTextAlignment:':()=>{},'setTextColor:':c=>v.color=c,'setBackgroundColor:':c=>v.bg=c,
      'setClipsToBounds:':()=>{},'setFont:':font=>v.font=font,'setUserInteractionEnabled:':value=>v.touch=value,
      layer:obj({'setCornerRadius:':r=>v.radius=r}),superview:()=>v.parent,
      removeFromSuperview:()=>{if(v.parent)v.parent.children.delete(v); v.parent=null;}
    }));
  }})})
};
const incoming = (id,from='privateChat',to='account',local=0) => obj({
  m_n64MesSvrID:Number(id),m_nsFromUsr:from,m_nsToUsr:to,m_uiMesLocalID:local,
  'valueForKeyPath:':key=>key==='m_n64MesSvrID.stringValue'?id:null
});
const visible = [];
const inline = setup({}, {classes:inlineUI,later,views:name=>visible.map(v=>name==='ChatTableViewCell'?v.row:v.cell)});
function rowFixture(message, width=106) {
  const r = {message,h:64,updates:0,width,offset:200};
  const table = obj({'isKindOfClass:':c=>c===tableClass,
    contentOffset:()=>[0,r.offset],contentSize:()=>[393,736+r.h],
    bounds:[0,0,393,620],adjustedContentInset:[0,0,20,0],layoutIfNeeded:()=>{},
    'setContentOffset:animated:':v=>{r.offset=v[1];},reloadData:()=>{
    r.updates++;
    r.h=inline.invoke(rowHeight,64,[],r.model).result;
    inline.invoke(rowLayout,null,[],r.row);
  }});
  r.model=obj({messageWrap:()=>r.message});
  const part=(x,y,w,h)=>obj({bounds:[0,0,w,h],'isDescendantOfView:':()=>true,
    'convertRect:toView:':()=>[x,y,w,h]});
  r.cell=obj({viewModel:r.model,superview:()=>r.canvas,'isKindOfClass:':()=>false,
    m_backgroundImageView:()=>part(60,12,r.width,42),getHeadImageView:part(12,8,40,40)});
  r.row=obj({contentView:()=>r.canvas,cellView:r.cell,superview:table,'isKindOfClass:':c=>c===rowClass});
  const children = new Set();
  r.canvas={children,...obj({bounds:()=>[0,0,393,r.h],superview:r.row,'isKindOfClass:':()=>false,
    'addSubview:':v=>{children.add(v); v.parent=r.canvas;},
    'viewWithTag:':tag=>[...children].find(v=>v.tag===tag)})};
  r.label=()=>[...children][0];
  r.paint=()=>inline.invoke(rowLayout,null,[],r.row);
  visible.push(r);
  return r;
}
const first=rowFixture(incoming(id1)), second=rowFixture(incoming(id2));
const other=rowFixture(incoming(id1,'anotherChat')), mine=rowFixture(incoming(id1,'account','privateChat'));
inline.invoke(revoke,null,[msg]);
inline.invoke(revoke,null,[msg]);
assert.equal(jobs.length,1);
fire(.12);
assert.equal(first.h,89);
first.label().call("removeFromSuperview");
assert.ok(!first.label());
fire(.55);
assert.ok(first.label());
assert.equal(first.offset,225);
second.offset=50;
assert.equal(second.h,64);
assert.equal(first.label().frame[1],55);
assert.equal(first.label().radius,11);
assert.equal(first.label().touch,false);
assert.match(first.label().text,/^对方撤回了一条消息 [0-2]\d:[0-5]\d$/);
assert.ok(!second.label() && !other.label() && !mine.label());
assert.equal(first.updates,1);
assert.equal(other.updates,0);
const stamp=first.label().text;
first.paint(); first.paint();
assert.equal(first.canvas.children.size,1);
inline.invoke(reuse,null,[],first.row);
assert.ok(!first.label());
first.message=incoming(id2);first.paint();
assert.ok(!first.label());
first.message=incoming(id1);first.paint();
assert.equal(first.label().text,stamp);
inline.invoke(reuse,null,[],first.row);
inline.invoke(cellLayout,null,[],first.cell);
assert.equal(first.label().text,stamp);
first.message=incoming(id1,'anotherChat');first.paint();
assert.ok(!first.label());
first.message=incoming(id1);first.paint();
signedIn='another';first.paint();
assert.ok(!first.label());
signedIn='account';
inline.invoke(revoke,null,[payload('privateChat',id2)]);
fire(.12);
fire(.55);
assert.ok(second.label() && first.label());
assert.equal(second.offset,50);
assert.equal(first.label().text,stamp);
const group=rowFixture(incoming('42','group@chatroom'));
visible.pop();
inline.invoke(revoke,null,[payload('group@chatroom','42')]);
fire(.12);
assert.ok(!group.label());
visible.push(group);
fire(.55);
group.paint();
assert.ok(group.label().frame[0]>=166);
group.width=300;group.paint();
assert.equal(group.label().text,'已撤回');
group.h=inline.invoke(rowHeight,64,[],group.model).result;group.paint();
assert.match(group.label().text,/对方撤回/);
const original = rowFixture(incoming('0','privateChat','account',167));
inline.invoke('MessageRevokeMgr addRevokeWrap:toChat:originMsgWrap:',null,[xml,'privateChat',original.message]);
fire(.12);
assert.ok(original.label());
fire(.55);
const anonymous=rowFixture(incoming('90'));
inline.invoke(revoke,null,[xml]);
fire(.12);
assert.ok(!anonymous.label());
const noExact = rowFixture(obj({m_n64MesSvrID:Number(id1),m_nsFromUsr:'privateChat',m_nsToUsr:'account'}));
noExact.paint();
assert.ok(!noExact.label());
assert.equal(jobs.length,0);
assert.equal(banners.length,2);
assert.doesNotMatch(inline.logs.join(' '),/group@chatroom|privateChat|account|900719925474099/);
inline.change({revokeNotice:false});
for(const v of visible) assert.ok(!v.label());
assert.equal(first.h,64);
inline.change({revokeNotice:true});
first.paint();
assert.ok(!first.label());
inline.invoke(revoke,null,[msg]);fire(.12);
assert.ok(first.label());
inline.switchOn(false);
fire(.55);
assert.ok(!first.label());
console.log('PASS: per-row recall time, exact 64-bit identity, reuse, scrolling, groups, local IDs, compact fallback and cleanup');

// A visible chat row may not expose cellView or viewModel. No private KVC guesses.
const variant = rowFixture(incoming(id2));
let node = obj({getMessageWrap:()=>variant.message});
let attached = false;
const rowBody = obj({
  bounds:[0,0,393,80],subviews:()=>[node],
  'viewWithTag:':()=>variant.label(),
  'addSubview:':v=>{variant.canvas.children.add(v); v.parent=variant.canvas;}
});
const altRow = obj({contentView:rowBody,'isKindOfClass:':c=>c===rowClass});
const variantTable = obj({visibleCells:()=>attached?[altRow]:[]});
const altLayout = setup({}, {classes:inlineUI,later,views:name=>name==='UITableView'?[variantTable]:[]});
altLayout.invoke(revoke,null,[obj({msgContent:obj({string:payload('privateChat',id2)})})]);
fire(.12);
assert.ok(!variant.label());
attached = true;
fire(.55);
assert.match(variant.label().text,/已撤回|对方撤回/);
assert.match(altLayout.logs.join(' '),/复查 已匹配.*"exact":1/);
altLayout.change({diagnostics:true});
assert.match(altLayout.logs.join(' '),/最近一次撤回提示 复查 已匹配/);
variant.message=incoming(id1);
altLayout.invoke(rowLayout,null,[],altRow);
assert.ok(!variant.label());
altLayout.invoke(revoke,null,[obj({content:payload('privateChat',id1)})]);
node=obj({cellData:obj({msgWrap:variant.message}),'isKindOfClass:':()=>true});
fire(.12); fire(.55);
assert.match(variant.label().text,/已撤回|对方撤回/);
altLayout.invoke(revoke,null,[xml]);
fire(.12);
assert.equal(banners.at(-1).text,'未识别会话');
assert.match(altLayout.logs.at(-1),/撤回提示 缺少会话/);
fire(3);
assert.equal(jobs.length,0);
assert.doesNotMatch(altLayout.logs.join(' '),/privateChat|account|900719925474099|测试用户/);
console.log('PASS: alternate content, visible rows, nested models, delayed redraw and anonymous diagnostic counts');

// A short notification can be followed by an original-message callback.
// Account lookup, XML, and exact server ID may each be unavailable.
const followup='MessageRevokeMgr addRevokeWrap:toChat:originMsgWrap:';
const noAccount={...inlineUI,MMContext:obj({})};
const peerWrap=(local,to='recipientA',sent=555,from='privateChat')=>obj({
  m_uiMesLocalID:local,m_uiCreateTime:sent,m_nsFromUsr:from,m_nsToUsr:to
});
const peer=rowFixture(peerWrap(710)), adjacent=rowFixture(peerWrap(711));
const otherUser=rowFixture(peerWrap(710,'recipientB')), otherTime=rowFixture(peerWrap(710,'recipientA',557));
const peerRows=[peer,adjacent,otherUser,otherTime];
const rowViews=name=>name==='ChatTableViewCell'?peerRows.map(x=>x.row):[];
const multiPass=setup({}, {classes:noAccount,later,views:rowViews});
multiPass.invoke(revoke,null,[xml]);
multiPass.invoke('MessageBatchRevokeMgr onRevokeMsg:',null,[xml]);
fire(.12);
assert.ok(peerRows.every(x=>!x.label()));
multiPass.invoke(followup,null,[xml,obj({m_nsUsrName:'privateChat'}),peerWrap(710)]);
fire(.12);fire(.55);
assert.ok(peer.label());
assert.ok(peerRows.slice(1).every(x=>!x.label()));
assert.match(multiPass.logs.join(' '),/"via":"local"/);
multiPass.switchOn(false);
assert.ok(!peer.label());
const direct=setup({diagnostics:true}, {classes:noAccount,later,views:rowViews});
peer.message=obj({});
adjacent.message=obj({});
direct.invoke(followup,null,[xml,null,peer.message]);
fire(.12);fire(.55);
assert.ok(peer.label() && !adjacent.label());
assert.match(direct.logs.join(' '),/"via":"object"/);
direct.switchOn(false);
peer.message=peerWrap(710,'account');
const enriched=setup({}, {classes:inlineUI,later,views:rowViews});
enriched.invoke(revoke,null,[msg]);
fire(.12);
assert.ok(!peer.label());
enriched.invoke(followup,null,[msg,'privateChat',peerWrap(710,'account')]);
fire(.12);fire(.55);
assert.ok(peer.label());
assert.match(enriched.logs.join(' '),/"via":"local"/);
peer.message=incoming(id2,'privateChat','account',710);
enriched.invoke(rowLayout,null,[],peer.row);
assert.ok(!peer.label(),'a contradictory server ID must veto a local match');
assert.equal(jobs.length,0);
for (const x of [multiPass,direct,enriched]) assert.doesNotMatch(x.logs.join(' '),/recipientA|privateChat|900719925474099|测试用户/);
console.log('PASS: missing account, follow-up metadata, original identity, contradictory IDs and time collisions');

enriched.switchOn(false);
const idVariants=setup({}, {classes:inlineUI,later,views:rowViews});
function alternate(field, id) {
  return obj({m_nsFromUsr:obj({UTF8String:'privateChat'}),m_nsToUsr:'account',
    m_n64MesSvrID:0,[field]:Number(id),'valueForKeyPath:':path=>path===field+'.stringValue'?id:null});
}
peer.message=alternate('m_ui64MesSvrID',id1);
adjacent.message=alternate('m_n64SvrID',id2);
idVariants.invoke(revoke,null,[obj({m_nsText:obj({UTF8String:msg})})]);
fire(.12);fire(.55);
assert.ok(peer.label() && !adjacent.label());
idVariants.invoke(revoke,null,[obj({description:'<session>wrong</session>'+payload('privateChat',id2)})]);
fire(.12);fire(.55);
assert.ok(adjacent.label());
idVariants.switchOn(false);
const laterSource=setup({}, {classes:inlineUI,later,views:rowViews});
laterSource.invoke(followup,null,[xml,'privateChat',alternate('m_ui64MesSvrID',id2)]);
fire(.12);fire(.55);
assert.ok(adjacent.label() && !peer.label());
assert.match(laterSource.logs.join(' '),/"via":"server"/);
assert.equal(jobs.length,0);
for(const x of [idVariants,laterSource])assert.doesNotMatch(x.logs.join(' '),/wrong|privateChat|900719925474099|测试用户/);
console.log('PASS: alternative exact server IDs, wrapped strings and scoped recall XML');

laterSource.switchOn(false);
const onlyId = '<revokemsg><newmsgid>'+id1+'</newmsgid></revokemsg>';
const withoutRoom = setup({revokeLocalNotice:true}, {classes:inlineUI,later,views:rowViews});
const previousWrites=emitted.length;
withoutRoom.invoke(asyncMsg,null,['privateChat',wrap(1,'hello')],dual);
withoutRoom.invoke(revoke,null,[onlyId]);
fire(.12);fire(.55);
assert.ok(peer.label() && !adjacent.label());
assert.equal(emitted.length,previousWrites);
assert.match(withoutRoom.logs.join(' '),/完整编号唯一匹配可见行/);
withoutRoom.switchOn(false);
const ambiguous=setup({}, {classes:inlineUI,later,views:rowViews});
otherUser.message=incoming(id1,'otherRoom');
ambiguous.invoke(revoke,null,[onlyId]);
fire(.12);
assert.ok(peerRows.every(r=>!r.label()));
ambiguous.invoke(revoke,null,[{revokemsg:{newmsgid:id2}}]);
fire(.12);fire(.55);
assert.ok(adjacent.label() && !peer.label());
assert.doesNotMatch(ambiguous.logs.join(' '),/privateChat|otherRoom|900719925474099/);
assert.equal(jobs.length,0);
console.log('PASS: missing session, unique visible ID, ambiguous chats, no inferred local writes');

const probe = setup({diagnostics:true});
assert.equal(probe.invoke(revoke, null, [obj({description:'<RevokeProbe: 0x1> secretValue', session:'secretChat'})]).result, true);
assert.match(probe.logs.join(' '), /参数结构 .*"class":"RevokeProbe".*"fields":\["session"\]/);
assert.doesNotMatch(probe.logs.join(' '), /secret/);
console.log('PASS: unreadable recall argument shape without values');

const chats = [];
const writer14 = obj({[add2]:chat=>chats.push(chat)});
const notice14 = setup({revokeLocalNotice:true},{classes:tipClasses});
notice14.invoke(asyncMsg,null,['privateChat',wrap(1,'hello')],writer14);
notice14.invoke(revoke,null,[obj({GetChatName:'roomA'})]);
notice14.invoke(revoke,null,[obj({GetChatName:'account',m_fromChatUserName:'roomB'})]);
notice14.invoke(revoke,null,[obj({m_nsContent:payload('roomC','123'),GetChatName:'wrong'})]);
assert.deepEqual(chats,['roomA','roomB','roomC']);
assert.doesNotMatch(notice14.logs.join(' '),/roomA|roomB|roomC/);
ambiguous.invoke(revoke,null,[obj({m_nsContent:onlyId,GetChatName:'privateChat'})]);
fire(.12);fire(.55);
assert.ok(peer.label() && !otherUser.label());
console.log('PASS: notification chat fields, explicit session priority and ambiguous rows');
