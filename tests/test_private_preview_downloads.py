import ctypes
import io
import json
import re
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from shutil import which
from subprocess import run
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from uuid import UUID

from playwright.sync_api import expect, sync_playwright

from tools.private_preview import (
    APP_FILES,
    APP_SECURITY,
    APP_URL,
    SIM_WORKER_ORIGIN,
    configure_preview,
    downloads_directory,
    persist_downloads,
    save_preview_export,
)
from tools.private_preview_policy import load_fixture

ROOT = Path(__file__).resolve().parents[1]
TITLE = "PACKING LIST - Descarga em Paris"

BOOTSTRAP = """
import { createLogisticsUI } from './logistics-ui.mjs';
const file = new File(['Fictícia'], 'teste.pdf');
const ui = createLogisticsUI(globalThis.document.querySelector('main'), () => ({
  route: ['Paris'], date: '2026-11-30', guides: [file], busy: false,
}));
ui.receive([{ files: [file], document: {
  id: 'fixture', name: 'teste.pdf', guideNumber: '000301', loadingWarehouse: 'Braga',
  unloadingWarehouse: 'Paris', loadingDate: '2026-11-30', issues: [], totals: [],
  pages: [{ page: 1, issues: [], totals: [], lines: [{
    destination: 'Paris', quantity: '2', unit: 'Chapas', description: 'Ação Œuvre',
    commercialName: 'Ação Œuvre', issues: [],
  }] }],
} }]);
"""


class StubDownload:
    def __init__(self, filename, body):
        self.suggested_filename = filename
        self.body = body

    def save_as(self, path):
        path.write_bytes(self.body)


class PreviewDownloadTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name) / "Transferências"

    def test_repeated_exports_keep_the_original_file(self):
        first = save_preview_export(StubDownload(TITLE + ".pdf", b"%PDF-first"), self.directory)
        second = save_preview_export(StubDownload(TITLE + ".pdf", b"%PDF-second"), self.directory)
        self.assertEqual(first.name, TITLE + ".pdf")
        self.assertEqual(second.name, TITLE + " (2).pdf")
        self.assertEqual(first.read_bytes(), b"%PDF-first")
        self.assertEqual(second.read_bytes(), b"%PDF-second")
        self.assertCountEqual(self.directory.iterdir(), [first, second])

    def test_rejects_paths_and_file_types_that_are_not_exports(self):
        for name in ("../any.pdf", "PACKING LIST - ../any.txt", r"PACKING LIST - ..\any.pdf",
                     "PACKING LIST - stream:evil.pdf", "PACKING LIST - bad.exe", "unrelated.pdf"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                save_preview_export(StubDownload(name, b"Rejected"), self.directory)

    def test_failed_download_does_not_leave_a_partial_export(self):
        class FailedDownload(StubDownload):
            def save_as(self, path):
                super().save_as(path)
                raise OSError("Export interrupted")

        with self.assertRaises(OSError):
            save_preview_export(FailedDownload(TITLE + ".pdf", b"%PDF-partial"), self.directory)
        self.assertEqual(list(self.directory.iterdir()), [])

    def test_non_windows_uses_local_downloads_directory(self):
        with patch("sys.platform", "linux"), patch("pathlib.Path.home", return_value=self.directory.parent):
            self.assertEqual(downloads_directory(), self.directory.parent / "Downloads")

    def test_windows_uses_the_redirected_downloads_known_folder(self):
        known_folder = UUID("374de290-123f-4565-9164-39c4925e467b")
        buffer = ctypes.create_unicode_buffer(str(self.directory))

        def get_folder(guid, flags, user, output):
            self.assertEqual(ctypes.string_at(guid, 16), known_folder.bytes_le)
            self.assertEqual(flags, 0)
            self.assertIsNone(user)
            ctypes.cast(output, ctypes.POINTER(ctypes.c_void_p))[0] = ctypes.addressof(buffer)
            return 0

        libraries = {"shell32": Mock(SHGetKnownFolderPath=Mock(side_effect=get_folder)), "ole32": Mock()}
        with patch("sys.platform", "win32"), patch.object(ctypes, "WinDLL", libraries.get, create=True):
            self.assertEqual(downloads_directory(), self.directory)
        freed = libraries["ole32"].CoTaskMemFree.call_args.args[0]
        self.assertEqual(freed.value, ctypes.addressof(buffer))

    def test_windows_resolution_error_returns_no_alternate_directory(self):
        libraries = {"shell32": Mock(SHGetKnownFolderPath=Mock(return_value=-1)), "ole32": Mock()}
        with patch("sys.platform", "win32"), patch.object(ctypes, "WinDLL", libraries.get, create=True):
            with self.assertRaises(OSError):
                downloads_directory()

    def test_ignores_exports_from_outside_the_approved_preview_page(self):
        page = Mock(url="https://elsewhere.invalid/")
        persist_downloads(page, self.directory)
        event, callback = page.on.call_args.args
        self.assertEqual(event, "download")
        other_origin = Mock(url="blob:https://elsewhere.invalid/test")
        callback(other_origin)
        page.url = APP_URL
        callback(other_origin)
        self.assertFalse(self.directory.exists())
        other_origin.save_as.assert_not_called()

    def test_desktop_pdf_and_mobile_txt_survive_closing_browser(self):
        with sync_playwright() as playwright, redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            browser = playwright.chromium.launch(
                executable_path=which("chromium"), proxy={"server": "http://127.0.0.1:1"},
            )
            for width, button in ((1280, "Descarregar PDF"), (390, "Descarregar TXT")):
                with self.subTest(width=width):
                    context = browser.new_context(
                        offline=True, accept_downloads=True, service_workers="block",
                        viewport={"width": width, "height": 844},
                    )
                    context.route("**/*", self.serve)
                    page = context.new_page()
                    persist_downloads(page, self.directory)
                    page.goto(APP_URL, wait_until="load")
                    page.get_by_role("button", name="Aprovar", exact=True).click()
                    with page.expect_download() as completed:
                        page.get_by_role("button", name=button).click()
                    temporary_file = completed.value.path()
                    context.close()
                    self.assertFalse(temporary_file.exists())
            browser.close()

        pdf = self.directory / ("20261130 - " + TITLE + ".pdf")
        txt = self.directory / (TITLE + ".txt")
        self.assertTrue(pdf.read_bytes().startswith(b"%PDF"))
        self.assertIn("Ação Œuvre", txt.read_text(encoding="utf-8"))
        self.assertEqual({file.name for file in self.directory.iterdir()}, {pdf.name, txt.name})

    def test_synthetic_sixteen_slabs_approve_without_edits(self):
        guide = json.loads(run(
            ["node", "--input-type=module", "-e",
             "import { syntheticGuide } from './tests/fixtures/desktop-v032.mjs';"
             "console.log(JSON.stringify(syntheticGuide()));"],
            cwd=ROOT, capture_output=True, check=True,
        ).stdout)
        fixture = load_fixture(ROOT, "foto-guia-espessura.png")
        guide.update(id=fixture.spec.sha256, name=fixture.spec.name)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=which("chromium"), proxy={"server": "http://127.0.0.1:1"})
            context = browser.new_context(offline=True, service_workers="block", accept_downloads=True)
            configure_preview(context, ROOT, mode="simulation")
            # Exercise the actual popup, progress display and review controls. Replace only the simulated result.
            context.route(SIM_WORKER_ORIGIN + "/extract", lambda route: route.fulfill(json={"documents": [guide]}))
            page = context.new_page()
            page.goto(APP_URL)
            page.locator("#guides").set_input_files(fixture.file_payload())
            page.locator("#analyze-guides").click()
            expect(page.locator("#analysis-time")).to_be_visible()
            expect(page.locator("#analysis-time")).to_have_text(re.compile(r"^\d+,\d s$"))
            expect(page.locator("#analysis-status")).to_contain_text("1 fotografia analisada · 1 guia oficial identificada")
            expect(page.locator(".logistics-global-notices li, .logistics-document-notices")).to_have_count(0)
            card = page.locator(".logistics-document")
            expect(card).to_have_count(1)
            text = card.locator("textarea").input_value()
            counts = [int(n) for n in re.findall(r"^(\d+) ch ", text, re.M)]
            self.assertEqual((len(counts), sum(counts)), (6, 16))
            self.assertEqual(re.findall(r"^Para (.+):$", text, re.M), ["Coimbra", "Braga", "Lyon", "Negrais"])
            self.assertNotRegex(text, r"(?i)por confirmar|lote|quant:|m²")
            download = card.get_by_role("button", name="Descarregar PDF", exact=True)
            expect(download).to_be_disabled()
            card.get_by_role("button", name="Aprovar", exact=True).click()
            with page.expect_download() as exported:
                download.click()
            self.assertEqual(exported.value.suggested_filename, "20261211 - PACKING LIST - Descarga em Negrais.pdf")
            path = exported.value.path()
            self.assertTrue(path.read_bytes().startswith(b"%PDF-"))
            with self.subTest("PDF com o texto aprovado e sem cronómetro"):
                if not which("pdftotext"):
                    self.skipTest("A conferência do texto do PDF requer pdftotext (Poppler).")
                printed = run(["pdftotext", "-raw", str(path), "-"],
                              capture_output=True, check=True, encoding="utf-8").stdout
                approved = re.sub(r"^De .+$", r"\g<0> 16 ch", text, flags=re.M)
                expected = card.locator("h3").inner_text() + "\n" + approved + "\nTOTAL DA CARGA — 16 chapas"
                self.assertEqual(printed.split(), expected.split())
                self.assertNotRegex(printed, r"\d+,\d s\b|Tempo total|Média de|s/guia")
            context.close()
            browser.close()

    def test_paired_approval_date_correction_and_independent_download(self):
        self.bootstrap = """
import { createLogisticsUI } from './logistics-ui.mjs';
const guides = ['logistica.pdf', 'braga.pdf', 'negrais.pdf', 'negrais-b.pdf'].map(
  name => new File([name], name));
const discharges = ['Logística', 'Braga', 'Negrais', 'Negrais'];
const numbers = ['000030', 'GT-0001', '000011', null];
let desktopDate = '';
const ui = createLogisticsUI(document.querySelector('main'), () => ({
  route: [], desktopDate, guides, busy: false,
}));
ui.receive(guides.map((file, i) => ({files: [file], document: {
  id: String(i), name: file.name, guideNumber: numbers[i], loadingWarehouse: 'Coimbra',
  unloadingWarehouse: discharges[i], loadingDate: i === 3 ? null : '2026-12-15', issues: [], totals: [],
  pages: [{page: 1, issues: [], totals: [], lines: [{
    quantity: '2', unit: 'ch', description: 'Quartzo ' + i, issues: [],
  }]}],
}})));
window.setDate = date => { desktopDate = date; ui.render(); };
"""
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=which("chromium"), proxy={"server": "http://127.0.0.1:1"})
            context = browser.new_context(offline=True, service_workers="block")
            context.route("**/*", self.serve)
            page = context.new_page()
            page.on("dialog", lambda dialog: dialog.accept())
            page.goto(APP_URL)
            cards = page.locator(".logistics-document")
            expect(cards.locator("h3")).to_have_text([
                "PACKING LIST - Descarga em Negrais", "PACKING LIST - Descarga em Logística",
                "PACKING LIST - Descarga em Braga",
            ])
            negrais, logistics, braga = [cards.nth(i) for i in range(3)]
            paired = page.get_by_role("button", name="Descarregar PDF conjunto")
            independent = braga.get_by_role("button", name="Descarregar PDF")
            for card in (logistics, braga):
                card.get_by_role("button", name="Aprovar", exact=True).click()
            expect(paired).to_be_disabled()
            expect(independent).to_be_enabled()
            editor = negrais.locator("textarea")
            self.assertIn("[Data por confirmar]", editor.input_value())
            number = negrais.get_by_label("Número da guia · negrais-b.pdf")
            number.fill("000012")
            page.evaluate("setDate('2026-12-16')")
            self.assertIn("De COIMBRA (Guias 000011, 000012)", editor.input_value())
            self.assertIn("16/12/2026", editor.input_value())
            confirm = negrais.get_by_role("button", name="Confirmar conferência dos avisos")
            approve = negrais.get_by_role("button", name="Aprovar", exact=True)
            confirm.click()
            approve.click()
            expect(paired).to_be_disabled()
            with page.expect_download() as other:
                independent.click()
            self.assertEqual(other.value.suggested_filename, "20261215 - PACKING LIST - Descarga em Braga.pdf")
            editor.fill(editor.input_value().replace("16/12/2026", "31/02/2026"))
            confirm.click()
            expect(approve).to_be_disabled()
            editor.fill(editor.input_value().replace("31/02/2026", "15/12/2026") + "\n2 un Referência Ç")
            confirm.click()
            approve.click()
            expect(paired).to_be_enabled()
            negrais.locator("summary").click()
            number.fill("000011")
            expect(paired).to_be_disabled()
            expect(independent).to_be_enabled()
            self.assertIn("De COIMBRA (Guia 000011)", editor.input_value())
            self.assertIn("Referência Ç", editor.input_value())
            confirm.click()
            approve.click()
            with page.expect_download() as joined:
                paired.click()
            self.assertEqual(joined.value.suggested_filename,
                             "20261215 - PACKING LIST - Descarga em Negrais e Logística.pdf")
            self.assertTrue(joined.value.path().read_bytes().startswith(b"%PDF-"))
            context.close()
            browser.close()

    def serve(self, route):
        url = route.request.url
        if url == APP_URL:
            route.fulfill(
                headers=APP_SECURITY, content_type="text/html",
                body='<main></main><script type="module" src="./test-export.mjs"></script>',
            )
            return
        if url == APP_URL + "test-export.mjs":
            route.fulfill(headers=APP_SECURITY, content_type="text/javascript", body=getattr(self, "bootstrap", BOOTSTRAP))
            return
        if url.startswith(APP_URL):
            path = url[len(APP_URL):]
            if path in APP_FILES:
                route.fulfill(headers=APP_SECURITY, content_type=APP_FILES[path], body=(ROOT / path).read_bytes())
                return
        route.abort()


if __name__ == "__main__":
    unittest.main()
