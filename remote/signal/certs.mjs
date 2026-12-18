// Local workerd only. The only possible outbound destination is this stub.
let key;
export default {
  async fetch(request) {
    if (request.url === 'https://local-camera.cloudflareaccess.com/cdn-cgi/access/certs') {
      if (request.method === 'PUT') key = await request.json();
      return Response.json({keys:[key]});
    }
    throw new Error('Unplanned outbound request');
  },
};
