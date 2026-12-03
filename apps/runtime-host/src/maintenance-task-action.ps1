# Builds a current-user GUI action for one fixed maintenance transaction.
# It does not register, start, stop, or remove a scheduled task.
function New-MaintenanceTaskAction {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_.-]+$')][string]$TaskName,
        [Parameter(Mandatory)][string]$StorageRoot,
        [Parameter(Mandatory)][string]$Executable,
        [Parameter(Mandatory)][AllowEmptyString()][string]$Arguments,
        [AllowEmptyString()][string]$WorkingDirectory = '',
        [Parameter(Mandatory)][string]$LogPath,
        [Parameter(Mandatory)][hashtable]$PinnedFiles
    )
    $ErrorActionPreference = 'Stop'
    if ($PSVersionTable.PSEdition -ne 'Desktop') { throw 'Windows PowerShell 5.1 is required.' }
    foreach ($path in @($StorageRoot, $Executable, $LogPath)) {
        if (-not [IO.Path]::IsPathRooted($path)) { throw 'An absolute fixed path is required.' }
    }
    if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) { throw 'The fixed executable is missing.' }
    if ($WorkingDirectory -and -not (Test-Path -LiteralPath $WorkingDirectory -PathType Container)) { throw 'The fixed working directory is missing.' }
    if ($PinnedFiles.Count -lt 3 -or $PinnedFiles.Count -gt 5 -or -not $PinnedFiles.ContainsKey($Executable)) { throw 'Fixed executable and input pins are required.' }

    $source = Join-Path $PSScriptRoot 'maintenance-task-launcher.cs'
    New-Item -ItemType Directory -Path $StorageRoot -Force | Out-Null
    $temporary = Join-Path $StorageRoot (([guid]::NewGuid().ToString('N')) + '.exe')
    try {
        Add-Type -TypeDefinition ([IO.File]::ReadAllText($source)) -Language CSharp `
            -OutputAssembly $temporary -OutputType WindowsApplication `
            -ReferencedAssemblies @('System.dll', 'System.Xml.dll')
        $launcherHash = (Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash.ToLowerInvariant()
        $launcher = Join-Path $StorageRoot ('launcher-' + $launcherHash + '.exe')
        if (Test-Path -LiteralPath $launcher) {
            if ((Get-FileHash -LiteralPath $launcher -Algorithm SHA256).Hash.ToLowerInvariant() -ne $launcherHash) { throw 'Launcher bytes changed.' }
        } else { Move-Item -LiteralPath $temporary -Destination $launcher }
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    }

    $document = New-Object System.Xml.XmlDocument
    $root = $document.CreateElement('NoConsoleTask')
    [void]$document.AppendChild($root)
    foreach ($pair in @(
        @('Executable', $Executable), @('Arguments', $Arguments),
        @('WorkingDirectory', $WorkingDirectory), @('LogPath', $LogPath)
    )) {
        $element = $document.CreateElement($pair[0])
        $element.InnerText = $pair[1]
        [void]$root.AppendChild($element)
    }
    $pinned = $document.CreateElement('PinnedFiles')
    foreach ($path in ($PinnedFiles.Keys | Sort-Object)) {
        $expected = [string]$PinnedFiles[$path]
        if (-not [IO.Path]::IsPathRooted($path) -or $expected -notmatch '^[a-f0-9]{64}$') { throw 'Invalid fixed input pin.' }
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw 'Fixed input bytes changed.' }
        $file = $document.CreateElement('File')
        $file.SetAttribute('path', $path)
        $file.SetAttribute('sha256', $expected)
        [void]$pinned.AppendChild($file)
    }
    [void]$root.AppendChild($pinned)
    $xml = $document.OuterXml
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $configHash = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($xml)))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
    $config = Join-Path $StorageRoot ("action-{0}.xml" -f $configHash)
    foreach ($path in @($launcher, $config, $Executable, $LogPath, $WorkingDirectory) + @($PinnedFiles.Keys)) {
        if ($path -and $path.Length -ge 260) { throw 'MAINTENANCE_PATH_TOO_LONG' }
    }
    if (Test-Path -LiteralPath $config) {
        if ((Get-FileHash -LiteralPath $config -Algorithm SHA256).Hash.ToLowerInvariant() -ne $configHash) { throw 'Existing task configuration changed.' }
    } else {
        $bytes = [Text.UTF8Encoding]::new($false).GetBytes($xml)
        $file = [IO.File]::Open($config, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try { $file.Write($bytes, 0, $bytes.Length); $file.Flush($true) } finally { $file.Dispose() }
    }
    $parameters = @{ Execute = $launcher; Argument = ('"' + $config + '" ' + $configHash) }
    if ($WorkingDirectory) { $parameters.WorkingDirectory = $WorkingDirectory }
    [pscustomobject]@{
        Action = (New-ScheduledTaskAction @parameters)
        LauncherPath = $launcher
        LauncherSha256 = $launcherHash
        ConfigurationPath = $config
        ConfigurationSha256 = $configHash
    }
}
