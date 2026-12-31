"""Package the website's SVG set and Blender originals for reuse.

From the project root, after render-tools.py has finished, run
python3 scripts/motion/export-icons.py /tmp/tools docs/audits/glyphs
"""
import argparse
import re
import shutil
import zipfile
from pathlib import Path
from xml.etree import ElementTree

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("renders", type=Path, help="PNG directory from render-tools.py")
parser.add_argument("output", type=Path, help="Output directory for the gallery and ZIP")
args = parser.parse_args()

public = Path("public")
folder = args.output / "Turgalium-Icons"
assets = []
art = ("sweep", "portfolio", "assistant", "wallet", "activity")
sprite = (public / "icons/controls.svg").read_text()
glyphs = re.findall(r'<symbol id="([a-z-]+)" viewBox="0 0 24 24">(.*?)</symbol>', sprite, re.S)
if not glyphs or len(set(k for k, _ in glyphs)) != sprite.count("<symbol "):
    raise ValueError("The sprite should contain unique 24-unit symbols")


def path(name):
    output = folder / name
    output.parent.mkdir(parents=True, exist_ok=True)
    assets.append(output)
    return output


def vector(body, mono=False):
    art = body.replace("var(--facet,currentColor)", "currentColor" if mono else "#74f4e5")
    color = "" if mono else ' color="#bbbaff"'
    svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"'
           f' fill="none" stroke="currentColor"{color} stroke-width="1.9"'
           f' stroke-linecap="round" stroke-linejoin="round">{art}</svg>\n')
    ElementTree.fromstring(svg)
    return svg


for key, body in glyphs:
    path(f"icons/duotone/{key}.svg").write_text(vector(body))
    path(f"icons/mono/{key}.svg").write_text(vector(body, mono=True))

for key in art:
    shutil.copyfile(args.renders / (key + ".png"), path(f"illustrations/{key}.png"))
    shutil.copyfile(public / f"art/{key}.webp", path(f"web/{key}.webp"))
for key in ("route", "filaments"):
    shutil.copyfile(public / f"art/{key}.svg", path(f"elements/{key}.svg"))
for key in ("icon-180", "icon-192", "icon-512", "maskable-512"):
    shutil.copyfile(public / f"icons/{key}.png", path(f"brand/{key}.png"))
shutil.copyfile(public / "logos/turgalium.svg", path("brand/turgalium.svg"))
shutil.copyfile(public / "icons/controls.svg", path("web/controls.svg"))
shutil.copyfile(Path("LICENSE"), path("LICENSE"))

tiles = ''.join(f'<a href="illustrations/{key}.png" download><img src="illustrations/{key}.png" '
                f'alt="">{key.title()}</a>' for key in art)
drawings = ''.join(f'<div><img src="icons/duotone/{key}.svg" alt=""/><strong>{key}</strong>'
                   f'<a href="icons/duotone/{key}.svg" download>Color</a> · '
                   f'<a href="icons/mono/{key}.svg" download>Mono</a></div>' for key, _ in glyphs)
path("index.html").write_text("""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Turgalium artwork</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;max-width:1080px;padding:32px 5%;background:#080a20;color:#f2f4ff;
font:15px/1.5 -apple-system,system-ui,sans-serif}h1{display:flex;gap:12px;align-items:center;font-size:26px}
h2{font-size:20px;margin:32px 0 8px}p{color:#c3c7e5;margin:0 0 16px}a{color:#93eade;text-underline-offset:4px}
a:hover{color:#fff}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:10px}
section>*{padding:15px 4px;border:1px solid #283057;border-radius:15px;background:#101431;text-align:center}
section img{display:block;width:33px;height:33px;margin:0 auto 12px}strong{display:block;margin:0 0 6px}
#art img{width:100%;height:auto}#art a{font-weight:600;color:white;text-decoration:none}
#art a:hover{border-color:#998cff}section div{font-size:14px}
</style></head><body><h1><img width="40" height="40" alt="" src="brand/turgalium.svg">Turgalium</h1>
<p><a href="brand/turgalium.svg" download>Hourglass mark</a> · <a href="elements/route.svg" download>Wallet route</a> ·
<a href="elements/filaments.svg" download>Light trails</a> · <a href="web/controls.svg" download>SVG sprite</a></p>
<h2>3D illustrations</h2><p>Choose an illustration to save the transparent PNG. The web folder contains optimized WebP copies.</p>
<section id="art">""" + tiles + f"""</section>
<h2>{len(glyphs)} interface icons</h2><p>Use color on a dark background. Inline the monochrome SVG to inherit the surrounding text color.</p>
<section>{drawings}</section></body></html>
""")

archive = folder.with_suffix(".zip")
with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as z:
    for asset in sorted(assets):
        z.write(asset, asset.relative_to(folder.parent))
with zipfile.ZipFile(archive) as z:
    if z.testzip() or len(z.namelist()) != len(set(assets)):
        raise ValueError("Verify the packaged assets")
print(f"{len(glyphs)} icons in two colorways, {len(art)} illustrations, {len(assets)} files in {archive}")
