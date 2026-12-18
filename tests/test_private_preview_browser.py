import base64
import hashlib
import json
import re
import unittest
from pathlib import Path
from shutil import which
from subprocess import run
from tempfile import TemporaryDirectory
from time import time
from unicodedata import normalize
from urllib.parse import parse_qs, unquote, urlsplit

from playwright.sync_api import expect, sync_playwright

from test_extraction import PNG, sample_document
from tools.private_preview import SIM_WORKER_ORIGIN, configure_preview
from tools.private_preview_policy import APP_ORIGIN, APP_URL, WORKER_ORIGIN, load_fixture


ROOT = Path(__file__).resolve().parents[1]
CASE = "foto-guia-espessura.png"
SESSION = "session-sintetica-da-pre-visualizacao"
ACCESS_COOKIE = "CF_Authorization=acesso-sintetico"


class PrivatePreviewBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bridge = run(
            [
                "node", "--input-type=module", "-e",
                "import { authBridgeScript } from './worker/auth-bridge.mjs'; process.stdout.write(authBridgeScript);",
            ],
            cwd=ROOT, check=True, capture_output=True, encoding="utf-8",
        ).stdout
        cls.fixture = load_fixture(ROOT, CASE)
        playwright = sync_playwright().start()
        cls.addClassCleanup(playwright.stop)
        # The route backend fulfills requests locally. Any accidental continue()
        # bypasses our stub but can reach only this unavailable loopback proxy.
        cls.browser = playwright.chromium.launch(
            executable_path=which("chromium"),
            proxy={"server": "http://127.0.0.1:1"},
        )
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.context = self.browser.new_context(locale="pt-PT", service_workers="block", offline=True)
        self.addCleanup(self.context.close)
        self.requests = []
        self.french_success = False
        self.backend = []
        self.metrics = []
        self.unexpected = []
        self.context.on("request", lambda request: self.requests.append(request.url))
        self.context.route("**/*", self.route_backend)

    def tearDown(self):
        self.assertEqual(self.unexpected, [])

    def route_backend(self, route):
        request = route.request
        parsed = urlsplit(request.url)
        if f"{parsed.scheme}://{parsed.netloc}" != WORKER_ORIGIN:
            self.unexpected.append((request.method, request.url))
            route.abort()
            return

        method_path = (request.method, parsed.path)
        if method_path == ("GET", "/auth"):
            nonce = parse_qs(parsed.query).get("nonce", [None])[0]
            self.backend.append(("auth", nonce))
            config = {
                "target": APP_ORIGIN,
                "nonce": nonce,
                "token": SESSION,
                "expiresAt": int(time() * 1000) + 15 * 60 * 1000,
            }
            route.fulfill(
                content_type="text/html; charset=utf-8",
                headers={
                    "Set-Cookie": ACCESS_COOKIE + "; Path=/; Secure; HttpOnly; SameSite=Lax",
                    "Referrer-Policy": "no-referrer",
                    "Content-Security-Policy": "default-src 'none'; connect-src 'self'; script-src 'nonce-test'",
                },
                body=f"<p id='status'>Sessão de teste</p><script nonce='test'>({self.bridge})({json.dumps(config)});</script>",
            )
            return
        if method_path == ("POST", "/session-check"):
            self.backend.append(("session", request.frame.url, request.all_headers()))
            route.fulfill(json={"authenticated": True})
            return
        if method_path == ("POST", "/extract"):
            headers = request.all_headers()
            body = request.post_data_buffer
            self.backend.append(("extract", request.frame.url, headers, body))
            name = unquote(headers["x-guide-name"])
            document = sample_document(hashlib.sha256(body).hexdigest(), name)
            document.update(loadingWarehouse="Braga", unloadingWarehouse="Negrais", loadingDate="2026-11-26")
            if self.french_success:
                document["unloadingWarehouse"] = "Paris"
                document["pages"][0]["lines"] = document["pages"][0]["lines"][:1]
                document["totals"] = []
                if self.french_success == "uncertain":
                    document.update(loadingWarehouse="", unloadingWarehouse="")
                    document["pages"][0]["lines"][0].update(quantity=None, issues=[
                        {"field": "quantity", "reason": "illegible", "detail": "Quantidade ilegível."}
                    ])
            route.fulfill(json={"documents": [document]})
            return
        self.unexpected.append(method_path)
        route.abort()

    def open_preview(self, **options):
        configure_preview(self.context, ROOT, record=lambda *metric: self.metrics.append(metric), **options)
        page = self.context.new_page()
        response = page.goto(APP_URL)
        self.assertEqual(response.status, 200)
        self.assertEqual(page.url, APP_URL)
        expect(page.get_by_role("heading", name="Packing List", exact=True, level=1)).to_be_visible()
        expect(page.locator("#private-preview")).to_be_visible()
        return page, response

    def assert_popup_requests_are_same_origin(self):
        for kind, *details in self.backend:
            if kind not in {"session", "extract"}:
                continue
            source, headers = details[:2]
            self.assertTrue(source.startswith(WORKER_ORIGIN + "/auth?"))
            self.assertEqual(headers.get("origin"), WORKER_ORIGIN)
            self.assertEqual(headers.get("authorization"), "Bearer " + SESSION)
            self.assertIn(ACCESS_COOKIE, headers.get("cookie", ""))

    def assert_metric(self, mode, case):
        self.assertEqual(len(self.metrics), 1)
        self.assertEqual(len(self.metrics[0]), 4)
        self.assertEqual(self.metrics[0][:3], (mode, case, 200))
        self.assertIs(type(self.metrics[0][3]), int)
        self.assertGreaterEqual(self.metrics[0][3], 0)

    def assert_no_individual_review(self, page):
        expect(page.locator("#materials, #extraction-review, #apply-review, #continue-manual, #preview, #export")).to_have_count(0)
        expect(page.get_by_text("Acrescentar materiais revistos", exact=True)).to_have_count(0)

    def persisted_download(self, page, button, directory, name):
        with page.expect_download() as saved:
            button.click()
        self.assertEqual(saved.value.suggested_filename, name)
        self.assertIsNone(saved.value.failure())
        path = directory / name
        for _ in range(100):
            if path.is_file() and path.stat().st_size:
                return path
            page.wait_for_timeout(30)
        self.fail(f"O lançador não guardou {name} na pasta de destino")

    def analyze_simulated(self, page, case):
        page.locator("#guides").set_input_files(load_fixture(ROOT, case).file_payload())
        with page.expect_popup() as opened:
            page.locator("#analyze-guides").click()
        popup = opened.value
        popup.wait_for_url(SIM_WORKER_ORIGIN + "/auth?*")
        expect(page.locator(".logistics-document textarea")).to_be_visible()
        expect(page.locator("#private-preview")).to_contain_text(re.compile("simula", re.I))
        self.assert_no_individual_review(page)
        self.assertFalse(self.backend)
        self.assertFalse(any(url.startswith(WORKER_ORIGIN + "/") for url in self.requests))
        self.assert_metric("simulation", case)

    def correct_number(self, card, value):
        # The original synthetic scans do not supply a structured official number.
        number = card.locator(".guide-numbers input")
        expect(number).to_have_value("")
        expect(card.get_by_role("button", name="Aprovar", exact=True)).to_be_disabled()
        number.fill(value)
        card.get_by_role("button", name="Confirmar conferência dos avisos").click()

    def test_default_simulation_uses_local_app_popup_and_no_external_server(self):
        page, response = self.open_preview()
        banner = page.locator("#private-preview")
        expect(banner).to_contain_text(re.compile("simula", re.I))
        policy = response.headers["content-security-policy"]
        self.assertIn("default-src 'none'", policy)
        self.assertIn("connect-src 'self'", policy)
        self.assertIn("script-src 'self'", policy)
        alternate = self.context.new_page()
        alternate.goto(APP_URL + "index.html")
        expect(alternate.locator("#private-preview")).to_contain_text(re.compile("simula", re.I))
        alternate.close()

        violation = page.evaluate("""
            async () => {
                const blocked = new Promise(resolve => {
                    addEventListener('securitypolicyviolation', event => resolve(event.violatedDirective), {once: true});
                    setTimeout(() => resolve(null), 1000);
                });
                await fetch('https://never-allowed.example.test/probe').catch(() => {});
                return blocked;
            }
        """)
        self.assertEqual(violation, "connect-src")

        self.analyze_simulated(page, CASE)

    def test_simulation_preserves_illegible_jpg_quantity(self):
        page, _ = self.open_preview()
        self.analyze_simulated(page, "foto-guia-ilegivel.jpg")
        expect(page.get_by_role("list", name="Avisos · Paris")).to_contain_text("A mancha tapa")
        expect(page.locator(".logistics-document textarea")).to_have_value(re.compile(r"\? palettes"))
        expect(page.get_by_role("button", name="Aprovar", exact=True).last).to_be_disabled()

    def test_pasted_images_removal_drop_review_and_text_paste(self):
        page, _ = self.open_preview()
        expect(page.locator("#upload-target")).to_contain_text("Colar imagem da guia — Ctrl + V")
        # Send the real fixture bytes through the browser's DataTransfer objects.
        # The simulation accepts only the original file hashes.
        def attach(name, drop=False):
            payload = load_fixture(ROOT, name).file_payload()
            return page.evaluate("""({data, name, type, drop}) => {
                const transfer = new DataTransfer();
                const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
                transfer.items.add(new File([bytes], name, {type}));
                const options = {bubbles: true, cancelable: true};
                const event = drop
                  ? new DragEvent('drop', {...options, dataTransfer: transfer})
                  : new ClipboardEvent('paste', {...options, clipboardData: transfer});
                (drop ? document.querySelector('#upload-target') : document.body).dispatchEvent(event);
                return event.defaultPrevented;
            }""", {"name": name, "type": payload["mimeType"], "drop": drop,
                   "data": base64.b64encode(payload["buffer"]).decode("ascii")})

        self.assertTrue(attach("foto-guia-ilegivel.jpg"))
        self.assertTrue(attach(CASE))
        page.get_by_role("button", name="Remover Guia-001.jpg").click()
        self.assertTrue(attach(CASE))
        self.assertTrue(attach("guia-duas-paginas.pdf", drop=True))
        expect(page.locator("#file-list .file-name")).to_have_text([
            "Guia-002.png", "Guia-003.png", "guia-duas-paginas.pdf",
        ])
        self.assertFalse(any(url.startswith(SIM_WORKER_ORIGIN) for url in self.requests))
        with page.expect_popup() as popup:
            page.locator("#analyze-guides").click()
        expect(page.locator(".logistics-document")).to_have_count(2)
        if not popup.value.is_closed():
            popup.value.wait_for_event("close", timeout=5000)
        self.assertEqual([metric[1] for metric in self.metrics], [CASE, "guia-duas-paginas.pdf"])
        editor = page.locator(".logistics-document textarea").first
        page.on("dialog", lambda dialog: dialog.accept())
        self.correct_number(page.locator(".logistics-document").first, "000120")
        expect(editor).to_have_value(re.compile(r"De BRAGA \(Guia 000120\)\s+Para Loulé:"))
        self.assertTrue(editor.evaluate("""el => {
            const data = new DataTransfer();
            data.setData('text/plain', 'Texto para conferência');
            data.items.add(new File(['x'], 'image.png', {type:'image/png'}));
            return el.dispatchEvent(new ClipboardEvent('paste',
                {clipboardData:data, bubbles:true, cancelable:true}));
        }"""))
        expect(page.locator("#file-list li")).to_have_count(3)
        original = editor.input_value()
        editor.fill(original.replace("De BRAGA", ""))
        expect(page.locator(".logistics-document").first.get_by_role("button", name="Aprovar")).to_be_disabled()
        editor.fill(original)
        page.locator(".logistics-document").first.get_by_role("button", name="Confirmar conferência dos avisos").click()
        expect(page.locator(".logistics-document").first.get_by_role("button", name="Aprovar")).to_be_enabled()
        page.set_viewport_size({"width": 390, "height": 844})
        self.assertFalse(attach(CASE))
        expect(page.locator("#file-list li")).to_have_count(3)

    def test_simulation_preserves_two_pdf_pages(self):
        page, _ = self.open_preview()
        self.analyze_simulated(page, "guia-duas-paginas.pdf")
        expect(page.locator(".logistics-document textarea")).to_have_value(
            re.compile(r"Quartzito Aurora Teste 20 mm Satinado[\s\S]*Ladrilho Íris Teste 10 mm Mate[\s\S]*8 caballetes de hierro")
        )

    def test_desktop_separates_unloading_sites_and_requires_reapproval_after_edit(self):
        page, _ = self.open_preview()
        self.assert_no_individual_review(page)
        page.locator("#guides").set_input_files([
            load_fixture(ROOT, name).file_payload() for name in (CASE, "guia-duas-paginas.pdf")
        ])
        page.locator("#analyze-guides").click()
        cards = page.locator(".logistics-document")
        expect(cards).to_have_count(2)
        self.assert_no_individual_review(page)
        expect(cards.nth(0)).to_contain_text("Descarga em Negrais")
        expect(cards.nth(1)).to_contain_text("Descarga en Santiago")
        first = cards.first
        page.on("dialog", lambda dialog: dialog.accept())
        self.correct_number(first, "000026")
        approve = first.get_by_role("button", name="Aprovar", exact=True)
        download = first.get_by_role("button", name="Descarregar PDF")
        expect(download).to_be_disabled()
        approve.click()
        expect(download).to_be_enabled()
        editor = first.locator("textarea")
        expect(editor).to_have_attribute("spellcheck", "false")
        initial_height = editor.bounding_box()["height"]
        editor.fill(editor.input_value() + "\n85 ? conferir")
        expect(approve).to_be_disabled()
        expect(first.locator(".load-summary")).to_contain_text("Totais por confirmar")
        editor.fill(editor.input_value().split("\n85 ? conferir")[0])
        approved_line = "1 ch Conferência — ação | ¡Atención! Envío | Œuvre\u202f: déjà."
        editor.fill(editor.input_value() + "\n".join(["", *[approved_line] * 85]))
        self.assertGreater(editor.bounding_box()["height"], initial_height)
        expect(download).to_be_disabled()
        first.get_by_role("button", name="Confirmar conferência dos avisos").click()
        approve.click()
        with page.expect_download() as saved:
            download.click()
        self.assertTrue(saved.value.path().read_bytes().startswith(b"%PDF"))
        if which("pdftotext"):
            # Raw extraction drops the narrow no-break space before French
            # punctuation in recent Poppler versions. Check rendered spacing.
            extracted = run(
                ["pdftotext", "-layout", str(saved.value.path()), "-"],
                check=True, capture_output=True, encoding="utf-8",
            ).stdout
            expected = normalize("NFC", approved_line).replace("\u202f", " ")
            actual = normalize("NFC", extracted).replace("\u202f", " ")
            self.assertEqual(actual.count(expected), 85)

    def test_three_discharges_approve_correct_and_save_independently(self):
        from tools.private_preview import persist_downloads

        page, _ = self.open_preview()
        directory = Path(self.enterContext(TemporaryDirectory()))
        persist_downloads(page, directory)
        page.on("dialog", lambda dialog: dialog.accept())
        names = (CASE, "guia-duas-paginas.pdf", "foto-guia-ilegivel.jpg")
        page.locator("#guides").set_input_files([load_fixture(ROOT, name).file_payload() for name in names])
        page.locator("#analyze-guides").click()
        cards = page.locator(".logistics-document")
        expect(cards).to_have_count(3)
        negrais, santiago, paris = [cards.filter(has_text=place) for place in (
            "Descarga em Negrais", "Descarga en Santiago", "Descarga em Paris",
        )]
        notices = ".logistics-document-notices"
        expect(negrais.locator(notices)).to_contain_text("Número de guia por confirmar")
        expect(santiago.locator(notices)).to_contain_text("Número de guia por confirmar")
        self.correct_number(negrais, "00001")
        self.correct_number(santiago, "00002")
        paris.locator(".guide-numbers input").fill("00003")
        expect(paris.locator(notices)).to_contain_text("A mancha tapa")
        expect(paris.get_by_role("button", name="Aprovar", exact=True)).to_be_disabled()

        saved_paths = []
        for card, suffix in ((negrais, "em Negrais"), (santiago, "en Santiago")):
            card.get_by_role("button", name="Aprovar", exact=True).click()
            saved_paths.append(self.persisted_download(
                page, card.get_by_role("button", name="Descarregar PDF"), directory,
                f"20261126 - PACKING LIST - Descarga {suffix}.pdf",
            ))

        # Confirming while the quantity is unresolved must still block this discharge.
        paris.get_by_role("button", name="Confirmar conferência dos avisos").click()
        expect(paris.get_by_role("button", name="Aprovar", exact=True)).to_be_disabled()
        editor = paris.locator("textarea")
        original = editor.input_value()
        self.assertIn("? palettes", original)
        editor.fill(original.replace("? palettes", "2 palettes"))
        expect(paris.get_by_role("button", name="Aprovar", exact=True)).to_be_disabled()
        for other in (negrais, santiago):
            expect(other.get_by_role("button", name="Descarregar PDF")).to_be_enabled()
        paris.get_by_role("button", name="Confirmar conferência dos avisos").click()
        paris.get_by_role("button", name="Aprovar", exact=True).click()
        saved_paths.append(self.persisted_download(
            page, paris.get_by_role("button", name="Descarregar PDF"), directory,
            "20261126 - PACKING LIST - Descarga em Paris.pdf",
        ))

        # A new guide whose discharge is unknown blocks even the prior approved exports.
        page.locator("#guides").set_input_files(load_fixture(ROOT, CASE).file_payload())
        expect(page.locator(".logistics-global-notices")).to_contain_text("descarga ainda desconhecida")
        for card in (negrais, santiago, paris):
            expect(card.get_by_role("button", name="Descarregar PDF")).to_be_disabled()
        page.get_by_role("button", name="Remover " + CASE, exact=True).last.click()
        for card in (negrais, santiago, paris):
            expect(card.get_by_role("button", name="Descarregar PDF")).to_be_enabled()

        self.context.close()
        for path, place in zip(saved_paths, ("Negrais", "Santiago", "Paris")):
            self.assertEqual(path.suffix, ".pdf")
            self.assertTrue(path.read_bytes().startswith(b"%PDF-"))
            if which("pdftotext"):
                text = run(["pdftotext", "-raw", str(path), "-"], check=True, capture_output=True, encoding="utf-8").stdout
                self.assertIn(place, text)
                if place == "Paris":
                    self.assertIn("2 palettes", text)
                    self.assertNotIn("? palettes", text)

    def test_mobile_preserves_french_route_and_blocks_unresolved_source(self):
        page, _ = self.open_preview()
        page.set_viewport_size({"width": 390, "height": 844})
        self.assert_no_individual_review(page)
        expect(page.locator(".route-section h2")).to_have_text("Ordem de descarga:")
        page.locator('[data-destination="Thionville"]').click()
        page.locator('[data-destination="Paris"]').click()
        expect(page.locator("#route-text")).to_have_text("Thionville → Paris")
        page.get_by_text("Continuar para as guias", exact=False).click()
        page.locator("#guides").set_input_files(load_fixture(ROOT, "foto-guia-ilegivel.jpg").file_payload())
        page.locator("#analyze-guides").click()
        expect(page.locator(".phone-review textarea")).to_have_value(re.compile("Bonjour"))
        self.assert_no_individual_review(page)
        expect(page.get_by_role("button", name="Aprovar lista")).to_be_disabled()
        expect(page.locator(".phone-buttons a")).not_to_have_attribute("href", re.compile("mailto:"))

    def test_mobile_approval_prepares_fixed_recipient_email(self):
        from urllib.parse import parse_qs, urlsplit

        self.french_success = True
        page, _ = self.open_preview(mode="live", case=CASE)
        page.set_viewport_size({"width": 390, "height": 844})
        page.locator('[data-destination="Paris"]').click()
        page.get_by_text("Continuar para as guias", exact=False).click()
        page.locator("#guides").set_input_files(self.fixture.file_payload())
        page.locator("#analyze-guides").click()
        editor = page.locator(".phone-review textarea")
        expect(editor).to_have_value(re.compile("Bonjour"))
        self.assertNotIn("x-guide-layout", next(entry[2] for entry in self.backend if entry[0] == "extract"))
        email = page.locator(".phone-buttons a")
        expect(email).to_be_hidden()
        expected = editor.input_value() + "\nÉvora & aço + 100%"
        editor.fill(expected)
        page.get_by_role("button", name="Aprovar lista").click()
        expect(email).to_be_visible()
        url = urlsplit(email.get_attribute("href"))
        self.assertEqual((url.scheme, url.path), ("mailto", "mralo@granitrans.pt"))
        fields = parse_qs(url.query)
        self.assertEqual(set(fields), {"subject", "body"})
        self.assertEqual(fields["body"][0].splitlines(), expected.splitlines())
        page.get_by_role("button", name="Voltar", exact=True).click()
        editor.fill(expected + "!")
        expect(email).to_be_hidden()
        self.assertIsNone(email.get_attribute("href"))

    def test_mobile_corrects_unassigned_sheet_and_recovers_long_body_without_resubmitting(self):
        self.french_success = "uncertain"
        page, _ = self.open_preview(mode="live", case=CASE)
        page.set_viewport_size({"width": 375, "height": 812})
        page.locator('[data-destination="Paris"]').click()
        page.get_by_text("Continuar para as guias", exact=False).click()
        page.locator("#guides").set_input_files(self.fixture.file_payload())
        expect(page.locator("#file-list li")).to_have_count(1)
        page.locator("#analyze-guides").evaluate("el => el.click()")
        self.assertEqual(self.backend, [])
        page.locator("#analyze-guides").click()
        editor = page.locator(".phone-review textarea")
        expect(editor).to_be_visible()
        approve = page.get_by_role("button", name="Aprovar lista")
        expect(approve).to_be_disabled()
        panel = page.locator(".phone-adjustments")
        panel.locator(":scope > summary").click()
        panel.get_by_label("Armazém de carga").select_option("Braga")
        panel.get_by_label("Descarga física").select_option("Paris")
        panel.locator("fieldset summary").click()
        panel.get_by_label("Quantidade").fill("3")
        panel.get_by_text("Aplicar correções").click()
        expect(editor).to_have_value(re.compile("3 Chapas"))
        expect(approve).to_be_disabled()
        draft = editor.input_value() + "\n" + "Évora & aço + 100% #1 · l'été\n" * 250
        editor.fill(draft)
        page.locator(".phone-confirm input").check()
        approve.click()
        email = page.locator(".phone-buttons a")
        expect(email).to_be_visible()
        url = urlsplit(email.get_attribute("href"))
        self.assertEqual((url.scheme, url.path), ("mailto", "mralo@granitrans.pt"))
        self.assertEqual(set(parse_qs(url.query)), {"subject"})
        # The clipboard and the native email client are isolated from the test.
        page.evaluate("""() => {
            Object.defineProperty(navigator,'clipboard',{value:{writeText:async text => window.copyTest=text}});
            document.addEventListener('click',e=>e.preventDefault(),true);
        }""")
        page.get_by_role("button", name="Copiar texto").click()
        self.assertEqual(page.evaluate("window.copyTest"), draft)
        self.assertEqual([x[0] for x in self.backend], ["auth", "session", "extract"])

    def test_desktop_auth_only_closes_immediately_after_session_confirmation(self):
        page, _ = self.open_preview(mode="auth")
        with page.expect_popup() as opened:
            page.locator("#private-preview-login").click()
        expect(page.locator("#private-preview-status")).to_contain_text("Identidade e sessão verificadas")
        if not opened.value.is_closed():
            opened.value.wait_for_event("close", timeout=5000)
        self.assertEqual([request[0] for request in self.backend], ["auth", "session"])
        self.assert_popup_requests_are_same_origin()

    def test_auth_mode_checks_session_and_blocks_extract_even_from_popup(self):
        page, _ = self.open_preview(mode="auth")
        page.set_viewport_size({"width": 390, "height": 844})
        expect(page.locator("#private-preview")).to_contain_text(re.compile("autentica", re.I))
        expect(page.locator("#analysis-actions")).to_be_hidden()
        with page.expect_popup() as opened:
            page.locator("#private-preview-login").click()
        popup = opened.value
        popup.wait_for_url(WORKER_ORIGIN + "/auth?*")
        expect(page.locator("#private-preview-status")).to_contain_text(
            re.compile("confirmad|verificad|conclu", re.I)
        )
        self.assertEqual([request[0] for request in self.backend], ["auth", "session"])
        blocked = popup.evaluate("""
            async ({ token, name, bytes }) => {
                try {
                    return !(await fetch('/extract', {
                        method: 'POST',
                        referrerPolicy: 'origin',
                        headers: {
                            'Authorization': 'Bearer ' + token,
                            'Content-Type': 'image/png',
                            'X-Guide-Name': encodeURIComponent(name),
                            'X-Guide-Request': crypto.randomUUID(),
                        },
                        body: new Uint8Array(bytes),
                    })).ok;
                } catch {
                    return true;
                }
            }
        """, {"token": SESSION, "name": CASE, "bytes": list(self.fixture.body)})
        self.assertTrue(blocked)
        self.assertEqual([request[0] for request in self.backend], ["auth", "session"])
        self.assertFalse(self.metrics)
        self.assert_popup_requests_are_same_origin()

    def test_live_mode_only_forwards_one_copy_of_exact_selected_fixture(self):
        page, _ = self.open_preview(mode="live", case=CASE)
        expect(page.locator("#private-preview")).to_contain_text(re.compile("sintétic", re.I))
        expect(page.locator("#private-preview")).to_contain_text(CASE)
        good = self.fixture.file_payload()
        tampered = {**good, "buffer": self.fixture.body[:-1] + bytes([self.fixture.body[-1] ^ 1])}
        unlisted = {"name": "guia-fora-da-lista.png", "mimeType": "image/png", "buffer": PNG}
        other_case = load_fixture(ROOT, "foto-guia-ilegivel.jpg").file_payload()
        page.locator("#guides").set_input_files([unlisted, tampered, other_case, good])
        with page.expect_popup() as opened:
            page.locator("#analyze-guides").click()
        popup = opened.value
        popup.wait_for_url(WORKER_ORIGIN + "/auth?*")
        expect(page.locator(".logistics-document")).to_have_count(1)
        expect(page.locator(".logistics-global-notices")).to_contain_text("guias por analisar")
        expect(page.locator(".logistics-document").get_by_role("button", name="Aprovar", exact=True)).to_be_disabled()
        uploads = [record for record in self.backend if record[0] == "extract"]
        self.assertEqual(len(uploads), 1)
        _, _, headers, body = uploads[0]
        self.assertEqual(headers.get("x-guide-layout"), "desktop")
        self.assertEqual(body, self.fixture.body)
        self.assertEqual(unquote(headers["x-guide-name"]), CASE)

        popup.close()
        page.reload()
        page.locator("#guides").set_input_files(good)
        page.locator("#analyze-guides").click()
        expect(page.locator("#analysis-status")).to_contain_text("1 falha")
        expect(page.locator("#file-list .file-failure")).to_contain_text(
            re.compile(r"Não foi possível|Leitura não confirmada"))
        expect(page.locator("#file-list .retry-entry")).to_have_count(0)
        expect(page.locator(".logistics-document")).to_have_count(0)
        self.assertEqual(len([record for record in self.backend if record[0] == "extract"]), 1)
        self.assert_metric("live", CASE)
        self.assert_popup_requests_are_same_origin()
