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
