#!/bin/bash
# Builds the bundled Luna Multiplayer server (MIT) with the Orbital Coop hosting patch.
# usage: build-server.sh <work dir> <rid: win-x64|linux-x64> <out dir>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); work=$1; rid=$2; out=$3
[ -d "$work/.git" ] || git clone --depth 1 -b 0.30.0-Draft https://github.com/LunaMultiplayer/LunaMultiplayer.git "$work"
cd "$work"
[ -f Server/CoopHosting.cs ] || git apply "$here/orbital-coop-server.patch"
hidden=false; [ "$rid" = win-x64 ] && hidden=true   # no console window behind the game
dotnet publish Server/Server.csproj -c Release -r "$rid" --self-contained true -p:CoopHidden=$hidden -p:DebugType=none -p:SatelliteResourceLanguages=en -o "$out"
cp LICENSE "$out/LunaMultiplayer-LICENSE.txt"
# Luna Compat's server half (MIT). Without it every player gets a warning and SCANsat maps are not shared.
# Its released file was made for an older server and crashes on this one, so build it against ours.
lc="$work-compat"; rev=bc16b78e589c930b1555a273b841c381f899124b
[ -d "$lc/.git" ] || git clone -q https://github.com/TheXankriegor/LunaCompat.git "$lc"
git -C "$lc" checkout -q "$rev"
mkdir -p "$out/Plugins"
dotnet build "$here/LunaCompatServer.csproj" -c Release -v q "-p:Compat=$lc" "-p:ServerBin=$work/Server/bin/Release/net10.0/$rid" -o "$lc/out"
cp "$lc/out/LunaCompatServerPlugin.dll" "$out/Plugins/"
cp "$lc/LICENSE" "$out/LunaCompat-LICENSE.txt"
