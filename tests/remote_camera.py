"""Offline signaling double, real browser WebRTC and simulated file chooser."""
from pathlib import Path
import mimetypes, os
from playwright.sync_api import sync_playwright, expect
ROOT = Path(__file__).resolve().parents[1]
BASE = 'https://mmarcelino80.github.io/granitrans-packing-lists/'

def test_camera():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM') or None)
        context = browser.new_context()
        sockets, errors = {}, []
        def serve(route):
            url = route.request.url
            if not url.startswith(BASE):
                errors.append('external request')
                return route.abort()
            name = url[len(BASE):].split('?')[0]
            if name.endswith('/') or not name:
                name += 'index.html'
            path = ROOT/name
            if not path.is_file():
                return route.abort()
            if name == 'remote/qr.mjs':
                body = path.read_text(encoding='utf8').replace('const qr = new', 'window.testURL = url; const qr = new')
                return route.fulfill(body=body, content_type='text/javascript')
            route.fulfill(path=path,content_type='text/javascript' if name.endswith(('.mjs','.js')) else mimetypes.guess_type(name)[0])
        def pair(ws):
            room, role = ws.url.split('/')[-2:]
            sockets[role] = (room,ws)
            def forward(msg):
                assert isinstance(msg,bytes) and len(msg)<32768 and b'v=0' not in msg
                sockets['phone' if role=='pc' else 'pc'][1].send(msg)
            ws.on_message(forward)
            if role=='phone':
                assert sockets['pc'][0]==room
                sockets['pc'][1].send('ready')
        context.route('**/*',serve)
        context.route_web_socket('wss://granitrans-camera.mmarcelino-pt.workers.dev/**',pair)
        pc = context.new_page()
        phone = context.new_page()
        phone.set_viewport_size(dict(width=390,height=844))
        for page in [pc,phone]:
            page.on('pageerror',lambda e: errors.append(str(e)))
            page.set_default_timeout(9000)
        pc.goto(BASE)
        pc.locator('#remote-camera').click()
        pc.wait_for_function('!!window.testURL')
        phone.goto(pc.evaluate('window.testURL'))
        assert not phone.evaluate('location.hash')
        expect(phone.locator('#capture')).to_be_enabled(timeout=12000)
        expect(pc.locator('.remote-panel')).to_contain_text('Telemóvel ligado')
        def send(data):
            phone.locator('input').set_input_files(dict(name='test.jpg',mimeType='image/jpeg',buffer=data))
            phone.locator('#send').click()
        image = phone.screenshot(type='jpeg',quality=95)
        send(image)
        expect(phone.locator('p')).to_contain_text('recebida')
        expect(pc.locator('#file-list li')).to_have_count(1)
        send(image)
        expect(phone.locator('p')).to_contain_text('já está')
        expect(pc.locator('#file-list li')).to_have_count(1)
        send(phone.screenshot(type='jpeg'))
        expect(pc.locator('#file-list li')).to_have_count(2)
        pc.locator('#new-packing-list').click()
        pc.locator('#confirm-new-list').click()
        expect(pc.locator('#file-list li')).to_have_count(0)
        expect(phone.locator('#capture')).to_be_hidden()
        phone.goto(BASE)
        expect(phone.locator('#remote-camera')).to_be_hidden()
        assert not errors,errors
        browser.close()

if __name__ == '__main__':
    test_camera()
