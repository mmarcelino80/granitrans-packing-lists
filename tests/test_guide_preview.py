"""Desktop viewer regression and optional synthetic screenshots. All requests stay offline."""
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
import os
from pathlib import Path
from shutil import which
import unittest

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import expect, sync_playwright

from tools.camera_preview import TRIAL_APP, TRIAL_SIGNAL, resources

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = {"width": 1440, "height": 960}
PHONE = {"width": 390, "height": 844}
MIME = {".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css",
        ".html": "text/html", ".png": "image/png", ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json", ".ttf": "font/ttf"}


def sheet(series, page=1, pages=1, scale=2):
    """Build the whole transport sheet from fictional data, including the references."""
    image = Image.new("RGB", (600 * scale, 840 * scale), "white")
    draw = ImageDraw.Draw(image)
    ink, gray, red, line = "#162333", "#526273", "#96020b", "#d4dce4"
    fonts = {}

    def text(x, y, value, size=11, bold=False, colour=ink, right=False):
        if (size, bold) not in fonts:
            font = "NotoSans-Bold.ttf" if bold else "NotoSans-Regular.ttf"
            fonts[size, bold] = ImageFont.truetype(str(ROOT / "assets" / font), size * scale)
        draw.text((x * scale, y * scale), value, fill=colour, font=fonts[size, bold], anchor="rs" if right else "ls")

    def rule(y, colour=line, width=1):
        draw.line((30 * scale, y * scale, 570 * scale, y * scale), fill=colour, width=width * scale)

    text(30, 42, "EXPEDIÇÃO    /    AMOSTRA FICTÍCIA", 10, True, red)
    text(30, 78, "Guia de transporte", 25, True)
    text(570, 52, f"GT  TESTE / 00{series}", 15, True, right=True)
    text(570, 77, f"Página {page} de {pages}", 11, colour=gray, right=True)
    rule(97, red, 2)
    for x, label, value, caption, detail in [
        (30, "ARMAZÉM DE CARGA", "Negrais", "DESTINO FINAL", "Braga" if page == 1 else "Penafiel"),
        (225, "DESCARGA FÍSICA", "Braga", "CLIENTE", f"Cliente fictício 0{page}"),
        (416, "DATA DE CARGA", "16/12/2026", "ENCOMENDA", f"ENC-00{series}-{page}"),
    ]:
        text(x, 125, label, 9, True, gray)
        text(x, 148, value, 14, True)
        text(x, 179, caption, 9, True, gray)
        text(x, 201, detail, 12, True)
    rule(220)
    text(30, 256, "Materiais", 16, True)
    text(570, 256, "10 linhas", 10, colour=gray, right=True)
    draw.rectangle((30 * scale, 272 * scale, 570 * scale, 302 * scale), fill="#edf1f5")
    for x, column in [(39, "ARTIGO"), (132, "DESIGNAÇÃO"), (378, "ESPESSURA"), (482, "QTD."), (533, "UN.")]:
        text(x, 292, column, 9, True, gray)
    products = ["Chapa Alba", "Chapa Serra", "Degrau Lume", "Ladrilho Marfim", "Rodapé Terra"]
    for row in range(10):
        y = 325 + 34 * row
        product = products[(row + page - 1) % len(products)]
        finish = ["Polido", "Amaciado", "Escovado", "Flamejado"][(row + page - 1) % 4]
        text(39, y, f"00{series}{page}{row:03}", 11, True)
        text(132, y, f"{product}  ·  {finish}")
        text(382, y, f"{[20, 30, 12][row % 3]} mm")
        text(507, y, str(2 + (row * 3 + page) % 15), 11, True, right=True)
        text(533, y, "CH" if product.startswith("Chapa") else "UN")
        rule(y + 11)
    text(30, 687, "Observações", 14, True)
    text(30, 713, f"Encomenda ENC-00{series}-{page}   ·   Conferir o acabamento antes da descarga.")
    text(30, 734, "Separar as peças de reparação. Manter as referências de lote.")
    rule(778)
    text(30, 803, "Ensaio de pré-visualização    /    Sem valor comercial", 10, colour=gray)
    text(570, 803, f"GT  TESTE / 00{series}    ·    {page}/{pages}", 10, True, gray, right=True)
    return image


def attachment(name, fmt, image, **options):
    with BytesIO() as data:
        image.save(data, fmt, **options)
        return {"name": name, "mimeType": Image.MIME[fmt], "buffer": data.getvalue()}


class GuidePreviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        assets = resources(lambda name: (ROOT / name).read_bytes(), TRIAL_SIGNAL, mode="full")
        cls.headers = dict(line.strip().split(": ", 1) for line in assets.pop("_headers").decode().splitlines()[1:])
        cls.assets = assets
        cls.photo = attachment("Câmara-001.jpg", "JPEG", sheet(42, scale=5), quality=94)
        cls.png = attachment("Captura.png", "PNG", sheet(41))
        cls.pdf = attachment("Guia-0043.pdf", "PDF", sheet(43, 1, 3), resolution=144, quality=95,
                             save_all=True, append_images=[sheet(43, i, 3) for i in (2, 3)])
        runner = sync_playwright().start()
        cls.addClassCleanup(runner.stop)
        cls.browser = runner.chromium.launch(executable_path=os.getenv("CHROMIUM") or which("chromium"),
                                             proxy={"server": "http://127.0.0.1:1"}, chromium_sandbox=os.name == "nt")
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.errors, self.requests, self.workers = [], [], []
        context = self.browser.new_context(offline=True, service_workers="block", locale="pt-PT", viewport=DESKTOP)
        self.addCleanup(context.close)
        context.route("**/*", self.serve)
        self.page = context.new_page()
        self.page.on("pageerror", lambda e: self.errors.append(e.message))
        self.page.on("websocket", lambda _: self.errors.append("Unexpected WebSocket"))
        self.page.on("popup", lambda _: self.errors.append("Unexpected popup"))
        self.page.on("worker", lambda worker: self.workers.append(worker.url))
        self.page.add_init_script("""
          window.liveImages = new Map();
          const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
          URL.createObjectURL = file => {
            const url = create(file);
            if (file instanceof File) liveImages.set(url, file);
            return url;
          };
          URL.revokeObjectURL = url => { liveImages.delete(url); revoke(url); };
          window.sheetDigest = async () => {
            const data = await liveImages.get(document.querySelector('.gp-stage img').src).arrayBuffer();
            return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
                              b => b.toString(16).padStart(2, '0')).join('');
          };
        """)
        self.dialog = self.page.locator("#guide-preview")
        self.items = self.page.locator("#file-list li")

    def serve(self, route):
        request = route.request
        name = request.url.removeprefix(TRIAL_APP + "/").split("#")[0] or "index.html"
        if request.method != "GET" or name not in self.assets:
            self.errors.append("Unexpected request outside the permitted static resources")
            route.abort()
            return
        self.requests.append(name)
        route.fulfill(status=200, headers=self.headers, content_type=MIME.get(Path(name).suffix, "application/octet-stream"),
                      body=self.assets[name])

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def shot(self, name):
        if folder := os.environ.get("GUIDE_REPORT"):
            directory = Path(folder)
            directory.mkdir(exist_ok=True, parents=True)
            self.page.mouse.move(8, 8)
            self.page.screenshot(path=directory / (name + ".png"), animations="disabled")

    def inject(self, event, file):
        self.page.evaluate("""([event, name, type, data]) => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name, {type}));
            if (event === 'drop') document.querySelector('#upload-target').dispatchEvent(
                new DragEvent('drop', {dataTransfer: transfer, bubbles: true, cancelable: true}));
            else document.body.dispatchEvent(
                new ClipboardEvent('paste', {clipboardData: transfer, bubbles: true, cancelable: true}));
        }""", [event, file["name"], file["mimeType"], b64encode(file["buffer"]).decode()])

    def ready(self, position, name):
        expect(self.dialog).to_have_attribute("data-state", "ready")
        expect(self.dialog.locator(".gp-position")).to_have_text(position)
        expect(self.dialog.locator(".gp-name")).to_have_text(name)

    def control(self, action):
        self.dialog.locator(f'[data-gp="{action}"]').click()

    def clean(self):
        expect(self.dialog).to_be_hidden()
        expect(self.dialog.locator("canvas, img")).to_have_count(0)
        self.assertEqual(self.page.evaluate("liveImages.size"), 0)

    def test_local_sources_zoom_drag_rotate_pdf_and_new_list(self):
        page = self.page
        page.goto(TRIAL_APP + "/")
        self.inject("paste", self.png)
        page.locator("#guides").set_input_files(self.photo)
        self.inject("drop", self.pdf)
        expect(self.items.locator(".view-guide + .remove-button")).to_have_count(3)
        expect(self.items.locator("img, canvas")).to_have_count(0)
        self.assertFalse(any("guide-preview" in path or "pdfjs" in path for path in self.requests))
        self.shot("08 Lista")
        self.items.first.locator(".file-name").click()
        self.ready("1/3", "Guia-001.png")
        self.control("close")
        self.clean()
        self.items.nth(1).locator(".view-guide").click()
        self.ready("2/3", self.photo["name"])
        self.assertFalse(any("pdfjs" in path for path in self.requests))
        image = self.dialog.locator("img")
        self.assertEqual(image.evaluate("el => [el.naturalWidth, el.naturalHeight]"), [3000, 4200])
        self.shot("09 Pré-visualização")
        fit = image.bounding_box()
        self.control("zoom-in")
        self.assertGreater(image.bounding_box()["width"], fit["width"])
        self.control("zoom-out")
        self.assertAlmostEqual(image.bounding_box()["width"], fit["width"], delta=1)
        page.mouse.move(720, 504)
        page.mouse.wheel(0, -100)
        page.wait_for_function("w => document.querySelector('.gp-stage img').getBoundingClientRect().width > w",
                               arg=fit["width"] + 1)
        for _ in range(2):
            self.control("zoom-in")
        before = image.bounding_box()
        page.mouse.move(720, 472)
        page.mouse.down()
        page.mouse.move(720, 608, steps=6)
        page.mouse.up()
        self.assertAlmostEqual(image.bounding_box()["y"] - before["y"], 136, delta=1)
        self.shot("10 Ampliação")
        self.control("original")
        expect(self.dialog.locator(".gp-percent")).to_have_text("100%")
        self.control("rotate")
        self.assertEqual(round(image.bounding_box()["width"]), 4200)
        self.assertEqual(page.evaluate("sheetDigest()"), sha256(self.photo["buffer"]).hexdigest())
        self.control("fit")
        self.assertLessEqual(image.bounding_box()["width"], DESKTOP["width"])
        self.control("next")
        self.ready("3/3", self.pdf["name"])
        self.assertEqual(page.evaluate("liveImages.size"), 0)
        self.assertIn("assets/pdfjs/pdf.mjs", self.requests)
        self.assertIn(TRIAL_APP + "/assets/pdfjs/pdf.worker.mjs", self.workers)
        expect(self.dialog.locator(".gp-page")).to_have_text("1/3")
        self.control("next-page")
        self.ready("3/3", self.pdf["name"])
        expect(self.dialog.locator(".gp-page")).to_have_text("2/3")
        self.shot("11 Navegação")
        canvas = self.dialog.locator("canvas")
        self.assertTrue(canvas.evaluate("""c => c.getContext('2d').getImageData(0, 0, c.width, c.height)
            .data.filter((value, i) => i % 4 === 0 && value < 128).length > 500"""))
        width = canvas.evaluate("c => c.width")
        self.control("zoom-in")
        page.wait_for_function("width => document.querySelector('.gp-stage canvas').width > width", arg=width)
        self.control("next-page")
        self.ready("3/3", self.pdf["name"])
        page.keyboard.press("PageUp")
        expect(self.dialog.locator(".gp-page")).to_have_text("2/3")
        page.keyboard.press("ArrowLeft")
        self.ready("2/3", self.photo["name"])
        self.control("remove")
        self.ready("2/2", self.pdf["name"])
        expect(self.items).to_have_count(2)
        page.keyboard.press("Escape")
        self.clean()
        page.locator("#new-packing-list").click()
        page.locator("#confirm-new-list").click()
        expect(self.items).to_have_count(0)
        self.clean()
        self.assertFalse(page.workers)

    def test_corrupt_files_and_last_removal(self):
        self.page.goto(TRIAL_APP + "/")
        self.page.locator("#guides").set_input_files([
            {"name": "Erro.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.6 invalid"},
            {"name": "Erro.png", "mimeType": "image/png", "buffer": b"invalid"},
        ])
        self.items.first.locator(".view-guide").click()
        for name in ("Erro.pdf", "Erro.png"):
            expect(self.dialog.locator(".gp-name")).to_have_text(name)
            expect(self.dialog).to_have_attribute("data-state", "error")
            expect(self.dialog.locator(".gp-status")).to_contain_text("Não foi possível")
            self.control("remove")
        expect(self.items).to_have_count(0)
        self.clean()

    def test_trial_requires_manual_click_and_at_most_three_guides(self):
        self.page.goto(TRIAL_APP + "/")
        self.page.locator("#guides").set_input_files(self.png)
        analyze = self.page.locator("#analyze-guides")
        expect(analyze).to_be_enabled()
        analyze.evaluate("el => el.click()")
        expect(self.page.locator("#analysis-timer")).to_be_hidden()
        self.page.locator("#guides").set_input_files([self.photo, self.pdf, dict(self.png, name="Outra.png")])
        expect(self.items).to_have_count(4)
        analyze.click()
        expect(self.page.locator("#analysis-status")).to_contain_text("até três guias")
        expect(self.page.locator("#analysis-timer")).to_be_hidden()

    def test_catalog_only_mode_keeps_reading_disabled(self):
        self.assets = resources(lambda name: (ROOT / name).read_bytes(), TRIAL_SIGNAL, mode="catalog")
        self.assertNotIn(b"/auth", self.assets["extraction-client.mjs"])
        self.page.goto(TRIAL_APP + "/")
        self.page.locator("#guides").set_input_files(self.photo)
        expect(self.page.locator("#analyze-guides")).to_be_hidden()
        expect(self.page.locator("#guides-processing-note")).to_contain_text("Análise desativada")
        expect(self.page.locator("#catalog-settings")).to_be_visible()
        expect(self.page.locator("#remote-camera")).to_be_visible()
        self.items.first.locator(".view-guide").click()
        self.ready("1/1", self.photo["name"])
        self.control("close")
        self.clean()

    def test_mobile_no_viewer_and_return_from_desktop(self):
        self.page.set_viewport_size(PHONE)
        self.page.goto(TRIAL_APP + "/")
        self.page.locator("#guides").set_input_files(self.png)
        expect(self.items.locator("span.file-name")).to_have_text(self.png["name"])
        expect(self.items.locator("button")).to_have_count(1)
        expect(self.page.locator("#remote-camera")).to_be_hidden()
        self.assertFalse(any("guide-preview" in path or "pdfjs" in path for path in self.requests))
        self.page.set_viewport_size(DESKTOP)
        self.items.locator(".view-guide").click()
        self.ready("1/1", self.png["name"])
        self.page.set_viewport_size(PHONE)
        self.clean()
        expect(self.items.locator(".view-guide")).to_have_count(0)
        self.items.locator(".remove-button").click()
        expect(self.items).to_have_count(0)
