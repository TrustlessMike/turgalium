"""Package the website's SVG set and Blender originals for reuse.

From the project root, after render-tools.py has finished, run
python3 scripts/motion/export-icons.py /tmp/tools docs/audits/glyphs
Add --loops /tmp/loops to include the animated WebPs from pack-motion.py
and standalone animated SVGs. The gallery can be opened offline.
"""
import argparse
from html import escape
import re
import shutil
import zipfile
from pathlib import Path
from xml.etree import ElementTree

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("renders", type=Path, help="PNG directory from render-tools.py")
parser.add_argument("output", type=Path, help="Output directory for the gallery and ZIP")
parser.add_argument("--loops", type=Path, help="Standalone animated WebP directory")
args = parser.parse_args()

public = Path("public")
folder = args.output / ("Turgalium-Motion" if args.loops else "Turgalium-Icons")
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


def standalone_motion():
    # Use the same curves as the website, with a rest between repeats.
    css = (public / "icon-motion.css").read_text()
    start = css.index("@property")
    end = css.index("\n}", css.index("@keyframes tg-gesture"))
    track = css[start:end]
    track = re.sub(r"(\d+)%", lambda m: f"{int(m[1]) * .4:g}%", track)
    track += "\n  100% { --tg-pulse: 0; --tg-follow: 0; --tg-turn: 1; }\n}\n"
    return ("<style>" + escape(track, quote=False) + "@media (prefers-reduced-motion:no-preference){"
            "svg{animation:tg-gesture 1600ms cubic-bezier(.35,.04,.29,1) infinite}}</style>")


motion = standalone_motion() if args.loops else ""


def vector(body, mono=False, animated=False):
    if not animated:
        body = re.sub(r' style="transform:[^"]*"', '', body)
    art = body.replace("var(--facet,currentColor)", "currentColor" if mono else "#74f4e5")
    color = "" if mono else ' color="#bbbaff"'
    svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"'
           f' fill="none" stroke="currentColor"{color} stroke-width="1.9"'
           f' stroke-linecap="round" stroke-linejoin="round">{motion if animated else ""}{art}</svg>\n')
    ElementTree.fromstring(svg)
    return svg


for key, body in glyphs:
    path(f"icons/duotone/{key}.svg").write_text(vector(body))
    path(f"icons/mono/{key}.svg").write_text(vector(body, mono=True))
    if args.loops:
        path(f"icons/animated/{key}.svg").write_text(vector(body, animated=True))

for key in art:
    shutil.copyfile(args.renders / (key + ".png"), path(f"illustrations/{key}.png"))
    shutil.copyfile(public / f"art/{key}.webp", path(f"web/{key}.webp"))
    if args.loops:
        shutil.copyfile(args.loops / f"{key}.webp", path(f"illustrations/{key}.webp"))
for key in ("route", "filaments"):
    shutil.copyfile(public / f"art/{key}.svg", path(f"elements/{key}.svg"))
for key in ("icon-180", "icon-192", "icon-512", "maskable-512"):
    shutil.copyfile(public / f"icons/{key}.png", path(f"brand/{key}.png"))
shutil.copyfile(public / "logos/turgalium.svg", path("brand/turgalium.svg"))
shutil.copyfile(public / "icons/controls.svg", path("web/controls.svg"))
if args.loops:
    shutil.copyfile(public / "icon-motion.css", path("web/icon-motion.css"))
shutil.copyfile(Path("LICENSE"), path("LICENSE"))

def tile(key, illustration=False):
    if illustration:
        title = key.title()
        still, loop = f"illustrations/{key}.png", f"illustrations/{key}.webp"
        links = [(still, "PNG")]
    else:
        title = key
        still, loop = f"icons/duotone/{key}.svg", f"icons/animated/{key}.svg"
        links = [(still, "Color"), (f"icons/mono/{key}.svg", "Mono")]
    image = f'<img src="{still}" alt="">'
    if args.loops:
        image = (f'<button type="button" data-loop="{loop}" aria-label="Play {title}">'
                 f'{image}<strong>{title}</strong></button>')
        links.insert(0, (loop, "WebP" if illustration else "Motion"))
    else:
        image += f"<strong>{title}</strong>"
    actions = "".join(f'<a href="{ref}" download>{label}</a>' for ref, label in links)
    return f'<div>{image}<span class="downloads">{actions}</span></div>'


