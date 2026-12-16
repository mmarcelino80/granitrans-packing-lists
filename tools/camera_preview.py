"""Assemble an isolated camera trial from an explicit list. Never deploy from a checkout."""
from argparse import ArgumentParser
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SIGNAL = "https://granitrans-camera.mmarcelino-pt.workers.dev"
FILES = (
    "index.html", "styles.css", "manifest.webmanifest", "manifest-mobile.webmanifest", "pwa-manifest.js",
    "app.mjs", "packing-list.mjs", "guides.mjs", "review.mjs",
    "catalog-match.mjs", "logistics.mjs", "logistics-terms.mjs", "logistics-ui.mjs", "packing-pdf.mjs",
    "desktop-materials.mjs", "desktop-destinations.mjs", "worker/warehouses.mjs",
    "assets/app-icons.svg", "assets/granitrans-logo.png", "assets/granitrans-symbol.png",
    "assets/apple-touch-icon.png", "assets/icon-192.png", "assets/icon-512.png",
    *(f"assets/icon-v03-{size}.png" for size in (16, 24, 32, 48, 192, 512)),
    "assets/pdf-lib.min.js", "assets/fontkit.min.js", "assets/NotoSans-Regular.ttf", "assets/NotoSans-Bold.ttf",
    "assets/bootstrap-icons.LICENSE", "assets/NotoSans.LICENSE", "assets/pdf-lib.LICENSE.md", "assets/fontkit.LICENSE",
    "remote/index.html", "remote/phone.css", "remote/phone.mjs", "remote/desktop.mjs", "remote/link.mjs",
    "remote/transfer.mjs", "remote/images.mjs", "remote/qr.mjs", "remote/QR-LICENSE.txt",
)
# Test-only replacements, with neither network extraction nor access to the local catalogue.
STUBS = {
    "catalog-ui.mjs": b"export function createCatalogUI(){return null;}",
    "extraction-config.mjs": b"export const extractionWorkerUrl='test-only', logisticsEnabled=true;",
    "extraction-client.mjs": """export function createExtractionClient(){
        return {async login(){throw Error('Análise indisponível no teste da câmara.')}};
    }""".encode(),
}


def resources(read, signal=SIGNAL):
    if signal != "http://127.0.0.1:8787" and not re.fullmatch(r"https://[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev", signal):
        raise ValueError("Origem de sinalização inválida.")
    assets = {name: read(name) for name in FILES}
    assets.update(STUBS)
    assets["index.html"] = assets["index.html"].replace(
        b"<h1>Packing List</h1>", "<h1>Packing List · Teste</h1>".encode())
    assets["app.mjs"] = assets["app.mjs"].replace(
        "Adicione as guias e selecione Analisar guias.".encode(),
        "Teste da câmara · Use só guias fictícias. Análise desativada.".encode())
    assets["remote/link.mjs"] = assets["remote/link.mjs"].replace(SIGNAL.encode(), signal.encode())
    assets["remote/index.html"] = assets["remote/index.html"].replace(
        SIGNAL.replace("https:", "wss:").encode(), signal.replace("http", "ws", 1).encode())
    assets["_headers"] = b"""/*
  Cache-Control: no-store
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Robots-Tag: noindex
  Content-Security-Policy: frame-ancestors 'none'; base-uri 'none'; form-action 'none'
"""
    return assets


def build(path, revision, signal):
    if not signal.startswith("https://") or not re.fullmatch(r"[a-f0-9]{40}", revision) or path.resolve().is_relative_to(ROOT):
        raise ValueError("Indique o SHA completo e uma pasta nova fora do projeto.")
    def read(name):
        return subprocess.check_output(["git", "show", revision + ":" + name], cwd=ROOT)
    assets = resources(read, signal)
    if any(b"granitrans-packing-list-extraction." in data or b"api.openai.com" in data for data in assets.values()):
        raise ValueError("Referência inesperada à extração.")
    path.mkdir(exist_ok=False)
    for name, data in assets.items():
        dest = path / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    print(len(assets), "ficheiros preparados localmente, sem publicação.")


if __name__ == "__main__":
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("revision")
    cli.add_argument("destination", type=Path)
    cli.add_argument("--signal", required=True)
    args = cli.parse_args()
    build(args.destination, args.revision, args.signal)
