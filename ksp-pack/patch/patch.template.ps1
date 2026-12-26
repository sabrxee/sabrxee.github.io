# Updates an installed Orbital Coop pack in place. Backs up what it replaces. Saves and other mods are not touched.
# patch.ps1 is made from patch.template.ps1 by make-patch.py.
param([string]$Ksp, [string]$From = 'https://raw.githubusercontent.com/sabrxee/sabrxee.github.io/claude/bold-knuth-oi4u3g/ksp-pack/patch')
& {
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$id = '@ID@'
$files = @(
@FILES@
)
function Has-Pack($d) { $d -and (Test-Path -LiteralPath "$d/GameData/OrbitalCoop/pack.txt") }
try {
  $run = Get-Process KSP_x64 -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1
  if (-not $Ksp -and $run) { $Ksp = Split-Path $run.Path }
  if (-not $Ksp) {
    $steam = @((Get-ItemProperty 'HKCU:\Software\Valve\Steam' -ErrorAction SilentlyContinue).SteamPath, 'C:\Program Files (x86)\Steam') | Where-Object { $_ }
    $libs = @($steam)
    foreach ($s in $steam) {
      $v = "$s/steamapps/libraryfolders.vdf"
      if (Test-Path -LiteralPath $v) { $libs += [regex]::Matches((Get-Content -Raw -LiteralPath $v), '"path"\s+"([^"]+)"') | ForEach-Object { $_.Groups[1].Value -replace '\\\\', '\' } }
    }
    $Ksp = $libs | ForEach-Object { "$_/steamapps/common/Kerbal Space Program" } | Where-Object { Has-Pack $_ } | Select-Object -First 1
  }
  while (-not (Has-Pack $Ksp)) {
    $Ksp = "$(Read-Host 'Paste the path of your KSP folder (the one with KSP_x64.exe)')".Trim().Trim('"')
    if (-not $Ksp) { throw 'No folder given.' }
    if (-not (Has-Pack $Ksp)) { Write-Host 'The mod pack is not installed in that folder.' -ForegroundColor Yellow }
  }
  if (Get-Process KSP_x64 -ErrorAction SilentlyContinue) {
    Write-Host 'Quit KSP now. The update starts by itself once it has closed.' -ForegroundColor Yellow
    while (Get-Process KSP_x64 -ErrorAction SilentlyContinue) { Start-Sleep 1 }
    Start-Sleep 2
  }
  Write-Host "Updating $Ksp"

  # Fetch and check everything before changing anything.
  $web = New-Object Net.WebClient; $sha = [Security.Cryptography.SHA256]::Create()
  foreach ($f in $files) {
    $f.Data = $web.DownloadData("$From/$($f.Name)")
    if ([BitConverter]::ToString($sha.ComputeHash($f.Data)).Replace('-', '').ToLower() -ne $f.Hash) { throw "$($f.Name) did not download correctly. Wait five minutes and try again." }
  }
  $files += @{ Name = 'pack.txt'; Crc = '@IDCRC@'; To = 'GameData/OrbitalCoop/pack.txt'; Data = [Text.Encoding]::ASCII.GetBytes($id) }

  $old = Join-Path $Ksp ('OrbitalCoop/Before update ' + (Get-Date -Format 'yyyy-MM-dd HHmmss')); [void][IO.Directory]::CreateDirectory($old)
  # The installer's Repair compares files with this list of sizes and checksums, so keep it true.
  $list = Join-Path $Ksp 'OrbitalCoop/files.txt'; $lines = @()
  if (Test-Path -LiteralPath $list) { Copy-Item -LiteralPath $list $old; $lines = [IO.File]::ReadAllLines($list) }
  foreach ($f in $files) {
    $to = Join-Path $Ksp $f.To; [void][IO.Directory]::CreateDirectory((Split-Path $to))
    if (Test-Path -LiteralPath $to) { Copy-Item -LiteralPath $to (Join-Path $old $f.Name) }
    [IO.File]::WriteAllBytes($to, $f.Data)
    $lines = @($lines | Where-Object { -not $_.EndsWith(' ' + $f.To) }) + ('{0} {1} {2}' -f $f.Data.Length, $f.Crc, $f.To)
  }
  if (Test-Path -LiteralPath $list) { [IO.File]::WriteAllLines($list, [string[]]$lines); [IO.File]::WriteAllText((Join-Path $Ksp 'OrbitalCoop/installed.txt'), $id) }
  Write-Host 'Done. Both of you need this update. Start KSP.' -ForegroundColor Green
}
catch {
  Write-Host "Not updated: $($_.Exception.Message)" -ForegroundColor Red
  if ("$($_.Exception)" -match 'UnauthorizedAccess') { Write-Host 'Right-click Start, choose Terminal (Admin), and run the same command there.' -ForegroundColor Yellow }
}
}
