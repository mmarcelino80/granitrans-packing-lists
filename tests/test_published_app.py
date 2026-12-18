import mimetypes
from pathlib import Path
from shutil import which
import unittest
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://mmarcelino80.github.io"
SCOPE = "/granitrans-packing-lists/"
WORKER = "https://granitrans-packing-list-extraction.mmarcelino-pt.workers.dev"


class PublishedAppTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        cls.browser = playwright.chromium.launch(executable_path=which("chromium"))
        cls.addClassCleanup(cls.browser.close)

    def open_copy(self, origin=ORIGIN, scope=SCOPE, entry=""):
        context = self.browser.new_context(service_workers="block", offline=True)
        self.addCleanup(context.close)
        requests = []
        index_url = origin + scope

        def offline(route):
            url = route.request.url
            if url.startswith(index_url):
                name = urlsplit(url).path.removeprefix(scope) or "index.html"
                path = ROOT / name
                if path.is_file() and path.resolve().is_relative_to(ROOT):
                    route.fulfill(path=path, content_type=mimetypes.guess_type(name)[0])
                    return
            requests.append(url)
            if url.split("?")[0] == WORKER + "/auth":
                route.fulfill(content_type="text/html; charset=utf-8", body="Autenticação simulada")
            else:
                route.abort()

        context.route("**/*", offline)
        page = context.new_page()
        page.goto(index_url + entry)
        return page, requests

    def test_published_entry_enables_production_workflow_and_opens_only_access(self):
        for entry in ("", "index.html"):
            with self.subTest(entry=entry):
                page, requests = self.open_copy(entry=entry)
                expect(page.locator("body")).to_have_class("logistics-mode")
                self.assertNotIn("Ambiente de testes", page.locator("body").inner_text())
                page.locator("#guides").set_input_files(
                    ROOT / "tests/fixtures/gpt-6-luna/foto-guia-espessura.png"
                )
                self.assertEqual(requests, [])
                with page.expect_popup() as popup_info:
                    page.locator("#analyze-guides").click()
                popup = popup_info.value
                expect(popup.locator("body")).to_have_text("Autenticação simulada")
                endpoint = urlsplit(popup.url)
                self.assertEqual(f"{endpoint.scheme}://{endpoint.netloc}{endpoint.path}", WORKER + "/auth")
                self.assertTrue(parse_qs(endpoint.query)["nonce"][0])
                self.assertEqual(requests, [popup.url])

    def test_other_project_and_other_origin_keep_manual_mode(self):
        for origin, scope in ((ORIGIN, "/other/"), ("https://preview.example", SCOPE)):
            with self.subTest(origin=origin, scope=scope):
                page, requests = self.open_copy(origin, scope)
                expect(page.locator("#load-demo")).to_be_visible()
                expect(page.locator("#analyze-guides")).to_be_disabled()
                self.assertEqual(requests, [])

    def test_manifest_resolves_to_project_with_standalone_window_and_truck_icons(self):
        page, _ = self.open_copy()
        manifest = page.evaluate("""async () => {
          const link = document.querySelector('link[rel=manifest]');
          const response = await fetch(link.href);
          return await response.json();
        }""")
        self.assertEqual(manifest["id"], SCOPE)
        self.assertEqual(manifest["display"], "standalone")
        for field in ("scope", "start_url"):
            resolved = page.evaluate("ref => new URL(ref, location.href).href", manifest[field])
            self.assertEqual(resolved, ORIGIN + SCOPE)
        self.assertEqual(manifest["name"], "Granitrans — Packing List")
        for size in (16, 24, 32, 48, 192, 512):
            icon = next(i for i in manifest["icons"] if i["sizes"] == f"{size}x{size}")
            self.assertEqual(icon["src"], f"./assets/icon-v03-{size}.png")
            loaded = page.evaluate("""async src => {
                const image = new Image();
                image.src = src;
                await image.decode();
                return [image.naturalWidth, image.naturalHeight];
            }""", icon["src"])
            self.assertEqual(loaded, [size, size])
        self.assertEqual(page.evaluate("""() => [...document.querySelectorAll('link[rel=icon]')]
            .filter(link => matchMedia(link.media).matches).map(link => link.getAttribute('href'))"""),
            [f"./assets/icon-v03-{size}.png" for size in (16, 24, 32, 48)])

    def test_mobile_keeps_the_existing_manifest_icons_and_upload_form(self):
        page, _ = self.open_copy()
        page.set_viewport_size({"width": 390, "height": 844})
        page.reload()
        manifest = page.evaluate("""async () =>
            (await fetch(document.querySelector('link[rel=manifest]').href)).json()""")
        self.assertEqual([icon["src"] for icon in manifest["icons"]],
                         ["./assets/icon-192.png", "./assets/icon-512.png"])
        expect(page.locator(".app-version")).to_have_text("v0.5.0")
        expect(page.locator(".route-section h2")).to_have_text("Ordem de descarga:")
        page.locator('[data-destination="Paris"]').click()
        page.get_by_text("Continuar para as guias", exact=False).click()
        expect(page.get_by_text("Adicionar fotografias ou ficheiros")).to_be_visible()
        expect(page.locator("#upload-target kbd")).to_be_hidden()
        expect(page.locator(".capture-button")).to_be_visible()
        expect(page.locator("#new-packing-list")).to_be_hidden()

    def test_narrow_windows_pwa_keeps_the_desktop_workflow_and_icon(self):
        page, _ = self.open_copy()
        page.set_viewport_size({"width": 740, "height": 780})
        page.add_init_script("""
            const original = window.matchMedia.bind(window);
            window.matchMedia = query => query === '(display-mode: standalone)' ? original('all') : original(query);
            Object.defineProperty(navigator, 'userAgentData', {value: {platform:'Windows'}});
        """)
        page.reload()
        expect(page.locator("#upload-target kbd")).to_be_visible()
        self.assert_new_list_layout(page)
        expect(page.locator(".route-section")).to_be_hidden()
        expect(page.locator("link[rel=manifest]")).to_have_attribute("href", "./manifest.webmanifest")
        page.evaluate("""() => {
            const data = new DataTransfer();
            data.items.add(new File(['fixture'], 'image.png', {type:'image/png'}));
            document.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, cancelable:true}));
        }""")
        expect(page.locator("#file-list .file-name")).to_have_text("Guia-001.png")

    def assert_new_list_layout(self, page):
        button = page.locator("#new-packing-list")
        expect(button).to_be_visible()
        expect(button).to_have_text("Novo Packing List")
        date, action = page.locator("#date").bounding_box(), button.bounding_box()
        self.assertGreaterEqual(action["x"], date["x"] + date["width"])
        self.assertAlmostEqual(action["y"], date["y"], delta=1)
        self.assertAlmostEqual(action["height"], date["height"], delta=1)
        self.assertLessEqual(action["x"] + action["width"], page.viewport_size["width"])
        for prop in ("border-top-color", "color"):
            expect(button).to_have_css(prop, "rgb(150, 2, 11)")
        expect(button).to_have_css("background-color", "rgb(255, 255, 255)")

    def test_new_packing_list_empty_date_and_keyboard_cancel(self):
        page, requests = self.open_copy()
        for width in (861, 960, 1024, 1366, 1920):
            with self.subTest(width=width):
                page.set_viewport_size({"width": width, "height": 900})
                self.assert_new_list_layout(page)
        button = page.locator("#new-packing-list")
        date = page.locator("#date")
        modal = page.locator("#new-list-dialog")
        button.click()
        expect(modal).to_be_hidden()
        expect(date).to_be_focused()
        date.fill("2026-12-15")
        button.click()
        expect(modal).to_be_visible()
        expect(modal).to_have_accessible_name("Pretende iniciar um novo Packing List?")
        expect(modal).to_have_accessible_description("As guias e as alterações atuais serão eliminadas.")
        expect(modal.get_by_role("button", name="Cancelar")).to_be_focused()
        page.keyboard.press("Escape")
        expect(modal).to_be_hidden()
        expect(date).to_have_value("2026-12-15")
        button.click()
        modal.get_by_role("button", name="Novo Packing List").click()
        expect(date).to_have_value("")
        expect(date).to_be_focused()
        self.assertEqual(requests, [])

    def test_new_packing_list_files_paste_and_mobile_transition(self):
        page, requests = self.open_copy()
        button = page.locator("#new-packing-list")
        modal = page.locator("#new-list-dialog")
        files = page.locator("#file-list .file-name")
        paste = """() => {
            const data = new DataTransfer();
            data.items.add(new File(['fixture'], 'image.png', {type:'image/png'}));
            document.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data, cancelable:true}));
        }"""
        page.locator("#guides").set_input_files([
            {"name": "guia.pdf", "mimeType": "application/pdf", "buffer": b"synthetic"},
            {"name": "erro.txt", "mimeType": "text/plain", "buffer": b"unsupported"},
        ])
        button.click()
        expect(modal).to_be_visible()
        page.evaluate(paste)
        modal.get_by_role("button", name="Cancelar").click()
        expect(files).to_have_text(["guia.pdf"])
        expect(page.locator("#file-error")).to_contain_text("erro.txt")
        page.evaluate(paste)
        button.click()
        modal.get_by_role("button", name="Cancelar").click()
        page.evaluate(paste)
        expect(files).to_have_text(["guia.pdf", "Guia-001.png", "Guia-002.png"])
        button.click()
        page.set_viewport_size({"width": 390, "height": 844})
        expect(button).to_be_hidden()
        expect(modal).to_be_hidden()
        page.locator("#confirm-new-list").dispatch_event("click")
        expect(files).to_have_count(3)
        page.set_viewport_size({"width": 1280, "height": 844})
        button.click()
        modal.get_by_role("button", name="Novo Packing List").click()
        expect(files).to_have_count(0)
        expect(page.locator("#file-error")).to_be_empty()
        expect(page.locator("#analyze-guides")).to_be_disabled()
        expect(page.locator("#analysis-timer")).to_be_hidden()
        page.evaluate(paste)
        expect(files).to_have_text(["Guia-001.png"])
        self.assertEqual(requests, [])
