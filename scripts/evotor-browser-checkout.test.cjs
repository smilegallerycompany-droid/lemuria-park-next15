'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync(require('node:path').join(__dirname,'evotor-browser-checkout.js'),'utf8');
function harness(outcome='FISCALIZED'){
 const store=new Map(),requests=[],timers=new Map(),messages=[];let n=0,timerId=0;
 const context={crypto:{randomUUID:()=> 'test-key'},navigator:{locks:{request:async(_,__,fn)=>fn({})}},prompt:()=> '1000,00',AbortController,
 setTimeout:(fn,delay)=>{if(delay===2000)queueMicrotask(fn);else timers.set(++timerId,fn);return timerId;},clearTimeout:id=>timers.delete(id),
 localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
 document:{body:{appendChild(){}},createElement:()=>({style:{},setAttribute(){},remove(){},set textContent(v){messages.push(v);}})},
 fetch:async(path,options)=>{requests.push({path,options,persisted:store.size>0});n++;
 const data=path.includes('/status')?{number:'1',status:outcome==='DECLINED'?'CANCELLED':'PAID',totalAmount:90000,evotorCheckout:{state:outcome}}:{number:'1',status:'AWAITING_PAYMENT'};
 return {ok:true,json:async()=>({ok:true,data})};}};
 vm.runInNewContext(code,context);return {context,store,requests,timers,messages,get count(){return n;}};
}
test('cash persists the immutable request before POST and waits for fiscal status',async()=>{
 const h=harness();const result=await h.context.LemuriaEvotor.pay({paymentMethod:'CASH'},90000,'shift');
 assert.equal(result.status,'PAID');assert.equal(h.requests.length,2);assert.ok(h.requests[0].persisted);
 assert.equal(JSON.parse(h.requests[0].options.body).cashReceived,100000);assert.equal(h.store.size,0);
});
test('card bypasses manual approval and never asks for received cash',async()=>{
 const h=harness();h.context.prompt=()=>{throw Error('Manual card confirmation forbidden');};
 await h.context.LemuriaEvotor.pay({paymentMethod:'CARD_TERMINAL'},90000,'shift');
 assert.equal(JSON.parse(h.requests[0].options.body).cashReceived,undefined);
});
test('decline is not treated as success',async()=>{
 const h=harness('DECLINED');await assert.rejects(h.context.LemuriaEvotor.pay({paymentMethod:'CARD_TERMINAL'},90000,'shift'),/отклонена/);assert.equal(h.store.size,0);
});
test('cancel before cash POST creates no queue or journal',async()=>{
 const h=harness();h.context.prompt=()=>null;await assert.rejects(h.context.LemuriaEvotor.pay({paymentMethod:'CASH'},90000,'shift'),/отменена/);assert.equal(h.count,0);assert.equal(h.store.size,0);
});
test('another tab holding payment lock cannot trigger a new POST',async()=>{
 const h=harness();h.context.navigator.locks.request=async(_,__,fn)=>fn(null);
 await assert.rejects(h.context.LemuriaEvotor.pay({paymentMethod:'CARD_TERMINAL'},90000,'shift'),/другой вкладке/);assert.equal(h.count,0);assert.equal(h.store.size,0);
});
test('existing pending order is recovered instead of sending a new cart',async()=>{
 const h=harness();h.store.set('lemuria.evotor.checkout.v1',JSON.stringify({version:1,key:'old',number:'1',body:{paymentMethod:'CASH'}}));
 await h.context.LemuriaEvotor.pay({paymentMethod:'CARD_TERMINAL'},90000,'shift');assert.equal(h.requests.length,1);assert.equal(h.requests[0].options.method,'GET');
});
test('lost sale response times out then recovers with the same persisted key and body',async()=>{
 const h=harness(),success=h.context.fetch;let first=true,lost;
 h.context.fetch=(path,options)=>{
  if(first){first=false;lost={path,options,persisted:h.store.size>0};
   return new Promise((_,reject)=>{options.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});
    const timer=[...h.timers.values()].at(-1);queueMicrotask(timer);});}
  return success(path,options);
 };
 const result=await h.context.LemuriaEvotor.pay({paymentMethod:'CASH'},90000,'shift');
 assert.equal(result.status,'PAID');assert.ok(lost.persisted);assert.ok(lost.options.signal.aborted);
 assert.equal(h.requests[0].options.headers['Idempotency-Key'],lost.options.headers['Idempotency-Key']);
 assert.equal(h.requests[0].options.body,lost.options.body);assert.equal(h.store.size,0);
 // Only the startup recovery timer remains; every request timer was cleared.
 assert.equal(h.timers.size,1);
});
test('a stalled fiscal-status response retries GET without creating another sale',async()=>{
 const h=harness(),success=h.context.fetch;let stalled=false;
 h.context.fetch=(path,options)=>{
  if(path.includes('/status')&&!stalled){stalled=true;return new Promise((_,reject)=>{
   options.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});
   queueMicrotask([...h.timers.values()].at(-1));});}
  return success(path,options);
 };
 await h.context.LemuriaEvotor.pay({paymentMethod:'CARD_TERMINAL'},90000,'shift');
 assert.equal(h.requests.filter(r=>r.options.method==='POST').length,1);assert.equal(h.store.size,0);
});
test('missing route with HTML is shown as a CRM configuration error while journal survives',async()=>{
 const h=harness(),success=h.context.fetch;let first=true,saved;
 h.context.fetch=async(path,options)=>{
  if(first){first=false;return {ok:false,status:404,json:async()=>{throw new SyntaxError('HTML');}};}
  saved=[...h.store.values()][0];return success(path,options);
 };
 await h.context.LemuriaEvotor.pay({paymentMethod:'CARD_TERMINAL'},90000,'shift');
 assert.ok(saved);assert.ok(h.messages.some(m=>m.includes('Проверьте адрес и версию CRM')));
 assert.equal(h.requests[0].options.headers['Idempotency-Key'],JSON.parse(saved).key);
});
