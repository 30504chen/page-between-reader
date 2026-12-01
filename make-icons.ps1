Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'
function New-AppIcon([int]$Size, [string]$OutPath, [double]$Scale = 1.0, [switch]$Maskable) {
  $bmp = New-Object System.Drawing.Bitmap($Size, $Size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::FromArgb(246, 241, 231))
  $bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(246, 241, 231))
  $g.FillRectangle($bg, 0, 0, $Size, $Size)
  # soft top-right sun / seal
  $sunBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(232, 219, 197))
  $sunSize = $Size * 0.20
  $g.FillEllipse($sunBrush, [single]($Size * 0.71), [single]($Size * 0.09), [single]$sunSize, [single]$sunSize)
  $accent = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(181, 101, 74))
  $accentSize = $Size * 0.055
  $g.FillEllipse($accent, [single]($Size * 0.80), [single]($Size * 0.18), [single]$accentSize, [single]$accentSize)
  # Book geometry
  $cx = $Size * 0.50
  $cy = $Size * 0.54
  $bw = $Size * 0.56 * $Scale
  $bh = $Size * 0.42 * $Scale
  $left = $cx - $bw / 2
  $right = $cx + $bw / 2
  $top = $cy - $bh * 0.50
  $bottom = $cy + $bh * 0.50
  $midTop = $cy - $bh * 0.36
  $midBottom = $cy + $bh * 0.36
  $leftPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $leftPath.StartFigure()
  $leftPath.AddBezier([single]$cx, [single]$midTop, [single]($cx - $bw*0.16), [single]($cy - $bh*0.55), [single]$left, [single]$top, [single]$left, [single]($top + $bh*0.10))
  $leftPath.AddLine([single]$left, [single]($top + $bh*0.10), [single]$left, [single]($bottom - $bh*0.10))
  $leftPath.AddBezier([single]$left, [single]($bottom - $bh*0.10), [single]$left, [single]$bottom, [single]($cx - $bw*0.16), [single]($cy + $bh*0.55), [single]$cx, [single]$midBottom)
  $leftPath.CloseFigure()
  $rightPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $rightPath.StartFigure()
  $rightPath.AddBezier([single]$cx, [single]$midTop, [single]($cx + $bw*0.16), [single]($cy - $bh*0.55), [single]$right, [single]$top, [single]$right, [single]($top + $bh*0.10))
  $rightPath.AddLine([single]$right, [single]($top + $bh*0.10), [single]$right, [single]($bottom - $bh*0.10))
  $rightPath.AddBezier([single]$right, [single]($bottom - $bh*0.10), [single]$right, [single]$bottom, [single]($cx + $bw*0.16), [single]($cy + $bh*0.55), [single]$cx, [single]$midBottom)
  $rightPath.CloseFigure()
  $leftBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(47, 107, 87))
  $rightBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(63, 127, 105))
  $g.FillPath($leftBrush, $leftPath)
  $g.FillPath($rightBrush, $rightPath)
  # Page lines
  $linePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(105, 246, 241, 231), [single]([Math]::Max(1, $Size * 0.008)))
  $linePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $linePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  for ($i = 0; $i -lt 4; $i++) {
    $yy = $cy - $bh * 0.17 + $i * $bh * 0.13
    $g.DrawLine($linePen, [single]($left + $bw*0.075), [single]$yy, [single]($cx - $bw*0.075), [single]($yy + $bh*0.012))
    $g.DrawLine($linePen, [single]($cx + $bw*0.075), [single]($yy + $bh*0.012), [single]($right - $bw*0.075), [single]$yy)
  }
  # Spine
  $spinePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(120, 25, 64, 51), [single]([Math]::Max(1.2, $Size * 0.011)))
  $g.DrawLine($spinePen, [single]$cx, [single]$midTop, [single]$cx, [single]$midBottom)
  # Bookmark
  $markW = $bw * 0.12
  $markH = $bh * 0.50
  $markX = $cx + $bw * 0.17
  $markY = $top + $bh * 0.10
  $markBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(181, 101, 74))
  $markPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $markPath.AddPolygon(@(
    (New-Object System.Drawing.PointF([single]$markX, [single]$markY)),
    (New-Object System.Drawing.PointF([single]($markX + $markW), [single]$markY)),
    (New-Object System.Drawing.PointF([single]($markX + $markW), [single]($markY + $markH))),
    (New-Object System.Drawing.PointF([single]($markX + $markW/2), [single]($markY + $markH * 0.82))),
    (New-Object System.Drawing.PointF([single]$markX, [single]($markY + $markH)))
  ))
  $g.FillPath($markBrush, $markPath)
  $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
$dir = Join-Path $PSScriptRoot 'icons'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
New-AppIcon 192 (Join-Path $dir 'icon-192.png') 1.0
New-AppIcon 512 (Join-Path $dir 'icon-512.png') 1.0
New-AppIcon 512 (Join-Path $dir 'maskable-512.png') 0.72 -Maskable
New-AppIcon 180 (Join-Path $dir 'apple-touch-icon.png') 1.0
New-AppIcon 32 (Join-Path $dir 'favicon-32.png') 1.0
Write-Output "icons generated"
