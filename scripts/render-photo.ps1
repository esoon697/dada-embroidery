# Render the sewn segments from scripts/bench-photo.mjs. Does not use source pixels.
param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
foreach ($file in Get-ChildItem -LiteralPath $Directory -Filter '*.json' -File) {
    $design = Get-Content -Raw -Encoding utf8 -LiteralPath $file.FullName | ConvertFrom-Json
    if (!$design.stitches -or !$design.blocks) {continue}
    $filename = [IO.Path]::ChangeExtension($file.FullName, 'png')
    $bitmap = [Drawing.Bitmap]::new(720,720)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.SmoothingMode = 'AntiAlias'
        $graphics.Clear([Drawing.Color]::FromArgb(242,237,226))
        $colors = @{}
        foreach ($thread in $design.palette) {
            $colors[$thread.id] = [Drawing.ColorTranslator]::FromHtml($thread.hex)
        }
        foreach ($block in $design.blocks) {
            $pen = [Drawing.Pen]::new($colors[$block.threadColorId], 2.42)
            try {
                $pen.StartCap = 'Round'
                $pen.EndCap = 'Round'
                for ($i=[Math]::Max(1,[int]$block.startStitch); $i -le $block.endStitch; $i++) {
                    $v = $design.stitches[$i]
                    if ($v.kind -ne 'normal') {continue}
                    $u = $design.stitches[$i-1]
                    $graphics.DrawLine($pen,[float]($u.x*6),[float]($u.y*6),[float]($v.x*6),[float]($v.y*6))
                }
            } finally { $pen.Dispose() }
        }
        $stream = [IO.File]::Open($filename, [IO.FileMode]::CreateNew)
        try { $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png) }
        finally { $stream.Dispose() }
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}
