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

FramePilot checks for a new version when it starts and offers to open this page. Install the new
version over the old one; your projects and settings are kept.
