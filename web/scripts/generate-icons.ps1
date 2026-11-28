$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
# One drawing for the web app and the extension. Toolbar sizes zoom in and thicken the stroke so the book stays legible.
$web = Join-Path $PSScriptRoot '../public'
$extension = Join-Path $PSScriptRoot '../../extension/icons'
$targets = @(
  @{ Path = "$web/apple-touch-icon.png"; Size = 180; Zoom = 1; Stroke = 3.6 },
  @{ Path = "$web/pwa-192.png"; Size = 192; Zoom = 1; Stroke = 3.6 },
  @{ Path = "$web/pwa-512.png"; Size = 512; Zoom = 1; Stroke = 3.6 },
  @{ Path = "$extension/128.png"; Size = 128; Zoom = 1.2; Stroke = 4.2; Round = $true },
  @{ Path = "$extension/48.png"; Size = 48; Zoom = 1.3; Stroke = 5; Round = $true },
  @{ Path = "$extension/32.png"; Size = 32; Zoom = 1.4; Stroke = 6; Round = $true },
  @{ Path = "$extension/16.png"; Size = 16; Zoom = 1.5; Stroke = 7.5; Round = $true }
)
foreach ($target in $targets) {
  $size = $target.Size
  New-Item -ItemType Directory -Force (Split-Path $target.Path) | Out-Null
  $bitmap = [Drawing.Bitmap]::new($size, $size)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.ScaleTransform($size / 100, $size / 100)
  $green = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#1C6549'))
  # iOS masks the web icons itself; browser toolbars show the PNG as is, so the extension draws its own corners.
  if ($target.Round) {
    $radius = 22
    $tile = [Drawing.Drawing2D.GraphicsPath]::new()
    $tile.AddArc(0, 0, 2 * $radius, 2 * $radius, 180, 90)
    $tile.AddArc(100 - 2 * $radius, 0, 2 * $radius, 2 * $radius, 270, 90)
    $tile.AddArc(100 - 2 * $radius, 100 - 2 * $radius, 2 * $radius, 2 * $radius, 0, 90)
    $tile.AddArc(0, 100 - 2 * $radius, 2 * $radius, 2 * $radius, 90, 90)
    $tile.CloseFigure()
    $graphics.FillPath($green, $tile)
    $tile.Dispose()
  } else {
    $graphics.Clear([Drawing.ColorTranslator]::FromHtml('#1C6549'))
  }
  $green.Dispose()
  $graphics.TranslateTransform(50, 52)
  $graphics.ScaleTransform($target.Zoom, $target.Zoom)
  $graphics.TranslateTransform(-50, -52)
  $pen = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#FAFAF9'), $target.Stroke / $target.Zoom)
  $pen.StartCap = $pen.EndCap = [Drawing.Drawing2D.LineCap]::Round
  $pen.LineJoin = [Drawing.Drawing2D.LineJoin]::Round
  $book = [Drawing.Drawing2D.GraphicsPath]::new()
  $book.AddBezier(50, 35, 45, 30, 33, 29, 28, 33)
  $book.AddLine(28, 33, 28, 65)
  $book.AddBezier(28, 65, 35, 62, 44, 63, 50, 69)
  $book.AddBezier(50, 69, 56, 63, 65, 62, 72, 65)
  $book.AddLine(72, 65, 72, 33)
  $book.AddBezier(72, 33, 67, 29, 55, 30, 50, 35)
  $book.CloseFigure()
  $graphics.DrawPath($pen, $book)
  $graphics.DrawLine($pen, 50, 35, 50, 69)
  $bitmap.Save($target.Path, [Drawing.Imaging.ImageFormat]::Png)
  $book.Dispose()
  $pen.Dispose()
  $graphics.Dispose()
  $bitmap.Dispose()
}
