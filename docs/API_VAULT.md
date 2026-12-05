# Bitget API Vault

Where: **Assets tab → key icon** (also the "Configure API Keys" link). Venue: Bitget only. Credentials saved by older versions for other venues are erased when the app starts.

## Storage
- `data/SecureStore.kt` encrypts every field with AES-256-GCM using a non-exportable Android Keystore key
  (`jp_sigma_fx_api_vault_v2`). Ciphertext lives in the private `venue_vault_v2` SharedPreferences file.
- Every save is read back from disk and decrypted; success is only reported if the data round-trips.
- Before saving, the key passes an encrypt/decrypt self-test. If the device key was lost or changed, the vault
  resets itself and tells the user, instead of saving data that could never be read again.
- `status(venue)` / `snapshot()` report `Empty`, `Saved(maskedKey, savedAt)` or `Unreadable`. Reads never create a key.
- All Keystore calls are blocking: the UI runs them on `Dispatchers.IO`, never during composition.

## Form (`ui/screens/ApiVaultDialog.kt`)
- Full-screen dialog: cannot be dismissed by swiping or tapping outside; Close button or Back only.
  The Save button is pinned above the keyboard and the fields scroll.
- Drafts are kept per venue in memory (`VaultDrafts`, owned by `AssetsScreen`), so closing the dialog or
  switching venue never loses typed values. Drafts are never written to disk or saved-instance state.
- Validation lives in `data/VaultFormat.kt` (unit tested): required fields per venue, no stray whitespace in
  exchange keys, Bitget passphrase required.
- Per-venue status card with masked key, save time and a confirmed **Remove** action; secrets have show/hide.

## Tests
`app/src/test/java/com/scalper/bot/VaultFormatTest.kt` covers the validation and masking rules.
Keystore behaviour needs a device or emulator and is not covered by JVM unit tests.
