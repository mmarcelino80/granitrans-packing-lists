import test from 'node:test';
import assert from 'node:assert/strict';
import {digest, newSecret, invite, readInvite, connect, idleLifetime, qrLifetime} from '../remote/link.mjs';
import {draw} from '../remote/qr.mjs';
import {limit} from '../remote/images.mjs';
import {header, isDuplicate, receive, sendPhoto, chunkSize, clearCameraTimings} from '../remote/transfer.mjs';

const png = new File([Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64',
)], 'test.png', {type:'image/png'});
const meta = {id:1, hash:await digest(png), size:png.size, type:png.type};

test('local QR, canonical secret, quiet zone, strict lifetime and no query', () => {
  const secret = newSecret(), room = newSecret();
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.notEqual(secret, room);
  const token = invite(room, secret);
  assert.deepEqual(readInvite(token), {room, secret});
  for (const bad of ['', token+'=', token.slice(1), token.slice(0, -1)+'!', 'a'.repeat(86)]) {
    assert.equal(readInvite(bad), null);
  }
  assert.equal(qrLifetime, 120000);
  assert.equal(idleLifetime, 600000);
  const cells = [];
  const canvas = {getContext:() => ({fillRect:(...args) => cells.push(args)})};
  draw(canvas, 'https://mmarcelino80.github.io/granitrans-packing-lists/remote/#' + token);
  assert.ok(cells.length > 500);
  assert.ok(cells.slice(1).every(([x,y]) => x>=20 && y>=20 && x<canvas.width-20 && y<canvas.height-20));
});

test('reject invalid QR before network', async t => {
  globals(t);
  await new Promise(resolve => connect({ticket:null, onOpen:assert.fail, onEnd:resolve}));
});

function globals(t) {
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  t.after(() => {
    for (const name of ['window','document','RTCPeerConnection','createImageBitmap']) delete globalThis[name];
  });
}

test('expiry is absolute even with a suspended tab, and cancels stale events', async t => {
  globals(t);
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'], now:1});
  globalThis.RTCPeerConnection = class {
    createDataChannel() { return {close(){}}; }
    close() {}
  };
  const ended = [];
  const popup = {location:{replace(){}}, postMessage(){}, close(){this.closed=true;}};
  const stop = connect({popup, onInvite:assert.fail, onOpen:assert.fail, onEnd:r => ended.push(r)});
  t.mock.timers.setTime(qrLifetime+1);
  document.dispatchEvent(new Event('visibilitychange'));
  stop();
  assert.equal(ended.length, 1);
  assert.match(ended[0], /expirou/);
  assert.equal(popup.closed, true);
});

test('strict header size, format, digest, id and image limits', () => {
  assert.deepEqual(header(JSON.stringify(meta)), meta);
  for (const invalid of [{size:0},{size:limit+1},{size:3.1},{size:'1'},{type:'application/pdf'},
    {hash:'a'.repeat(63)},{hash:[meta.hash]},{id:0},{id:-1}]) {
    assert.throws(() => header(JSON.stringify({...meta,...invalid})));
  }
  for (const data of ['null', '', new ArrayBuffer(16), ' '.repeat(201)]) assert.throws(() => header(data));
});

function harness(t, more={}) {
  globals(t);
  globalThis.createImageBitmap = async () => ({width:1,height:1,close(){}});
  const files = [], events = [], replies = [];
  const dc = {readyState:'open', send(data) { replies.push(JSON.parse(data)); events.push('ack'); }};
  const cancel = receive(dc, {check:() => true, touch(){}, stop(){events.push('stop');}}, {
    files:() => files, attach:f => files.push(f), busy:() => false, next:() => files.length+1,
    pending:x => events.push(x), progress(){}, received:() => events.push('listed'), ...more,
  });
  return {files, events, replies, cancel, send:data => dc.onmessage({data})};
}

test('ack follows validated attachment, duplicate requires same bytes, removal allows reattachment', async t => {
  const {files, events, replies, cancel, send} = harness(t);
  for (const id of [1,2,3]) {
    if (id===3) files.length = 0;
    await send(JSON.stringify({...meta,id}));
    assert.equal(replies.length,id-1);
    await send(await png.arrayBuffer());
    assert.equal(files.length,1);
    assert.equal(files[0].name, 'Câmara-001.png');
    assert.deepEqual(events.slice(-3), ['listed','ack',false]);
    assert.deepEqual(replies.at(-1), {hash:meta.hash,id,result:id===2?'duplicate':'ok'});
  }
  cancel();
});

test('duplicate detection is stable when removing a manual file during hashing', async () => {
  const files = [new Blob([new Uint8Array(png.size)]),png];
  const pending = isDuplicate(png, meta.hash, () => files);
  files.shift();
  assert.equal(await pending, true);
});

