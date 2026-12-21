# SpaceScope installer for Windows
#
#   irm https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.ps1 | iex
#
# Downloads the latest prebuilt release into %LOCALAPPDATA%\Programs\SpaceScope and
# adds a Start Menu shortcut. Run it again to update. No administrator rights needed.
#
# Optional environment variables:
#   SPACESCOPE_VERSION      install a specific version, e.g. "0.1.0" (default: latest)
#   SPACESCOPE_INSTALL_DIR  install location (default: %LOCALAPPDATA%\Programs\SpaceScope)

& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue' # Invoke-WebRequest is far slower with the progress bar
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $repo = 'sjchuang/SpaceScope'
    $installDir = $env:SPACESCOPE_INSTALL_DIR
    if (-not $installDir) { $installDir = Join-Path $env:LOCALAPPDATA 'Programs\SpaceScope' }

    try {
        if ($env:SPACESCOPE_VERSION) {
            $tag = 'v' + $env:SPACESCOPE_VERSION.TrimStart('v')
            $api = "https://api.github.com/repos/$repo/releases/tags/$tag"
        } else {
            $api = "https://api.github.com/repos/$repo/releases/latest"
        }

        Write-Host 'Looking up SpaceScope release...'
        $release = Invoke-RestMethod -Uri $api -Headers @{ 'User-Agent' = 'SpaceScope-Installer' }
        $asset = $release.assets | Where-Object { $_.name -like '*-win-x64.zip' } | Select-Object -First 1
        if (-not $asset) { throw "Release $($release.tag_name) has no Windows build (*-win-x64.zip)." }

        if (Get-Process -Name 'SpaceScope' -ErrorAction SilentlyContinue) {
            throw 'SpaceScope is running. Close it and run the installer again.'
        }

        $tmp = Join-Path ([IO.Path]::GetTempPath()) ("spacescope-install-" + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $tmp | Out-Null
        try {
            $zip = Join-Path $tmp $asset.name
            Write-Host "Downloading $($asset.name) ($([math]::Round($asset.size / 1MB)) MB)..."
            Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -UseBasicParsing

            Write-Host "Installing to $installDir..."
            $staging = Join-Path $tmp 'app'
            Expand-Archive -Path $zip -DestinationPath $staging
            if (-not (Test-Path (Join-Path $staging 'SpaceScope.exe'))) { throw 'Downloaded archive does not contain SpaceScope.exe.' }

            if (Test-Path $installDir) { Remove-Item -Recurse -Force $installDir }
            New-Item -ItemType Directory -Force -Path (Split-Path $installDir -Parent) | Out-Null
            Move-Item -Path $staging -Destination $installDir
        } finally {
            Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
        }

        $exe = Join-Path $installDir 'SpaceScope.exe'
        $shortcutPath = Join-Path ([Environment]::GetFolderPath('Programs')) 'SpaceScope.lnk'
        $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
        $shortcut.TargetPath = $exe
        $shortcut.WorkingDirectory = $installDir
        $shortcut.Description = 'SpaceScope Disk Visualizer'
        $shortcut.Save()

        Write-Host ''
        Write-Host "SpaceScope $($release.tag_name) installed." -ForegroundColor Green
        Write-Host "Start it from the Start Menu, or run: `"$exe`""
    } catch {
        Write-Host "SpaceScope installation failed: $($_.Exception.Message)" -ForegroundColor Red
    }
}
