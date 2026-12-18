"""Second trial. Real desktop, popup and messages. All routes are offline, including the mock Worker."""
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
from shutil import which
import subprocess
import unittest
from urllib.parse import urlparse

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from tools.camera_preview import TRIAL_APP as APP_ORIGIN, TRIAL_EXTRACTION as WORKER_ORIGIN, TRIAL_SIGNAL, resources

TRIAL_APP = "https://app.example.test"
TRIAL_EXTRACTION = "https://read.example.test"

ROOT = Path(__file__).resolve().parents[1]
MIME = {".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css",
        ".html": "text/html", ".png": "image/png", ".svg": "image/svg+xml",
        ".webmanifest": "application/manifest+json", ".ttf": "font/ttf"}


def photo(number):
    data = BytesIO()
    Image.new("RGB", (240 + number, 320), (number * 30, 0, 0)).save(data, format="JPEG")
    return {"name": f"privado-{number}.jpg", "mimeType": "image/jpeg", "buffer": data.getvalue()}


class TrialMetrics(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        assets = resources(lambda name: (ROOT / name).read_bytes(), TRIAL_SIGNAL, mode="full")
        cls.headers = dict(line.strip().split(": ", 1) for line in assets.pop("_headers").decode().splitlines()[1:])
        assets["extraction-config.mjs"] = (assets["extraction-config.mjs"]
                                           .replace(APP_ORIGIN.encode(), TRIAL_APP.encode())
                                           .replace(WORKER_ORIGIN.encode(), TRIAL_EXTRACTION.encode()))
        cls.assets = assets
        cls.bridge = subprocess.check_output([
            "node", "--input-type=module", "-e",
            "import {authBridgeScript} from './worker/auth-bridge.mjs'; process.stdout.write(authBridgeScript);",
        ], cwd=ROOT, encoding="utf-8")
        cls.photos = [photo(n) for n in (1, 2, 3)]
        runner = sync_playwright().start()
        cls.addClassCleanup(runner.stop)
        proxy = {"server": "http://127.0.0.1:1"}
        cls.firefox = os.getenv("GRANITRANS_TRIAL_BROWSER") == "firefox"
        if cls.firefox:
            cls.browser = runner.firefox.launch(proxy=proxy)
        else:
            cls.browser = runner.chromium.launch(executable_path=os.getenv("CHROMIUM") or which("chromium"),
                                                 proxy=proxy, chromium_sandbox=os.name == "nt")
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.errors, self.calls, self.hold = [], [], []
        self.reject_session = self.reject_provider = False
        # Firefox aborts before the mock route in offline mode. The inert
        # loopback proxy, .test origins and catch-all route isolate both engines.
        context = self.browser.new_context(offline=not self.firefox, service_workers="block", locale="pt-PT",
                                           viewport={"width": 1440, "height": 960})
        self.addCleanup(context.close)
        context.route("**/*", self.serve)
        self.page = context.new_page()
        self.page.on("pageerror", lambda e: self.errors.append(e.message))
        self.page.goto(TRIAL_APP + "/")
        self.add = self.page.locator("#guides").set_input_files
        self.compare = self.page.locator("#trial-compare")
        self.start = self.page.locator("#analyze-guides")
        self.save = self.page.locator("#trial-save-metrics")

    def serve(self, route):
        url = urlparse(route.request.url)
        origin = f"{url.scheme}://{url.netloc}"
        name = url.path.removeprefix("/") or "index.html"
        if origin == TRIAL_APP and route.request.method == "GET" and name in self.assets:
            return route.fulfill(status=200, headers=self.headers,
                                 content_type=MIME.get(Path(name).suffix, "application/octet-stream"),
                                 body=self.assets[name])
        if origin == TRIAL_EXTRACTION:
            if name == "auth":
                return route.fulfill(content_type="text/html", body=(
                    '<p id="status"></p><script>' + self.bridge +
                    ';startAuthBridge({target:' + json.dumps(TRIAL_APP) +
                    ',nonce:new URLSearchParams(location.search).get("nonce"),token:"mock",expiresAt:Date.now()+120000})</script>'))
            if name == "session-check":
                if self.reject_session:
                    return route.fulfill(status=503, json={"error": "privado",
                                         "diagnosticCode": "extraction_key_format", "headers": "privado"})
                return route.fulfill(json={"authenticated": True, "trial": True})
            if name == "extract":
                self.calls.append(route.request.headers["x-guide-trial"])
                self.hold.append(route)
                if len(self.hold) == self.expected:
                    while self.hold:
                        self.respond(self.hold.pop())
                return
        self.errors.append("Unexpected request")
        route.abort()

    def respond(self, route):
        number = next(i for i, photo in enumerate(self.photos, 1) if route.request.post_data_buffer == photo["buffer"])
        metrics = {"workerMs": 12, "receiveMs": 1, "readMs": 2, "authMs": 2, "prepareMs": 1, "quotaMs": 1,
                   "phase": "upstream", "private": "privado", "providerRoundTripMs": 5,
                   "providerProcessingMs": 3, "responseValidationMs": 1}
        if self.reject_provider:
            code = ("extraction_rejected", "extraction_authentication", "extraction_invalid_key")[number-1]
            metrics.update(providerStatus=401, inputTokens="privado", outputTokens=-1)
            return route.fulfill(status=502, json={"trialMetrics": metrics, "diagnosticCode": code,
                                 "code": "privado", "error": "privado", "headers": "privado",
                                 "documents": [{"name": "privado"}], "trialUpstreamMs": 80})
        if number == 2:
            return route.fulfill(status=504, json={"trialMetrics": metrics, "diagnosticCode": "extraction_timeout",
                                                    "error": "Tempo excedido."})
        line = {"quantity": "3", "unit": "ch", "description": "Teste privado", "issues": []}
        doc = {"id": sha256(route.request.post_data_buffer).hexdigest(),
               "name": self.photos[number-1]["name"], "guideNumber": f"GT-00{number}",
               "loadingWarehouse": "Braga", "unloadingWarehouse": "Mealhada", "loadingDate": "2027-01-19",
               "totals": [], "issues": [], "pages": [{"page": 1, "lines": [line] * number, "issues": [], "totals": []}]}
        metrics.update(inputTokens=number, outputTokens=13, reasoningTokens=7, cachedTokens=0)
        route.fulfill(json={"trialMetrics": metrics, "trialUpstreamMs": 6, "documents": [doc]})

    def report(self):
        expect(self.save).to_be_visible(timeout=8000)
        self.page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))")
        with self.page.expect_download() as downloaded:
            self.save.click()
        raw = downloaded.value.path().read_text(encoding="utf-8")
        self.assertNotRegex(raw, r"privado|mock|GT-00|Braga|Mealhada|[a-f0-9]{64}|\.jpg|https?:")
        return json.loads(raw)["batches"]

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def capture_replies(self):
        self.page.evaluate("""() => {
            window.replies = [];
            window.addEventListener('message', e => {
                if (['granitrans:result','granitrans:auth-error'].includes(e.data?.type)) {
                    window.replies.push(e.data);
                }
            });
        }""")

    def test_three_provider_rejections_keep_http_codes_without_relaying_sensitive_content(self):
        self.capture_replies()
        self.add(self.photos)
        self.compare.check()
        self.reject_provider = True
        self.expected = 3
        self.start.click()
        report, = self.report()
        self.assertEqual((report["peakRequests"], report["failures"]), (3, 3))
        self.assertIsNone(report["meanCompletedRequestMs"])
        self.assertEqual(self.calls, ["2-compare"] * 3)
        replies = self.page.evaluate("window.replies")
        self.assertEqual(len(replies), 3)
        self.assertNotIn("privado", json.dumps(replies))
        for reply in replies:
            self.assertEqual(set(reply["result"]), {"trialMetrics", "diagnosticCode", "trialUpstreamMs"})
        for i, row in enumerate(report["photos"]):
            code = "extraction_authentication" if i < 2 else "extraction_invalid_key"
            self.assertEqual(row["diagnosticCode"], code)
            self.assertEqual((row["status"], row["providerStatus"]), (502, 401))
            self.assertEqual((row["phase"], row["attempt"]), ("upstream", "reserved"))
            self.assertEqual(row["upstreamMs"], 80)
            self.assertIsNone(row["inputTokens"])
            self.assertIsNone(row["outputTokens"])
            self.assertNotIn("code", row)
            detail = self.page.locator(".file-diagnostic").nth(i)
            detail.locator("summary").click()
            for value in (code, "Worker HTTP 502", "Fornecedor HTTP 401", "upstream", "reserved"):
                expect(detail).to_contain_text(value)
        expect(self.page.locator(".file-failure").first).to_contain_text("autenticação do serviço de leitura")
        expect(self.page.locator(".file-failure").last).to_contain_text("chave do ensaio é inválida")
        self.assertTrue(all("privado" not in msg for msg in self.page.locator(".file-failure").all_text_contents()))
        expect(self.page.locator(".retry-entry")).to_have_count(0)
        self.start.click()
        expect(self.page.locator("#analysis-status")).to_contain_text("Não foi feito outro pedido")
        self.assertEqual(self.calls, ["2-compare"] * 3)

    def test_bad_key_format_during_login_never_sends_an_attachment(self):
        self.capture_replies()
        self.reject_session = True
        self.add(self.photos[0])
        self.start.click()
        report, = self.report()
        self.assertEqual(self.calls, [])
        self.assertEqual((report["failures"], report["peakRequests"]), (1, 0))
        row, = report["photos"]
        self.assertEqual((row["status"], row["providerStatus"]), (503, None))
        self.assertEqual((row["diagnosticCode"], row["attempt"]), ("extraction_key_format", "not_sent"))
        self.assertIsNone(row["requestMs"])
        reply, = self.page.evaluate("window.replies")
        self.assertEqual(set(reply), {"type", "status", "nonce", "diagnosticCode"})
        expect(self.page.locator(".file-failure")).to_contain_text("formato inválido")
        expect(self.page.locator(".file-failure")).not_to_contain_text("privado")

    def test_low_requires_exact_files_catalogue_and_deliberate_click(self):
        self.photos = [dict(p, name=f"{i:03}.jpeg") for i, p in enumerate(self.photos, 1)]
        def token(p):
            return sha256(("low:" + p["name"] + ":" + sha256(p["buffer"]).hexdigest()).encode()).hexdigest()
        manifest = {p["name"]: token(p) for p in self.photos}
        self.assets = dict(self.assets)
        self.assets["extraction-config.mjs"] += ("\nexport const lowTrial=" + json.dumps(manifest) + ";").encode()
        self.page.reload()
        self.page.locator("#catalog-settings").click()
        rows = "Cod.Codigo,Nome.0\n" + "".join(f"T{i},Demo {i}\n" for i in range(10375))
        self.page.locator("#catalog-file").set_input_files({
            "name": "Teste.csv", "mimeType": "text/csv", "buffer": rows.encode(),
        })
        self.page.locator("#catalog-accept").click()
        expect(self.page.locator("#catalog-message")).to_have_text("Importação concluída.")
        self.page.locator("#catalog-close").click()
        self.add(self.photos)
        self.start.click()
        self.assertEqual(self.calls, [])
        self.compare.check()
        self.expected = 3
        self.start.evaluate("el => el.click()")
        self.assertFalse(self.calls)
        self.start.click()
        batch, = self.report()
        self.assertEqual(self.calls, ["4-low"] * 3)
        self.assertEqual((batch["effort"],batch["completed"],batch["peakRequests"]), ("low",2,3))
        self.assertEqual(batch["photos"][0]["nonReasoningTokens"], 6)
        with self.page.expect_download() as downloaded:
            self.page.get_by_text("Guardar conferência privada", exact=False).click()
        data = json.loads(downloaded.value.path().read_text(encoding="utf-8"))
        self.assertEqual(len(data["documents"]), 2)
        self.assertIn("catalog", data)
        self.assertNotIn("Demo 10374", str(data))

    def test_paid_comparison_needs_fresh_consent_and_real_click(self):
        expect(self.compare).not_to_be_checked()
        expect(self.save).to_be_hidden()
        self.add(self.photos[:2])
        self.compare.check()
        self.add(self.photos[2])
        expect(self.compare).not_to_be_checked()
        self.compare.check()
        self.expected = 3
        self.start.evaluate("el => el.click()")
        expect(self.page.locator("#analysis-timer")).to_be_hidden()
        self.assertFalse(self.calls)
        self.start.click()
        batch, = self.report()
        expect(self.compare).not_to_be_checked()
        self.assertEqual(self.calls, ["2-compare"] * 3)
        self.assertEqual(batch["trialRound"], "2-compare")
        self.assertEqual((batch["peakRequests"], batch["failures"]), (3, 1))
        self.assertGreaterEqual(batch["batchMs"], batch["firstResultReadyMs"])
        self.assertGreaterEqual(batch["firstResultVisibleMs"], batch["firstResultReadyMs"])
        self.assertGreater(batch["loginMs"], 0)
        first, failure, last = batch["photos"]
        self.assertEqual([first["lines"], failure["outcome"], last["lines"]], [1, "failed", 3])
        self.assertEqual([first["width"], failure["width"], last["width"]], [241, 242, 243])
        self.assertEqual([first["inputTokens"], failure["inputTokens"], last["inputTokens"]], [1, None, 3])
        self.assertEqual([first[k] for k in ("outputTokens", "reasoningTokens", "cachedTokens")], [13, 7, 0])
        self.assertEqual(failure["status"], 504)
        self.assertAlmostEqual(batch["meanCompletedRequestMs"], (first["requestMs"] + last["requestMs"]) / 2)
        for key in ("bytes", "height", "validationMs", "preparationMs", "uploadEstimateMs", "authMs", "responseValidationMs",
                    "providerRoundTripMs", "providerProcessingMs", "catalogMs", "groupingMs", "displayMs", "elapsedMs"):
            self.assertGreaterEqual(first[key], 0, key)
        self.assertIsNone(first["transferMs"])
        self.start.click()
        expect(self.page.locator("#analysis-status")).to_contain_text("reutilizado")
        self.assertEqual(self.calls, ["2-compare"] * 3)
        self.assertEqual(len(self.report()), 1)

    def test_new_only_duplicate_and_pdf(self):
        self.add({"name": "teste.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.6 test"})
        self.start.click()
        expect(self.page.locator("#analysis-status")).to_contain_text("só aceita fotografias")
        self.page.locator("#file-list .remove-button").click()
        self.add([self.photos[0], dict(self.photos[0], name="copia.jpg")])
        self.expected = 1
        self.compare.evaluate("el => el.click()")
        expect(self.compare).not_to_be_checked()
        self.compare.evaluate("el => el.checked = true")
        self.start.click()
        batch, = self.report()
        self.assertEqual(self.calls, ["2"])
        self.assertEqual([r["outcome"] for r in batch["photos"]], ["completed", "duplicate"])
        self.assertEqual(batch["peakRequests"], 1)
        self.assertGreaterEqual(batch["firstResultVisibleMs"], batch["firstResultReadyMs"])

    def test_renamed_pdf_never_reaches_extraction(self):
        self.add({"name": "teste.jpg", "mimeType": "image/jpeg", "buffer": b"%PDF-1.6 test"})
        self.expected = 1
        self.start.click()
        batch, = self.report()
        self.assertEqual(self.calls, [])
        self.assertEqual((batch["peakRequests"], batch["failures"]), (0, 1))
        self.assertIsNone(batch["meanCompletedRequestMs"])
        self.assertIsNone(batch["firstResultVisibleMs"])
        self.assertIsNone(batch["photos"][0]["requestMs"])

    def test_controls_absent_from_private_review_and_hidden_on_phone(self):
        self.page.set_viewport_size({"width": 390, "height": 844})
        expect(self.compare).to_be_hidden()
        self.page.goto(TRIAL_APP + "/index.html#conferencia")
        expect(self.compare).to_have_count(0)
        expect(self.save).to_have_count(0)
        self.assertFalse(self.calls)
