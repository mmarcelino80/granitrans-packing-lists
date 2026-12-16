import test from 'node:test';
import assert from 'node:assert/strict';
import {newSecret,digest,connect,limit} from '../remote/link.mjs';
import {draw} from '../remote/qr.mjs';
import worker,{Room} from '../remote/signal/worker.mjs';
import {install} from '../remote/desktop.mjs';

test('random 256 bit keys and QR with quiet zone',()=>{
  const key = newSecret();
  assert.match(key,/^[a-f0-9]{64}$/);
  assert.notEqual(key,newSecret());
  const cells=[];
  const canvas={getContext:()=>({fillRect:(...args)=>cells.push(args)})};
  draw(canvas,'https://mmarcelino80.github.io/granitrans-packing-lists/remote/#'+key);
  assert.ok(cells.length>500);
  assert.ok(cells.slice(1).every(([x,y])=>x>=20 && y>=20 && x<canvas.width-20 && y<canvas.height-20));
});
test('reject invalid QR before network', async()=>{
  await new Promise(resolve=>connect('bad',false,assert.fail,resolve));
});
test('signal service rejects wrong origin, wrong path, rate limit and phone without PC',async()=>{
  const url = 'https://example.org/'+newSecret()+'/phone';
  const headers = {Origin:'https://mmarcelino80.github.io',Upgrade:'websocket'};
  assert.equal((await worker.fetch(new Request(url))).status,403);
  assert.equal((await worker.fetch(new Request(url+'?extra',{headers}))).status,403);
  assert.equal((await worker.fetch(new Request(url,{headers}),{LIMIT:{limit:()=>({success:false})}})).status,429);
  assert.equal(new Room().fetch(new Request(url,{headers})).status,409);
});
test('room allows a single pair and one binary frame per direction',t=>{
  const peers=[];
  t.mock.method(globalThis,'Response',function(body,options){return options});
  globalThis.WebSocketPair=class {
    constructor(){
      const server = new EventTarget();
      Object.assign(server,{accept(){},close(){this.closed=true},send(data){this.last=data}});
      peers.push(server);
      return {client:{},server};
    }
  };
  const room=new Room();
  const request = role=>room.fetch(new Request('https://example.org/x/'+role));
  assert.equal(request('pc').status,101);
  assert.equal(request('phone').status,101);
  assert.equal(request('phone').status,409);
  assert.equal(peers[0].last,'ready');
  const msg=new MessageEvent('message',{data:new ArrayBuffer(300)});
  peers[0].dispatchEvent(msg);
  assert.equal(peers[1].last,msg.data);
  peers[0].dispatchEvent(msg);
  assert.ok(peers.every(p=>p.closed));
  delete globalThis.WebSocketPair;
});
test('desktop accepts verified chunks once, rejects damaged or oversized transfers',async()=>{
  const node=()=>({addEventListener(){},getContext:()=>({fillRect(){}})});
  const nodes={canvas:node(),span:node(),button:node()};
  globalThis.document={createElement:()=>({querySelector:k=>nodes[k]})};
  globalThis.window={...node(),RTCPeerConnection:true};
  globalThis.location={href:'https://example.org/'};
  globalThis.createImageBitmap=async()=>({close(){}});
  let dc;
  globalThis.RTCPeerConnection=class {
    createDataChannel(){return dc={...node(),readyState:'open',send(s){this.reply=s},close(){this.readyState='closed'}}}
    close(){}
  };
  globalThis.WebSocket=class {close(){}};
  const button={after(){}},files=[];
  const reset=install({button,small:node(),files:()=>files,attach:f=>files.push(f),busy:()=>false});
  const open=async()=>{
    button.onclick();
    await new Promise(r=>setTimeout(r,25));
    dc.onopen();
  };
  const send=data=>dc.onmessage({data});
  const bytes=new Uint8Array(18000);
  bytes.set([255,216,255]);
  const hash=await digest(new Blob([bytes]));
  const transfer=async()=>{
    await send(JSON.stringify({size:bytes.length,hash}));
    await send(bytes.slice(0,16384).buffer);
    await send(bytes.slice(16384).buffer);
  };
  await open();
  await transfer();
  assert.equal(dc.reply,'ok');
  await transfer();
  assert.equal(dc.reply,'duplicate');
  bytes[10]=8;
  await transfer();
  assert.equal(dc.readyState,'closed');
  await open();
  await send(JSON.stringify({size:limit+1,hash}));
  assert.equal(dc.readyState,'closed');
  assert.equal(files.length,1);
  reset();
});
