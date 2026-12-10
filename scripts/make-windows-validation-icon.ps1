param(
  [Parameter(Mandatory = $true)]
  [string]$OutputPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ([string]::IsNullOrWhiteSpace($env:RUNNER_TEMP)) {
  throw 'RUNNER_TEMP is required for the disposable Windows validation icon.'
}

$runnerTemp = [IO.Path]::GetFullPath($env:RUNNER_TEMP).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
$destination = [IO.Path]::GetFullPath($OutputPath)
if (-not $destination.StartsWith($runnerTemp, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'The generated icon must remain under RUNNER_TEMP.'
}
if (Test-Path -LiteralPath $destination) {
  throw 'Refusing to overwrite an existing validation icon.'
}

Add-Type -AssemblyName System.Drawing
$sourcePath = Join-Path $PSScriptRoot '..\public\icon-512.png'
$source = [Drawing.Bitmap]::FromFile([IO.Path]::GetFullPath($sourcePath))
$bitmap = $null
$graphics = $null
$pngStream = $null
$output = $null
try {
  if ($source.Width -lt 256 -or $source.Height -lt 256) {
    throw 'The tracked brand source image must be at least 256 by 256 pixels.'
  }

  $bitmap = [Drawing.Bitmap]::new(256, 256, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::HighQuality
  $graphics.DrawImage($source, 0, 0, 256, 256)

  $pngStream = [IO.MemoryStream]::new()
  $bitmap.Save($pngStream, [Drawing.Imaging.ImageFormat]::Png)
  $pngBytes = $pngStream.ToArray()
  if ($pngBytes.LongLength -gt [long]([uint32]::MaxValue) -or $pngBytes.Length -lt 33) {
    throw 'The resized PNG payload is outside ICO bounds.'
  }

  $header = [byte[]]::new(22)
  [BitConverter]::GetBytes([UInt16]1).CopyTo($header, 2) # ICON type
  [BitConverter]::GetBytes([UInt16]1).CopyTo($header, 4) # one image
  $header[6] = 0 # width 256 is encoded as zero
  $header[7] = 0 # height 256 is encoded as zero
  [BitConverter]::GetBytes([UInt16]1).CopyTo($header, 10) # planes
  [BitConverter]::GetBytes([UInt16]32).CopyTo($header, 12) # bit depth
  [BitConverter]::GetBytes([UInt32]$pngBytes.Length).CopyTo($header, 14)
  [BitConverter]::GetBytes([UInt32]22).CopyTo($header, 18) # payload offset

  $output = [IO.FileStream]::new($destination, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  $output.Write($header, 0, $header.Length)
  $output.Write($pngBytes, 0, $pngBytes.Length)
  $output.Flush($true)
  Write-Output 'windows_validation_icon_generated=256x256 source=tracked-512px output=runner-temp'
}
finally {
  if ($output) { $output.Dispose() }
  if ($pngStream) { $pngStream.Dispose() }
  if ($graphics) { $graphics.Dispose() }
  if ($bitmap) { $bitmap.Dispose() }
  if ($source) { $source.Dispose() }
}
