# FramePilot installer for Windows.
#
#   irm https://framepilot.rojanacharya.com/install.ps1 | iex
#
# Served by the website from apps/website/public. The same file is on GitHub at
# https://raw.githubusercontent.com/rojan-labs/FramePilot/main/apps/website/public/install.ps1
#
# Downloads the latest published release's installer, checks it against the release's SHA-256
# sums, and runs it silently for the current user (no administrator prompt).
#
# The whole body is one script block, so a download cut off mid-pipe executes nothing.

& {
  $ErrorActionPreference = 'Stop'
  # Windows PowerShell 5 redraws its progress bar per chunk, which makes a 400 MB download crawl.
  $ProgressPreference = 'SilentlyContinue'

  $repo = 'rojan-labs/FramePilot'
  $downloadPage = "https://github.com/$repo/releases/latest"
  $headers = @{ Accept = 'application/vnd.github+json'; 'User-Agent' = 'framepilot-installer' }

  if (-not [Environment]::Is64BitOperatingSystem) {
    throw "FramePilot needs 64-bit Windows. See $downloadPage"
  }

  Write-Host 'Finding the latest FramePilot release...'
  $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -Headers $headers
  $installer = $release.assets | Where-Object { $_.name -match 'Setup.*\.exe$' } | Select-Object -First 1
  $sums = $release.assets | Where-Object { $_.name -like 'SHA256SUMS-Windows-*' } | Select-Object -First 1
  if (-not $installer) { throw "The latest release has no Windows installer. See $downloadPage" }

  $tempDir = Join-Path ([IO.Path]::GetTempPath()) ("framepilot-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $tempDir | Out-Null
  try {
    $exe = Join-Path $tempDir $installer.name
    Write-Host "Downloading $($installer.name)..."
    Invoke-WebRequest -Uri $installer.browser_download_url -OutFile $exe -UseBasicParsing

    # Compared by hash, not file name: GitHub renamed "FramePilot Setup x.exe" to dots on upload.
    if ($sums) {
      $sumsFile = Join-Path $tempDir 'SHA256SUMS.txt'
      Invoke-WebRequest -Uri $sums.browser_download_url -OutFile $sumsFile -UseBasicParsing
      $actual = (Get-FileHash -Path $exe -Algorithm SHA256).Hash.ToLowerInvariant()
      if (-not (Select-String -Path $sumsFile -Pattern "^$actual" -Quiet)) {
        throw "Checksum mismatch for $($installer.name). Nothing was installed."
      }
      Write-Host 'Checksum verified.'
    } else {
      Write-Host 'No checksum file in this release; skipping verification.'
    }

    if (Get-Process -Name 'FramePilot' -ErrorAction SilentlyContinue) {
      throw 'FramePilot is running. Quit it, then run this again.'
    }

    Write-Host 'Installing...'
    $process = Start-Process -FilePath $exe -ArgumentList '/S' -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "The installer exited with code $($process.ExitCode)." }
    Write-Host 'Installed FramePilot. Open it from the Start menu.'
  } finally {
    Remove-Item -Path $tempDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
