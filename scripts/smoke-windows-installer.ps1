param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$ConfigPath = "crates/consorsoffice-desktop/tauri.conf.json",
  [string]$ExpectedVersion = "",
  [int]$LaunchTimeoutSeconds = 90,
  [int]$UninstallTimeoutSeconds = 30
)

$ErrorActionPreference = "Stop"

function Assert-True {
  param([bool]$Condition, [string]$Message)
  if (-not $Condition) { throw $Message }
}

function Get-RegistryDefault {
  param([string]$SubKey)
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($SubKey)
  if ($null -eq $key) { return $null }
  try { return [string]$key.GetValue("", $null) } finally { $key.Dispose() }
}

function Get-RegistryValue {
  param([string]$SubKey, [string]$Name)
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($SubKey)
  if ($null -eq $key) { return $null }
  try { return $key.GetValue($Name, $null) } finally { $key.Dispose() }
}

function Test-RegistryKey {
  param([string]$SubKey)
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($SubKey)
  if ($null -eq $key) { return $false }
  $key.Dispose()
  return $true
}

function Wait-Until {
  param([scriptblock]$Condition, [int]$TimeoutSeconds, [string]$Description)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (& $Condition) { return }
    Start-Sleep -Milliseconds 500
  }
  throw "Timed out after $TimeoutSeconds seconds waiting for $Description"
}

