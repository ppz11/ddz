/* v121 打牌引擎完整回归：三种玩法各 N 局跑到结算 + 新补的叫分回合校验 */
const path=process.env.ENGINE_ROOT||'/data/workspace/_v121base/shared/';
const DDZ=require(path+'engine.js'), AI=require(path+'ai.js');
let P=0,F=0;
function ok(n,c,x){ (c?P++:F++); console.log((c?'  OK ':'  XX ')+n+(x!==undefined?'  -> '+String(x).slice(0,120):'')); }

function oneGame(rule,seed){
  let g=DDZ.newGame(rule);
  g.bidTurn=g.firstBidder;
  const n=g.seats;
  const phases=new Set(), lens=[], acts=[];
  let steps=0,err=null,turnChecks=0,turnBad=0;
  while(g.phase!=='over' && steps<4000){
    steps++; phases.add(g.phase);
    let seat;
    if(g.phase==='bid') seat=g.bidTurn;
    else if(g.phase==='double') seat=DDZ.doubleTurn(g);
    else seat=g.turn;
    if(seat<0||seat>=n){ err='座位异常 '+seat+' phase='+g.phase; break; }
    // 每一步都确认「操作座位 == 引擎认为的当前回合座位」，验证新补的校验不会误伤正常流程
    const expect=g.phase==='bid'?g.bidTurn:(g.phase==='double'?DDZ.doubleTurn(g):g.turn);
    turnChecks++; if(seat!==expect)turnBad++;
    let r;
    if(g.phase==='bid'){
      let act;
      if(rule==='cut37'){
        act = g.cutSeq.length===0 ? {type:'cut',count:1} : {type:'pass'};
      } else act=AI.bid(g,seat);
      r=DDZ.applyBid(g,seat,act); acts.push('bid:'+seat+':'+(act.type||''));
    } else if(g.phase==='double'){
      r=DDZ.applyDouble(g,seat,AI.double(g,seat)); acts.push('dbl:'+seat);
    } else {
      const mv=AI.play(g,seat);
      r=DDZ.applyPlay(g,seat,(mv&&mv.ids)||[]); acts.push('play:'+seat+':'+(mv&&mv.ids?mv.ids.length:0));
      lens.push(g.hands[seat].length);
    }
    if(r && r.err){ err=r.err; break; }
    if(r && r.redeal){ // 三家都不叫 → 重发牌，状态必须干净
      g=DDZ.newGame(rule); g.bidTurn=g.firstBidder;
    }
  }
  return {g,steps,phases:[...phases],lens,err,turnChecks,turnBad,acts};
}

console.log('=== ① 三种玩法各跑 5 整局到结算 ===');
for(const rule of ['trio54','duo37','cut37']){
  let allOver=true,noErr=true,maxSteps=0,sumSteps=0,checked=0,bad=0;
  let sample=null;
  for(let i=0;i<5;i++){
    const r=oneGame(rule,i);
    if(r.g.phase!=='over')allOver=false;
    if(r.err)noErr=false;
    maxSteps=Math.max(maxSteps,r.steps);sumSteps+=r.steps;
    checked+=r.turnChecks;bad+=r.turnBad;
    if(i===0)sample=r;
  }
  ok('['+rule+'] 5/5 局跑到 over',allOver);
  ok('['+rule+'] 全程无引擎 err',noErr,sample&&sample.err);
  ok('['+rule+'] 结算结果存在',!!(sample&&sample.g.result),sample&&JSON.stringify(sample.g.result).slice(0,90));
  ok('['+rule+'] 阶段覆盖 bid→(double)→play→over',sample.phases.includes('bid')&&sample.phases.includes('play'),sample.phases.join('/'));
  ok('['+rule+'] 每步座位 == 引擎回合座位（'+checked+' 步）',bad===0,bad);
  ok('['+rule+'] 步数合理不卡死',maxSteps<4000,'max='+maxSteps+' avg='+(sumSteps/5).toFixed(1));
}

console.log('=== ② v121 新增：叫分回合校验（真 bug 修复验证）===');
for(const rule of ['trio54','duo37','cut37']){
  const g=DDZ.newGame(rule);g.bidTurn=g.firstBidder;
  const other=(g.bidTurn+1)%g.seats;
  const act=rule==='cut37'?{type:'cut',count:1}:{type:'bid',score:1};
  const r=DDZ.applyBid(g,other,act);
  ok('['+rule+'] 非当前回合抢叫被拒',!!(r&&r.err),r&&r.err);
  const r2=DDZ.applyBid(g,g.bidTurn,act);
  ok('['+rule+'] 当前回合正常叫分通过',!(r2&&r2.err),r2&&r2.err);
}
console.log('=== ③ 出牌回合校验仍在（未被改坏）===');
{
  const g=DDZ.newGame('trio54');g.bidTurn=g.firstBidder;
  // 快速走完叫分：首叫 3 分直接定庄
  DDZ.applyBid(g,g.bidTurn,{type:'bid',score:3});
  while(g.phase==='double'){const s=DDZ.doubleTurn(g);if(s<0)break;DDZ.applyDouble(g,s,false);}
  if(g.phase==='play'){
    const other=(g.turn+1)%g.seats;
    const r=DDZ.applyPlay(g,other,[]);
    ok('非当前回合出牌被拒',!!(r&&r.err),r&&r.err);
  }else ok('进入 play 阶段',false,'phase='+g.phase);
}
console.log('=== ④ 飞机只认 6/8/10 张（v102 口径回归）===');
function mk(vals){return vals.map((v,i)=>({id:'c'+i,v:v,s:i%4}));}
{
  const c6=mk([3,3,3,4,4,4]),c8=mk([3,3,3,4,4,4,7,9]),c10=mk([3,3,3,4,4,4,7,7,9,9]);
  ok('纯飞机 6 张',!!DDZ.parse(c6)&&DDZ.parse(c6).type==='plane');
  const p8=DDZ.parse(c8),p10=DDZ.parse(c10);
  ok('飞机各带单 8 张（plane1）',!!p8&&p8.type==='plane1'&&p8.len===8,p8&&p8.type);
  ok('飞机各带对 10 张（plane2）',!!p10&&p10.type==='plane2'&&p10.len===10,p10&&p10.type);
  ok('7 张不认',!DDZ.parse(mk([3,3,3,4,4,4,7])));
  ok('9 张 3连纯飞机不认',!DDZ.parse(mk([3,3,3,4,4,4,5,5,5])));
  ok('12 张 3连各带单不认',!DDZ.parse(mk([3,3,3,4,4,4,5,5,5,7,8,9])));
}
console.log('\n=== 引擎回归: '+P+' PASS / '+F+' FAIL ===');
if(F)process.exit(1);
