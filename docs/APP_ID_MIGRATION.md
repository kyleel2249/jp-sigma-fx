# Moving from `com.scalper.bot` to `com.jpsigmafx.app`

Releases up to 1.1.1015 use app ID `com.scalper.bot`. Releases from 1.1.1017 use `com.jpsigmafx.app`, which matches
`app/google-services.json`. All are signed with the same key, but Android never updates one app ID with another, so an
old install rejects the update ("The release belongs to a different app package").

Do this once on each phone:

1. In the old app, stop auto-trading and check open positions.
2. Download `app-release.apk` from the newest [release](https://github.com/kyleel2249/jp-sigma-fx/releases) and install it.
3. Sign in and enter the exchange API keys again. Keys and settings are stored per app and do not transfer.
4. Uninstall the old app. The new app shows a button for this while the old one is installed.

Later updates work from **Assets > Update App**.

The Kotlin namespace stays `com.scalper.bot`. It names source packages only and is not the installed app ID.
