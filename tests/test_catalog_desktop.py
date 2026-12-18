"""Synthetic CSV and simulated authentication. No real article or network access."""
from pathlib import Path
import re
from shutil import which
import unittest

from playwright.sync_api import expect, sync_playwright

from tools.private_preview import APP_URL, SIM_WORKER_ORIGIN, configure_preview
from tools.private_preview_policy import load_fixture

ROOT = Path(__file__).resolve().parents[1]
HEADER = "Cod.Codigo,Nome.0\n"
CODE = "00DEMO-01"
NAME = "MARCA SOL FICTÍCIO 12mm MATE"
ROWS = f"{CODE},Chapa {NAME}\n000X,PRIVADO-TESTE\n003,<img src=x onerror=alert()>\n"


class CatalogDesktopTests(unittest.TestCase):
    def setUp(self):
        pw = sync_playwright().start()
        self.addCleanup(pw.stop)
        browser = pw.chromium.launch(executable_path=which("chromium"), proxy={"server": "http://127.0.0.1:1"})
        self.addCleanup(browser.close)
        self.context = browser.new_context(offline=True, service_workers="block", locale="pt-PT")
        configure_preview(self.context, ROOT, mode="simulation")
        self.page = self.context.new_page()
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(error.message))

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def el(self, key):
        return self.page.locator("#catalog-" + key)

    def panel(self, installed=False):
        self.el("settings").click()
        expect(self.el("choose")).to_be_enabled()
        expect(self.el("status")).to_have_text("Catálogo instalado" if installed else "Catálogo não instalado")
        expect(self.el("choose")).to_have_text("Atualizar catálogo" if installed else "Importar catálogo")

    def preview(self, rows=ROWS):
        self.el("file").set_input_files({
            "name": "Teste.csv", "mimeType": "text/csv", "buffer": (HEADER + rows).encode("cp1252"),
        })

    def install(self):
        self.panel()
        self.preview()
        expect(self.el("valid")).to_have_text("3")
        expect(self.el("panel").locator("img")).to_have_count(0)
        expect(self.el("panel")).not_to_contain_text("PRIVADO-TESTE")
        self.el("accept").click()
        expect(self.el("message")).to_have_text("Importação concluída.")
        expect(self.el("count")).to_have_text("3")
        expect(self.el("date")).to_have_text(re.compile(r"\d.*\d:\d\d"))
        self.el("close").click()

    def analyze(self):
        fixture = load_fixture(ROOT, "foto-guia-espessura.png")
        line = dict(description="MARCA SOI FICTÍCIO 12 mm MATE", commercialName="MARCA SOI FICTÍCIO",
                    unit="ch", quantity="2", thickness="12 mm", finish="MATE", articleCode=CODE,
                    notes="ENCOMENDA; ESCOVAR ANTES DE ENVIAR", destination="Lyon", client="90001",
                    issues=[], reference=None, unloadingLocation=None)
        guide = dict(id=fixture.spec.sha256, name=fixture.spec.name, guideNumber="DEMO-0001",
                     loadingWarehouse="Batalha", unloadingWarehouse="Negrais", loadingDate="2026-12-11",
                     issues=[], totals=[], pages=[dict(page=1, lines=[line], issues=[], totals=[])])
        self.context.route(SIM_WORKER_ORIGIN + "/extract", lambda route: route.fulfill(json={"documents": [guide]}))
        self.page.locator("#guides").set_input_files(fixture.file_payload())
        self.page.locator("#analyze-guides").click()
        expect(self.page.locator("#analysis-status")).to_contain_text("1 fotografia analisada · 1 guia oficial identificada")
        return self.page.locator(".logistics-document")

    def test_preview_cancel_conflict_corruption_atomic_failure_update_persistence_and_removal(self):
        self.page.goto(APP_URL)
        self.install()
        self.page.reload()
        self.panel(True)
        expect(self.el("count")).to_have_text("3")
        self.preview('01,"unfinished')
        expect(self.el("message")).to_contain_text("Não foi possível validar")
        expect(self.el("accept")).to_be_hidden()
        self.preview("01,\n,sem código\n")
        expect(self.el("message")).to_contain_text("Sem artigos")
        expect(self.el("accept")).to_be_hidden()
        self.el("close").click()
        update = "01,Teste\n02,Um\n02,Dois\n01,Teste\n03,\n"
        self.preview(update)
        expect(self.el("message")).to_contain_text("menos artigos")
        for field, n in zip(("total", "valid", "ignored", "emptyNames", "duplicates", "conflicts"), (5, 1, 4, 1, 2, 1)):
            expect(self.el(field)).to_have_text(str(n))
        self.el("close").click()
        expect(self.el("count")).to_have_text("3")
        self.page.evaluate("""() => {
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function(value, key) {
                if (key === 'revision') throw new DOMException('Synthetic failure', 'QuotaExceededError');
                return put.call(this, value, key);
            };
        }""")
        self.preview(update)
        self.el("accept").click()
        expect(self.el("message")).to_contain_text("Alteração não guardada")
        self.page.reload()
        self.panel(True)
        expect(self.el("count")).to_have_text("3")
        self.preview(update)
        self.el("accept").click()
        expect(self.el("message")).to_have_text("Catálogo atualizado.")
        self.page.reload()
        self.panel(True)
        expect(self.el("count")).to_have_text("1")
        self.el("remove").click()
        self.el("close").click()
        expect(self.el("count")).to_have_text("1")
        self.el("remove").click()
        self.el("delete").click()
        expect(self.el("message")).to_contain_text("removido")
        self.page.reload()
        self.panel()

    def test_two_windows_cannot_overwrite_a_newer_revision(self):
        self.page.goto(APP_URL)
        self.install()
        self.panel(True)
        self.preview("01,Teste\n")
        expect(self.el("accept")).to_be_visible()
        other = self.context.new_page()
        other.goto(APP_URL)
        other.evaluate("""async() => {
            const {openCatalog,replaceCatalog} = await import('./article-catalog.mjs');
            await replaceCatalog(await openCatalog(),new Map([['A','Teste'],['B','Teste']]));
        }""")
        self.el("accept").click()
        expect(self.el("message")).to_contain_text("Alteração não guardada")
        expect(self.el("count")).to_have_text("2")

    def test_local_lookup_no_extra_requests_or_data_in_authentication_and_reset(self):
        # Edge requests the page's favicon after the load event. Wait until
        # initial resources finish before measuring an administrative action.
        self.page.goto(APP_URL, wait_until="networkidle")
        requests = []
        self.context.on("request", lambda r: requests.append(r))
        self.install()
        self.assertFalse(requests)
        card = self.analyze()
        text = card.locator("textarea").input_value()
        for value in ("MARCA SOL FICTÍCIO", "90001", "ESCOVAR", "ENCOMENDA", "Lyon"):
            self.assertIn(value, text)
        self.assertNotIn(CODE, text)
        expect(card.locator(".logistics-document-notices")).to_have_count(0)
        self.assertEqual(sum(r.url.endswith("/extract") for r in requests), 1)
        for request in requests:
            if request.url == APP_URL + "assets/app-icons.svg":
                self.assertEqual(request.method, "GET")
            else:
                self.assertIn(request.url.split("?")[0], [SIM_WORKER_ORIGIN + path for path in ("/auth", "/session-check", "/extract")])
            raw = (request.url + repr(request.headers)).encode() + (request.post_data_buffer or b"")
            for marker in (CODE, "MARCA SOL", "PRIVADO-TESTE", "Cod.Codigo", "Teste.csv"):
                self.assertNotIn(marker.encode(), raw)
        calls = len(requests)
        self.page.locator("#new-packing-list").click()
        self.page.locator("#confirm-new-list").click()
        expect(card).to_have_count(0)
        self.panel(True)
        expect(self.el("count")).to_have_text("3")
        self.assertEqual(len(requests), calls)

    def test_missing_catalog_correction_divergence_and_manual_review(self):
        self.page.goto(APP_URL)
        card = self.analyze()
        editor = card.locator("textarea")
        expect(editor).to_have_value(re.compile("MARCA SOI"))
        approve = card.get_by_role("button", name="Aprovar", exact=True)
        approve.click()
        self.install()
        expect(editor).to_have_value(re.compile("MARCA SOL"))
        expect(approve).to_be_enabled()
        self.panel(True)
        self.preview(CODE + ",Chapa MODELO EXEMPLO 30mm POLIDA\n")
        self.el("accept").click()
        expect(self.el("message")).to_have_text("Catálogo atualizado.")
        self.el("close").click()
        expect(card.locator(".logistics-document-notices")).to_contain_text("Divergência")
        expect(editor).to_have_value(re.compile("MARCA SOI"))
        expect(approve).to_be_disabled()
        original = editor.input_value() + "\nRevisão manual"
        editor.fill(original)
        self.panel(True)
        self.preview()
        self.el("accept").click()
        expect(self.el("message")).to_have_text("Catálogo atualizado.")
        self.el("close").click()
        expect(editor).to_have_value(original)
        expect(card.locator(".review-comparison pre")).to_contain_text("MARCA SOL")
        expect(approve).to_be_disabled()

    def test_unavailable_database_does_not_block_normal_analysis(self):
        self.page.add_init_script("IDBFactory.prototype.open = () => { throw new DOMException('Simulated'); };")
        self.page.goto(APP_URL)
        self.el("settings").click()
        expect(self.el("status")).to_have_text("Armazenamento indisponível")
        self.el("close").click()
        card = self.analyze()
        expect(card.locator("textarea")).to_have_value(re.compile("MARCA SOI"))
        expect(card.get_by_role("button", name="Aprovar", exact=True)).to_be_enabled()

    def test_mobile_does_not_open_or_offer_database(self):
        self.page.set_viewport_size({"width": 390, "height": 844})
        self.page.goto(APP_URL)
        expect(self.el("settings")).to_be_hidden()
        expect(self.page.locator("#new-packing-list")).to_be_hidden()
        self.assertEqual(self.page.evaluate("async () => (await indexedDB.databases()).length"), 0)