test('only numeric camera durations are kept, separating reception and validation without clock sync', async t => {
  clearCameraTimings();
  t.after(clearCameraTimings);
  const measures = () => performance.getEntriesByName('granitrans-camera', 'measure');
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const measured = [];
  const {send, files, replies} = harness(t, {received() { now += 25; },
    measure(file, timing) { measured.push({file, timing}); }});
  const frames = [];
  await sendPhoto({send: f => frames.push(f)}, png, 1, () => true, () => {}, 73);
  assert.deepEqual(header(frames[0]), {...meta, preparationMs:73});
  await send(frames[0]);
  assert.equal(measures().length, 0);
  now += 42;
  await send(frames[1]);
  assert.equal(measures().length, 1);
  const [entry] = measures();
  assert.equal(entry.duration, 67);
  assert.deepEqual(entry.detail, {preparationMs:73, transferMs:42, validationMs:25});
  assert.equal(files.length, 1);
  assert.equal(replies[0].result, 'ok');
  await send(JSON.stringify({...meta,id:2}));
  await send(await png.arrayBuffer());
  assert.equal(replies[1].result, 'duplicate');
  assert.equal(measures().length, 1);
  assert.equal(measured.length, 1);
  assert.equal(measured[0].file, files[0]);
  assert.deepEqual(measured[0].timing, {width:1, height:1, preparationMs:73, transferMs:42, validationMs:25});
  clearCameraTimings();
  assert.equal(measures().length, 0);
});

test('legacy peers and malformed optional timing fields cannot inject metadata into diagnostics', async t => {
  clearCameraTimings();
  t.after(clearCameraTimings);
  const {send, files, replies} = harness(t);
  const invalid = [undefined, 'private', {file:'private'}, -1, 0.1, idleLifetime + 1];
  for (const [i, preparationMs] of invalid.entries()) {
    files.length = 0;
    const id = i + 1;
    const frames = [];
    await sendPhoto({send: f => frames.push(f)}, png, id, () => true, () => {}, preparationMs);
    assert.deepEqual(header(frames[0]), {...meta, id});
    await send(JSON.stringify({...meta, id, preparationMs}));
    await send(frames[1]);
    assert.equal(replies[i].result, 'ok');
    const {detail} = performance.getEntriesByName('granitrans-camera','measure')[i];
    assert.deepEqual(Object.keys(detail).sort(), ['transferMs','validationMs']);
    assert.ok(Object.values(detail).every(ms => Number.isSafeInteger(ms) && ms >= 0));
  }
});

test('camera delivery is independent from User Timing support', async t => {
  t.mock.method(performance, 'measure', () => { throw Error('unsupported'); });
  const {send, replies, events} = harness(t);
  await send(JSON.stringify(meta));
  await send(await png.arrayBuffer());
  assert.equal(replies[0].result, 'ok');
  assert.deepEqual(events.slice(-3), ['listed','ack',false]);
});

for (const mode of ['tamper','oversize','partial','short','unlisted','cancel','replayed id','too many']) {
  test('no false success on ' + mode, async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {events, files, replies, send, cancel} = harness(t, mode==='unlisted' ? {attach(){}} : {});
    if (mode==='too many') files.push(...Array(50).fill(new Blob(['x'])));
    const bytes = new Uint8Array(await png.arrayBuffer());
    if (mode==='tamper') bytes[18] ^= 0x4;
    await send(JSON.stringify({...meta, size:mode==='oversize' ? limit+1 : meta.size, id:mode==='replayed id'?2:1}));
    if (mode==='partial') t.mock.timers.tick(45001);
    else if (mode==='cancel') {
      const reading = send(bytes.buffer);
      cancel();
      await reading;
    } else if (mode!=='oversize' && mode!=='replayed id') {
      await send(mode==='short' ? bytes.slice(0,10).buffer : bytes.buffer);
    }
    assert.equal(files.length, mode==='too many'?50:0);
    assert.equal(replies.length,0);
    assert.ok(events.includes(false));
    if (mode!=='cancel') assert.ok(events.includes('stop'));
  });
}

test('bounded chunks and backpressure, no send after teardown', async () => {
  const sent = [], dc = Object.assign(new EventTarget(), {bufferedAmount:300000, send:x=>sent.push(x)});
  const file = new Blob([new Uint8Array(chunkSize*2+9)], {type:'image/jpeg'});
  const work = sendPhoto(dc,file,1,()=>true,()=>{});
  await new Promise(r=>setTimeout(r,20));
  assert.ok(sent.length <= 1);
  dc.bufferedAmount=0;
  dc.dispatchEvent(new Event('bufferedamountlow'));
  await work;
  assert.deepEqual(sent.slice(1).map(x=>x.byteLength), [chunkSize,chunkSize,9]);
  await assert.rejects(sendPhoto(dc,file,2,()=>false,()=>{}));
  assert.equal(sent.length,4);
});
