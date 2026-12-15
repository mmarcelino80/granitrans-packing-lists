"""Exercise the application, popup, Worker handler and quota counter entirely offline."""
import asyncio
import base64
import http.client
import json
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
            headers = {key: value for key, value in (await request.all_headers()).items()
                       if key in ("authorization", "origin", "content-type") or key.startswith("x-guide-")}
            path = url.path + ("?" + url.query if url.query else "")
            status, received, body = await asyncio.to_thread(
                self.local, path, request.method, request.post_data_buffer, headers,
            )
            return await route.fulfill(status=status, headers={
                k: v for k, v in received.items()
                if k.lower() not in ("connection", "transfer-encoding", "keep-alive", "date")
            }, body=body)
        self.unexpected.append(url.path)
        await route.abort()

    async def test_popup_parallel_order_deduplication_progress_and_retry(self):
        page = await self.context.new_page()
        await page.goto(self.config["app"] + "/")
        await page.evaluate("""() => {
            window.progress = [];
            const status = document.querySelector('#analysis-status');
            new MutationObserver(() => progress.push(status.textContent)).observe(
              status, {childList:true});
        }""")
        files = [{"name": f["name"], "mimeType": f["type"], "buffer": base64.b64decode(f["base64"])}
                 for f in self.config["files"]]
        await page.locator("#guides").set_input_files([*files, {**files[0], "name": "cópia.pdf"}])
        button = page.locator("#analyze-guides")

        async def analyze():
            async with page.expect_popup() as opened:
                await button.click()
            popup = await opened.value
            await expect(button).to_be_enabled(timeout=15000)
            await expect(page.locator("#analysis-status")).to_contain_text("Tempo total")
            if not popup.is_closed():
                await popup.wait_for_event("close", timeout=3000)
            stats = json.loads((await asyncio.to_thread(self.local, "/metrics"))[2])
            measure = await page.evaluate("""() => {
                const {duration, detail} = performance.getEntriesByName('granitrans-analysis').at(-1);
                return {duration,...detail};
            }""")
            return stats, measure

        stats, measure = await analyze()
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

        retried, second = await analyze()
        self.assertEqual(retried["quota"], 6)
        self.assertEqual(len(retried["uploads"]), 6)
        self.assertEqual(retried["started"][-1], 2)
        self.assertEqual(len(set(x["requestId"] for x in retried["uploads"])), 6)
        self.assertTrue(all(x["desktop"] for x in retried["uploads"]))
        self.assertEqual(len([v for v in second["requestMs"] if v]), 1)
        for call in retried["openAI"]:
            self.assertEqual((call["model"], call["effort"], call["store"]), ("gpt-6-luna", "medium", False))
        cards = page.locator(".logistics-document")
        await expect(cards.locator("h3")).to_have_text([
            "PACKING LIST - Descarga em Negrais", "PACKING LIST - Descarga en Santiago",
            "PACKING LIST - Descarga em Paris / Déchargement à Paris",
        ])
        values = await cards.locator("textarea").evaluate_all("els => els.map(el => el.value)")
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
            "peak": stats["peak"], "completed": stats["completed"], "first": measure, "retry": second,
        }))
