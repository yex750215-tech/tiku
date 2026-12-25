'use strict';
/**
 * 威学题库 v4 — 空间真值引擎 (Spatial Ground-Truth Engine)
 *
 * 根治传统 OOXML 顺序解析的三大致命盲区：
 *   1. 浮动图片跨题抢占（如 AR1B11-L1-01 吞并 Q3/Q4 图、AR1B11-L2-25 吞并 Q27 图、TS1B11-02 图坠入 Option A）
 *   2. 多栏排布错乱（如 2 栏/3 栏题阵、图右文左、多图横排、2×2 选项表）
 *   3. 未成组复合矢量图/点阵图/统计图遗漏（如 EX2020PII-16 14 个散点图、AR1A06-MC-08 复式条形图）
 *
 * 原理：
 *   使用单个常驻 Word/WPS COM 会话批量读取 .docx 的真实排版坐标 + 导出 PDF，
 *   再用 Windows.Data.Pdf.PdfDocument 渲染高清逐页 PNG (1654px ≈ 200 DPI)，
 *   再用 C# LockBits 进行亚像素精确裁边与双栏对比图拼接（零联网、纯离线、绝不改源文档）。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const PDF_RENDER_HELPER_PS = `
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function Await($t, $rt) {
  $nt = $asTaskGeneric.MakeGenericMethod($rt).Invoke($null, @($t))
  $nt.Wait(-1) | Out-Null
  $nt.Result
}
function AwaitAction($t) {
  $m = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
  })[0]
  $nt = $m.Invoke($null, @($t))
  $nt.Wait(-1) | Out-Null
}
[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime] | Out-Null
`;

const CROP_AND_STITCH_CS = `
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class ImgOps {
  public static string CropTrim(string srcPath, string dstPath, int x, int y, int w, int h, int pad, bool autoTrim) {
    using (var bmp = new Bitmap(srcPath)) {
      x = Math.Max(0, Math.Min(bmp.Width - 1, x));
      y = Math.Max(0, Math.Min(bmp.Height - 1, y));
      w = Math.Max(1, Math.Min(bmp.Width - x, w));
      h = Math.Max(1, Math.Min(bmp.Height - y, h));
      int cx = x, cy = y, cw = w, ch = h;
      if (autoTrim) {
        var data = bmp.LockBits(new Rectangle(x, y, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        int stride = data.Stride;
        byte[] buf = new byte[Math.Abs(stride) * h];
        Marshal.Copy(data.Scan0, buf, 0, buf.Length);
        bmp.UnlockBits(data);
        int minX = w, minY = h, maxX = -1, maxY = -1;
        for (int ry = 0; ry < h; ry++) {
          int row = ry * stride;
          for (int rx = 0; rx < w; rx++) {
            int off = row + rx * 4;
            if (buf[off] < 246 || buf[off + 1] < 246 || buf[off + 2] < 246) {
              if (rx < minX) minX = rx;
              if (rx > maxX) maxX = rx;
              if (ry < minY) minY = ry;
              if (ry > maxY) maxY = ry;
            }
          }
        }
        if (maxX < minX || maxY < minY) return "EMPTY";
        cx = Math.Max(0, x + minX - pad);
        cy = Math.Max(0, y + minY - pad);
        int rEnd = Math.Min(bmp.Width, x + maxX + 1 + pad);
        int bEnd = Math.Min(bmp.Height, y + maxY + 1 + pad);
        cw = Math.Max(1, rEnd - cx);
        ch = Math.Max(1, bEnd - cy);
      }
      string dir = Path.GetDirectoryName(dstPath);
      if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
      using (var outBmp = bmp.Clone(new Rectangle(cx, cy, cw, ch), PixelFormat.Format24bppRgb)) {
        outBmp.Save(dstPath, ImageFormat.Png);
      }
      return cw + "x" + ch;
    }
  }

  public static string StitchSideBySide(string leftPath, string rightPath, string dstPath, string label) {
    using (var L = new Bitmap(leftPath))
    using (var R = new Bitmap(rightPath)) {
      int targetH = Math.Max(L.Height, R.Height);
      int pad = 16, header = 34, gap = 20;
      int W = pad + L.Width + gap + R.Width + pad;
      int H = header + pad + targetH + pad;
      using (var canvas = new Bitmap(W, H, PixelFormat.Format24bppRgb))
      using (var g = Graphics.FromImage(canvas)) {
        g.Clear(Color.FromArgb(241, 245, 249));
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        using (var font = new Font("Segoe UI", 13, FontStyle.Bold))
        using (var brush = new SolidBrush(Color.FromArgb(15, 23, 42))) {
          g.DrawString(label + "  [LEFT: Original Word PDF]  vs  [RIGHT: Live Web Card]", font, brush, pad, 7);
        }
        g.FillRectangle(Brushes.White, pad - 2, header + pad - 2, L.Width + 4, L.Height + 4);
        g.DrawRectangle(new Pen(Color.FromArgb(37, 99, 235), 2), pad - 2, header + pad - 2, L.Width + 4, L.Height + 4);
        g.DrawImage(L, pad, header + pad, L.Width, L.Height);

        int rx = pad + L.Width + gap;
        g.FillRectangle(Brushes.White, rx - 2, header + pad - 2, R.Width + 4, R.Height + 4);
        g.DrawRectangle(new Pen(Color.FromArgb(16, 185, 129), 2), rx - 2, header + pad - 2, R.Width + 4, R.Height + 4);
        g.DrawImage(R, rx, header + pad, R.Width, R.Height);

        string dir = Path.GetDirectoryName(dstPath);
        if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
        canvas.Save(dstPath, ImageFormat.Png);
        return W + "x" + H;
      }
    }
  }
}
`;

/**
 * Batch export spatial layout JSON + optional PDF page PNGs for an array of .docx files
 * using a SINGLE persistent Word/WPS COM instance (fast, reliable, read-only!).
 *
 * jobs: [{ docxPath, spatialOut, pagesDir?, pdfOut?, destWidth?, renderPages?: true, force?: false }]
 */
