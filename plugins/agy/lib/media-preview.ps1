# The only inputs are a validated image stream and built-in constants.
# Decode in memory, preserve alpha, and do not copy source metadata.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$inputImage = [System.IO.MemoryStream]::new()
$outputImage = [System.IO.MemoryStream]::new()
try {
    [Console]::OpenStandardInput().CopyTo($inputImage)
    $inputImage.Position = 0
    $source = [System.Drawing.Image]::FromStream($inputImage, $false, $false)
    $longEdge = [Math]::Max($source.Width, $source.Height)
    if ($longEdge -le 1280 -or [long]$source.Width * $source.Height -gt 32000000) { return }
    # Avoid presenting rotated or animated originals as a reliable preview.
    if ($source.PropertyIdList -contains 274 -and $source.GetPropertyItem(274).Value[0] -ne 1) { return }
    $width = [Math]::Max(1, [int]($source.Width * 1280.0 / $longEdge))
    $height = [Math]::Max(1, [int]($source.Height * 1280.0 / $longEdge))
    $preview = [System.Drawing.Bitmap]::new($width, $height)
    $graphics = [System.Drawing.Graphics]::FromImage($preview)
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.DrawImage($source, 0, 0, $width, $height)
    $format = [System.Drawing.Imaging.ImageFormat]::Png
    if ($source.RawFormat.Guid -eq [System.Drawing.Imaging.ImageFormat]::Jpeg.Guid) {
        $format = [System.Drawing.Imaging.ImageFormat]::Jpeg
    }
    $preview.Save($outputImage, $format)
    $outputImage.Position = 0
    $outputImage.CopyTo([Console]::OpenStandardOutput())
} finally {
    foreach ($resource in @($graphics, $preview, $source, $inputImage, $outputImage)) {
        if ($null -ne $resource) { $resource.Dispose() }
    }
}
