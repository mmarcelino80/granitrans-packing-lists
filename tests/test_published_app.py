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
        context = self.browser.new_context(service_workers="block")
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
        for size in (192, 512):
            icon = next(i for i in manifest["icons"] if i["sizes"] == f"{size}x{size}")
            self.assertEqual(icon["src"], f"./assets/icon-{size}.png")
            loaded = page.evaluate("""async src => {
                const image = new Image();
                image.src = src;
                await image.decode();
                return [image.naturalWidth, image.naturalHeight];
            }""", icon["src"])
            self.assertEqual(loaded, [size, size])
