#!/bin/bash
# Builds OrbitalCoop-Setup.exe. Needs git, zip, unzip, curl, python3 and the .NET 10 SDK.
# usage: build.sh   (everything is made in ./build)
set -euo pipefail
cd "$(dirname "$0")"; b=$PWD/build; mkdir -p "$b"
if [ ! -d "$b/lmp-client" ]; then      # the released client, only to compile against
  curl -fsSL -o "$b/lmp.zip" "$(python3 -c "import json;print(next(m['download'][0] for m in json.load(open('installer/pack/lock.json'))['mods'] if m['identifier']=='LunaMultiplayer'))")"
  mkdir -p "$b/lmp-x" "$b/lmp-client"; unzip -qo "$b/lmp.zip" -d "$b/lmp-x"
  find "$b/lmp-x" -path '*LunaMultiplayer/Plugins/*.dll' -exec cp {} "$b/lmp-client/" \;
fi
dotnet build coop/Plugin/OrbitalCoop.csproj -c Release -v q "-p:LmpDir=$b/lmp-client" -o "$b/plugin"
server/build-server.sh "$b/lmp-src" win-x64 "$b/server-win"
rm -f "$b/server.zip"; (cd "$b/server-win" && zip -q -9 -r "$b/server.zip" .)
dotnet build installer/Installer.csproj -c Release -v q "-p:PluginDll=$b/plugin/OrbitalCoop.dll" "-p:ServerZip=$b/server.zip" -o "$b/setup"
ls -l "$b/setup/OrbitalCoop-Setup.exe"
