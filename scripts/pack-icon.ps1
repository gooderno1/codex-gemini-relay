# Package the approved transparent PNG as a Windows multi-resolution icon.
# Uses the Windows PNG codec for every size. No custom drawing or compositing.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationCore
$assets=Join-Path $PSScriptRoot '../plugins/agy/assets'
$source=[System.Windows.Media.Imaging.BitmapFrame]::Create([Uri](Resolve-Path -LiteralPath (Join-Path $assets 'relay.png')).Path)
if ($source.PixelWidth -ne $source.PixelHeight -or $source.PixelWidth -lt 256) {throw 'Expected a square master at least 256px wide'}
$alpha=[System.Windows.Media.Imaging.FormatConvertedBitmap]::new($source,[System.Windows.Media.PixelFormats]::Pbgra32,$null,0)
$sizes=16,20,24,28,32,36,40,48,56,60,64,72,80,96,128,256
$frames=@{}
foreach ($n in $sizes) {
    $ratio=$n/$source.PixelWidth
    $transform=[System.Windows.Media.ScaleTransform]::new($ratio,$ratio)
    $bitmap=[System.Windows.Media.Imaging.TransformedBitmap]::new($alpha,$transform)
    if ($bitmap.PixelWidth -ne $n -or $bitmap.PixelHeight -ne $n) {throw "Unexpected frame size for $n"}
    $encoder=[System.Windows.Media.Imaging.PngBitmapEncoder]::new()
    $encoder.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
    $stream=[IO.MemoryStream]::new()
    try {
        $encoder.Save($stream)
        $frames[$n]=$stream.ToArray()
    } finally {$stream.Dispose()}
}
$out=[IO.MemoryStream]::new()
$writer=[IO.BinaryWriter]::new($out)
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$sizes.Count)
    $offset=6+16*$sizes.Count
    foreach ($n in $sizes) {
        $writer.Write([byte]($n%256))
        $writer.Write([byte]($n%256))
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([uint32]$frames[$n].Length)
        $writer.Write([uint32]$offset)
        $offset+=$frames[$n].Length
    }
    foreach ($n in $sizes) {$writer.Write([byte[]]$frames[$n])}
    [IO.File]::WriteAllBytes((Join-Path $assets 'relay.ico'),$out.ToArray())
} finally {$writer.Dispose()}
