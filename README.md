# AloPatra (আলোপত্র)

A calm, green PDF reader and editor for Windows, Android, iPad and iPhone. *আলো* is light, *পত্র* is page.

Everything runs on your device. Files are never uploaded, and text recognition works offline.

<p align="center">
  <img src="docs/windows-light.png" width="48%" alt="AloPatra on Windows, light theme">
  <img src="docs/windows-dark.png" width="48%" alt="AloPatra on Windows, dark theme">
</p>
<p align="center">
  <img src="docs/ipad.png" width="62%" alt="AloPatra on iPad">
  <img src="docs/phone.png" width="22%" alt="AloPatra on a phone">
</p>

## Download
- **Windows 11:** [AloPatra-Setup.exe](https://github.com/LogicForgeSys/AloPatra/releases/tag/v1.0.1-win)
- **Android:** [AloPatra.apk](https://github.com/LogicForgeSys/AloPatra/blob/main/AloPatra-source%20Android.zip) (allow "install unknown apps" when asked)
- **iOS:** [AloPatra-iOS.zip](https://github.com/LogicForgeSys/AloPatra/blob/main/AloPatra-source%20iOS.zip) (not on the App Store; you build it once and sideload it)
- ## iOS installation guide
AloPatra runs on iOS as a Home Screen web app. Follow the steps in [HOW-TO-INSTALL-ON-iOS.txt](https://github.com/LogicForgeSys/AloPatra/blob/main/HOW-TO-INSTALL-ON-iOS.txt) to host the folder and add it from Safari.

All files are on the [Releases page](https://github.com/LogicForgeSys/AloPatra/releases/latest). These are early builds, so please report problems under Issues.

### Source code downloads
- [Windows source](AloPatra-source%20Windows.zip?raw=true)
- [Android source](AloPatra-source%20Android.zip?raw=true)
- [iOS source](AloPatra-source%20iOS.zip?raw=true)

## Features
- **Mark up:** highlight, underline, strike through, pen, shapes, text boxes, notes, stamps, images
- **Forms and signatures:** fill form fields, draw or type a signature
- **Page tools:** merge, split, reorder, rotate, crop, watermark
- **Protect:** password protection with AES-256
- **Scanned pages:** offline text recognition for English and Bangla, so scans become searchable
- **Reading:** light, dark, midnight and sepia themes, single page, continuous and two-page layouts, focus mode, presentation mode, read aloud, bookmarks, search
- **Command palette:** press Ctrl+K (Cmd+K on Apple devices) to find any tool

Markup is saved inside the PDF, so other readers show it too, and AloPatra can still edit it later.

## Platforms and status
| Platform | Folder | Status |
|---|---|---|
| Windows 11 | `main.js`, `build/` | Most tested. Tested in Electron on Linux; the installer has not been run on Windows by the author yet. |
| Android 8+ | `android/` | The web layer is tested in a phone-sized browser. The Java shell has not been run on a device. |
| iPad / iPhone (web app) | `ipad/` | Tested in an iPad-sized browser. Not tried in Safari on a real device. |
| iPad / iPhone (native app) | `ios/` | Not compiled yet. Builds in the cloud through GitHub Actions. |

Known gaps: editing existing PDF text, Office conversion, certificate signatures, cloud sync. Bangla text recognition is not perfect. Printing and read-aloud audio are untested on real hardware.

Bug reports with a screenshot are very welcome.

## Build from source
All platforms share the code in `app/`. First run `npm install` and `npm run vendor` (Node.js 22 or newer).

**Windows**

    npm start            # run the app
    npm run pack         # builds dist/win-unpacked/AloPatra.exe
    npm run installer    # also needs NSIS (makensis) on the PATH

**Android** (needs `aapt2`, `javac`, `dalvik-exchange`, `zipalign`, `apksigner` and an `android.jar`)

    bash android/build.sh      # writes android/out/AloPatra.apk

The script creates its own signing key the first time (`android/alopatra.keystore`). Keep that file private and backed up, because an update only installs over an older version if it is signed with the same key. It is excluded from git.

**iPad web app**

    bash ipad/build.sh         # writes ipad/out/site

Upload that folder to any HTTPS host, open it in Safari, then Share, Add to Home Screen.

**iPhone and iPad native app**
Push the repository to GitHub and run the **Build iOS app** workflow from the Actions tab. It produces an unsigned `AloPatra.ipa`, which you can install from Windows with [Sideloadly](https://sideloadly.io) and a free Apple ID (renew every 7 days). On a Mac:

    bash ios/build.sh
    brew install xcodegen && cd ios && xcodegen generate && open AloPatra.xcodeproj

## Where things are
    app/                    the reader, shared by every platform
      js/app.js             tabs, toolbar, sidebar, home, shortcuts
      js/viewer.js          page rendering
      js/annots.js          markup tools
      js/pdfops.js          writing PDFs, encryption, page assembly
      js/features.js        page tools, text recognition, signatures, export, print
      js/reading.js         search, read aloud, presentation
    main.js, preload.js     Windows shell (Electron)
    android/                Android shell (Java WebView) and touch layout
    ios/                    native iPhone/iPad shell (Swift WKWebView)
    ipad/                   installable web app for iPad and iPhone

## About
Built by Arnob, an EEE student at BUET, with Claude (Anthropic) as the coding assistant.

## License
MIT, see [LICENSE](LICENSE). Third-party libraries and their licenses are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
