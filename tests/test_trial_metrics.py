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

from tools.camera_preview import TRIAL_APP, TRIAL_EXTRACTION, TRIAL_SIGNAL, resources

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
        cls.assets = assets
        cls.bridge = subprocess.check_output([
            "node", "--input-type=module", "-e",
            "import {authBridgeScript} from './worker/auth-bridge.mjs'; process.stdout.write(authBridgeScript);",
        ], cwd=ROOT, encoding="utf-8")
        cls.photos = [photo(n) for n in (1, 2, 3)]
        runner = sync_playwright().start()
        cls.addClassCleanup(runner.stop)
        cls.browser = runner.chromium.launch(executable_path=os.getenv("CHROMIUM") or which("chromium"),
                                             proxy={"server": "http://127.0.0.1:1"}, chromium_sandbox=os.name == "nt")
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.errors, self.calls, self.hold = [], [], []
        context = self.browser.new_context(offline=True, service_workers="block", locale="pt-PT",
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
