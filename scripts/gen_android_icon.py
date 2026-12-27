import os
from PIL import Image

src = "android/app/src/main/res/drawable-nodpi/noma_icon.png"
img = Image.open(src).convert("RGBA")
assert img.size == (1024, 1024), img.size

densities = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}

base = "android/app/src/main/res"
for d, size in densities.items():
    outdir = os.path.join(base, f"mipmap-{d}")
    os.makedirs(outdir, exist_ok=True)
    resized = img.resize((size, size), Image.LANCZOS)
    resized.save(os.path.join(outdir, "ic_launcher.png"))
    resized.save(os.path.join(outdir, "ic_launcher_round.png"))

# xxxhdpi foreground 432x432: scale source to full adaptive canvas; internal padding keeps the logo in the safe zone
fg_size = 432
fg = img.resize((fg_size, fg_size), Image.LANCZOS)
fg_dir = os.path.join(base, "mipmap-xxxhdpi")
os.makedirs(fg_dir, exist_ok=True)
fg.save(os.path.join(fg_dir, "ic_launcher_foreground.png"))

print("done")
