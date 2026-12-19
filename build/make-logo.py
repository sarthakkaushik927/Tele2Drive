"""TeleDrive logo: white paper plane over a drive on the app accent blue (#1458b8)."""
import sys
from PIL import Image, ImageDraw
ACCENT = (20, 88, 184, 255); DEEP = (12, 60, 132, 255); WHITE = (255, 255, 255, 255); PALE = (205, 223, 248, 255)
N = 1024

def draw():
    im = Image.new('RGBA', (N, N), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.rounded_rectangle((32, 32, N - 32, N - 32), radius=200, fill=ACCENT)
    # drive body
    d.rounded_rectangle((176, 624, 848, 836), radius=56, fill=WHITE)
    d.rounded_rectangle((256, 714, 600, 746), radius=16, fill=ACCENT)   # slot
    d.ellipse((704, 698, 768, 762), fill=ACCENT)                         # LED
    # paper plane: white upper wing, pale folded lower wing
    tip, left, fold, tail = (824, 168), (200, 392), (440, 468), (560, 560)
    d.polygon([left, tip, fold], fill=WHITE)
    d.polygon([fold, tip, tail], fill=PALE)
    d.polygon([fold, tail, (452, 548)], fill=DEEP)
    return im

def main(out):
    """Writes icon.png (512 px), a multi-size icon.ico and icon-1024.png into `out`."""
    big = draw()
    sizes = [16, 24, 32, 48, 64, 128, 256]
    big.resize((512, 512), Image.LANCZOS).save(f'{out}/icon.png')
    big.resize((256, 256), Image.LANCZOS).save(f'{out}/icon.ico', sizes=[(s, s) for s in sizes])
    big.save(f'{out}/icon-1024.png')

if __name__ == '__main__':
    # Run: python build/make-logo.py assets
    main(sys.argv[1] if len(sys.argv) > 1 else 'assets')
