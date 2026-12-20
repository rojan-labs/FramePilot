#!/bin/sh
# FramePilot installer for macOS and Linux.
#
#   curl -fsSL https://framepilot.rojanacharya.com/install.sh | sh
#
# Served by the website from apps/website/public. The same file is on GitHub at
# https://raw.githubusercontent.com/rojan-labs/FramePilot/main/apps/website/public/install.sh
#
# Downloads the latest published release for this machine, checks it against the release's
# SHA-256 sums, and installs it:
#   macOS  FramePilot.app into /Applications (or ~/Applications when that is not writable)
#   Linux  the AppImage into ~/.local/share/framepilot, a `framepilot` link in ~/.local/bin,
#          and a desktop entry so it shows up in the app launcher
#
# Everything runs inside main(), so a download cut off mid-pipe executes nothing.

set -eu

REPO="rojan-labs/FramePilot"
API_URL="https://api.github.com/repos/$REPO/releases/latest"
DOWNLOAD_PAGE="https://github.com/$REPO/releases/latest"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'framepilot: %s\n' "$*" >&2
  exit 1
}
need() { command -v "$1" >/dev/null 2>&1 || fail "this installer needs '$1'."; }

# Prints the download URLs of the latest release, one per line. The GitHub JSON is read with grep
# and sed because jq is not installed everywhere.
release_urls() {
  curl -fsSL -H 'Accept: application/vnd.github+json' "$API_URL" |
    grep -o '"browser_download_url": *"[^"]*"' |
    sed 's/.*"\(https:[^"]*\)"$/\1/'
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# Compares by hash, not by file name: the sums are written before upload, and GitHub renames
# assets with spaces, so a name lookup can miss.
verify() {
  file=$1
  sums_url=$2
  if [ -z "$sums_url" ]; then
    say "No checksum file in this release; skipping verification."
    return
  fi
  curl -fsSL "$sums_url" -o "$TMP_DIR/SHA256SUMS.txt"
  actual=$(sha256_of "$file")
  grep -qi "^$actual" "$TMP_DIR/SHA256SUMS.txt" || fail "checksum mismatch for $(basename "$file"). Nothing was installed."
  say "Checksum verified."
}

install_mac() {
  dmg=$1
  # A volume name can contain spaces, so take everything after the second tab.
  mount_point=$(hdiutil attach -nobrowse -readonly -noautoopen "$dmg" | grep '/Volumes/' | tail -n 1 | cut -f3-)
  [ -n "$mount_point" ] || fail "could not open $(basename "$dmg")."
  MOUNTED="$mount_point"

  app_source="$mount_point/FramePilot.app"
  [ -d "$app_source" ] || fail "FramePilot.app is not in the disk image."

  target_dir="/Applications"
  if [ ! -w "$target_dir" ]; then
    target_dir="$HOME/Applications"
    mkdir -p "$target_dir"
  fi

  if pgrep -xq FramePilot 2>/dev/null; then
    fail "FramePilot is running. Quit it, then run this again."
  fi

  rm -rf "$target_dir/FramePilot.app"
  ditto "$app_source" "$target_dir/FramePilot.app"
  hdiutil detach -quiet "$mount_point" || true
  MOUNTED=""

  say "Installed FramePilot in $target_dir."
  say "Open it with: open -a FramePilot"
}

install_linux() {
  appimage=$1
  data_home=${XDG_DATA_HOME:-$HOME/.local/share}
  app_dir="$data_home/framepilot"
  bin_dir="$HOME/.local/bin"
  mkdir -p "$app_dir" "$bin_dir" "$data_home/applications"

  mv "$appimage" "$app_dir/FramePilot.AppImage"
  chmod +x "$app_dir/FramePilot.AppImage"
  ln -sf "$app_dir/FramePilot.AppImage" "$bin_dir/framepilot"

  cat >"$data_home/applications/framepilot.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=FramePilot
Comment=Video editor with an AI agent
Exec="$app_dir/FramePilot.AppImage" %U
Terminal=false
Categories=AudioVideo;Video;AudioVideoEditing;
EOF

  say "Installed FramePilot in $app_dir."
  case ":$PATH:" in
    *":$bin_dir:"*) say "Run it with: framepilot" ;;
    *) say "Run it with: $bin_dir/framepilot  (add $bin_dir to your PATH to type just 'framepilot')" ;;
  esac
  # AppImages mount themselves with FUSE 2, which several current distros leave out.
  if command -v ldconfig >/dev/null 2>&1 && ! ldconfig -p 2>/dev/null | grep -q 'libfuse\.so\.2'; then
    say "If it does not start, install FUSE 2 (Ubuntu and Debian: sudo apt install libfuse2t64, or libfuse2 on older releases)."
  fi
}

cleanup() {
  if [ -n "${MOUNTED:-}" ]; then hdiutil detach -quiet "$MOUNTED" || true; fi
  rm -rf "$TMP_DIR"
}

main() {
  need curl
  os=$(uname -s)
  arch=$(uname -m)

  # A shell running under Rosetta reports x86_64 on Apple Silicon; ask the hardware instead.
  if [ "$os" = "Darwin" ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = "1" ]; then
    arch=arm64
  fi

  case "$os/$arch" in
    Darwin/arm64)
      pattern='/FramePilot-[0-9.]*-arm64\.dmg$'
      sums_pattern='SHA256SUMS-macOS-ARM64'
      ;;
    Darwin/x86_64)
      pattern='/FramePilot-[0-9.]*\.dmg$'
      sums_pattern='SHA256SUMS-macOS-X64'
      ;;
    Linux/x86_64 | Linux/amd64)
      pattern='\.AppImage$'
      sums_pattern='SHA256SUMS-Linux-X64'
      ;;
    *) fail "there is no FramePilot build for $os $arch yet. See $DOWNLOAD_PAGE" ;;
  esac

  say "Finding the latest FramePilot release..."
  urls=$(release_urls) || fail "could not reach GitHub. Check your connection and try again."
  url=$(printf '%s\n' "$urls" | grep -E "$pattern" | head -n 1 || true)
  sums_url=$(printf '%s\n' "$urls" | grep "$sums_pattern" | head -n 1 || true)
  [ -n "$url" ] || fail "the latest release has no build for $os $arch. See $DOWNLOAD_PAGE"

  TMP_DIR=$(mktemp -d)
  MOUNTED=""
  trap cleanup EXIT INT TERM

  file="$TMP_DIR/$(basename "$url")"
  say "Downloading $(basename "$url")..."
  curl -fL --progress-bar "$url" -o "$file"
  verify "$file" "$sums_url"

  case "$os" in
    Darwin) install_mac "$file" ;;
    Linux) install_linux "$file" ;;
  esac
}

main "$@"
