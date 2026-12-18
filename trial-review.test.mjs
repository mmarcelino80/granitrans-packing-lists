import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { readTrialReview } from './trial-review.mjs';

const sample = await readFile(new URL('./tests/fixtures/gpt-6-luna/foto-guia-ilegivel.jpg', import.meta.url));
// Distinct synthetic JPEGs with equal sizes and one short comment each.
const photos = [1, 2, 3].map(n => new File([
  sample.subarray(0, 2), Uint8Array.of(255, 254, 0, 3, n), sample.subarray(2),
], 'copy-' + n + '.jpeg', {type:'image/jpeg'}));
const hashes = await Promise.all(photos.map(async file =>
  Buffer.from(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())).toString('hex')));
const originalBitmap = globalThis.createImageBitmap;
test.before(() => { globalThis.createImageBitmap = async () => ({width:1550,height:540,close(){}}); });
test.after(() => {
  if (originalBitmap) globalThis.createImageBitmap = originalBitmap;
  else delete globalThis.createImageBitmap;
});

const json = (name, data) => new File([JSON.stringify(data)],name,{type:'application/json'});
function session() {
  const files = photos.map(({size,type}, i) => ({name:'Exemplo-' + i + '.jpg', type, size, lastModified:i+10}));
  const attempts = hashes.map((hash, i) => i === 1
    ? {hash,id:crypto.randomUUID(),startedAt:200} : {hash,completedAt:300});
  const header = {loadingWarehouse:'Braga',unloadingWarehouse:'Mealhada',guideNumber:'TEST-01',loadingDate:'2026-01-03'};
  const documents = [2,0].map(i => ({
    ...header,id:hashes[i],name:files[i].name,issues:[],totals:[],pages:[{
      page:1,issues:[],totals:[{scope:'page',quantity:'1',unit:'ch',destination:null}],lines:[{
        quantity:'1',unit:'ch',description:'Material ' + i,commercialName:null,thickness:null,finish:null,
        reference:'001',client:'C001',destination:null,unloadingLocation:null,articleCode:'000A',notes:'ENCOMENDA',
        issues:[{field:'client',reason:'ambiguous',detail:'Conferir.'}],
      }],
    }],
  }));
  const measures = [{name:'granitrans-camera'}, {name:'granitrans-analysis',duration:340.4,
    detail:{requestMs:[301,302,300],upstreamMs:[101,null,100]}}];
  return {data:{files,attempts:[attempts[1],attempts[2],attempts[0]],documents,measures},
    proposal:{...header,hash:hashes[1],text:'2 ch Material de teste'}};
}
const input = ({data,proposal}) => [photos[2], json('respostas.json', data), photos[0], photos[1],
  ...(proposal ? [json('proposta.json', proposal)] : [])];

test('local recovery correlates by hash and original name, isolates manual proposal, never returns attempt IDs', async () => {
  const snapshot = session();
  const {entries,durationMs} = await readTrialReview(input(snapshot));
  assert.equal(durationMs,340.4);
  assert.deepEqual(entries.map(row => row.id),hashes);
  assert.deepEqual(entries.map(row => row.requestMs),[301,302,300]);
  assert.deepEqual(entries.map(row => row.upstreamMs),[101,null,100]);
  assert.deepEqual(entries.map(row => row.document),[snapshot.data.documents[1],undefined,snapshot.data.documents[0]]);
  assert.deepEqual(entries.map(row => row.proposal),[undefined,snapshot.proposal,undefined]);
  for (const [i,row] of entries.entries()) {
    assert.equal(row.file.name,snapshot.data.files[i].name);
    assert.equal(row.file.lastModified,i+10);
    assert.deepEqual(await row.file.arrayBuffer(),await photos[i].arrayBuffer());
  }
  assert(!JSON.stringify(entries).includes(snapshot.data.attempts[0].id));
  const recovered = await readTrialReview(input({data:snapshot.data}));
  assert.equal(recovered.entries[1].proposal,undefined);
});

test('rejects mismatched photos, malformed records, duplicate answers and attempts without exposing the data', async () => {
  const invalid = async files => assert.rejects(readTrialReview(files),error =>
    /^Não foi possível validar o ensaio\./u.test(error.message) && !/private|Exemplo/u.test(error.message));
  for (const change of [
    ({data})=>{data.documents[0].id = hashes[0];},
    ({data})=>{data.documents[0].name = 'private.jpg';},
    ({data})=>{data.documents[0].pages[0].lines[0].quantity = {};},
    ({data})=>{data.documents[0].pages[0].lines[0].issues[0].reason = 'private';},
    ({data})=>{data.documents[0].approved = true;},
    ({data})=>{data.attempts[1].hash = hashes[0];},
    ({data})=>{data.files[0].name = '../private.jpg';},
    ({data})=>{data.files[1].size++;},
    ({data})=>{data.files[1].type = 'image/png';},
    ({data})=>{data.measures[1].detail.requestMs = ['private'];},
    ({proposal})=>{proposal.hash = hashes[0];},
    ({proposal})=>{proposal.loadingDate = '2026-02-31';},
    ({proposal})=>{proposal.approved = true;},
    ({data})=>{data.documents.pop(); data.attempts[2]={...data.attempts[0],hash:hashes[0],id:crypto.randomUUID()};},
  ]) {
    const snapshot = session();
    change(snapshot);
    await invalid(input(snapshot));
  }
  const valid = input(session());
  await invalid(valid.slice(1));
  await invalid([...valid,valid[1]]);
  await invalid([new File(['private'],'private.jpeg'),...valid.slice(1)]);
  await invalid([new File([photos[0]],'private.jpeg'),...valid.slice(1)]);
  await invalid([valid[0],new File(['{"private"'],'respostas.json'),...valid.slice(2)]);
});
