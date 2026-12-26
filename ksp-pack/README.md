# Orbital Coop

One Windows 11 installer for Kerbal Space Program 1.12.5: the real Solar System, about 3,400 extra parts, better visuals and sound, and a multiplayer mod for building the same rocket together.

## Use it
1. Run `OrbitalCoop-Setup.exe`, check the game folder, press **Install**. It needs about 15 GB free and 16 GB of memory.
2. Send the same exe to your friend. Both need the same file, or shared building refuses to start.
3. Start the game and accept Luna Multiplayer's notice once.
4. One player: main menu, **Host a game**, **Start hosting**, copy the invite, **Enter my game**. The other: **Join a friend**, paste, **Connect**.
5. In the VAB or SPH each player has a private hangar. Press **Share my craft** and the friend can join it.

Old mods, saves and settings are moved to `<game>/OrbitalCoop/Backup ...`. **Bring back my old mods** restores them. Saves made with the pack are kept for the next install.

If the host sees "Your router did not open the port", forward the shown UDP port, or both install Tailscale and use the host's Tailscale address in the invite.

## How shared building works
The player who shares the craft decides the order of edits. A part someone holds, or whose menu is open, is locked for everyone else, together with what it is attached to. Two edits to the same part at the same moment: the first wins and the other is put back with a message. Undo takes back only your own work.

## Folders
| | |
|---|---|
| `modlist.json`, `mirrors.json`, `tools/lock.py` | the chosen mods, resolved with CKAN's data into `installer/pack/lock.json` |
| `installer/` | the installer; `Tests/` runs it against a fake game, a broken web server and simulated power cuts |
| `coop/Core` | shared building, no game code; `coop/Tests` fuzzes it, `coop/NetTest` runs it through the real server on a bad line, `coop/DrawTest` runs the real `SmartDraw.cs` through random flights |
| `coop/Plugin` | the KSP plugin; `coop/Stubs` is compile-only |
| `server/` | patch for the bundled Luna Multiplayer server (MIT) |
| `tools/ApiCheck` | compares the game functions the plugin calls with those released mods call |

Build with `./build.sh`. Mods are not in this repository or in the exe; the installer fetches each from its author and checks its SHA-256.
