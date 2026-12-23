# PixelMod Launcher

A home screen launcher for Android 14+ (built with the Pixel 8 in mind). No root, no overlays, no system changes.

## Two builds
`pixel8` and `pixel5a` (Pixel 5a 5G) share the same code and differ in app name and ID. Both need Android 14.
The screen runs at its own highest refresh rate. Imported videos larger than the screen are scaled down.
Videos referenced by file path in the config are played as they are.

## Install the APK
1. Open the APK on the phone and allow "Install unknown apps" for the app you opened it from.
2. Open **PixelMod Launcher** and try it before making it the default.
3. To make it the default: Android Settings > Apps > Default apps > Home app.

## Getting back to the stock launcher
- Tap **EMERGENCY EXIT** (home, app drawer, mod settings, safe mode), then pick Pixel Launcher.
- Or triple-tap the top-right corner, or press volume-down three times quickly.
- If the launcher itself is broken: Android Settings > Apps > Default apps > Home app, or uninstall it.

After an emergency exit or a crash the launcher stays in Safe Mode until you tap **RESTART FULL LAUNCHER**.

## Home screen
- Hold an icon and drag to move it, into or out of the dock. Hold at a side edge to change page.
- Drop an app onto the middle of another to make a folder. Tap the folder name to rename it.
- Hold and release an icon for its menu. Drag it to **Remove** at the top to take it off home.
- Swipe up for all apps; hold an app there to add it back to home.
- Home screen widgets are not supported.

## Today page and feel
- Swipe right from home. **Customize** adds, removes, reorders, resizes and recolors widgets.
- Weather: choose a city, tap the temperature to switch units, pull down to refresh. Data from open-meteo.com
  (free for non-commercial use); only the city's coordinates are sent. No location permission.
- The status pill shows timers and, with notification access, ongoing navigation, calls, media and ride ETAs.
  It lives inside the launcher; it cannot cover other apps or the camera cutout.
- Open and close animations of other apps are drawn by Android and cannot be changed by a launcher.

See [CHECKLIST.md](CHECKLIST.md) for what has been tested.

## Claude Code (built in)
Open **Claude Code** in the dock and press **Set up Claude Code**. It downloads Ubuntu (from ubuntu.com) and Claude Code
(from the official npm package), checks both against their checksums, and opens the terminal. No Termux needed.
Sign in by picking a login method; the sign-in page opens in your browser. Copy the code and press **Paste**, then **Enter**.

**Turn on phone control** lets Claude use `phone screen`, `phone tap X Y`, `phone swipe`, `phone type`, `phone open`.
Android makes you enable this yourself under Accessibility (if greyed out: App info > menu > Allow restricted settings).
While on, anything on screen can be read and operated. Password fields are hidden, it refuses when locked, each action
shows a toast, and Emergency exit switches it off. Leave Claude Code's permission prompts on.

## Make it your home screen
Press **Make this my home screen** on the home page, or Android Settings > Apps > Default apps > Home app.
Swipe down on home for the built-in panel (controls and notifications). Swiping from the very top edge, the lock screen
and recent apps remain Android's; a launcher cannot replace them.

## Mods
Mod Settings > MODS: switch built-in mods on or off, or **ADD MOD** to import a `.json` file.
A mod only changes settings; it cannot run code.

```json
{
  "name": "Lime Cube",
  "description": "Green cube scrolling",
  "settings": { "accent": "#39FF14", "scrollEffect": "cube", "animationSpeed": 1.4 }
}
```

| Setting | Values |
|---|---|
| animationSpeed | 0.25 to 3 |
| accent | `#RRGGBB` |
| listEffect (app drawer) | smooth, none, fade, flip, bounce, color, permanent color, glitch, rotate, zoom, drop, stretch, slide, grid |
| scrollEffect (home pages) | smooth, slide, cube, stack, wheel, tilt, zoom, flip |
| hudStyle | card, compact, hidden |
| columns | 3 to 6 |
| particles, particleTrails | true, false |
| particleCount | 4 to 60 |
| video | empty (bundled wallpaper), `none`, `imported`, or a path to an .mp4/.webm |

## Build it yourself
Open this `PixelModLauncher` folder in Android Studio (JDK 17 or newer), let it sync, then:
- Optimised build (smooth, use this one): `./gradlew assembleRelease`. Output: `app/build/outputs/apk/<pixel8 or pixel5a>/release/`. It is signed with your local debug key.
- Signed release: **Build > Generate Signed App Bundle / APK > APK**, create a new keystore, choose `pixel8Release` or `pixel5aRelease`.
  Keep the keystore private and backed up; updates must be signed with the same key.

Changing the signing key means uninstalling the old app first.
