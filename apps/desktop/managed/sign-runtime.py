"""Sign native executables and libraries before the relocatable runtime is archived."""
import os
import pathlib
import subprocess
import sys

root = pathlib.Path(sys.argv[1])
identity = os.environ["GRAPHITI_SIGN_IDENTITY"]
magics = {bytes.fromhex(s) for s in (
    "feedface", "cefaedfe", "feedfacf", "cffaedfe",
    "cafebabe", "bebafeca", "cafebabf", "bfbafeca",
)}
for entry in sorted(root.rglob("*")):
    if entry.is_symlink() or not entry.is_file():
        continue
    with entry.open("rb") as stream:
        if stream.read(4) not in magics:
            continue
    # Universal Java class files use the same magic as fat Mach-O files.
    description = subprocess.check_output(["/usr/bin/file", "-b", str(entry)], text=True)
    if "Mach-O" not in description:
        continue
    subprocess.run(["/usr/bin/codesign", "--force", "--timestamp", "--options", "runtime",
                    "--sign", identity, str(entry)], check=True)
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", str(entry)], check=True)