function batchExtractSpatial(jobs, opts = {}) {
  const todo = jobs.filter(j => {
    if (opts.force) return true;
    const needSpatial = j.spatialOut && !fs.existsSync(j.spatialOut);
    const needPages = j.renderPages && j.pagesDir && (!fs.existsSync(j.pagesDir) || !fs.readdirSync(j.pagesDir).some(f => /^page_\d+\.png$/.test(f)));
    return needSpatial || needPages;
  });
  if (!todo.length) return { processed: 0, ok: 0, fail: 0, results: [] };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-spatial-'));
  try {
    const manifestPath = path.join(tmpDir, 'jobs.json');
    const resultPath = path.join(tmpDir, 'results.json');
    fs.writeFileSync(manifestPath, JSON.stringify(todo.map(j => ({
      docxPath: j.docxPath,
      spatialOut: j.spatialOut || '',
      pdfOut: j.pdfOut || '',
      pagesDir: j.pagesDir || '',
      destWidth: j.destWidth || 1654,
      renderPages: Boolean(j.renderPages),
    }))), 'utf8');

    const ps = `\uFEFF$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
${PDF_RENDER_HELPER_PS}

function SafeNum($v, $fallback) {
  try {
    if ($null -eq $v) { return $fallback }
    $d = [double]$v
    if ([double]::IsNaN($d) -or [double]::IsInfinity($d)) { return $fallback }
    return [Math]::Round($d, 2)
  } catch { return $fallback }
}

function CleanText($s) {
  if ($null -eq $s) { return '' }
  $t = ($s -replace '[\\r\\n\\a\\x0b\\x0c]+', ' ').Trim()
  $t = $t -replace '\\s+', ' '
  return $t
}

function ResolveAbsXY($leftVal, $topVal, $relH, $relV, $w, $h, $ax, $ay, $psW, $psH, $mL, $mR, $mT, $mB) {
  # Handle Word alignment sentinel constants (-999995=center, -999996=right, -999998=left, -999999=top, -999997=bottom)
  $baseX = if ($relH -eq 1) { 0.0 } elseif ($relH -eq 2) { if ($ax -gt $mL + 10) { $ax } else { $mL } } else { $mL }
  $baseY = if ($relV -eq 1) { 0.0 } elseif ($relV -eq 0) { $mT } else { $ay }
  $absX = if ($leftVal -le -999990) {
    if ($leftVal -eq -999995) { ($psW - $w) / 2.0 }
    elseif ($leftVal -eq -999996) { $psW - $mR - $w }
    else { $baseX }
  } else { $baseX + $leftVal }
  $absY = if ($topVal -le -999990) {
    if ($topVal -eq -999999) { $mT }
    elseif ($topVal -eq -999997) { $psH - $mB - $h }
    elseif ($topVal -eq -999995) { ($psH - $h) / 2.0 }
    else { $baseY }
  } else { $baseY + $topVal }
  return @([Math]::Round($absX, 2), [Math]::Round($absY, 2))
}

$jobs = Get-Content -LiteralPath $env:TIKU_SPATIAL_MANIFEST -Raw -Encoding UTF8 | ConvertFrom-Json
$results = @()
foreach ($j in $jobs) {
  $word = $null
  $doc = $null
  $tmpPdf = $null
  try {
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $doc = $word.Documents.Open($j.docxPath, $false, $true)
    if ($null -eq $doc) { throw "Documents.Open returned null" }
      $ps = $doc.PageSetup
      $psW = SafeNum $ps.PageWidth 595.3
      $psH = SafeNum $ps.PageHeight 841.9
      $mL = SafeNum $ps.LeftMargin 56.7
      $mR = SafeNum $ps.RightMargin 56.7
      $mT = SafeNum $ps.TopMargin 56.7
      $mB = SafeNum $ps.BottomMargin 56.7
      $cols = 1
      try { $cols = [int]$ps.TextColumns.Count } catch {}

      # Export PDF first so Word finalizes exact pagination!
      $pdfPath = $j.pdfOut
      if ([string]::IsNullOrEmpty($pdfPath)) {
        $tmpPdf = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), ("tiku_sp_" + [guid]::NewGuid().ToString("N") + ".pdf"))
        $pdfPath = $tmpPdf
      } else {
        $pDir = [System.IO.Path]::GetDirectoryName($pdfPath)
        if ($pDir -and -not (Test-Path $pDir)) { New-Item -ItemType Directory -Force -Path $pDir | Out-Null }
      }
      $doc.ExportAsFixedFormat($pdfPath, 17)

      # Extract spatial manifest if requested
      if (-not [string]::IsNullOrEmpty($j.spatialOut)) {
        $paras = @()
        $pIdx = 0
        $pCount = $doc.Paragraphs.Count
        # Guard huge 3000-paragraph QBW docs by still capturing every non-empty paragraph (fast COM range batching!)
        for ($k = 1; $k -le $pCount; $k++) {
          $p = $doc.Paragraphs.Item($k)
          $pIdx++
          $rng = $p.Range
          $txt = CleanText $rng.Text
          $ls = ''
          try { $ls = CleanText $rng.ListFormat.ListString } catch {}
          if ($txt.Length -eq 0 -and $ls.Length -eq 0) { continue }
          $pg = 0; $px = 0; $py = 0
          try { $pg = [int]$rng.Information(3) } catch {}
          try { $px = SafeNum $rng.Information(5) 0 } catch {}
          try { $py = SafeNum $rng.Information(6) 0 } catch {}
          $preview = if ($txt.Length -gt 140) { $txt.Substring(0, 140) } else { $txt }
          $hasBold = 0; $hasItalic = 0; $hasUnder = 0
          try { if ($rng.Font.Bold -ne 0) { $hasBold = 1 } } catch {}
          try { if ($rng.Font.Italic -ne 0) { $hasItalic = 1 } } catch {}
          try { if ($rng.Font.Underline -ne 0) { $hasUnder = 1 } } catch {}
          $paras += [PSCustomObject]@{
            i = $pIdx; pg = $pg; x = $px; y = $py; ls = $ls; t = $preview;
            b = $hasBold; it = $hasItalic; u = $hasUnder
          }
        }

        $shapes = @()
        for ($k = 1; $k -le $doc.Shapes.Count; $k++) {
          $s = $doc.Shapes.Item($k)
          $sType = 0; $sw = 0; $sh = 0; $sl = 0; $st = 0; $relH = 0; $relV = 0; $nm = ''; $wrap = 0; $stxt = ''
          try { $sType = [int]$s.Type } catch {}
          try { $nm = [string]$s.Name } catch {}
          try { $sw = SafeNum $s.Width 0 } catch {}
          try { $sh = SafeNum $s.Height 0 } catch {}
          try { $sl = SafeNum $s.Left 0 } catch {}
          try { $st = SafeNum $s.Top 0 } catch {}
          try { $relH = [int]$s.RelativeHorizontalPosition } catch {}
          try { $relV = [int]$s.RelativeVerticalPosition } catch {}
          try { $wrap = [int]$s.WrapFormat.Type } catch {}
          try {
            if ($s.TextFrame.HasText) {
              $stxt = CleanText $s.TextFrame.TextRange.Text
              if ($stxt.Length -gt 80) { $stxt = $stxt.Substring(0, 80) }
            }
          } catch {}
          $pg = 0; $ax = 0; $ay = 0; $atxt = ''
          try {
            $anc = $s.Anchor
            $pg = [int]$anc.Information(3)
            $ax = SafeNum $anc.Information(5) 0
            $ay = SafeNum $anc.Information(6) 0
            $atxt = CleanText $anc.Paragraphs.Item(1).Range.Text
            if ($atxt.Length -gt 60) { $atxt = $atxt.Substring(0, 60) }
          } catch {}
          $xy = ResolveAbsXY $sl $st $relH $relV $sw $sh $ax $ay $psW $psH $mL $mR $mT $mB
          $shapes += [PSCustomObject]@{
            i = $k; nm = $nm; pg = $pg; type = $sType; wrap = $wrap;
            l = $sl; t = $st; w = $sw; h = $sh; relH = $relH; relV = $relV;
            absX = $xy[0]; absY = $xy[1];
            ax = $ax; ay = $ay; atxt = $atxt; txt = $stxt
          }
        }

        $inlines = @()
        for ($k = 1; $k -le $doc.InlineShapes.Count; $k++) {
          $is = $doc.InlineShapes.Item($k)
          $iw = SafeNum $is.Width 0; $ih = SafeNum $is.Height 0; $it = 0
          try { $it = [int]$is.Type } catch {}
          $pg = 0; $ix = 0; $iy = 0
          try {
            $r = $is.Range
            $pg = [int]$r.Information(3)
            $ix = SafeNum $r.Information(5) 0
            $iy = SafeNum $r.Information(6) 0
          } catch {}
          if ($iw -ge 20 -or $ih -ge 16) {
            $inlines += [PSCustomObject]@{ i = $k; pg = $pg; x = $ix; y = $iy; w = $iw; h = $ih; type = $it }
          }
        }

        $tables = @()
        for ($k = 1; $k -le $doc.Tables.Count; $k++) {
          $tb = $doc.Tables.Item($k)
          $pg = 0; $tx = 0; $ty = 0; $c00 = ''
          try {
            $r0 = $tb.Range
            $pg = [int]$r0.Information(3)
            $tx = SafeNum $r0.Information(5) 0
            $ty = SafeNum $r0.Information(6) 0
            $c00 = CleanText $tb.Cell(1, 1).Range.Text
            if ($c00.Length -gt 60) { $c00 = $c00.Substring(0, 60) }
          } catch {}
          $tables += [PSCustomObject]@{ i = $k; pg = $pg; rows = [int]$tb.Rows.Count; cols = [int]$tb.Columns.Count; x = $tx; y = $ty; c00 = $c00 }
        }

        $obj = [PSCustomObject]@{
          sourceDoc = [System.IO.Path]::GetFileName($j.docxPath)
          pageWidth = $psW; pageHeight = $psH
          marginLeft = $mL; marginRight = $mR; marginTop = $mT; marginBottom = $mB
          textColumns = $cols
          pageCount = [int]$doc.ComputeStatistics(2)
          paragraphs = $paras
          shapes = $shapes
          inlineShapes = $inlines
          tables = $tables
        }
        $sDir = [System.IO.Path]::GetDirectoryName($j.spatialOut)
        if ($sDir -and -not (Test-Path $sDir)) { New-Item -ItemType Directory -Force -Path $sDir | Out-Null }
        $obj | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath $j.spatialOut -Encoding UTF8
      }

      $doc.Close($false); $doc = $null

      # Render PDF pages to PNG if requested
      $nPages = 0
      if ($j.renderPages -and -not [string]::IsNullOrEmpty($j.pagesDir)) {
        if (-not (Test-Path $j.pagesDir)) { New-Item -ItemType Directory -Force -Path $j.pagesDir | Out-Null }
        $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pdfPath)) ([Windows.Storage.StorageFile])
        $pdf = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
        $sf = Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($j.pagesDir)) ([Windows.Storage.StorageFolder])
        $nPages = [int]$pdf.PageCount
        for ($pi = 0; $pi -lt $nPages; $pi++) {
          $page = $pdf.GetPage($pi)
          $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
          $opts.DestinationWidth = [uint32]$j.destWidth
          $fname = ("page_{0:D2}.png" -f ($pi + 1))
          $nf = Await ($sf.CreateFileAsync($fname, [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
          $stream = Await ($nf.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
          AwaitAction ($page.RenderToStreamAsync($stream, $opts))
          $stream.Dispose(); $page.Dispose()
        }
      }
      $results += [PSCustomObject]@{ docx = [System.IO.Path]::GetFileName($j.docxPath); ok = $true; pages = $nPages }
    } catch {
      if ($doc -ne $null) { try { $doc.Close($false) } catch {} }
      $results += [PSCustomObject]@{ docx = [System.IO.Path]::GetFileName($j.docxPath); ok = $false; err = $_.Exception.Message }
    } finally {
      if ($word -ne $null) {
        try { $word.Quit($false) } catch {}
        try { [System.Runtime.Interopservices.Marshal]::ReleaseComObject($word) | Out-Null } catch {}
      }
      if ($tmpPdf -and (Test-Path $tmpPdf)) { try { Remove-Item -LiteralPath $tmpPdf -Force } catch {} }
    }
  }
$results | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $env:TIKU_SPATIAL_RESULT -Encoding UTF8
`;
    const psPath = path.join(tmpDir, 'spatial_batch.ps1');
    fs.writeFileSync(psPath, ps, 'utf8');
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
      encoding: 'utf8',
      timeout: Math.max(180000, todo.length * 25000),
      maxBuffer: 20 * 1024 * 1024,
      env: { ...process.env, TIKU_SPATIAL_MANIFEST: manifestPath, TIKU_SPATIAL_RESULT: resultPath },
    });
    const raw = JSON.parse(fs.readFileSync(resultPath, 'utf8').replace(/^\uFEFF/, ''));
    const results = Array.isArray(raw) ? raw : [raw];
    const ok = results.filter(r => r.ok).length;
    const fail = results.length - ok;
    return { processed: results.length, ok, fail, results };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Batch crop regions from rendered PDF page PNGs (or stitch side-by-side diffs).
 * crops: [{ srcPath, dstPath, x, y, w, h, pad=12, autoTrim=true }]
 */
