"""Rasterize the vector mark with Playwright Chromium from the repo root.

Apple and Android apply their own silhouette, so render a full-bleed square
for those icons. The hourglass sits inside the central 80% diameter.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright

source = Path('public/logos/turgalium.svg').read_text()
dest = Path('public/icons')

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for filename, size, masked in [
        ('icon-180', 180, True), ('icon-192', 192, False),
        ('icon-512', 512, False), ('maskable-512', 512, True),
    ]:
        page = browser.new_page(viewport={'width': size, 'height': size})
        page.set_content('<style>body{margin:0}svg{display:block;width:100%;height:auto}</style>' + source)
        if masked:
            page.locator('#tile').evaluate("""tile => {
              const ground = document.createElementNS(tile.namespaceURI, 'rect');
              ground.setAttribute('width', '64');
              ground.setAttribute('height', '64');
              ground.setAttribute('fill', 'url(#deck)');
              tile.replaceWith(ground);
            }""")
        page.screenshot(path=dest / (filename + '.png'), omit_background=not masked)
        page.close()
    browser.close()