try {
  Assert-True ([System.IO.File]::Exists($Installer)) "Installer not found: $Installer"
  Assert-True ([System.IO.File]::Exists($ConfigPath)) "Desktop configuration not found: $ConfigPath"
  $installerPath = [System.IO.Path]::GetFullPath($Installer)
  $config = Get-Content -Raw -LiteralPath $ConfigPath | ConvertFrom-Json
  $productName = [string]$config.productName
  $mainBinary = if ([string]::IsNullOrWhiteSpace([string]$config.mainBinaryName)) { $productName } else { [string]$config.mainBinaryName }
  $identifier = [string]$config.identifier
  Assert-True (-not [string]::IsNullOrWhiteSpace($productName)) "productName is missing from $ConfigPath"
  Assert-True (-not [string]::IsNullOrWhiteSpace($mainBinary)) "mainBinaryName is missing from $ConfigPath"
  Assert-True (-not [string]::IsNullOrWhiteSpace($identifier)) "identifier is missing from $ConfigPath"

  $nsis = $config.bundle.windows.nsis
  $installMode = [string]$nsis.installMode
  Assert-True ($installMode -eq "currentUser") "Expected NSIS installMode 'currentUser', found '$installMode'"
  $installDir = Join-Path $env:LOCALAPPDATA $productName
  $exePath = Join-Path $installDir "$mainBinary.exe"
  $uninstallerPath = Join-Path $installDir "uninstall.exe"
  $programsRoot = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
  $startMenuFolder = [string]$nsis.startMenuFolder
  $shortcutDir = if ([string]::IsNullOrWhiteSpace($startMenuFolder)) { $programsRoot } else { Join-Path $programsRoot $startMenuFolder }
  $shortcutPath = Join-Path $shortcutDir "$productName.lnk"
  $desktopShortcutPath = Join-Path ([Environment]::GetFolderPath("DesktopDirectory")) "$productName.lnk"
  $uninstallSubKey = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$productName"

  $installerLeaf = [System.IO.Path]::GetFileName($installerPath)
  $expectedVersion = $null
  if (-not [string]::IsNullOrWhiteSpace($ExpectedVersion)) {
    $expectedVersion = $ExpectedVersion.Trim()
    if ($expectedVersion.StartsWith("v")) { $expectedVersion = $expectedVersion.Substring(1) }
  } elseif ($installerLeaf -match '^[A-Za-z0-9]+_(.+)_x64-setup\.exe$') {
    $expectedVersion = $Matches[1]
  }

  Assert-True (-not (Test-Path -LiteralPath $installDir)) "Refusing to install: $installDir already exists before the silent install"
  Assert-True (-not (Test-RegistryKey $uninstallSubKey)) "Refusing to install: uninstall registry key already exists ($uninstallSubKey)"
  Assert-True (-not (Test-Path -LiteralPath $shortcutPath)) "Refusing to install: Start menu shortcut already exists ($shortcutPath)"
  Assert-True (-not (Test-Path -LiteralPath $desktopShortcutPath)) "Refusing to install: desktop shortcut already exists ($desktopShortcutPath)"

  Write-Host "Silent installing $installerLeaf"
  $installerProcess = Start-Process -FilePath $installerPath -ArgumentList @("/S") -Wait -PassThru
  Assert-True ($installerProcess.ExitCode -eq 0) "Silent installer exited with code $($installerProcess.ExitCode)"

  Wait-Until -TimeoutSeconds 30 -Description "the installed files, shortcuts and registry entries" -Condition {
    (Test-Path -LiteralPath $exePath) -and (Test-RegistryKey $uninstallSubKey) -and (Test-Path -LiteralPath $shortcutPath) -and (Test-Path -LiteralPath $desktopShortcutPath)
  }

  Assert-True (Test-Path -LiteralPath $installDir -PathType Container) "Install directory is missing after silent install: $installDir"
  Assert-True (Test-Path -LiteralPath $exePath -PathType Leaf) "Main executable is missing after silent install: $exePath"
  Assert-True (Test-Path -LiteralPath $uninstallerPath -PathType Leaf) "Uninstaller is missing after silent install: $uninstallerPath"
  Assert-True (Test-Path -LiteralPath $shortcutPath -PathType Leaf) "Start menu shortcut is missing after silent install: $shortcutPath"
  Assert-True (Test-Path -LiteralPath $desktopShortcutPath -PathType Leaf) "Desktop shortcut is missing after silent install: $desktopShortcutPath"

  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($shortcutPath)
  Assert-True ($shortcut.TargetPath -ieq $exePath) "Start menu shortcut targets '$($shortcut.TargetPath)', expected '$exePath'"
  $desktopShortcut = $shell.CreateShortcut($desktopShortcutPath)
  Assert-True ($desktopShortcut.TargetPath -ieq $exePath) "Desktop shortcut targets '$($desktopShortcut.TargetPath)', expected '$exePath'"

  Assert-True (Test-RegistryKey $uninstallSubKey) "Uninstall registry key is missing: $uninstallSubKey"
  $displayName = [string](Get-RegistryValue $uninstallSubKey "DisplayName")
  $displayVersion = [string](Get-RegistryValue $uninstallSubKey "DisplayVersion")
  $installLocation = ([string](Get-RegistryValue $uninstallSubKey "InstallLocation")).Trim('"')
  $uninstallString = ([string](Get-RegistryValue $uninstallSubKey "UninstallString")).Trim('"')
  Assert-True ($displayName -eq $productName) "Uninstall DisplayName is '$displayName', expected '$productName'"
  if ($null -ne $expectedVersion) {
    Assert-True ($displayVersion -eq $expectedVersion) "Uninstall DisplayVersion is '$displayVersion', expected '$expectedVersion'"
  } else {
    Assert-True (-not [string]::IsNullOrWhiteSpace($displayVersion)) "Uninstall DisplayVersion is empty"
  }
  Assert-True ($installLocation -ieq $installDir) "Uninstall InstallLocation is '$installLocation', expected '$installDir'"
  Assert-True ($uninstallString -ieq $uninstallerPath) "UninstallString is '$uninstallString', expected '$uninstallerPath'"

  $associationCount = 0
  foreach ($association in @($config.bundle.fileAssociations)) {
    foreach ($extension in @($association.ext)) {
      $ext = [string]$extension
      if ([string]::IsNullOrWhiteSpace($ext)) { continue }
      $className = if ([string]::IsNullOrWhiteSpace([string]$association.name)) { $ext } else { [string]$association.name }
      $registeredClass = Get-RegistryDefault "Software\Classes\.$ext"
      Assert-True ($registeredClass -eq $className) "File association .$ext is '$registeredClass', expected '$className'"
      $command = [string](Get-RegistryDefault "Software\Classes\$className\shell\open\command")
      Assert-True (($command -match [regex]::Escape($exePath)) -and ($command -match [regex]::Escape("%1"))) "File association command for .$ext is '$command', expected the installed executable and %1"
      $icon = [string](Get-RegistryDefault "Software\Classes\$className\DefaultIcon")
      Assert-True ($icon -match [regex]::Escape($exePath)) "File association icon for .$ext is '$icon', expected the installed executable"
      $associationCount += 1
    }
  }
  Assert-True ($associationCount -gt 0) "No file associations were found in $ConfigPath"
  Write-Host "Verified $associationCount file associations from $ConfigPath"

  $smokeStdout = Join-Path $env:TEMP ("consorsoffice-installed-smoke-{0}.out" -f [guid]::NewGuid())
  $smokeStderr = Join-Path $env:TEMP ("consorsoffice-installed-smoke-{0}.err" -f [guid]::NewGuid())
  Write-Host "Launching installed executable with --smoke (timeout ${LaunchTimeoutSeconds}s)"
  $appProcess = Start-Process -FilePath $exePath -ArgumentList @("--smoke") -PassThru -RedirectStandardOutput $smokeStdout -RedirectStandardError $smokeStderr
  $null = $appProcess.Handle
  $smokeExitCode = $null
  try {
    if (-not $appProcess.WaitForExit($LaunchTimeoutSeconds * 1000)) {
      try { Stop-Process -Id $appProcess.Id -Force -ErrorAction SilentlyContinue } catch {}
      throw "Installed executable --smoke did not exit within $LaunchTimeoutSeconds seconds (process $($appProcess.Id) killed)"
    }
    $smokeExitCode = $appProcess.ExitCode
  } finally {
    if ($null -ne $appProcess -and -not $appProcess.HasExited) {
      try { Stop-Process -Id $appProcess.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
  }
  foreach ($log in @($smokeStdout, $smokeStderr)) {
    if (Test-Path -LiteralPath $log) {
      Write-Host "::group::$(Split-Path -Leaf $log)"
      Get-Content -LiteralPath $log -ErrorAction SilentlyContinue
      Write-Host "::endgroup::"
      Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
    }
  }
  Assert-True ($smokeExitCode -eq 0) "Installed executable --smoke exited with code $smokeExitCode"

  Write-Host "Silent uninstalling"
  $uninstallerProcess = Start-Process -FilePath $uninstallerPath -ArgumentList @("/S") -Wait -PassThru
  Assert-True ($uninstallerProcess.ExitCode -eq 0) "Silent uninstaller exited with code $($uninstallerProcess.ExitCode)"

  $uninstallDeadline = (Get-Date).AddSeconds($UninstallTimeoutSeconds)
  while ((Get-Date) -lt $uninstallDeadline) {
    if ((-not (Test-Path -LiteralPath $installDir)) -and (-not (Test-RegistryKey $uninstallSubKey)) -and (-not (Test-Path -LiteralPath $shortcutPath)) -and (-not (Test-Path -LiteralPath $desktopShortcutPath))) { break }
    Start-Sleep -Milliseconds 500
  }

  if (Test-Path -LiteralPath $installDir) {
    $leftovers = @(Get-ChildItem -LiteralPath $installDir -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
    $detail = if ($leftovers.Count -eq 0) { "(empty directory)" } else { $leftovers -join ", " }
    throw "Install directory still exists after silent uninstall: $installDir ($detail)"
  }
  $remainingShortcuts = @(Get-ChildItem -LiteralPath $programsRoot -Filter "$productName.lnk" -Recurse -ErrorAction SilentlyContinue)
  Assert-True ($remainingShortcuts.Count -eq 0) "Start menu shortcut still exists after silent uninstall: $($remainingShortcuts.FullName -join ', ')"
  Assert-True (-not (Test-Path -LiteralPath $desktopShortcutPath)) "Desktop shortcut still exists after silent uninstall: $desktopShortcutPath"
  Assert-True (-not (Test-RegistryKey $uninstallSubKey)) "Uninstall registry key still exists after silent uninstall: $uninstallSubKey"

  foreach ($association in @($config.bundle.fileAssociations)) {
    foreach ($extension in @($association.ext)) {
      $ext = [string]$extension
      if ([string]::IsNullOrWhiteSpace($ext)) { continue }
      $className = if ([string]::IsNullOrWhiteSpace([string]$association.name)) { $ext } else { [string]$association.name }
      $registeredClass = Get-RegistryDefault "Software\Classes\.$ext"
      Assert-True ($registeredClass -ne $className) "File association .$ext still points at '$className' after silent uninstall"
      Assert-True (-not (Test-RegistryKey "Software\Classes\$className")) "File association class registry key still exists after silent uninstall: $className"
    }
  }

  $userDataLeftovers = @()
  foreach ($base in @($env:APPDATA, $env:LOCALAPPDATA)) {
    $candidate = Join-Path $base $identifier
    if (Test-Path -LiteralPath $candidate) { $userDataLeftovers += $candidate }
  }
  if ($userDataLeftovers.Count -gt 0) {
    Write-Host "User-data leftovers kept after uninstall (expected): $($userDataLeftovers -join ', ')"
  } else {
    Write-Host "No user-data leftovers after uninstall"
  }

  $summary = "Verified silent install, launch (--smoke), $associationCount file associations, and silent uninstall for $productName $displayVersion"
  Write-Host $summary
  if ($env:GITHUB_STEP_SUMMARY) {
    Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value "- $summary"
  }
  return $true
} catch {
  $message = "Windows installer lifecycle smoke failed: $($_.Exception.Message)"
  Write-Host "::error::$message"
  return $false
}
