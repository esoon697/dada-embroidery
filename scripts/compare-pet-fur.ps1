# Internal helper for verify-pet-fur.mjs. Use System.Drawing as in bench-photo.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
if ($env:PET_PHOTO) {
    $image = [Drawing.Bitmap]::new($env:PET_PHOTO)
    try {
        $rect = [Drawing.Rectangle]::new(0,0,$image.Width,$image.Height)
        $bits = $image.LockBits($rect,'ReadOnly',[Drawing.Imaging.PixelFormat]::Format32bppArgb)
        try {
            $stream = [Console]::OpenStandardOutput()
            $stream.Write([BitConverter]::GetBytes([int]$image.Width),0,4)
            $stream.Write([BitConverter]::GetBytes([int]$image.Height),0,4)
            $pixels = [byte[]]::new($image.Width*$image.Height*4)
            [Runtime.InteropServices.Marshal]::Copy($bits.Scan0,$pixels,0,$pixels.Length)
            $stream.Write($pixels,0,$pixels.Length)
        } finally { $image.UnlockBits($bits) }
    } finally { $image.Dispose() }
    return
}

$cases = Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $env:PET_OUT 'verification.json') | ConvertFrom-Json
# Fixed crops in design millimetres. Use the same coordinates on both plans.
$windows = @{
    pug = @( @('眼睑与额褶', 27,45,34), @('鼻梁和鼻翼', 51,62,34), @('嘴角与颊毛', 67,81,39) )
    cat = @( @('眼圈与额毛', 42,50,37), @('鼻尖与胡须', 55,61,34), @('前胸长毛', 80,72,41) )
    poodle = @( @('眼睛与眉弓', 51,40,30), @('口鼻与下颌', 38,59,39), @('颊侧与耳毛', 65,67,42) )
}
$fonts = @(
    [Drawing.Font]::new('Microsoft YaHei UI',29,'Bold','Pixel'),
    [Drawing.Font]::new('Microsoft YaHei UI',20,'Bold','Pixel'),
    [Drawing.Font]::new('Microsoft YaHei UI',17,'Regular','Pixel')
)
$green = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#154E40'))
$black = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#272B28'))
$mute = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#645E54'))
$cloth = [Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#eee6d6'))
function Write-PetComparison([string]$name, [string]$title, $rows, [int]$height) {
    $gap = if ($height -eq 390) { 78 } else { 54 }
    $bitmap = [Drawing.Bitmap]::new(1260,(164+3*($height+$gap)))
    $g = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $g.Clear([Drawing.ColorTranslator]::FromHtml('#F8F6F1'))
        $g.InterpolationMode = 'HighQualityBicubic'
        $g.PixelOffsetMode = 'HighQuality'
        $g.TextRenderingHint = 'AntiAliasGridFit'
        $g.DrawString($title,$fonts[0],$green,31,18)
        $headers = @('01   原照裁剪','02   旧版针迹仿真','03   本轮针迹仿真')
        for ($c=0; $c -lt 3; $c++) {
            $g.DrawString($headers[$c],$fonts[1],$black,(33+405*$c),75)
        }
        for ($r=0; $r -lt 3; $r++) {
            $item,$label,$cx,$cy,$span = $rows[$r]
            $top = 116+($height+$gap)*$r
            $left,$above,$width,$h,$ox,$oy,$mw,$mh = $item.box
            $id = $item.id
            $files = @((Join-Path $env:PET_BASE "$id.png"), (Join-Path $env:PET_BASE "$id-final/guided.png"),
                (Join-Path $env:PET_OUT "$id/guided.png"))
            for ($c=0; $c -lt 3; $c++) {
                $x = 35+405*$c
                $rect = [Drawing.Rectangle]::new($x,$top,390,$height)
                $g.FillRectangle($cloth,$rect)
                $image = [Drawing.Bitmap]::new($files[$c])
                try {
                    $scale = 390.0/$span
                    if ($c -eq 0) {
                        $dest = [Drawing.RectangleF]::new(($x+195+($ox-$cx)*$scale),($top+$height/2+($oy-$cy)*$scale),($mw*$scale),($mh*$scale))
                        $g.SetClip($rect)
                        $g.DrawImage($image,$dest,[Drawing.RectangleF]::new($left,$above,$width,$h),'Pixel')
                        $g.ResetClip()
                        $g.DrawString($label,$fonts[1],$green,($x-2),($top+$height+8))
                    } else {
                        if ($image.Width -ne 1680 -or $image.Height -ne 1680) { throw 'Expected 1680 x 1680 thread simulation' }
                        $src = [Drawing.RectangleF]::new((14*($cx-$span/2)),(14*($cy-$height/(2*$scale))),(14*$span),(14*$height/$scale))
                        $g.DrawImage($image,[Drawing.RectangleF]$rect,$src,'Pixel')
                        if ($height -eq 390) {
                            $s = if ($c -eq 1) { $item.before } else { $item.after }
                            $summary = '{0:N0} 针    {1:N0} 次剪线    {2:N0} 个短段' -f $s.normal,$s.trims,$s.tinyRuns
                        } else {
                            $summary = '取景宽度 {0} mm' -f $span
                        }
                        $g.DrawString($summary,$fonts[2],$black,($x-1),($top+$height+11))
                    }
                } finally { $image.Dispose() }
            }
        }
        $g.DrawString('统一仿真参数    120 × 120 mm 画布   /   线径 0.38 mm   /   光照 225°     ·     短段指仅 1 至 3 针的连续段     ·     未实物试绣',$fonts[2],$mute,32,($bitmap.Height-42))
        $bitmap.Save((Join-Path $env:PET_OUT "$name.png"),[Drawing.Imaging.ImageFormat]::Png)
    } finally { $g.Dispose(); $bitmap.Dispose() }
}
try {
    $overview = @()
    foreach ($item in $cases) {
        $overview += ,@($item,$item.label,60,60,120)
        $rows = @()
        foreach ($window in $windows[$item.id]) { $rows += ,(@($item)+$window) }
        Write-PetComparison ($item.id+'-details') ($item.label+'    /    同位置针迹细节') $rows 265
    }
    Write-PetComparison 'comparison' '宠物肖像    /    同图同尺寸对照' $overview 390
} finally {
    foreach ($resource in ($fonts+@($green,$black,$mute,$cloth))) { $resource.Dispose() }
}
