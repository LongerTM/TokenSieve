$pluginDir = Join-Path $env:USERPROFILE ".config\opencode\plugins"
New-Item -ItemType Directory -Path $pluginDir -Force | Out-Null
$target = Join-Path $pluginDir "local-saver.js"
Copy-Item "$PSScriptRoot\..\local-saver.js" $target -Force
Write-Output "Installed to $target"
