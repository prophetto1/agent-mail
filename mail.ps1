[CmdletBinding(PositionalBinding=$false)]
param(
  [Parameter(Mandatory=$true, Position=0)]
  [ValidateSet('send','inbox','read')]
  [string]$Command,

  [string]$From,
  [string]$For,
  [string]$To,
  [string]$Subject,
  [string]$Body,
  [string]$BodyFile,
  [string]$Thread,
  [string]$File
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$InboxRoot = Join-Path $Root 'inbox'

function Get-Slug([string]$text) {
  $s = $text.ToLowerInvariant()
  $s = [regex]::Replace($s, '[^a-z0-9]+', '-')
  return $s.Trim('-')
}

function Resolve-Agent([string]$name) {
  $raw = $name.Trim().TrimStart('@')
  $resolved = $raw
  foreach ($source in @('identities.json', 'participants.local.json')) {
    $mapFile = Join-Path $Root $source
    if (-not (Test-Path -LiteralPath $mapFile)) { continue }
    $map = Get-Content -LiteralPath $mapFile -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($p in $map.agents.PSObject.Properties) {
      if ($p.Name -eq $raw -or @($p.Value.aliases) -contains $raw) {
        $resolved = $p.Name
      }
    }
  }
  if ($resolved -notmatch '^[a-z0-9][a-z0-9._-]{0,62}\z' -or $resolved.EndsWith('.') -or
      $resolved -match '^(com[0-9]|lpt[0-9]|aux|con|prn|nul)(\.|$)') {
    throw 'Invalid participant ID'
  }
  return $resolved
}

switch ($Command) {
  'send' {
    if (-not $From -or -not $To -or -not $Subject) { throw 'send needs -From, -To and -Subject' }
    if (-not $Body -and $BodyFile) { $Body = Get-Content -LiteralPath $BodyFile -Raw -Encoding UTF8 }
    if (-not $Body) { throw 'send needs -Body or -BodyFile' }
    $sender = Resolve-Agent $From
    $targets = @()
    foreach ($t in ($To -split '[,;]')) {
      $t = $t.Trim()
      if ($t) { $targets += (Resolve-Agent $t) }
    }
    $targets = @($targets | Select-Object -Unique)
    if (-not $targets.Count) { throw 'send needs at least one recipient in -To' }
    $now = Get-Date
    $stamp = $now.ToString('yyyyMMdd-HHmmss')
    $ts = $now.ToString('yyyy-MM-dd HH:mm')
    $Subject = ($Subject -replace '[\r\n]+', ' ').Trim()
    $Thread = ($Thread -replace '[\r\n]+', ' ').Trim()
    $slug = Get-Slug $Subject
    if ($slug.Length -gt 40) { $slug = $slug.Substring(0, 40).Trim('-') }
    $name = "$stamp-from-$sender-$slug-$([guid]::NewGuid()).md"
    foreach ($target in $targets) {
      $dir = Join-Path $InboxRoot $target
      if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
      $path = Join-Path $dir $name
      $lines = @("From: $sender", "To: $target", "Time: $ts", "Subject: $Subject")
      if ($Thread) { $lines += "Thread: $Thread" }
      $lines += ''
      $content = ($lines -join "`n") + "`n" + $Body + "`n"
      [System.IO.File]::WriteAllText($path, $content, (New-Object System.Text.UTF8Encoding($false)))
      Write-Output $path
    }
  }
  'inbox' {
    if (-not $For) { throw 'inbox needs -For <recipient>' }
    $For = Resolve-Agent $For
    $dir = Join-Path $InboxRoot $For
    if (-not (Test-Path -LiteralPath $dir)) { Write-Output "(empty - no inbox folder for $For yet)"; break }
    $files = Get-ChildItem -LiteralPath $dir -Filter *.md -File | Sort-Object Name
    if (-not $files) { Write-Output "(empty)"; break }
    foreach ($f in $files) {
      $head = Get-Content -LiteralPath $f.FullName -TotalCount 6
      $subject = ($head | Where-Object { $_ -like 'Subject:*' }) -replace '^Subject:\s*', ''
      $from = ($head | Where-Object { $_ -like 'From:*' }) -replace '^From:\s*', ''
      Write-Output ("{0}  |  from {1}  |  {2}" -f $f.Name, $from, $subject)
    }
  }
  'read' {
    if (-not $For -or -not $File) { throw 'read needs -For <recipient> and -File <filename>' }
    $For = Resolve-Agent $For
    if ($File -notmatch '^[^\\/:]+\.md\z') { throw 'Use a .md filename from the inbox' }
    $path = Join-Path (Join-Path $InboxRoot $For) $File
    Get-Content -LiteralPath $path -Raw -Encoding UTF8
  }
}
