// Ephemeral rendezvous only. No storage, media, catalogue or extraction credentials.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = /^\/([a-f0-9]{64})\/(pc|phone)$/.exec(url.pathname);
    if (!match || url.search || request.method !== 'GET' ||
        request.headers.get('Origin') !== 'https://mmarcelino80.github.io' ||
        request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response(null,{status:403});
    const {success} = await env.LIMIT.limit({key: request.headers.get('CF-Connecting-IP') || 'unknown'});
    if (!success) return new Response(null,{status:429});
    return env.ROOM.get(env.ROOM.idFromName(match[1])).fetch(request);
  }
};
export class Room {
  peers = {};
  fetch(request) {
    const role = new URL(request.url).pathname.split('/').pop();
    if (this.closed || this.peers[role] || (role === 'phone' && !this.peers.pc)) {
      return new Response(null,{status:409});
    }
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    this.peers[role] = server;
    const finish = () => {
      if (this.closed) return;
      this.closed = true;
      clearTimeout(this.timer);
      for (const ws of Object.values(this.peers)) try { ws.close(1000); } catch {}
    };
    if (role === 'pc') this.timer = setTimeout(finish,120000);
    else this.peers.pc.send('ready');
    server.addEventListener('close',finish);
    server.addEventListener('error',finish);
    let used = false;
    server.addEventListener('message',({data}) => {
      const target = this.peers[role === 'pc' ? 'phone' : 'pc'];
      if (used || !target || !(data instanceof ArrayBuffer) || data.byteLength > 32768 || data.byteLength < 29) return finish();
      used = true;
      target.send(data);
    });
    return new Response(null,{status:101,webSocket:client});
  }
}
