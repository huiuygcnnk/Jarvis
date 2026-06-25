# JARVIS v8.0 — Stark HUD

A self-building Android APK project. Push it to GitHub once and **GitHub Actions compiles + signs the APK for you in the cloud** — no Android Studio, no PC, all from your phone.

---

## One-time setup

### 1. Upload these files to your empty `Jarvis` repo
On the repo's **Code** page, tap **Add file → Upload files**, then drag in **everything from this folder**, keeping the structure:

```
package.json
capacitor.config.json
debug.keystore
.gitignore
www/                     ← the web app (index.html, app.js, style.css, …)
.github/workflows/build.yml
.github/scripts/inject-permissions.js
```

> The GitHub web uploader keeps folders if you upload the whole tree at once. If it flattens `.github/...`, create those files manually via **Add file → Create new file** and type the path `.github/workflows/build.yml` (the slashes make the folders).

Tap **Commit changes**.

### 2. That's it — the build starts automatically
The moment you commit, the **Actions** tab kicks off a build. Open **Actions**, tap the running job, wait for the green check (~3–5 min the first time).

### 3. Download your APK
On the finished run's summary page, scroll to **Artifacts** → tap **JARVIS-apk** to download `JARVIS.apk`. Open it to install (allow "install from unknown sources" if asked).

### 4. First launch
Tap the gear (Settings) → paste your **Gemini API key**. Done.

---

## Updating later
Change any file in `www/` (the web app) and commit → a new APK builds automatically. Because the signing key is fixed (`debug.keystore`), new builds **install right over the old app** — no uninstall needed.

---

## How it works (so you can debug)
The workflow (`build.yml`) does, in the cloud:
1. `npm install` — pulls Capacitor
2. `npx cap add android` — generates the native Android project
3. injects all the permissions (camera, mic, contacts, calendar, SMS, calling, alarms…) into the manifest
4. `npx cap sync` — copies your `www/` web app in
5. `./gradlew assembleDebug` — builds + signs the APK with `debug.keystore`
6. uploads `JARVIS.apk` as an artifact

The `android/` and `node_modules/` folders are **generated during the build**, which is why they're git-ignored and not uploaded — the cloud creates them fresh each time.

## Notes / troubleshooting
- **Model:** defaults to `gemini-2.0-flash-exp`. If it 404s, switch model in Settings.
- **Web search** needs a Gemini key with Google Search grounding enabled.
- **Build failed?** Open the failed step in Actions to see the log. Most first-time failures are a Capacitor version hiccup — bump the versions in `package.json` (e.g. `^6.1.2` → latest 6.x) and re-commit.
- **Voice/mic not reacting:** grant the mic permission prompt on first use; Web Speech needs it.
- `debug.keystore` is a throwaway signing key (public password `android`) — fine for personal sideloading, not for Play Store.
