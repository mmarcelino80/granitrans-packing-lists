"""Exercise the desktop review using synthetic documents, offline, without the extraction client."""
import os
from pathlib import Path
import re
from shutil import which
import unittest

from playwright.sync_api import expect, sync_playwright
from tools.private_preview import APP_FILES, APP_SECURITY, APP_URL

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = """
import { createLogisticsUI } from './logistics-ui.mjs';
const catalog = new Map([['000013', 'Chapa Horizonte Teste 20mm']]);
const guides = ['azul', 'ouro', 'verde'].map(name => new File([name], name + '.jpg'));
let busy = false;
const review = createLogisticsUI(document.querySelector('main'), () => ({guides, busy, catalog, route: []}),
  () => { window.lastStatus = review.status(guides[0]); });
window.start = (n, loading) => { guides.length = n; busy = loading; review.render(); };
window.done = () => { busy = false; review.render(); };
window.statusOf = i => review.status(guides[i]);
window.receive = ({i, material, quantity='2', origin='Braga', site='Coimbra', target, number='GT-'+i,
                   position, count, manual=false, revision=''}) => {
  const file = guides[i];
  review.receive([{files:[file],document: {
    id:file.name+revision, name:file.name, loadingWarehouse:origin, unloadingWarehouse:site, guideNumber:number,
    loadingDate:'2026-03-19', totals:[], issues:[], manual, manualConfirmed:manual,
    pages:[{page:1, printedPage:position, printedPageCount:count, totals:[], issues:[], lines:[{
      quantity, unit:'ch', description:material, destination:target, issues:[],
    }]}],
  }}]);
};
"""


class DesktopReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        runner = sync_playwright().start()
        cls.addClassCleanup(runner.stop)
        cls.browser = runner.chromium.launch(
            executable_path=os.getenv("CHROMIUM") or which("chromium"), chromium_sandbox=os.name == "nt",
            proxy={"server": "http://127.0.0.1:1"},
        )
        cls.addClassCleanup(cls.browser.close)

    def serve(self, route):
        url = route.request.url
        if url == APP_URL:
            return route.fulfill(headers=APP_SECURITY, content_type="text/html", body=(
                '<link rel="stylesheet" href="./styles.css"><main class="logistics-results"></main>'
                '<script type="module" src="./review-test.mjs"></script>'
            ))
        if url == APP_URL + "review-test.mjs":
            return route.fulfill(headers=APP_SECURITY, content_type="text/javascript", body=SCRIPT)
        if url.startswith(APP_URL) and url[len(APP_URL):] in APP_FILES:
            name = url[len(APP_URL):]
            return route.fulfill(headers=APP_SECURITY, content_type=APP_FILES[name], body=(ROOT / name).read_bytes())
        self.unexpected.append(url)
        route.abort()

    def setUp(self):
        context = self.browser.new_context(offline=True, service_workers="block")
        self.addCleanup(context.close)
        self.unexpected = []
        context.route("**/*", self.serve)
        self.page = context.new_page()
        self.page.on("pageerror", lambda error: self.unexpected.append(error.message))
        self.page.on("dialog", lambda dialog: dialog.accept())
        self.page.goto(APP_URL)
        self.editor = self.page.locator(".logistics-document textarea")
        self.approve = self.page.get_by_role("button", name="Aprovar", exact=True)

    def tearDown(self):
        self.assertEqual(self.unexpected, [])

    def send(self, index, name, **values):
        self.page.evaluate("v => receive(v)", {"i": index, "material": name, **values})

    def test_out_of_order_partial_results_and_manual_recovery(self):
        self.page.evaluate("start(3, true)")
        self.send(2, "Verde Exemplo", quantity="7")
        expect(self.editor).to_have_value(re.compile("7 ch Verde Exemplo"))
        expect(self.editor).not_to_be_editable()
        expect(self.approve).to_be_disabled()
        self.assertEqual(self.page.evaluate("statusOf(2).slabs"), 7)
        self.send(0, "Azul Exemplo", site="MEALHADA")
        self.page.evaluate("done()")
        expect(self.editor).to_have_value(re.compile(r"Azul Exemplo[\s\S]+Verde Exemplo"))
        expect(self.approve).to_be_disabled()
        original = self.editor.input_value() + "\nConferido manualmente"
        self.editor.fill(original)
        self.send(1, "Ouro Exemplo", manual=True)
        expect(self.editor).to_have_value(original)
        expect(self.page.locator(".review-comparison pre")).to_contain_text("Ouro Exemplo")
        self.assertTrue(self.page.evaluate("statusOf(1).manual"))
        expect(self.approve).to_be_disabled()

    def test_unresolved_warehouses_and_catalog_suggestion(self):
        self.page.evaluate("start(1, false)")
        self.send(0, "Horizonte Teste 20mm", origin="?", site="Local fictício", target="??")
        expect(self.editor).to_have_value(re.compile("Horizonte Teste"))
        expect(self.approve).to_be_disabled()
        self.page.get_by_label(re.compile("Carga lida")).select_option("Braga")
        site = self.page.get_by_label(re.compile("Descarga lida"))
        expect(site.locator("option")).to_have_count(12)
        site.select_option("Coimbra")
        self.page.get_by_label(re.compile("Destino ·")).select_option("Paris")
        expect(self.page.locator("h3")).to_have_text("PACKING LIST - Descarga em Coimbra")
        expect(self.editor).to_have_value(re.compile(r"De BRAGA[\s\S]+Para Paris:"))
        code = self.page.get_by_label(re.compile("Código do catálogo"))
        if not code.is_visible():
            self.page.locator(".guide-numbers summary").click()
        code.select_option("000013")
        self.assertNotIn("000013", self.editor.input_value())
        expect(self.approve).to_be_enabled()
        self.approve.click()
        self.page.locator(".guide-numbers summary").click()
        site.select_option("Negrais")
        expect(self.page.locator("h3")).to_have_text("PACKING LIST - Descarga em Negrais")
        expect(self.approve).to_be_enabled()

    def test_reassign_after_edit_keeps_text_and_unrelated_approval(self):
        self.page.evaluate("start(2, false)")
        self.send(0, "Areia Exemplo", site="?")
        self.send(1, "Névoa Exemplo", site="Batalha")
        site = self.page.get_by_label(re.compile("Descarga lida"))
        site.select_option("Braga")
        cards = self.page.locator(".logistics-document")
        other = cards.last.get_by_role("button", name="Descarregar PDF", exact=True)
        cards.last.get_by_role("button", name="Aprovar", exact=True).click()
        expect(other).to_be_enabled()
        self.editor.first.fill(self.editor.first.input_value() + "\nConservar esta observação")
        cards.first.locator(".guide-numbers summary").click()
        site.select_option("Coimbra")
        expect(cards.first.locator("h3")).to_have_text("PACKING LIST - Descarga em Coimbra")
        expect(cards.first.locator(".review-comparison pre")).to_contain_text("Conservar esta observação")
        expect(self.approve).to_be_disabled()
        expect(other).to_be_enabled()

    def test_totals_follow_approved_text_and_reject_unsafe_edits(self):
        self.page.evaluate("start(2, false)")
        self.send(0, "Areia Exemplo", quantity="15")
        self.send(1, "Névoa Exemplo", quantity="7", origin="Negrais")
        summary = self.page.locator(".load-summary")
        expect(summary).to_have_text("2 guias · 2 folhas · 22 chapas")
        original = self.editor.input_value()
        self.approve.click()
        self.editor.fill(original.replace("15 ch", "17 ch") + "\n2 paletes")
        expect(summary).to_have_text("2 guias · 2 folhas · 24 chapas · 2 paletes")
        expect(self.page.get_by_role("button", name="Descarregar PDF", exact=True)).to_be_disabled()
        self.editor.fill(original + "\nTOTAL DA CARGA — 22 chapas")
        expect(self.approve).to_be_disabled()
        expect(summary).to_contain_text("Totais por confirmar")
        self.editor.fill(original.replace("15 ch", "15 kg"))
        expect(summary).to_contain_text("7 chapas · 15 kg")
        expect(self.approve).to_be_enabled()

    def test_return_to_desktop_refreshes_counts_without_losing_edits(self):
        self.page.evaluate("start(1, false)")
        self.send(0, "Areia Exemplo", quantity="5")
        text = self.editor.input_value() + "\nConferido manualmente"
        self.editor.fill(text)
        self.page.set_viewport_size({"width": 390, "height": 800})
        expect(self.editor).to_have_count(0)
        self.page.set_viewport_size({"width": 1280, "height": 800})
        expect(self.editor).to_have_value(text)
        self.assertEqual(self.page.evaluate("window.lastStatus.slabs"), 5)

    def test_revising_manual_sheet_moves_edits_and_rechecks_prior_approvals(self):
        self.page.evaluate("start(2, false)")
        self.send(0, "Areia Exemplo", manual=True, position=1, count=2)
        self.send(1, "Névoa Exemplo", site="Batalha")
        self.page.get_by_role("button", name="Associar e ordenar folhas").click()
        self.page.get_by_label("Total de folhas").fill("1")
        self.page.get_by_role("button", name="Aplicar").click()
        # A note belongs to its movement. A separate unparseable line now blocks approval.
        self.editor.first.fill(self.editor.first.input_value().rstrip() + " (Conferido manualmente)")
        self.approve.first.click()
        self.approve.click()
        expect(self.page.get_by_role("button", name="Aprovado", exact=True)).to_have_count(2)
        self.send(0, "Areia Exemplo", manual=True, site="Batalha", revision="2")
        expect(self.editor).to_have_count(1)
        expect(self.editor).to_have_value(re.compile(r"Areia Exemplo[\s\S]+Névoa Exemplo"))
        expect(self.page.locator(".review-comparison pre")).to_contain_text("Conferido manualmente")
        expect(self.approve).to_be_disabled()
        self.page.locator(".guide-numbers summary").click()
        expect(self.page.locator(".guide-numbers")).to_contain_text("azul.jpg · folha 1 de 1")
        self.page.get_by_role("button", name="Conferi o texto com as guias atualizadas").click()
        expect(self.approve).to_be_enabled()

    def test_associate_distinct_images_missing_sheet_and_preserve_both(self):
        self.page.evaluate("start(2, false)")
        self.send(0, "Segundo Exemplo", position=2, count=2)
        self.send(1, "Primeiro Exemplo", position=1, count=2)
        expect(self.approve).to_be_disabled()
        expect(self.page.locator(".logistics-document-notices")).to_contain_text("Folhas em falta")
        self.page.get_by_role("button", name="Associar e ordenar folhas").click()
        self.page.get_by_label("Associar à guia").select_option("GT-1")
        self.page.get_by_role("button", name="Aplicar").click()
        expect(self.editor).to_have_value(re.compile(r"Primeiro Exemplo[\s\S]+Segundo Exemplo"))
        self.assertEqual(self.editor.input_value().count("GT-1"), 1)
        self.assertNotIn("GT-0", self.editor.input_value())
        expect(self.approve).to_be_enabled()
        self.page.locator(".guide-numbers summary").click()
        self.page.get_by_label("Número da guia · azul.jpg").fill("Outra")
        expect(self.approve).to_be_disabled()
        expect(self.page.locator(".logistics-document-notices")).to_contain_text("Folhas em falta")
