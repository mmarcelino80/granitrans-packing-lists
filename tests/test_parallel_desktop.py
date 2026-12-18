"""Exercise the application, popup, Worker handler and quota counter entirely offline."""
import asyncio
import base64
import http.client
import json
import re
from pathlib import Path
from shutil import which
import subprocess
import unittest
from urllib.parse import urlsplit

from playwright.async_api import async_playwright, expect
from tools.private_preview import APP_FILES, SCRIPT

ROOT = Path(__file__).resolve().parents[1]


class ParallelDesktopTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        fixture = subprocess.Popen(
            ["node", "worker/runtime-tests/parallel-fixture.mjs"],
            cwd=ROOT, stdout=subprocess.PIPE, stdin=subprocess.DEVNULL,
        )
        self.addCleanup(fixture.stdout.close)
        self.addCleanup(fixture.wait, 10)
        self.addCleanup(fixture.terminate)
        config = json.loads(await asyncio.wait_for(asyncio.to_thread(fixture.stdout.readline), 15))
        self.base = urlsplit(config["url"])
        self.assertEqual(self.base.hostname, "127.0.0.1")
        self.config = config
        self.files = [{"name": f["name"], "mimeType": f["type"], "buffer": base64.b64decode(f["base64"])}
                      for f in config["files"]]
        self.hold_login = False
        self.drop_result = False
        self.worker_calls = []
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        self.browser = await pw.chromium.launch(
            executable_path=which("chromium"), proxy={"server": "http://127.0.0.1:1"},
        )
        self.addAsyncCleanup(self.browser.close)
        self.context = await self.browser.new_context(locale="pt-PT", offline=True, service_workers="block")
        self.unexpected = []
        await self.context.route("**/*", self.intercept)

    def local(self, path, method="GET", body=None, headers=None):
        # Connect only to our throwaway HTTP listener. No redirect, proxy or external DNS.
        conn = http.client.HTTPConnection("127.0.0.1", self.base.port, timeout=10)
        try:
            conn.request(method, self.base.path + path, body=body, headers=headers or {})
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    async def intercept(self, route):
        request = route.request
        url = urlsplit(request.url)
        origin = f"{url.scheme}://{url.netloc}"
        if origin == self.config["app"] and request.method == "GET":
            name = url.path.lstrip("/") or "index.html"
            if name == "extraction-config.mjs":
                return await route.fulfill(content_type=SCRIPT, body=(
                    f"export const extractionWorkerUrl={json.dumps(self.config['worker'])};"
                    "export const logisticsEnabled=true;"
                ))
            if name in APP_FILES:
                return await route.fulfill(content_type=APP_FILES[name], body=(ROOT / name).read_bytes())
        if origin == self.config["worker"] and url.path in ("/auth", "/session-check", "/extract"):
            self.worker_calls.append(url.path)
            if self.hold_login and url.path == "/auth":
                return await route.fulfill(content_type="text/html", body="<p>Waiting for authentication</p>")
            headers = {key: value for key, value in (await request.all_headers()).items()
                       if key in ("authorization", "origin", "content-type") or key.startswith("x-guide-")}
            path = url.path + ("?" + url.query if url.query else "")
            status, received, body = await asyncio.to_thread(
                self.local, path, request.method, request.post_data_buffer, headers,
            )
            if self.drop_result and url.path == "/extract" and status == 200:
                self.drop_result = False
                return await route.abort()
            return await route.fulfill(status=status, headers={
                k: v for k, v in received.items()
                if k.lower() not in ("connection", "transfer-encoding", "keep-alive", "date")
            }, body=body)
        self.unexpected.append(url.path)
        await route.abort()

    async def open_app(self, width=1280):
        page = await self.context.new_page()
        await page.set_viewport_size({"width": width, "height": 850})
        await page.goto(self.config["app"] + "/")
        classes = "logistics-mode phone-flow" if width <= 860 else "logistics-mode"
        await expect(page.locator("body")).to_have_class(classes)
        await expect(page.locator("#analysis-timer")).to_be_hidden()
        await page.evaluate("""() => {
            window.progress = [];
            window.ticks = [];
            window.running = new Set();
            const start = window.setInterval;
            const clear = window.clearInterval;
            window.setInterval = (callback, delay, ...args) => {
              const handle = start(callback, delay, ...args);
              if (delay === 100) running.add(handle);
              return handle;
            };
            window.clearInterval = handle => { running.delete(handle); clear(handle); };
            for (const [id, values] of [['analysis-status', progress], ['analysis-time', ticks]]) {
              const node = document.getElementById(id);
              new MutationObserver(() => values.push(node.textContent)).observe(node, {childList:true});
            }
        }""")
        return page

    async def measurement(self, page, successes):
        await expect(page.locator("#analysis-time")).to_have_text(re.compile(r"^\d+,\d s$"))
        metrics = await page.evaluate("""() => {
            const [{duration, detail}] = performance.getEntriesByName('granitrans-analysis');
            return {duration,...detail};
        }""")
        self.assertEqual(await page.evaluate("running.size"), 0)
        elapsed = (await page.locator("#analysis-time").inner_text()).removesuffix(" s")
        self.assertAlmostEqual(float(elapsed.replace(",", ".")), metrics["duration"] / 1000, delta=0.051)
        status = await page.locator("#analysis-status").inner_text()
        self.assertNotIn("Tempo total", status)
        if successes:
            average = re.search(r"Média por pedido concluído de (\d+,\d) s", status)
            self.assertIsNotNone(average, status)
            self.assertEqual(len(metrics["completedRequestMs"]), successes)
            self.assertAlmostEqual(float(average.group(1).replace(",", ".")),
                                   sum(metrics["completedRequestMs"]) / (1000 * successes), delta=0.051)
        else:
            self.assertNotIn("Média", status)
        return metrics

    async def reset_list(self, page):
        await page.locator("#new-packing-list").click()
        await page.locator("#confirm-new-list").click()
        await expect(page.locator("#new-list-dialog")).to_be_hidden()
        await expect(page.locator("#date")).to_have_value("")
        await expect(page.locator("#file-list li, .logistics-document, .logistics-global-notices li")).to_have_count(0)
        await expect(page.locator("#analysis-status")).to_be_empty()
        await expect(page.locator("#analysis-timer")).to_be_hidden()
        await expect(page.locator("#analysis-time")).to_be_empty()
        await expect(page.locator("#analyze-guides")).to_be_disabled()
        self.assertEqual(await page.evaluate("performance.getEntriesByName('granitrans-analysis').length"), 0)
        self.assertEqual(await page.evaluate("running.size"), 0)

    async def analyze_file(self, page, file):
        await page.locator("#guides").set_input_files(file)
        await page.locator("#analyze-guides").click()
        await expect(page.locator("#analyze-guides")).to_be_enabled(timeout=15000)

    async def test_preview_keeps_approval_and_removing_a_guide_reopens_only_its_discharge(self):
        page = await self.open_app()
        # Two documents for Negrais and one independent discharge in Santiago.
        await self.analyze_file(page, [self.files[i] for i in (0, 2, 3)])
        metrics = await self.measurement(page, 3)
        for key in ("preparationMs", "loginMs", "catalogMs", "groupingMs", "displayMs"):
            self.assertGreaterEqual(metrics[key], 0)
            self.assertLessEqual(metrics[key], metrics["duration"] + 1)
        self.assertEqual(len(metrics["requestMs"]), 3)
        self.assertEqual(metrics["upstreamMs"], [])  # This fixture has no provider clock.
        cards = page.locator(".logistics-document")
        await expect(cards.locator("h3")).to_have_text([
            "PACKING LIST - Descarga em Negrais", "PACKING LIST - Descarga en Santiago",
        ])
        for card in (cards.first, cards.last):
            await card.get_by_role("button", name="Aprovar", exact=True).click()
        approved = page.get_by_role("button", name="Aprovado", exact=True)
        download = page.get_by_role("button", name="Descarregar PDF", exact=True)
        await expect(approved).to_have_count(2)
        output = cards.locator("textarea")
        original = await output.evaluate_all("els => els.map(el => el.value)")
        calls = self.worker_calls.copy()

        viewer = page.locator("#guide-preview")
        rows = page.locator("#file-list li")
        await rows.first.locator(".view-guide").click()
        await expect(viewer).to_have_attribute("data-state", "ready", timeout=15000)
        await viewer.locator('[data-gp="rotate"]').click()
        await viewer.locator('[data-gp="zoom-in"]').click()
        await page.keyboard.press("ArrowRight")
        await expect(viewer.locator(".gp-position")).to_have_text("2/3")
        await expect(viewer.locator(".gp-name")).to_have_text(self.files[2]["name"])
        await expect(viewer).to_have_attribute("data-state", "ready", timeout=15000)
        await page.keyboard.press("Escape")
        await expect(viewer).to_be_hidden()
        await expect(approved).to_have_count(2)
        await expect(download.first).to_be_enabled()
        await expect(download.last).to_be_enabled()
        self.assertEqual(await output.evaluate_all("els => els.map(el => el.value)"), original)
        self.assertEqual(await self.measurement(page, 3), metrics)

        await rows.nth(1).locator("button.file-name").click()
        await expect(viewer).to_have_attribute("data-state", "ready", timeout=15000)
        await viewer.locator('[data-gp="remove"]').click()
        await expect(rows).to_have_count(2)
        await expect(viewer.locator(".gp-position")).to_have_text("2/2")
        await expect(viewer.locator(".gp-name")).to_have_text(self.files[3]["name"])
        await viewer.locator('[data-gp="close"]').click()
        await expect(viewer.locator(".gp-stage canvas")).to_have_count(0)
        await expect(cards.first.get_by_role("button", name="Aprovar", exact=True)).to_be_enabled()
        await expect(download.first).to_be_disabled()
        self.assertIn("GT 001/26", await output.first.input_value())
        self.assertNotIn("GT 003/26", await output.first.input_value())
        await expect(cards.last.get_by_role("button", name="Aprovado", exact=True)).to_be_disabled()
        await expect(download.last).to_be_enabled()
        await expect(output.last).to_have_value(original[1])
        self.assertEqual(self.worker_calls, calls)
        stats = json.loads((await asyncio.to_thread(self.local, "/metrics"))[2])
        self.assertEqual((stats["quota"], len(stats["openAI"])), (3, 3))
        self.assertEqual(self.unexpected, [])

    async def test_new_list_after_approval_clears_edits_and_preserves_pdf_session_and_quota(self):
        page = await self.open_app()
        await self.context.add_cookies([{
            "name": "CF_Authorization", "url": self.config["worker"], "value": "offline-only", "httpOnly": True,
        }])
        await page.evaluate("""() => {
            window.samePage = true;
            localStorage.setItem('test-setting', 'unchanged');
            // Move only this page's first analysis back in time. Keep real popup and Worker clocks.
            window.realNow = Date.now;
            Date.now = () => realNow() - 86401000;
        }""")
        await page.locator("#date").fill("2026-12-10")
        await self.analyze_file(page, self.files[0])
        timer = await page.locator("#analysis-time").inner_text()
        status = await page.locator("#analysis-status").inner_text()
        output = page.locator(".logistics-document textarea")
        original = await output.input_value()
        await page.locator(".guide-numbers summary").click()
        number = page.locator(".guide-numbers input")
        await number.fill("GT 987/26")
        edited = (await output.input_value()).rstrip() + " (edição de teste)"
        await output.fill(edited)
        await page.get_by_role("button", name="Aprovar", exact=True).click()
        save = page.get_by_role("button", name="Descarregar PDF", exact=True)
        async with page.expect_download() as downloaded:
            await save.click()
        pdf = await (await downloaded.value).path()
        before_reset = pdf.read_bytes()
        self.assertTrue(before_reset.startswith(b"%PDF"))
        calls = self.worker_calls.copy()
        await page.locator("#new-packing-list").click()
        await page.locator("#cancel-new-list").click()
        await expect(output).to_have_value(edited)
        await expect(number).to_have_value("GT 987/26")
        await expect(page.get_by_role("button", name="Aprovado", exact=True)).to_be_disabled()
        await expect(save).to_be_enabled()
        await expect(page.locator("#analysis-time")).to_have_text(timer)
        await expect(page.locator("#analysis-status")).to_have_text(status)

        await self.reset_list(page)
        self.assertTrue(await page.evaluate("window.samePage"))
        self.assertEqual(self.worker_calls, calls)
        self.assertEqual(await page.evaluate("localStorage.getItem('test-setting')"), "unchanged")
        cookies = await self.context.cookies(self.config["worker"])
        self.assertIn(("CF_Authorization", "offline-only"), [(c["name"], c["value"]) for c in cookies])
        self.assertEqual(pdf.read_bytes(), before_reset)
        await expect(save).to_have_count(0)
        await expect(number).to_have_count(0)

        # The same bytes cannot incur a second charge or restore the discarded document.
        await self.analyze_file(page, {**self.files[0], "name": "outro-nome.pdf"})
        await expect(page.locator("#analysis-status")).to_contain_text("24 horas")
        await expect(output).to_have_count(0)
        self.assertEqual(self.worker_calls.count("/extract"), 1)
        self.assertEqual(json.loads((await asyncio.to_thread(self.local, "/metrics"))[2])["quota"], 1)
        await self.reset_list(page)
        await page.evaluate("Date.now = window.realNow")
        await self.analyze_file(page, self.files[0])
        await expect(output).to_have_value(original)
        await expect(number).to_have_value("GT 001/26")
        await expect(save).to_be_disabled()
        await expect(page.get_by_role("button", name="Aprovar", exact=True)).to_be_enabled()
        self.assertEqual(self.worker_calls.count("/extract"), 2)
        self.assertEqual(self.unexpected, [])

    async def test_new_list_keeps_unresolved_attempt_and_accepted_request_lock(self):
        page = await self.open_app()
        self.drop_result = True
        await self.analyze_file(page, self.files[0])
        await expect(page.locator("#file-list .file-state")).to_have_text("Falhou")
        await self.reset_list(page)
        await self.analyze_file(page, self.files[0])
        await expect(page.locator(".retry-entry")).to_have_count(0)
        await self.reset_list(page)
        await self.analyze_file(page, self.files[0])
        await expect(page.locator(".retry-entry")).to_have_count(0)
        stats = json.loads((await asyncio.to_thread(self.local, "/metrics"))[2])
        self.assertEqual([u["status"] for u in stats["uploads"]], [200])
        self.assertEqual(len({u["requestId"] for u in stats["uploads"]}), 1)
        self.assertEqual(len(stats["openAI"]), 1)
        self.assertEqual(stats["quota"], 1)
        self.assertEqual(self.unexpected, [])

    async def test_desktop_reset_preserves_an_active_session_across_resize(self):
        page = await self.open_app(width=390)
        await page.locator('[data-destination="Paris"]').click()
        await page.get_by_role("button", name="Continuar para as guias").click()
        async with page.expect_popup() as opened:
            await self.analyze_file(page, self.files[4])
        bridge = await opened.value
        editor = page.locator(".phone-review textarea")
        await expect(editor).to_have_value(re.compile("Bonjour"), timeout=15000)
        original = await editor.input_value()
        await page.get_by_role("button", name="Voltar", exact=True).click()
        # A mobile retry still uses the original document, without a new upload.
        await page.locator("#analyze-guides").click()
        await expect(editor).to_be_visible()
        await expect(editor).to_have_value(original)
        await expect(page.locator("#analysis-status")).to_have_text("Guias analisadas. Confira a Packing List.")
        self.assertEqual(self.worker_calls, ["/auth", "/session-check", "/extract"])
        await page.set_viewport_size({"width": 1280, "height": 850})
        await expect(page.locator(".logistics-document textarea")).to_be_visible()
        await self.reset_list(page)
        self.assertFalse(bridge.is_closed())
        # After the desktop reset only the fresh guide is eligible for a charge.
        await self.analyze_file(page, [self.files[4], self.files[2]])
        await expect(page.locator("#analysis-status")).to_contain_text("24 horas")
        await expect(page.locator(".logistics-document textarea")).to_have_count(1)
        self.assertEqual(self.worker_calls, ["/auth", "/session-check", "/extract", "/extract"])
        stats = json.loads((await asyncio.to_thread(self.local, "/metrics"))[2])
        self.assertEqual(stats["started"], [5, 3])
        self.assertEqual(stats["quota"], 2)
        self.assertEqual(self.unexpected, [])

    async def test_popup_parallel_order_deduplication_progress_and_recovery(self):
        page = await self.open_app()
        files = self.files
        await page.locator("#guides").set_input_files([*files, {**files[0], "name": "cópia.pdf"}])
        button = page.locator("#analyze-guides")

        async def analyze(successes):
            await page.evaluate("ticks.length = progress.length = 0")
            async with page.expect_popup() as opened:
                await button.click()
            popup = await opened.value
            await expect(button).to_be_enabled(timeout=15000)
            await expect(page.locator("#analysis-timer svg")).to_be_visible()
            self.assertEqual(await page.evaluate("ticks[0]"), "00:00,0")
            if not popup.is_closed():
                await popup.wait_for_event("close", timeout=3000)
            stats = json.loads((await asyncio.to_thread(self.local, "/metrics"))[2])
            return stats, await self.measurement(page, successes)

        stats, measure = await analyze(4)
        await expect(page.locator("#analysis-status")).to_contain_text("4 documentos analisados · 1 falha")
        await expect(page.locator("#analysis-status")).to_contain_text("cópias idênticas")
        self.assertEqual(stats["peak"], 3)
        self.assertEqual(stats["quota"], 5)
        self.assertEqual(stats["active"], 0)
        self.assertEqual(sorted(stats["started"]), [1, 2, 3, 4, 5])
        self.assertNotEqual(stats["completed"], [1, 2, 3, 4, 5])
        self.assertEqual(sorted(x["status"] for x in stats["uploads"]), [200] * 4 + [502])
        self.assertEqual(len(measure["requestMs"]), 5)
        self.assertTrue(all(0 < ms <= measure["duration"] + 1 for ms in measure["requestMs"]))
        self.assertLess(measure["duration"] - measure["loginMs"], sum(measure["requestMs"]))
        progress = await page.evaluate("progress")
        self.assertTrue(any("1 de 5" in message for message in progress), progress)
        self.assertTrue(any("5 de 5" in message for message in progress), progress)
        await expect(page.locator(".logistics-global-notices")).to_contain_text("guias por analisar")
        await expect(page.locator(".logistics-document textarea")).to_have_count(3)
        await expect(page.get_by_role("button", name="Aprovar", exact=True).first).to_be_disabled()

        # A provider error has uncertain billing. A new batch must not resend
        # the failed file. Complete only that sheet locally in its original slot.
        retried, second = await analyze(0)
        await expect(page.locator("#analysis-status")).to_contain_text("4 resultados reutilizados")
        self.assertEqual(retried["quota"], 5)
        self.assertEqual(len(retried["uploads"]), 5)
        self.assertEqual(len(set(x["requestId"] for x in retried["uploads"])), 5)
        self.assertTrue(all(x["desktop"] for x in retried["uploads"]))
        self.assertEqual(second["requestMs"], [])
        await expect(page.locator(".retry-entry")).to_have_count(0)
        await page.locator(".manual-entry").click()
        form = page.locator("#manual-sheet")
        await form.locator("[name=guideNumber]").fill("GT 002/26")
        await form.locator("[name=loadingDate]").fill("2026-12-10")
        await form.locator("[name=loadingWarehouse]").select_option("Braga")
        await form.locator("[name=unloadingWarehouse]").select_option("Negrais")
        await form.locator("textarea").fill("1 ch Amostra sintética 002")
        await form.locator("[type=submit]").click()
        for call in retried["openAI"]:
            self.assertEqual((call["model"], call["effort"], call["store"]), ("gpt-6-luna", "medium", False))
        cards = page.locator(".logistics-document")
        await expect(cards.locator("h3")).to_have_text([
            "PACKING LIST - Descarga em Negrais", "PACKING LIST - Descarga en Santiago",
            "PACKING LIST - Descarga em Paris / Déchargement à Paris",
        ])
        values = await cards.locator("textarea").evaluate_all("els => els.map(el => el.value)")
        self.assertNotIn("s/guia", "".join(values))
        self.assertIn("De PENAFIEL (Guias GT 001/26, GT 003/26)", values[0])
        self.assertIn("De BRAGA (Guia GT 002/26)", values[0])
        self.assertIn("De BRAGA (Guía GT 004/26)", values[1])
        self.assertIn("De COIMBRA (Guia / Bon GT 005/26)", values[2])
        for file in self.config["files"]:
            self.assertEqual("\n".join(values).count(file["guideNumber"]), 1)
        self.assertEqual(await cards.first.locator(".guide-numbers input").evaluate_all(
            "els => els.map(el => el.value)"), ["GT 001/26", "GT 002/26", "GT 003/26"])
        await expect(cards.first.get_by_role("button", name="Aprovar", exact=True)).to_be_enabled()
        self.assertEqual(self.unexpected, [])
        print("Paralelismo sintético", json.dumps({
            "peak": stats["peak"], "completed": stats["completed"], "first": measure, "cached": second,
        }))

    async def test_success_and_cache_only_reanalysis(self):
        page = await self.open_app(width=861)
        await expect(page.locator(".app-version")).to_have_text("v0.4.0")
        await expect(page.locator(".app-version")).to_be_visible()
        await page.locator("#guides").set_input_files([self.files[0], self.files[2]])
        button = page.locator("#analyze-guides")
        await button.click()
        await expect(button).to_be_enabled(timeout=15000)
        first = await self.measurement(page, 2)
        self.assertEqual(len(first["requestMs"]), 2)
        self.assertIn("A analisar · 2 de 2 ficheiros", await page.evaluate("progress"))
        await expect(page.locator("#analysis-status")).to_contain_text("2 documentos analisados · 2 guias oficiais distintas")
        final = await page.locator("#analysis-time").inner_text()
        await page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        await expect(page.locator("#analysis-time")).to_have_text(final)
        await button.click()
        await expect(button).to_be_enabled(timeout=15000)
        reused = await self.measurement(page, 0)
        self.assertEqual(reused["requestMs"], [])
        await expect(page.locator("#analysis-status")).to_contain_text("2 resultados reutilizados")
        stats = json.loads((await asyncio.to_thread(self.local, "/metrics"))[2])
        self.assertEqual(stats["quota"], 2)
        self.assertEqual(self.unexpected, [])

    async def test_cancelled_login_catches_up_after_background_and_stops(self):
        self.hold_login = True
        page = await self.open_app(width=861)
        await page.locator("#guides").set_input_files(self.files[0])
        button = page.locator("#analyze-guides")
        async with page.expect_popup() as opened:
            await button.click()
        popup = await opened.value
        reset = page.locator("#new-packing-list")
        await expect(reset).to_be_disabled()
        await reset.dispatch_event("click")
        await expect(page.locator("#new-list-dialog")).to_be_hidden()
        await expect(page.locator("#file-list li")).to_have_count(1)
        await button.dispatch_event("click")
        await page.wait_for_function("ticks.length >= 2")
        self.assertEqual(await page.evaluate("running.size"), 1)
        # Simulate skipped background ticks during authentication without waiting a minute.
        await page.evaluate("""() => {
            const now = performance.now.bind(performance);
            performance.now = () => now() + 62000;
            document.dispatchEvent(new Event('visibilitychange'));
        }""")
        await expect(page.locator("#analysis-time")).to_have_text(re.compile(r"^01:\d\d,\d$"))
        timer = await page.locator("#analysis-timer").bounding_box()
        box = await button.bounding_box()
        self.assertGreater(timer["x"], box["x"] + box["width"])
        self.assertAlmostEqual(timer["y"] + timer["height"]/2, box["y"] + box["height"]/2, delta=1)
        await popup.close()
        await expect(button).to_be_enabled()
        await expect(reset).to_be_enabled()
        measured = await self.measurement(page, 0)
        self.assertGreaterEqual(measured["loginMs"], 62000)
        self.assertGreaterEqual(measured["duration"], 62000)
        self.assertEqual(measured["requestMs"], [])
        await expect(page.locator("#analysis-status")).to_contain_text("autenticação não foi concluída")
        await self.reset_list(page)
        self.assertEqual(self.unexpected, [])

    async def test_extraction_error_reports_failure_without_average(self):
        page = await self.open_app()
        await page.locator("#guides").set_input_files(self.files[1])
        await page.locator("#analyze-guides").click()
        await expect(page.locator("#analyze-guides")).to_be_enabled(timeout=15000)
        failed = await self.measurement(page, 0)
        self.assertEqual(len(failed["requestMs"]), 1)
        await expect(page.locator("#analysis-status")).to_contain_text("1 falha")
        await expect(page.locator(".logistics-document")).to_have_count(0)
        self.assertEqual(self.unexpected, [])

    async def test_mobile_timer_is_visible_on_guides_and_stops_before_review(self):
        page = await self.open_app(width=390)
        await page.locator('[data-destination="Paris"]').click()
        await page.get_by_role("button", name="Continuar para as guias").click()
        await page.locator("#guides").set_input_files(self.files[4])
        await page.locator("#analyze-guides").click()
        await expect(page.locator(".phone-review textarea")).to_have_value(re.compile("Bonjour"), timeout=15000)
        self.assertTrue(await page.evaluate(r"ticks.some(value => /^\d+:\d{2},\d$/.test(value))"))
        metrics = await page.evaluate("""() => {
            const [{duration,detail}] = performance.getEntriesByName('granitrans-mobile');
            return {duration,...detail};
        }""")
        self.assertEqual(len(metrics["requestMs"]), 1)
        self.assertGreater(metrics["requestMs"][0], 0)
        for key in ("imageMs", "loginMs", "preparationMs", "displayMs"):
            self.assertGreaterEqual(metrics[key], 0)
        print("Mobile sintético", json.dumps(metrics), flush=True)
        self.assertEqual(await page.evaluate("running.size"), 0)
        await page.get_by_role("button", name="Voltar", exact=True).click()
        await expect(page.locator("#analysis-timer")).to_be_visible()
        await expect(page.locator("#analysis-time")).to_have_text(re.compile(r"^\d+,\d s$"))
        elapsed = (await page.locator("#analysis-time").inner_text()).removesuffix(" s")
        self.assertAlmostEqual(float(elapsed.replace(",", ".")), metrics["duration"] / 1000, delta=0.051)
        self.assertEqual(await page.evaluate("performance.getEntriesByName('granitrans-analysis').length"), 0)
        await expect(page.locator("#analysis-status")).to_have_text("Guias analisadas. Confira a Packing List.")
        page.once("dialog", lambda dialog: dialog.accept())
        await page.locator(".phone-buttons").get_by_role("button", name="Novo Packing List").click()
        await expect(page.locator(".phone-progress")).to_have_text("Passo 1 de 4")
        await expect(page.locator("#analysis-time")).to_be_empty()
        self.assertEqual(await page.evaluate("performance.getEntriesByName('granitrans-mobile').length"), 0)
        self.assertEqual(self.worker_calls, ["/auth", "/session-check", "/extract"])
        self.assertEqual(self.unexpected, [])
