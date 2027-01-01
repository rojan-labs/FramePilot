## Installing

FramePilot is not code-signed yet, so your operating system asks you to confirm the first launch.
This happens once per install.

**macOS** (Apple Silicon: the `.dmg` with `arm64` in its name; Intel: the other one)

1. Open the `.dmg` and drag FramePilot to Applications.
2. Open FramePilot. macOS says it cannot verify the developer. Click **Done**.
3. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to
   FramePilot. Confirm with your password.

If macOS instead says FramePilot "is damaged and can't be opened", run this in Terminal, then open
it again:

```sh
xattr -dr com.apple.quarantine /Applications/FramePilot.app
```

**Windows**

Run the `Setup.exe`. If SmartScreen says "Windows protected your PC", click **More info → Run
anyway**.

**Linux**

```sh
chmod +x FramePilot-*.AppImage && ./FramePilot-*.AppImage
```

or install the `.deb` with `sudo apt install ./framepilot_*_amd64.deb`.

## Verifying your download

Each platform's `SHA256SUMS-*.txt` lists the checksum of its installers. Compare it with
`shasum -a 256 <file>` (macOS/Linux) or `Get-FileHash <file>` (Windows PowerShell).

## Updating

From 0.2.0 on, FramePilot updates itself: click **Update** in the top bar, then restart when you are
ready. The `.deb`, and a copy FramePilot cannot replace, open this page instead. From 0.1.1 or older,
install the new version over the old one. Your projects and settings are kept either way.
