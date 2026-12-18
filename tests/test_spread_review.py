"""Manual transcription with the original on screen. Offline, synthetic JPEGs and PDFs."""
from hashlib import sha256
import os
from pathlib import Path
from shutil import which
import unittest

from playwright.sync_api import expect, sync_playwright
from tools.private_preview import APP_FILES, APP_SECURITY, SCRIPT
if __package__:
    from .test_guide_preview import attachment, sheet
else:
    from test_guide_preview import attachment, sheet

ROOT = Path(__file__).resolve().parents[1]
APP = "https://spread-review.example.test/"
HTML = """
<link rel="stylesheet" href="./styles.css">
<input type="file" id="original">
<ul id="file-list"><li></li></ul>
<script type="module" src="./setup.mjs"></script>
"""
# Reproduce the recovered manual proposal without an extraction client or real session.
SETUP = """
import { createDesktopFiles } from './desktop-files.mjs';
const state = {guides: [], completedGuides: new Map()};
const item = document.querySelector('li');
const logistics = {
  status: () => window.confirmed,
  receive: ([entry]) => { window.confirmed = entry.document; },
};
function redraw() {
  const name = document.createElement('span');
  name.className = 'file-name';
  name.textContent = state.guides[0].name;
  item.replaceChildren(name);
  files.decorate(item, state.guides[0]);
}
const files = createDesktopFiles({state, logistics, redraw, reviewing: true});
document.querySelector('#original').onchange = event => {
  state.guides = [...event.target.files];
  files.put(state.guides, {phase:'failed', proposal: {
    loadingWarehouse:'Negrais', unloadingWarehouse:'Braga', guideNumber:'GT 0042',
    loadingDate:'2026-12-16', text:'2 ch Alba polida',
  }});
  redraw();
};
window.digest = async () => {
  const bytes = await state.guides[0].arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
};
"""


class SpreadReviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        runner = sync_playwright().start()
        cls.addClassCleanup(runner.stop)
        cls.browser = runner.chromium.launch(
            executable_path=os.getenv("CHROMIUM") or which("chromium"), chromium_sandbox=os.name == "nt",
            proxy={"server": "http://127.0.0.1:1"},
        )
        cls.addClassCleanup(cls.browser.close)
        cls.photo = attachment("Ensaio.jpg", "JPEG", sheet(42), quality=95)
        cls.pdf = attachment("Ensaio.pdf", "PDF", sheet(42, 1, 2), resolution=144,
                             save_all=True, append_images=[sheet(42, 2, 2)])

    def serve(self, route):
        url = route.request.url
        if url.startswith(APP) and route.request.method == "GET":
            name = url[len(APP):]
            if name in ("", "setup.mjs"):
                return route.fulfill(headers=APP_SECURITY, content_type=SCRIPT if name else "text/html",
                                     body=SETUP if name else HTML)
            if name in APP_FILES:
                return route.fulfill(headers=APP_SECURITY, content_type=APP_FILES[name],
                                     body=(ROOT / name).read_bytes())
        self.errors.append(url)
        route.abort()

    def setUp(self):
        context = self.browser.new_context(offline=True, locale="pt-PT", service_workers="block",
                                           viewport={"width": 1440, "height": 900})
        self.addCleanup(context.close)
        self.errors = []
        context.route("**/*", self.serve)
        self.page = context.new_page()
        self.page.on("pageerror", lambda error: self.errors.append(error.message))
        self.page.goto(APP)
        self.entry = self.page.locator(".manual-entry")
        self.dialog = self.page.locator("#manual-sheet")
        self.viewer = self.dialog.locator(".sheet-view")
        self.text = self.dialog.locator("textarea")
        self.subtotal = self.dialog.locator(".sheet-subtotal")
        self.save = self.dialog.locator("[type=submit]")
        self.back = self.dialog.get_by_role("button", name="Voltar", exact=True)

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def open(self, file):
        self.page.locator("#original").set_input_files(file)
        self.entry.click()
        expect(self.viewer).to_have_attribute("data-state", "ready")
        expect(self.viewer.locator(".gp-name")).to_have_text(file["name"])
        expect(self.viewer.locator('[data-gp="remove"], [data-gp="next"]')).to_have_count(2)
        expect(self.viewer.locator('[data-gp="remove"]:visible, [data-gp="next"]:visible')).to_have_count(0)
        expect(self.subtotal).to_contain_text("2 ch")

    def tool(self, action):
        self.viewer.locator(f'[data-gp="{action}"]').click()

    def test_photo_zoom_pan_and_typing_preserve_original_and_caret(self):
        self.open(self.photo)
        dialog = self.dialog.bounding_box()
        self.assertAlmostEqual(dialog["width"] / 1440, .9, delta=.02)
        self.assertAlmostEqual(dialog["height"] / 900, .9, delta=.02)
        self.assertAlmostEqual(self.viewer.bounding_box()["width"] / dialog["width"], .55, delta=.02)
        stage = self.viewer.locator(".gp-stage").bounding_box()
        self.assertLess(stage["x"] + stage["width"], self.text.bounding_box()["x"])
        image = self.viewer.locator("img")
        fit = image.bounding_box()
        self.text.focus()
        self.text.press("End")
        self.tool("zoom-in")
        self.assertGreater(image.bounding_box()["height"], fit["height"])
        self.tool("zoom-out")
        self.assertAlmostEqual(image.bounding_box()["height"], fit["height"], delta=1)
        mouse = self.page.mouse
        x, y = stage["x"] + stage["width"]/2, stage["y"] + stage["height"]/2
        mouse.move(x, y)
        mouse.wheel(0, -100)
        self.page.wait_for_function("h => document.querySelector('.gp-stage img').getBoundingClientRect().height > h",
                                    arg=fit["height"] + 1)
        self.tool("original")
        expect(self.viewer.locator(".gp-percent")).to_have_text("100%")
        self.tool("rotate")
        self.assertEqual(round(image.bounding_box()["width"]), 1680)
        before = image.bounding_box()
        mouse.move(x, y)
        mouse.down()
        mouse.move(x+55, y+33, steps=4)
        mouse.up()
        after = image.bounding_box()
        self.assertAlmostEqual(after["x"] - before["x"], 55, delta=1)
        self.assertAlmostEqual(after["y"] - before["y"], 33, delta=1)
        expect(self.text).to_be_focused()
        self.page.keyboard.type(" R1-r0 + 1")
        expect(self.text).to_have_value("2 ch Alba polida R1-r0 + 1")
        self.assertEqual(image.bounding_box(), after)
        self.tool("fit")
        self.assertLessEqual(image.bounding_box()["width"], stage["width"])
        self.save.click()
        expect(self.dialog).to_have_count(0)
        self.assertEqual(self.page.evaluate("digest()"), sha256(self.photo["buffer"]).hexdigest())

    def test_escape_back_and_page_leave_require_intent_to_discard_only_changes(self):
        self.open(self.photo)
        original = self.text.input_value()
        self.text.fill("6 ch Serra polida")
        self.save.click()
        expect(self.dialog).to_have_count(0)
        self.entry.click()
        expect(self.text).to_have_value("6 ch Serra polida")
        self.text.fill(original)
        leave = "() => !window.dispatchEvent(new Event('beforeunload', {cancelable:true}))"
        self.assertTrue(self.page.evaluate(leave))
        with self.page.expect_event("dialog") as prompted:
            self.page.once("dialog", lambda prompt: prompt.dismiss())
            self.page.keyboard.press("Escape")
        self.assertEqual(prompted.value.type, "confirm")
        expect(self.text).to_have_value(original)
        self.page.once("dialog", lambda prompt: prompt.accept())
        self.back.click()
        expect(self.dialog).to_have_count(0)
        self.assertFalse(self.page.evaluate(leave))
        self.entry.click()
        expect(self.text).to_have_value("6 ch Serra polida")
        self.back.click()
        expect(self.dialog).to_have_count(0)

    def test_live_subtotal_bad_rows_and_independent_scroll(self):
        self.page.set_viewport_size({"width": 930, "height": 510})
        self.open(self.photo)
        self.text.fill("3 ch Alba\n2 paletes Serra")
        expect(self.subtotal).to_contain_text("3 ch · 2 paletes")
        self.text.fill("2 un Ladrilho de teste\n1 ch Compac de Encosto")
        expect(self.subtotal).to_contain_text("1 ch · 2 ladrilhos")
        self.text.fill("3 ch Alba + 3 ch Serra")
        expect(self.subtotal).to_contain_text("Confira")
        self.text.fill("linha incompleta")
        expect(self.subtotal).not_to_contain_text("3 ch")
        expect(self.subtotal).to_contain_text("Confira")
        self.save.click()
        expect(self.dialog).to_be_visible()
        self.text.fill("\n".join(f"1 ch Alba {i}" for i in range(60)))
        expect(self.subtotal).to_contain_text("60 ch")
        self.assertIsNone(self.page.evaluate("window.confirmed"))
        self.tool("original")
        before = self.viewer.locator("img").bounding_box()
        self.text.evaluate("el => el.scrollTop = el.scrollHeight")
        self.assertGreater(self.text.evaluate("el => el.scrollTop"), 0)
        self.assertEqual(self.viewer.locator("img").bounding_box(), before)
        expect(self.save).to_be_in_viewport(ratio=1)
        expect(self.back).to_be_in_viewport(ratio=1)
        self.save.click()
        expect(self.dialog).to_have_count(0)
        self.assertEqual(self.page.evaluate("confirmed.pages[0].lines.length"), 60)

    def test_pdf_pages_and_zoom_leave_transcription_intact(self):
        self.open(self.pdf)
        self.text.fill("5 ch Serra polida")
        self.text.press("PageDown")
        expect(self.viewer.locator(".gp-page")).to_have_text("1/2")
        self.tool("next-page")
        expect(self.viewer).to_have_attribute("data-state", "ready")
        expect(self.viewer.locator(".gp-page")).to_have_text("2/2")
        canvas = self.viewer.locator("canvas")
        width = canvas.evaluate("el => el.width")
        self.tool("zoom-in")
        self.page.wait_for_function("w => document.querySelector('.gp-stage canvas').width > w", arg=width)
        self.tool("prev-page")
        expect(self.viewer).to_have_attribute("data-state", "ready")
        expect(self.viewer.locator(".gp-page")).to_have_text("1/2")
        expect(self.text).to_have_value("5 ch Serra polida")
        self.save.click()
        expect(self.dialog).to_have_count(0)
        self.assertEqual(self.page.evaluate("digest()"), sha256(self.pdf["buffer"]).hexdigest())
