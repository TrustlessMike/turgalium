"""Render from a local build with Playwright Chromium and ffmpeg.
blender -b --factory-startup -P scripts/motion/render-tiles.py -- /tmp/camera 512 16 36
python3 scripts/motion/export-film.py /tmp/camera /tmp/Turgalium.mp4 --port 4493 --web
"""
import argparse
import base64
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('camera', type=Path)
parser.add_argument('output', type=Path)
parser.add_argument('--port', type=int, default=4493)
parser.add_argument('--proof', action='store_true', help='Write storyboard frames only')
parser.add_argument('--web', action='store_true', help='Encode the 1440 × 810 site video from the 1080p capture')
args = parser.parse_args()
assets = Path(__file__).resolve().parent
args.output.parent.mkdir(exist_ok=True, parents=True)
shots = [base64.b64encode((args.camera / f'brand{i:02}.png').read_bytes()).decode() for i in range(36)]

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={'width':1920,'height':1080},service_workers='block')
    page.goto(f'http://127.0.0.1:{args.port}/',wait_until='domcontentloaded')
    page.wait_for_selector('#turgaliumHeroSvg[data-hero-engine="gsap"]',timeout=10000)
    page.add_style_tag(path=str(assets/'film.css'))
    page.evaluate((assets/'film.js').read_text(),shots)
    session = page.context.new_cdp_session(page)

    def frame(t):
        page.evaluate('t=>window.frameAt(t)',t)
        data = session.send('Page.captureScreenshot',{'format':'jpeg','quality':97,'optimizeForSpeed':True})
        return base64.b64decode(data['data'])

    if args.proof:
        for i,t in enumerate([.05,1.6,2.93,3.6,5.35,6.39,6.85,8.3,10.05,10.52,11.31,13.8]):
            (args.output.parent/f'shot{i:02}.jpg').write_bytes(frame(t))
    else:
        # Downsample during encoding to avoid transcoding a compressed master.
        scale = 'scale=1440:810:flags=lanczos:out_range=full:' if args.web else 'scale='
        quality = (['-crf','23','-preset','slow','-g','60','-color_range','pc'] if args.web
                   else ['-crf','16','-preset','fast'])
        command = [
            'ffmpeg','-y','-loglevel','error','-f','image2pipe','-framerate','30','-vcodec','mjpeg',
            '-i','-','-vf',scale+'out_color_matrix=bt709,format=yuv420p','-c:v','libx264',
            '-threads','5',*quality,'-colorspace','bt709','-color_primaries',
            'bt709','-color_trc','bt709','-an','-movflags','+faststart',str(args.output),
        ]
        with subprocess.Popen(command, stdin=subprocess.PIPE) as enc:
            for i in range(420):
                enc.stdin.write(frame(i/30))
                if i%60 == 0:
                    print('frame',i,flush=True)
        if enc.returncode:
            raise subprocess.CalledProcessError(enc.returncode, command)
    browser.close()
