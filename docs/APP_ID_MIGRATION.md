# App ID: `com.scalper.bot`

The installed app ID is `com.scalper.bot`, matching `app/google-services.json` (Firebase project `com-scalper-bot`).
Releases 1.1.1017 and 1.1.1018 were built as `com.jpsigmafx.app` by mistake. Android never updates one app ID with
another, so existing installs rejected them.

## If you have `com.scalper.bot` (1.1.1015 or earlier)

Use **Assets > Update App**. It installs over the current app and keeps your sign-in, API keys and settings.

## If you installed 1.1.1017 or 1.1.1018

That is a second app. Stop its auto-trading and check open positions, then uninstall it from Android settings.
Its "uninstall old app" button removes the **correct** app, so do not use it. Then install or update the
`com.scalper.bot` build.

## Changing the app ID or signing key

Do not. CI fails if the release APK has a different app ID or signing certificate from the published releases.
The Kotlin namespace is also `com.scalper.bot`.
