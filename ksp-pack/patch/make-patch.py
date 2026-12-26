"""Makes patch.ps1 and the files it serves from the last build. usage: python3 make-patch.py"""
import hashlib, os, shutil, zlib

here = os.path.dirname(os.path.abspath(__file__)); root = os.path.dirname(here)
files = [
    ("build/plugin/OrbitalCoop.dll", "GameData/OrbitalCoop/Plugins/OrbitalCoop.dll"),
    ("build/server-win/Plugins/LunaCompatServerPlugin.dll", "OrbitalCoop/Server/Plugins/LunaCompatServerPlugin.dll"),
    ("build/server-win/LunaCompat-LICENSE.txt", "OrbitalCoop/Server/LunaCompat-LICENSE.txt"),
]
crc = lambda b: "%08x" % zlib.crc32(b)
rows = []
for src, to in files:
    src = os.path.join(root, src); name = os.path.basename(src); shutil.copy(src, os.path.join(here, name))
    data = open(src, "rb").read()
    rows.append(f"  @{{ Name = '{name}'; Hash = '{hashlib.sha256(data).hexdigest()}'; Crc = '{crc(data)}'; To = '{to}' }}")
# The same identity the installer works out in Pack.Load, so patched and freshly installed games can play together.
lock = open(os.path.join(root, "installer/pack/lock.json"), encoding="utf-8-sig", newline="").read()
pack = hashlib.sha256((lock + crc(open(os.path.join(root, files[0][0]), "rb").read())).encode()).hexdigest()[:12]
text = open(os.path.join(here, "patch.template.ps1")).read()
text = text.replace("@FILES@", ",\n".join(rows)).replace("@IDCRC@", crc(pack.encode())).replace("@ID@", pack)
open(os.path.join(here, "patch.ps1"), "w").write(text)
print("pack", pack)
