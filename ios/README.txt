AloPatra for iPhone and iPad (native app)

Build without a Mac:
1. Create a private repository on github.com and upload everything in this folder
   (GitHub Desktop is the easiest way, because it keeps the hidden .github folder).
2. Open the repository's Actions tab, choose "Build iOS app", then Run workflow.
3. When it finishes, download AloPatra-ipa from the run's Artifacts and unzip it.
   If it fails, download build-log instead and send it over.
4. On Windows, install Sideloadly, connect the iPhone or iPad, sign in with a free Apple ID,
   and drag AloPatra.ipa into Sideloadly. A free Apple ID needs a reinstall every 7 days.

Build on a Mac:
   npm install && npm run vendor
   bash ios/build.sh
   brew install xcodegen && cd ios && xcodegen generate && open AloPatra.xcodeproj
