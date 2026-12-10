# Ascent Driver: the phone app

The driver app is this React app wrapped with [Capacitor](https://capacitorjs.com). It opens on
the driver screen (`/driver`) and adds what a web page can't do:

- **Live location in the background.** Tracking keeps going with the screen locked. Android
  shows a "Sharing your location with dispatch" notification while it runs, as it requires.
  Positions are sent every ~15 s while moving and every 2 min while parked.
- **Push notifications** for new trips, document reminders and SOS acknowledgements
  (Firebase Cloud Messaging).
- **Navigate**, which opens Google Maps turn-by-turn to the next stop.

## What you need

- Android Studio (it installs the Android SDK and an emulator)
- The backend reachable from the phone over **HTTPS** (e.g. `https://api.yourcompany.co.ke`).
  The app runs on `https://localhost`, and Android blocks calls from there to plain `http://`.

## Build and install

```bash
cd frontend
# Point the app at your backend (build-time setting)
echo "VITE_API_BASE=https://api.yourcompany.co.ke/api" > .env.production.local

npm run android:sync   # build the web app and copy it into the Android project
npm run android:open   # open in Android Studio, then Run ▶ on a phone or emulator
```

Run `npm run android:sync` again after every frontend change.

For a release build: Android Studio → **Build → Generate Signed App Bundle / APK**.

## Turning on push notifications

Push needs a Firebase project (free):

1. In the [Firebase console](https://console.firebase.google.com), create a project and add an
   **Android app** with package name `com.ascenttransport.driver`.
2. Download `google-services.json` into `frontend/android/app/`. It's git-ignored, so each
   environment uses its own.
3. In **Project settings → Service accounts**, click **Generate new private key**. Save the
   JSON on the server and set `FIREBASE_CREDENTIALS_FILE=/path/to/that.json` in `backend/.env`.
4. Rebuild the app (`npm run android:sync`).

The app only asks for notification permission once the server reports Firebase is configured,
because registering without `google-services.json` crashes the app.

**Browser push** for dispatchers needs no Firebase. Run `python manage.py generate_vapid_keys`,
paste the two lines into `backend/.env` and restart. Dispatchers then see a **Turn on** prompt in
the notification bell.

## Location permission

On first use Android asks for location access. For tracking to continue with the screen off,
the driver must choose **Allow all the time** (Settings → Apps → Ascent Driver → Location).
Some phone makers (Xiaomi, Tecno, Infinix, Samsung) also stop background apps to save battery.
Set **Battery → Unrestricted** for the app on those phones.

## iOS

The same code works on iPhone (`npx cap add ios`), but building needs a Mac with Xcode and an
Apple Developer account ($99/year).

## Testing the web app on your phone (https over Wi-Fi)

Phones only allow location, push notifications and "Add to Home screen" on secure (https)
pages, so the dev server can run over https with a private development certificate.

1. Once: `npm run https:cert` (re-run it if this computer's Wi-Fi address changes).
2. Start the backend as usual, then the frontend with `npm run dev:https`.
   It prints the address to use, e.g. `https://192.168.8.63:5173`.
3. Phone on the **same Wi-Fi**. Once per phone, install the certificate authority so the
   site is trusted:
   - Open `https://<address>:5173/dev-ca.crt` and download it (tap through the one-time
     "not secure" warning).
   - Android: Settings → Security & privacy → More security settings → Encryption &
     credentials → Install a certificate → CA certificate → pick `ascent-dev-ca.crt`.
     (Menu names vary a little by phone; search Settings for "CA certificate".)
   - iPhone: open the downloaded profile in Settings → Profile Downloaded → Install, then
     Settings → General → About → Certificate Trust Settings → turn on "Ascent Transport dev CA".
4. Open `https://<address>:5173`, sign in, and allow location when asked.

All API calls, uploaded files and live updates go through that one address (the Vite dev
server passes them to Django), so nothing else needs to be reachable from the phone.

**No certificate option (Chrome on Android):** if you can't find where to install a CA
certificate, run `npm run dev:lan` instead (plain http on port 5174) and tell the phone's
Chrome to treat that one address as secure:
open `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, set it to **Enabled**, type
`http://<address>:5174` in its box, tap **Relaunch**, then open `http://<address>:5174`.
Location works; push notifications and installing as an app need the certificate route.

If the phone can't load the page: check it's on the same Wi-Fi (not mobile data), and that
the computer's firewall allows port 5173, e.g. `sudo ufw allow 5173/tcp`.

`certs/dev-ca.key` lets anyone who has it create certificates your phone would trust:
keep it on this computer (it is git-ignored). Remove the CA from the phone when you're done
testing.