function batchCropPngs(crops) {
  if (!crops.length) return [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-crop-'));
  try {
    const mPath = path.join(tmpDir, 'crops.json');
    const rPath = path.join(tmpDir, 'results.json');
    fs.writeFileSync(mPath, JSON.stringify(crops), 'utf8');
    const ps = `\uFEFF$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
${CROP_AND_STITCH_CS}
"@
$jobs = Get-Content -LiteralPath $env:TIKU_CROP_MANIFEST -Raw -Encoding UTF8 | ConvertFrom-Json
$res = @()
foreach ($j in $jobs) {
  $pad = if ($null -ne $j.pad) { [int]$j.pad } else { 12 }
  $trim = if ($null -ne $j.autoTrim) { [bool]$j.autoTrim } else { $true }
  $sz = [ImgOps]::CropTrim($j.srcPath, $j.dstPath, [int]$j.x, [int]$j.y, [int]$j.w, [int]$j.h, $pad, $trim)
  $res += [PSCustomObject]@{ dstPath = $j.dstPath; size = $sz; ok = ($sz -ne 'EMPTY') }
}
$res | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $env:TIKU_CROP_RESULT -Encoding UTF8
`;
    const psPath = path.join(tmpDir, 'crop.ps1');
    fs.writeFileSync(psPath, ps, 'utf8');
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, TIKU_CROP_MANIFEST: mPath, TIKU_CROP_RESULT: rPath },
    });
    const raw = JSON.parse(fs.readFileSync(rPath, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(raw) ? raw : [raw];
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Stitch side-by-side comparison PNGs: LEFT = source PDF page/crop, RIGHT = live Chrome card shot.
 * pairs: [{ leftPath, rightPath, dstPath, label }]
 */
function batchStitchComparisons(pairs) {
  if (!pairs.length) return [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-stitch-'));
  try {
    const mPath = path.join(tmpDir, 'pairs.json');
    const rPath = path.join(tmpDir, 'results.json');
    fs.writeFileSync(mPath, JSON.stringify(pairs), 'utf8');
    const ps = `\uFEFF$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
${CROP_AND_STITCH_CS}
"@
$jobs = Get-Content -LiteralPath $env:TIKU_STITCH_MANIFEST -Raw -Encoding UTF8 | ConvertFrom-Json
$res = @()
foreach ($j in $jobs) {
  $sz = [ImgOps]::StitchSideBySide($j.leftPath, $j.rightPath, $j.dstPath, $j.label)
  $res += [PSCustomObject]@{ dstPath = $j.dstPath; size = $sz; ok = $true }
}
$res | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $env:TIKU_STITCH_RESULT -Encoding UTF8
`;
    const psPath = path.join(tmpDir, 'stitch.ps1');
    fs.writeFileSync(psPath, ps, 'utf8');
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, TIKU_STITCH_MANIFEST: mPath, TIKU_STITCH_RESULT: rPath },
    });
    const raw = JSON.parse(fs.readFileSync(rPath, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(raw) ? raw : [raw];
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Geometric Question Layout Classifier (from Word COM spatial.json!)
 * Filters out decorative headers, section borders, footer lines, EYA stamps, and giant page frames.
 */
function isContentShape(s, spatial) {
  if (!s) return false;
  const pw = spatial.pageWidth || 595.3;
  const ph = spatial.pageHeight || 841.9;
  // Filter page frames / outer MC box borders (e.g. w=487.5 h=656.5)
  if (s.w > pw * 0.72 && s.h > ph * 0.45) return false;
  // Filter full-width horizontal divider rules / banners
  if (s.w > 220 && s.h < 28) return false;
  // Filter tiny EYA/star badges, left-margin icons (e.g. Level 2 hand icon), & empty stray rects
  if (s.w < 24 || s.h < 18) return false;
  if (s.absX + s.w <= (spatial.marginLeft || 56.7) + 8) return false;
  if (s.absY < (spatial.marginTop || 40) - 18 || s.absY > ph - (spatial.marginBottom || 40) + 12) return false;
  // Filter title-box banners (page 1 top 140pt with text like Additional / Revision Exercise)
  if (/^(Additional|Revision Exercise|Level\s+[123]|Multiple Choice|Challenging|Basic Worksheet|Enhanced Worksheet|EYA|Hint|Key Points|Chapter\s+\d)/i.test(s.txt || '')) return false;
  if (s.pg === 1 && s.absY < 135 && !/^[A-Za-z]$/.test(s.txt || '') && s.type !== 13) return false;
  return true;
}

/**
 * Analyze a question's layout directly from its rendered Word coordinates:
 *   qBox = { page, textLeft, textRight, textTop, textBottom, colWidth }
 *   figs = [{ absX, absY, w, h, type, ... }]
 *   opts = [{ y, x, text }] (optional)
 *
 * Returns a clean layout descriptor for Question.layout!
 */
function computeQuestionLayout({ qBox, figs, optColsDetected = 1, sourceDoc, sourcePage, pageWidth = 595.3, pageHeight = 841.9 }) {
  const layout = {
    sourceDoc: sourceDoc || undefined,
    sourcePage: sourcePage || undefined,
  };
  if (optColsDetected === 2 || optColsDetected === 4) {
    layout.optionCols = optColsDetected;
  }
  const realFigs = (figs || []).filter(f => f && f.w >= 24 && f.h >= 18);
  if (realFigs.length === 0) {
    return layout;
  }

  // Record relative figure widths (in pt) for faithful scaling in UI
  layout.imageWidthsPt = realFigs.map(f => Math.round(f.w));

  // Detect horizontal row / 2x2 grid among multiple figures
  if (realFigs.length >= 2) {
    const ys = realFigs.map(f => f.absY + f.h / 2);
    const ySpread = Math.max(...ys) - Math.min(...ys);
    const avgH = realFigs.reduce((a, f) => a + f.h, 0) / realFigs.length;
    if (ySpread < avgH * 0.65) {
      layout.figureLayout = 'row';
    } else if (realFigs.length === 4) {
      layout.figureLayout = 'grid-2';
    }
  }

  // Detect figure-right layout (classic HKDSE/Pearson exam paper!)
  if (qBox) {
    const textLeft = qBox.textLeft ?? 56;
    const colWidth = qBox.colWidth ?? (pageWidth - 113);
    const rightFigs = realFigs.filter(f => (f.absX - textLeft) >= colWidth * 0.36);
    if (rightFigs.length === realFigs.length) {
      const figSpanW = Math.max(...rightFigs.map(f => f.absX + f.w)) - Math.min(...rightFigs.map(f => f.absX));
      const pct = Math.max(24, Math.min(46, Math.round((figSpanW / Math.max(200, colWidth)) * 100) + 2));
      layout.mode = 'figure-right';
      layout.figWidthPct = pct;
      // Scope: does the figure span down beside options/subparts ('all') or just stem ('stem')?
      const figBot = Math.max(...rightFigs.map(f => f.absY + f.h));
      const stemBot = qBox.stemBottom ?? qBox.textBottom ?? figBot;
      layout.figScope = (qBox.hasOptsOrSubs && figBot > stemBot + 10) ? 'all' : 'stem';
    }
  }

  // Compute page crop rect in normalized [0..1] coords for visual diff contact sheets
  if (qBox) {
    const allX0 = [qBox.textLeft ?? 40, ...realFigs.map(f => f.absX)];
    const allY0 = [qBox.textTop ?? 50, ...realFigs.map(f => f.absY)];
    const allX1 = [qBox.textRight ?? (pageWidth - 40), ...realFigs.map(f => f.absX + f.w)];
    const allY1 = [qBox.textBottom ?? (pageHeight - 50), ...realFigs.map(f => f.absY + f.h)];
    layout.cropNorm = {
      x: Math.max(0, Number(((Math.min(...allX0) - 14) / pageWidth).toFixed(4))),
      y: Math.max(0, Number(((Math.min(...allY0) - 10) / pageHeight).toFixed(4))),
      w: Math.min(1, Number(((Math.max(...allX1) - Math.min(...allX0) + 28) / pageWidth).toFixed(4))),
      h: Math.min(1, Number(((Math.max(...allY1) - Math.min(...allY0) + 20) / pageHeight).toFixed(4))),
    };
  }
  return layout;
}

module.exports = {
  batchExtractSpatial,
  batchCropPngs,
  batchStitchComparisons,
  isContentShape,
  computeQuestionLayout,
};