tiles = ''.join(tile(key, True) for key in art)
drawings = ''.join(tile(key) for key, _ in glyphs)
explanation = ("Select a drawing to replay it. The links below each drawing download individual files."
               if args.loops else "Save the transparent PNGs or use the optimized WebP copies in the web folder.")
playback = """
<script>
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
for (const button of document.querySelectorAll('button[data-loop]')) {
  const image = button.querySelector('img');
  const still = image.getAttribute('src');
  let timer;
  const reset = () => { clearTimeout(timer); image.src = still; };
  button.addEventListener('click', () => {
    if (reduce.matches) return;
    reset();
    image.src = button.dataset.loop;
    timer = setTimeout(reset, button.dataset.loop.endsWith('.webp') ? 2000 : 950);
  });
  reduce.addEventListener('change', () => { reset(); button.disabled = reduce.matches; });
  button.disabled = reduce.matches;
}
</script>""" if args.loops else ""
path("index.html").write_text("""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Turgalium artwork</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;max-width:1080px;padding:32px 5%;background:#080a20;color:#f2f4ff;
font:15px/1.5 -apple-system,system-ui,sans-serif}h1{display:flex;gap:12px;align-items:center;font-size:26px}
h2{font-size:20px;margin:32px 0 8px}p{color:#c3c7e5;margin:0 0 16px}a{color:#93eade;text-underline-offset:4px}
a:hover{color:#fff}section{display:grid;grid-template-columns:repeat(auto-fit,minmax(137px,1fr));gap:10px}
section>*{padding:15px 4px;border:1px solid #283057;border-radius:15px;background:#101431;text-align:center}
section img{display:block;width:33px;height:33px;margin:0 auto 12px}strong{display:block;margin:0 0 6px}
#art img{width:100%;height:auto;aspect-ratio:1}section div{font-size:14px}
.downloads{display:flex;justify-content:center;gap:9px;letter-spacing:-.02em}
section:not(#art){grid-template-columns:repeat(auto-fit,minmax(155px,1fr))}
@media(max-width:359px){section:not(#art){grid-template-columns:repeat(2,minmax(0,1fr))}.downloads{gap:5px}}
button{display:block;background:none;color:inherit;border:0;width:100%;padding:0;font:inherit;border-radius:8px}
button:enabled{cursor:pointer}button:enabled:hover{color:#adfff3}button:focus-visible{outline:2px solid #b9b6ff}
</style></head><body><h1><img width="40" height="40" alt="" src="brand/turgalium.svg">Turgalium</h1>
<p><a href="brand/turgalium.svg" download>Hourglass mark</a> · <a href="elements/route.svg" download>Wallet route</a> ·
<a href="elements/filaments.svg" download>Light trails</a> · <a href="web/controls.svg" download>SVG sprite</a></p>
<h2>3D illustrations</h2><p>""" + explanation + """</p>
<section id="art">""" + tiles + f"""</section>
<h2>{len(glyphs)} interface icons</h2><p>Use color on a dark background. Inline the monochrome SVG to inherit the surrounding text color.</p>
<section>{drawings}</section>{playback}</body></html>
""")

archive = folder.with_suffix(".zip")
with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as z:
    for asset in sorted(assets):
        z.write(asset, asset.relative_to(folder.parent))
with zipfile.ZipFile(archive) as z:
    if z.testzip() or len(z.namelist()) != len(set(assets)):
        raise ValueError("Verify the packaged assets")
print(f"{len(glyphs)} icons, {len(art)} illustrations, {len(assets)} files in {archive}")
