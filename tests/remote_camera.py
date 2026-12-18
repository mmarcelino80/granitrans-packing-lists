"""Windows / Playwright, synthetic guides. Real workerd, WebSockets and browser WebRTC.
Run node remote/signal/build.mjs --local first. No remote hosts, profile or extraction.
"""
from io import BytesIO
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import socket
import statistics
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit

from PIL import Image, ImageDraw, ImageFont
import psutil
from playwright.sync_api import sync_playwright, expect
from qr_read import read_qr

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools.camera_preview import resources

BASE = "http://127.0.0.1:8080/"
SIGNAL = "http://127.0.0.1:8787"
PICS = Path(os.environ["CAMERA_REPORT"]) if os.environ.get("CAMERA_REPORT") else None
MIMES = {".html": "text/html", ".css": "text/css", ".mjs": "text/javascript", ".js": "text/javascript",
         ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml"}


def synthetic(n, large=False):
    image = Image.new("RGB", (1480, 2048), "white")
    draw = ImageDraw.Draw(image)
    def label(x, y, message, size=34, color="#293342", bold=False):
        font = ImageFont.truetype(str(ROOT / "assets" / ("NotoSans-Bold.ttf" if bold else "NotoSans-Regular.ttf")), size)
        draw.text((x, y), message, fill=color, font=font)
    label(85, 84, "GUIA DE TRANSPORTE", 65, "#96020b", True)
    label(85, 200, "AMOSTRA FICTÍCIA   /   TESTE DE CÂMARA", 38, "#596371", True)
    label(85, 354, f"Guia   TESTE-{n:03}", 46, bold=True)
    label(85, 452, "Origem    Braga                  Descarga    Negrais", 38)
    draw.rectangle((85, 620, 1395, 720), fill="#eef0f3")
    for x, word in zip((110, 475, 1150), ("Código", "Material", "Unidades")):
        label(x, 643, word, bold=True)
    for i in range(10):
        y = 750 + i * 98
        label(110, y, f"000{n:02}0{i:03}")
        label(475, y, f"Chapa modelo {chr(65+i)}   ·   2 cm")
        label(1210, y, str(i + 1))
        draw.line((85, y + 75, 1395, y + 75), fill="#d2d7df", width=2)
    label(85, 1870, "Sem valor comercial", 32, "#596371")
    if large:
        # A photograph-like grain, then valid APP15 segments to obtain exactly 3 MiB.
        image = Image.blend(image, Image.effect_noise(image.size, 63).convert("RGB"), .25)
    with BytesIO() as output:
        image.save(output, "JPEG", quality=94)
        data = output.getvalue()
    if large:
        padding = bytearray()
        remaining = 3 * 1024**2 - len(data)
        while remaining:
            size = min(60000, remaining)
            if 0 < remaining-size < 4:
                size -= 4
            padding.extend(b"\xff\xef" + (size-2).to_bytes(2, "big") + bytes(size-4))
            remaining -= size
        data = data[:2] + padding + data[2:]
    return {"name": "sintetica.jpg", "mimeType": "image/jpeg", "buffer": data}


def picture(page, name):
    if PICS:
        page.screenshot(path=PICS / (name + ".png"), animations="disabled", full_page=False)


def decode(pc):
    canvas = pc.locator(".remote-panel canvas")
    expect(canvas).to_be_visible(timeout=12000)
    modules = canvas.evaluate("""c => {
      const n=c.width/5-8, ctx=c.getContext('2d');
      return Array.from({length:n}, (_,y) => Array.from({length:n}, (_,x) =>
        ctx.getImageData(22+5*x, 22+5*y,1,1).data[0]===0));
    }""")
    url = read_qr(modules)
    if not url.startswith(BASE + "remote/#") or len(urlsplit(url).fragment) != 86:
        raise AssertionError("Unexpected QR destination")
    return url


def monitor(quit_event, samples):
    process = psutil.Process()
    while not quit_event.wait(.10):
        rss = 0
        for child in process.children(recursive=True):
            try:
                if child.name().lower() in ("msedge.exe", "chrome.exe", "headless_shell.exe", "chrome-headless-shell.exe"):
                    rss += child.memory_info().rss
            except psutil.Error:
                pass
        if rss:
            samples.append(round(rss/1024**2, 1))


# Collect timings only. The test never logs image contents, SDP, keys or invite URLs.
INSTRUMENT = """() => {
  const now = () => performance.timeOrigin + performance.now();
  const t = window.metrics = {};
  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function(data) {
    if (typeof data === 'string') {
      if (data.includes('"size"')) {
        t.start = now();
        if (window.fault === 'size') data = JSON.stringify({...JSON.parse(data), size: 10485761});
      } else {
        t.reply = now();
        if (window.fault === 'ack') { window.fault=''; return; }
      }
    } else {
      if (window.fault === 'drop') return;
      if (window.fault === 'damage') {
        new Uint8Array(data)[0] ^= 1;
        window.fault='';
      }
    }
    return send.call(this, data);
  };
  const listener=Object.getOwnPropertyDescriptor(RTCDataChannel.prototype,'onmessage');
  Object.defineProperty(RTCDataChannel.prototype,'onmessage',{...listener,
    set(fn) { listener.set.call(this, !fn ? fn : function(e) {
      if(typeof e.data !== 'string') t.last = now();
      else if(e.data.includes('"result"')) t.ack = now();
      return fn.call(this,e);
    }); }
  });
  document.addEventListener('change', e => { if (e.target.type==='file') t.photo=now(); },true);
  document.addEventListener('click', e => {
    if (e.target.closest('#remote-camera')) { t.click=now(); t.drawing=0; }
  },true);
  new MutationObserver(list=>{
    for(const entry of list) {
      const el=entry.target;
      if (el.tagName==='CANVAS' && !el.hidden && el.closest('.remote-panel') && entry.attributeName==='hidden') t.qr=now();
      if (el.id==='file-list' && entry.type==='childList') t.list=now();
      if (el.id==='capture' && !el.disabled && !t.paired) t.paired=now();
      if (el.id==='send' && !el.hidden && !el.disabled && entry.attributeName==='hidden') t.ready=now();
    }
  }).observe(document,{subtree:true, childList:true, attributes:true});
}"""


class Trial(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.headers.get("Host") != "127.0.0.1:8080":
            return self.send_error(403)
        name = urlsplit(self.path).path.lstrip("/")
        if not name or name.endswith("/"):
            name += "index.html"
        if name not in self.server.assets:
            return self.send_error(404)
        data = self.server.assets[name]
        self.send_response(200)
        self.send_header("Content-Type", MIMES.get(Path(name).suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if name == "index.html":
            self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; "
                             "img-src 'self' blob:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(data)


def exercise(pw, samples):
    errors, frames, live_sockets = [], [], set()
    def serve(route):
        url = route.request.url
        if url == SIGNAL + "/pc" or url.startswith((BASE, "blob:" + BASE)):
            return route.continue_()
        errors.append("Unexpected request")
        return route.abort()

    def ws_opened(page, ws):
        if ws.url not in ("ws://127.0.0.1:8787/pc/socket", "ws://127.0.0.1:8787/phone"):
            errors.append("unexpected socket")
        live_sockets.add(ws)
        # Chromium may detach a popup's DevTools target before emitting socket.close.
        # Closing its owner also tears down the socket. Require a real close on the
        # phone, which remains open throughout the transfer.
        if ws.url.endswith("/pc/socket"):
            page.once("close", lambda *_: live_sockets.discard(ws))
        ws.on("close", lambda *_: live_sockets.discard(ws))
        def sent(data):
            if not isinstance(data, bytes) or len(data)>32768 or b"v=0" in data or b"m=application" in data:
                errors.append("unexpected signaling payload")
            frames.append(len(data))
        ws.on("framesent", sent)
    def observe(page):
        page.on("pageerror", lambda e: errors.append(type(e).__name__))
        page.on("websocket", lambda ws: ws_opened(page,ws))
        def diagnostic(m):
            import re
            if m.type == 'error':
                code = re.search(r'(?:net::ERR_[A-Z_]+|response code: [0-9]+|Content Security Policy)',m.text)
                if code:
                    print("Network status",code.group(0), flush=True)
        page.on("console", diagnostic)

    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM") or None)
    print("browser", browser.version, flush=True)
    def profile(width, height):
        ctx = browser.new_context(viewport={"width":width, "height":height}, service_workers="block")
        ctx.set_default_timeout(12000)
        ctx.route("**/*", serve)
        ctx.on("page", observe)
        ctx.add_init_script("(" + INSTRUMENT + ")()")
        return ctx
    main, mobile = profile(1366, 998), profile(390, 844)
    pc, phone = main.new_page(), mobile.new_page()
    pc.goto(BASE)
    expect(pc.locator(".app-version")).to_have_text("v0.4.0")
    picture(pc, "01 Desktop")
    button, panel, items = pc.locator("#remote-camera"), pc.locator(".remote-panel"), pc.locator("#file-list li")
    viewer = pc.locator("#guide-preview")
    capture, send, source = phone.locator("#capture"), phone.locator("#send"), phone.locator("input")
    def check_timings(count):
        assert pc.evaluate("""count => {
            const entries = performance.getEntriesByName('granitrans-camera', 'measure');
            return entries.length === count && entries.every(({detail, duration}) =>
                Object.keys(detail).sort().join() === 'preparationMs,transferMs,validationMs' &&
                Object.values(detail).every(ms => Number.isSafeInteger(ms) && ms >= 0) &&
                Math.abs(duration - detail.transferMs - detail.validationMs) <= 1.1);
        }""", count), "Invalid desktop camera measurements"
        if count:
            assert phone.evaluate("""() => {
                const entries = performance.getEntriesByName('granitrans-camera-roundtrip', 'measure');
                return entries.length === 1 && Number.isFinite(entries[0].duration) &&
                    entries[0].duration >= 0 && entries[0].detail === null;
            }"""), "Invalid phone round-trip measurement"
    def pair(initial=False):
        button.click()
        url = decode(pc)
        if initial:
            picture(pc, "02 QR")
            expect(panel.locator("canvas")).to_be_visible()
        phone.goto(url, wait_until="commit")
        try:
            expect(phone.locator("#connection")).to_have_text("Computador ligado", timeout=16000)
            expect(capture).to_be_visible()
            expect(capture).to_be_enabled(timeout=14000)
        except AssertionError:
            print("pair",panel.inner_text(),phone.locator("#status").inner_text(),frames,errors,flush=True)
            raise
        assert not phone.evaluate("location.hash")
        expect(panel).to_contain_text("Telemóvel ligado")
        expect(panel.locator("canvas")).to_be_hidden()
        return url
    first = pair(True)
    picture(phone, "03 Telemóvel")
    assert len(frames) == 2, frames
    for _ in range(50):
        if not live_sockets:
            break
        phone.wait_for_timeout(40)
    assert not live_sockets, [urlsplit(ws.url).path for ws in live_sockets]
    assert main.pages == [pc], "The authorization window must close before transfer"
    for ctx in (main, mobile):
        assert not any("article-catalog" in p for page in ctx.pages for p in page.evaluate(
            "performance.getEntriesByType('resource').map(e=>new URL(e.name).pathname)"))
    print("paired and signaling closed", frames, flush=True)
    a, b = [p.evaluate("metrics") for p in (pc,phone)]
    qr, draw, pairing = a["qr"]-a["click"], a["drawn"]-a["drawing"], b["paired"]-phone.evaluate("performance.timeOrigin")
    rss0 = samples[-1] if samples else None
    def select(photo):
        source.set_input_files(photo)
        expect(send).to_be_visible()
        expect(send).to_be_enabled()
    def upload(photo, count, duplicate=False):
        select(photo)
        if count == 1 and not duplicate:
            picture(phone, "04 Pré-visualização")
        send.click()
        expect(phone.locator("#status")).to_contain_text("já está" if duplicate else "recebida", timeout=25000)
        expect(items).to_have_count(count)
        check_timings(count)
        assert len(frames)==2
        if not duplicate:
            a, b = [p.evaluate("metrics") for p in (pc,phone)]
            assert a["list"] <= b["ack"]+10
            return [round(n,1) for n in (b["ready"]-b["photo"], a["last"]-b["start"],
                    b["ack"]-a["last"], a["list"]-b["start"], b["ack"]-b["start"])]
    # Retake the first image before any transmission.
    select(synthetic(0))
    expect(capture).to_contain_text("Repetir")
    expect(items).to_have_count(0)
    check_timings(0)
    photos = []
    for n in range(1,11):
        photo = synthetic(n, large=n>=2)
        photos.append(upload(photo, n))
        if n == 1:
            assert not pc.evaluate("""performance.getEntriesByType('resource').some(
                e => /guide-preview[.](mjs|css)|pdfjs/.test(e.name))""")
            items.first.locator("button.file-name").click()
            expect(viewer).to_be_visible()
            expect(viewer).to_have_attribute("data-state", "ready")
            expect(viewer.locator(".gp-position")).to_have_text("1/1")
        if n == 2:
            # A second 3 MiB transfer must not dismiss or replace the open guide.
            expect(viewer).to_be_visible()
            expect(viewer).to_have_attribute("data-state", "ready")
            expect(viewer.locator(".gp-position")).to_have_text("1/2")
            expect(viewer.locator(".gp-name")).to_have_text("Câmara-001.jpg")
            expect(phone.locator("#connection")).to_have_text("Computador ligado")
            picture(pc, "05a Pré-visualização durante a receção")
            viewer.locator('[data-gp="close"]').click()
            expect(viewer).to_be_hidden()
            expect(panel).to_contain_text("Telemóvel ligado")
            expect(capture).to_be_enabled()
            assert not live_sockets and len(frames) == 2
        if n == 3:
            picture(pc, "05 Receção")
            picture(phone, "06 Confirmação")
        expect(items.last).to_contain_text(f"Câmara-{n:03}.jpg")
    upload(photo, 10, True)
    expect(pc.locator("#analysis-timer")).to_be_hidden()
    assert len(frames) == 2 and not errors, errors
    stats = {"browser":browser.version, "qr_ms":round(qr,1), "draw_ms":round(draw,1),
             "pair_ms":round(pairing,1), "frames":frames[:], "photos":photos,
             "median_3MiB":[round(statistics.median(col),1) for col in zip(*photos[1:])],
             "browser_rss_start_MiB":rss0, "browser_peak_MiB":max(samples, default=None),
             "browser_rss_after_MiB":samples[-1] if samples else None}
    print(json.dumps(stats), flush=True)
    if PICS:
        (PICS / "measurements.json").write_text(json.dumps(stats, indent=2), encoding="utf-8")
    # Reuse and a second device cannot join the existing session.
    other = mobile.new_page()
    other.goto(first)
    expect(other.locator("#connection")).to_have_text("Desligado")
    expect(panel).to_contain_text("Telemóvel ligado")
    other.close()

    # Manual attachments and removals can interleave with remote ones.
    pc.locator("#guides").set_input_files({"name":"Manual.pdf", "mimeType":"application/pdf",
                                           "buffer":b"%PDF-1.4 synthetic"})
    expect(items).to_have_count(11)
    pc.get_by_role("button", name="Remover Câmara-002.jpg").click()
    expect(items).to_have_count(10)
    photo_name = "Câmara-011.jpg"
    select(synthetic(11))
    pc.evaluate("window.fault='ack'")
    phone.evaluate("""() => {
        const run=window.setTimeout;
        window.setTimeout=(fn,ms,...a)=>run(fn,ms===46000?1400:ms,...a);
    }""")
    send.click()
    expect(items.last).to_contain_text(photo_name)
    expect(send).to_have_text("Tentar novamente")
    expect(phone.locator("#status")).to_contain_text("Sem confirmação")
    send.click()
    expect(phone.locator("#status")).to_contain_text("já está")
    expect(items).to_have_count(11)
    assert "Manual.pdf" in items.nth(9).inner_text()

    def interrupt(reason):
        phone.evaluate("value=>window.fault=value", reason)
        select(synthetic(12))
        send.click()
        if reason == "drop":
            expect(panel).to_contain_text("A receber")
            expect(pc.locator("#analyze-guides")).to_be_disabled()
            pc.locator("#analyze-guides").dispatch_event("click")
            expect(pc.locator("#analysis-timer")).to_be_hidden()
            expect(panel).to_contain_text("A receber")
            phone.evaluate("window.dispatchEvent(new Event('offline'))")
        expect(capture).to_be_hidden()
        expect(phone.locator("#status")).not_to_contain_text("recebida")
        expect(button).to_be_visible()
        expect(items).to_have_count(11)
        expect(pc.locator("#analyze-guides")).to_be_enabled()
    interrupt("drop")
    pair()
    interrupt("damage")
    pair()
    interrupt("size")
    pair()
    # Visibility alone is also triggered by the system camera. Returning within
    # the deadline must keep the selection. Simulate a longer suspension separately.
    select(synthetic(12))
    phone.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(send).to_be_enabled()
    send.click()
    expect(phone.locator("#status")).to_contain_text("recebida")
    expect(items).to_have_count(12)
    expect(items.last).to_contain_text("Câmara-012.jpg")
    phone.evaluate("""() => {
        const real=Date.now;
        Date.now=()=>real()+600001;
        document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(phone.locator("#status")).to_contain_text("inatividade")
    expect(button).to_be_visible()
    expect(items).to_have_count(12)

    # New list cancels the link only upon confirmation and restarts the counter.
    pair()
    pc.locator("#new-packing-list").click()
    pc.locator("#cancel-new-list").click()
    expect(panel).to_contain_text("Telemóvel ligado")
    assert pc.evaluate("performance.getEntriesByName('granitrans-camera', 'measure').length") == 12
    pc.locator("#new-packing-list").click()
    pc.locator("#confirm-new-list").click()
    expect(items).to_have_count(0)
    expect(capture).to_be_hidden()
    check_timings(0)
    pair()
    thumb = BytesIO()
    Image.new("RGB",(122,244),"white").save(thumb, "PNG")
    select({"name":"synthetic.png","mimeType":"image/png","buffer":thumb.getvalue()})
    send.click()
    expect(items.last).to_contain_text("Câmara-001.png")
    expect(phone.locator("#status")).to_contain_text("recebida")
    check_timings(1)
    pc.locator("#analyze-guides").click()  # isolated replacement has no network code
    expect(capture).to_be_hidden()
    expect(button).to_be_visible()
    expect(items).to_have_count(1)
    pc.locator("#new-packing-list").click()
    pc.locator("#confirm-new-list").click()

    pair()
    phone.locator("#end").click()
    expect(button).to_be_visible()
    pair()
    panel.locator("button").click()
    expect(capture).to_be_hidden()
    pair()
    phone.goto(BASE)
    expect(button).to_be_visible()
    expect(phone.locator("#remote-camera")).to_be_hidden()
    expect(phone.locator("#new-packing-list")).to_be_hidden()

    button.click()
    old = decode(pc)
    pc.evaluate("""() => {
        const real=Date.now;
        Date.now=()=>real()+120001;
        document.dispatchEvent(new Event('visibilitychange'));
    }""")
    expect(panel).to_contain_text("expirou")
    expect(panel.locator("canvas")).to_be_hidden()
    phone.goto(old)
    expect(phone.locator("#connection")).to_have_text("Desligado")
    pc.reload()
    # Reproduce the narrow standalone desktop media query, without installing a PWA.
    pc.set_viewport_size({"width":740, "height":810})
    pc.add_init_script("""{
        const match = window.matchMedia.bind(window);
        window.matchMedia = q=>q==='(display-mode: standalone)'?{matches:true}:match(q);
    }""")
    pc.reload()
    expect(button).to_be_visible()
    pair()
    pc.close()
    expect(capture).to_be_hidden()
    assert not errors, errors
    print("PASS: preview during live transfer, local camera timings, lost ack / retry, disconnect, invalid bytes, oversize, partial, manual files,"
          " ordering, expiry, fresh list, offline analysis stub, QR replay, standalone layout, mobile.")
    browser.close()


def test_camera():
    if PICS:
        PICS.mkdir(exist_ok=True, parents=True)
    assets = resources(lambda name:(ROOT / name).read_bytes(), SIGNAL)
    # Measure QR generation around the complete encoder, independently from login.
    assets["remote/qr.mjs"] = assets["remote/qr.mjs"].replace(b"export function draw(", b"function originalDraw(")
    assets["remote/qr.mjs"] += b"""
export function draw(...args) {
  window.metrics.drawing=performance.timeOrigin+performance.now();
  originalDraw(...args);
  window.metrics.drawn=performance.timeOrigin+performance.now();
}
"""
    worker = ROOT / "worker/node_modules/@cloudflare/workerd-windows-64/bin/workerd.exe"
    if not worker.exists():
        worker = ROOT / "worker/node_modules/.bin/workerd"
    samples, finish = [], threading.Event()
    sampler = threading.Thread(target=monitor,args=(finish,samples),daemon=True)
    with subprocess.Popen([worker, "serve", "remote/signal/local.capnp"], cwd=ROOT) as service:
        try:
            for _ in range(100):
                if service.poll() is not None:
                    raise RuntimeError("workerd failed to start")
                try:
                    with socket.create_connection(("127.0.0.1",8787),timeout=.1):
                        break
                except OSError:
                    time.sleep(.04)
            sampler.start()
            with ThreadingHTTPServer(("127.0.0.1",8080),Trial) as server:
                server.assets = assets
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:
                    with sync_playwright() as pw:
                        exercise(pw, samples)
                finally:
                    server.shutdown()
        finally:
            finish.set()
            service.terminate()
            service.wait(timeout=10)


if __name__ == "__main__":
    test_camera()
