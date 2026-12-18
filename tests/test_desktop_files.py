"""Offline desktop file recovery. Only generated JPEGs and deterministic in-memory responses."""
from io import BytesIO
import os
from pathlib import Path
import re
from shutil import which
import unittest

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from tools.private_preview import APP_FILES, APP_SECURITY, SCRIPT

ROOT = Path(__file__).resolve().parents[1]
APP = "https://desktop-files.example.test/"
CONFIG = """
export const logisticsEnabled = true;
export const extractionWorkerUrl = 'https://unused.example.test';
"""
CLIENT = """
const waiting = new Map();
const materials = {
  'azul.jpg': ['4', 'Azul Fictício', 'TESTE-01'],
  'ouro.jpg': ['6', 'Ouro Fictício', 'TESTE-01'],
  'verde.jpg': ['9', 'Verde Fictício', 'TESTE-03'],
};
window.probe = { requests: [], finished: 0 };
window.release = ([name, failure]) => {
  const resolve = waiting.get(name);
  if (!resolve) throw new Error('No pending request');
  waiting.delete(name);
  resolve(failure);
};
export function createExtractionClient() {
  return {
    async login({ desktop }) {
      if (probe.cancelLogin) throw new Error('Autenticação cancelada.');
      if (!desktop) throw new Error('Desktop only');
      return {};
    },
    finish() { document.body.dataset.finished = ++probe.finished; },
    async extract(file, token, requestId, onUpstream, diagnostic) {
      const name = file.name;
      const start = performance.now();
      probe.requests.push(name);
      document.body.dataset.requests = probe.requests.length;
      const failure = await new Promise(resolve => waiting.set(name, resolve));
      const durationMs = Math.round(performance.now() - start);
      if (failure) {
        const cause = failure === 'reserved'
          ? { code: 'extraction_timeout', attempt: failure, phase: 'upstream', status: 504 }
          : { code: failure === 'not_sent' ? 'not_sent' : 'bridge_transport', attempt: failure, phase: 'bridge',
              status: null };
        const detail = { ...cause, durationMs };
        diagnostic?.(detail);
        const message = failure === 'reserved' ? 'A análise excedeu o tempo disponível.' : 'Falha de comunicação.';
        throw Object.assign(new Error(message), { diagnostic: detail, alreadyAccepted: failure === 'reserved' });
      }
      const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const id = [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('');
      const [quantity, description, guideNumber] = materials[name];
      onUpstream?.(durationMs);
      diagnostic?.({ code: 'completed', status: 200, phase: 'complete', attempt: 'completed', durationMs });
      return {
        id, name, guideNumber, loadingWarehouse: 'Braga', unloadingWarehouse: 'Mealhada',
        loadingDate: '2027-01-19', totals: [], issues: [],
        pages: [{ page: 1, totals: [], issues: [], lines: [{ quantity, unit: 'ch', description, issues: [] }] }],
      };
    },
  };
}
"""
NAMES = ["azul.jpg", "ouro.jpg", "verde.jpg"]


def photo(name, colour):
    with BytesIO() as data:
        Image.new("RGB", (240, 320), colour).save(data, format="JPEG")
        return {"name": name, "mimeType": "image/jpeg", "buffer": data.getvalue()}


class DesktopFileTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        runner = sync_playwright().start()
        cls.addClassCleanup(runner.stop)
        cls.browser = runner.chromium.launch(
            executable_path=os.getenv("CHROMIUM") or which("chromium"), chromium_sandbox=os.name == "nt",
            proxy={"server": "http://127.0.0.1:1"},
        )
        cls.addClassCleanup(cls.browser.close)
        cls.files = [photo(name, colour) for name, colour in zip(NAMES, ["blue", "gold", "green"])]

    def serve(self, route):
        url = route.request.url
        if url.startswith(APP) and route.request.method == "GET":
            name = url[len(APP):] or "index.html"
            if name in ("extraction-config.mjs", "extraction-client.mjs"):
                return route.fulfill(headers=APP_SECURITY, content_type=SCRIPT,
                                     body=CONFIG if name == "extraction-config.mjs" else CLIENT)
            if name in APP_FILES:
                return route.fulfill(headers=APP_SECURITY, content_type=APP_FILES[name],
                                     body=(ROOT / name).read_bytes())
        self.unexpected.append(url)
        route.abort()

    def setUp(self):
        context = self.browser.new_context(offline=True, service_workers="block", locale="pt-PT")
        self.addCleanup(context.close)
        self.unexpected = []
        context.route("**/*", self.serve)
        self.page = context.new_page()
        self.page.on("pageerror", lambda error: self.unexpected.append(error.message))
        self.page.goto(APP)
        self.rows = self.page.locator("#file-list li")
        self.failed = self.rows.nth(1)
        self.editor = self.page.locator(".logistics-document textarea")
        self.approve = self.page.get_by_role("button", name="Aprovar", exact=True)
        self.download = self.page.get_by_role("button", name="Descarregar PDF", exact=True)

    def tearDown(self):
        self.assertEqual(self.unexpected, [])

    def release(self, index, failure=None):
        self.page.evaluate("v => release(v)", [NAMES[index], failure])

    def analyze(self, failure="reserved"):
        self.page.locator("#guides").set_input_files(self.files)
        self.assertEqual(self.page.evaluate("probe.requests"), [])
        self.page.locator("#analyze-guides").click()
        expect(self.page.locator("body")).to_have_attribute("data-requests", "3")
        self.assertEqual(self.page.evaluate("probe.requests"), NAMES)
        expect(self.rows.locator(".file-state")).to_have_count(3)

        # The third response arrives first. No timer or arbitrary wait is
        # needed to hold the other two pending while inspecting the partial.
        self.release(2)
        expect(self.editor).to_have_value(re.compile("9 ch Verde Fictício"))
        expect(self.editor).not_to_be_editable()
        expect(self.approve).to_be_disabled()
        expect(self.download).to_be_disabled()
        expect(self.rows.last.locator(".file-state")).to_contain_text("9")
        expect(self.page.locator("#analysis-status")).to_contain_text("1 de 3")
        self.assertNotIn("Azul", self.editor.input_value())

        self.release(1, failure)
        self.release(0)
        expect(self.page.locator("body")).to_have_attribute("data-finished", "1")
        expect(self.editor).to_have_value(re.compile(r"4 ch Azul Fictício[\s\S]+9 ch Verde Fictício"))
        expect(self.rows.first.locator(".file-state")).to_contain_text("4")
        expect(self.failed.locator(".file-state")).to_contain_text(re.compile("falh|tempo|comunicação", re.I))
        expect(self.page.locator("#analysis-time")).to_have_text(re.compile(r"^\d+,\d s$"))
        expect(self.approve).to_be_disabled()
        expect(self.download).to_be_disabled()
        self.assertEqual(self.page.evaluate("probe.requests"), NAMES)
        status = self.page.locator("#analysis-status").inner_text()
        self.assertIn("2 fotografias analisadas", status)
        self.assertIn("1 falha", status)
        self.assertIn("2 guias oficiais distintas", status)
        metrics = self.page.evaluate("performance.getEntriesByName('granitrans-analysis').at(-1).detail")
        first, failed, third = metrics["requestMs"]
        self.assertGreaterEqual(failed, 0)
        self.assertCountEqual(metrics["completedRequestMs"], [first, third])
        mean = re.search(r"Média por pedido concluído de (\d+,\d) s", status)
        self.assertIsNotNone(mean, status)
        self.assertAlmostEqual(float(mean[1].replace(",", ".")), (first + third) / 2000, delta=0.051)

    def confirm(self, button, accept):
        responses = []

        def answer(dialog):
            responses.append(dialog.type)
            if accept:
                dialog.accept()
            else:
                dialog.dismiss()

        self.page.once("dialog", answer)
        button.click()
        self.assertEqual(responses, ["confirm"])

    def test_reserved_failure_preview_manual_entry_and_reconciliation(self):
        self.analyze()
        expect(self.failed.locator(".retry-entry:visible:enabled")).to_have_count(0)
        diagnostics = self.failed.locator(".file-diagnostic")
        diagnostics.locator("summary").click()
        for value in ("extraction_timeout", "HTTP 504", "upstream", "reserved"):
            expect(diagnostics).to_contain_text(value)
        self.failed.locator(".view-guide").click()
        viewer = self.page.locator("#guide-preview")
        expect(viewer).to_have_attribute("data-state", "ready")
        expect(viewer.locator(".gp-name")).to_have_text(NAMES[1])
        self.page.keyboard.press("Escape")
        expect(viewer).to_be_hidden()
        self.failed.locator(".manual-entry").click()
        dialog = self.page.locator("#manual-sheet")
        expect(dialog).to_be_visible()
        dialog.locator('[name="loadingWarehouse"]').select_option("Braga")
        dialog.locator('[name="unloadingWarehouse"]').select_option("Coimbra")
        dialog.locator('[name="loadingDate"]').fill("2027-01-19")
        dialog.locator('[name="guideNumber"]').fill("TESTE-01")
        original = self.editor.input_value()
        text = dialog.locator('textarea[name="text"]')
        text.fill("Sem quantidade")
        dialog.locator('button[type="submit"]').click()
        expect(dialog).to_be_visible()
        expect(self.editor).to_have_value(original)
        expect(self.approve).to_be_disabled()
        text.fill("6 ch Ouro Fictício")
        dialog.locator('button[type="submit"]').click()
        expect(dialog).to_be_hidden()
        expect(self.failed.locator(".file-state")).to_contain_text(re.compile("manua", re.I))
        self.verify_full_list()
        self.assertEqual(self.page.evaluate("probe.requests"), NAMES)

    def verify_full_list(self):
        expect(self.editor).to_have_value(re.compile(
            r"4 ch Azul Fictício[\s\S]+6 ch Ouro Fictício[\s\S]+9 ch Verde Fictício"))
        self.assertEqual(self.editor.input_value().count("TESTE-01"), 1)
        expect(self.approve).to_be_enabled()
        self.approve.click()
        expect(self.download).to_be_enabled()

    def test_exclusion_requires_confirmation_and_preserves_successes(self):
        self.analyze()
        original = self.editor.input_value()
        self.confirm(self.failed.locator(".remove-button"), False)
        expect(self.rows).to_have_count(3)
        expect(self.approve).to_be_disabled()
        self.confirm(self.failed.locator(".remove-button"), True)
        expect(self.rows).to_have_count(2)
        expect(self.editor).to_have_value(original)
        expect(self.approve).to_be_enabled()
        self.assertEqual(self.page.evaluate("probe.requests"), NAMES)

    def test_manual_entry_after_cancelled_login_survives_renamed_copy(self):
        self.page.evaluate("probe.cancelLogin = true")
        self.page.locator("#guides").set_input_files(self.files[0])
        self.page.locator("#analyze-guides").click()
        self.page.locator(".manual-entry").click()
        form = self.page.locator("#manual-sheet")
        form.locator("[name=guideNumber]").fill("GT-0045")
        form.locator("[name=loadingDate]").fill("2027-01-19")
        form.locator("[name=loadingWarehouse]").select_option("Braga")
        form.locator("[name=unloadingWarehouse]").select_option("Coimbra")
        form.locator("textarea").fill("3 ch Material de teste")
        form.locator("[type=submit]").click()
        self.page.evaluate("probe.cancelLogin = false")
        self.page.locator("#guides").set_input_files({**self.files[0], "name":"copia.jpg"})
        self.page.locator("#analyze-guides").click()
        expect(self.page.locator("body")).to_have_attribute("data-finished", "1")
        self.assertEqual(self.page.evaluate("probe.requests"), [])
        self.assertEqual(self.editor.input_value().count("Material de teste"), 1)

    def test_only_a_confirmed_unsent_file_can_be_retried(self):
        self.analyze("not_sent")
        expect(self.failed.locator(".retry-entry:visible")).to_have_count(0)
        self.assertEqual(self.page.evaluate("probe.requests"), NAMES)
        self.page.locator("#analyze-guides").click()
        expect(self.page.locator("body")).to_have_attribute("data-requests", "4")
        self.release(1)
        expect(self.page.locator("body")).to_have_attribute("data-finished", "2")
        self.verify_full_list()
        self.assertEqual(self.page.evaluate("probe.requests"), [*NAMES, NAMES[1]])

    def test_unknown_billing_and_cached_results_never_submit_another_request(self):
        self.analyze("unknown")
        original = self.editor.input_value()
        expect(self.failed.locator(".retry-entry:visible:enabled")).to_have_count(0)
        # Reattaching the very same bytes under a new name cannot turn an
        # uncertain request into a fresh one.
        self.page.locator("#guides").set_input_files({**self.files[1], "name": "outra.jpg"})
        self.page.locator("#analyze-guides").click()
        expect(self.page.locator("body")).to_have_attribute("data-finished", "2")
        self.assertEqual(self.page.evaluate("probe.requests"), NAMES)
        expect(self.editor).to_have_value(original)
        expect(self.approve).to_be_disabled()
        expect(self.rows.locator(".retry-entry:visible:enabled")).to_have_count(0)

    def test_duplicate_jpegs_share_one_request_and_do_not_double_materials(self):
        self.page.locator("#guides").set_input_files([
            self.files[0], {**self.files[0], "name": "copia.jpg"}, self.files[2],
        ])
        self.page.locator("#analyze-guides").click()
        expect(self.page.locator("body")).to_have_attribute("data-requests", "2")
        self.assertEqual(self.page.evaluate("probe.requests"), [NAMES[0], NAMES[2]])
        self.release(2)
        self.release(0)
        expect(self.page.locator("body")).to_have_attribute("data-finished", "1")
        expect(self.rows.nth(1).locator(".file-state")).to_contain_text("Cópia idêntica")
        expect(self.editor).to_have_value(re.compile(r"4 ch Azul Fictício"))
        self.assertEqual(self.editor.input_value().count("Azul Fictício"), 1)
        expect(self.approve).to_be_enabled()
