$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$folder = Join-Path $PSScriptRoot '../public'
New-Item -ItemType Directory -Force $folder | Out-Null
foreach ($size in 180, 192, 512) {
  $name = if ($size -eq 180) { 'apple-touch-icon' } else { "pwa-$size" }
  $bitmap = [Drawing.Bitmap]::new($size, $size)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.Clear([Drawing.ColorTranslator]::FromHtml('#1C6549'))
  $graphics.ScaleTransform($size / 100, $size / 100)
  $pen = [Drawing.Pen]::new([Drawing.ColorTranslator]::FromHtml('#FAFAF9'), 3.6)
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
  $bitmap.Save((Join-Path $folder "$name.png"), [Drawing.Imaging.ImageFormat]::Png)
  $book.Dispose()
  $pen.Dispose()
  $graphics.Dispose()
  $bitmap.Dispose()
}
