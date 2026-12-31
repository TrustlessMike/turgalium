"""Package the 42 Blender poses per icon into 6 × 7 transparent WebP sheets.

Run after render-tools.py from the project root. The site steps through one
sheet on demand. Optionally also export standalone looping WebPs for reuse:
python3 scripts/motion/pack-motion.py /tmp/motion --loops /tmp/loops
"""
import argparse
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("frames", type=Path)
parser.add_argument("--loops", type=Path)
parser.add_argument("--output", type=Path, default=Path("public/art/motion"))
args = parser.parse_args()
args.output.mkdir(parents=True, exist_ok=True)
if args.loops:
    args.loops.mkdir(parents=True, exist_ok=True)

with TemporaryDirectory() as tmp:
    sheet = Path(tmp) / "sheet.png"
    for icon in ("sweep", "portfolio", "assistant", "wallet", "activity"):
        source = args.frames / icon
        frames = sorted(source.glob("*.png"))
        if [f.name for f in frames] != [f"{i:03d}.png" for i in range(42)]:
            raise ValueError(f"Expected 42 consecutive frames in {source}")
        target = args.output / (icon + ".webp")
        subprocess.run([
            "ffmpeg", "-loglevel", "error", "-y", "-i", source / "%03d.png",
            "-vf", "format=rgba,tile=6x7", "-frames:v", "1", sheet,
        ], check=True)
        subprocess.run([
            "cwebp", "-quiet", "-q", "80", "-alpha_q", "84", "-m", "6", "-mt",
            sheet, "-o", target,
        ], check=True)
        print(f"{icon} • {target.stat().st_size:,} bytes", flush=True)
        if args.loops:
            subprocess.run([
                "img2webp", "-loop", "0", "-min_size", "-lossy", "-q", "84",
                "-m", "5", "-d", "36", *frames[:-1], "-d", "1150", frames[-1],
                "-o", args.loops / target.name,
            ], check=True)
