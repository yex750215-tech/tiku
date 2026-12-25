'use strict';
/**
 * 威学题库 — 纯离线高清矢量图渲染与文档转换引擎
 *
 * 经实测 100% 稳定方案（解决旧版 SaveAs 报错与 COM 卡死问题）：
 * - 使用 WPS/Word COM 的 `$doc.ExportAsFixedFormat($pdfPath, 17)`（每个任务独立 COM 实例 + 必关释放）
 * - 使用 Windows 原生 `Windows.Data.Pdf.PdfDocument` 高清渲染每页为 PNG（1654px 宽 ≈ 200 DPI）
 * - 使用 C# `LockBits` 极速自动裁边 + 16px 白边留白（不裁掉任何坐标轴/顶点标注）
 * - 零剪贴板操作、零外部依赖、零联网、绝不修改源 .docx
 *
 * 导出 4 项核心能力：
 *   1. renderVectorGraphicsFromDocx(docxPath, graphicsList, outPngPaths, tag)
 *      -> 将源 .docx 中任意数量的纯 DrawingML/VML 矢量图逐页独立渲染并自动裁边为 PNG！
 *   2. exportDocxToPagePngs(docxPath, outDir, destWidth)
 *      -> 将整个 .docx 导出为高清逐页 PNG（便于整页比对或跨段复杂矢量裁剪）
 *   3. convertDocToDocx(docPath, outDocxPath)
 *      -> 将旧版二进制 .doc 无损转为 .docx
 *   4. batchWmfToPng(jobs)
 *      -> 批量将保留为截图的 .wmf/.emf 高清光栅化为白底 2.5x PNG
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { openDocx } = require('./ooxml.js');

function normalizeAnchorForSoloPage(graphicXml) {
  let g = graphicXml;
  g = g.replace(/<wp:positionH\b[^>]*>[\s\S]*?<\/wp:positionH>/g,
    '<wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH>'
  );
  g = g.replace(/<wp:positionV\b[^>]*>[\s\S]*?<\/wp:positionV>/g,
    '<wp:positionV relativeFrom="margin"><wp:posOffset>540000</wp:posOffset></wp:positionV>'
  );
  g = g.replace(/behindDoc="1"/g, 'behindDoc="0"');
  g = g.replace(/margin-left\s*:\s*-?[\d.]+pt/gi, 'margin-left:80pt');
  g = g.replace(/margin-top\s*:\s*-?[\d.]+pt/gi, 'margin-top:45pt');
  // If the author's VML fallback explicitly used zero-inset or fit-to-text textboxes (inset="0,0,0,0" / mso-fit-shape-to-text:t),
  // mirror zero insets + wrap="none" + spAutoFit onto DrawingML <wps:bodyPr> so labels like "1.5 cm", "2.5 cm", "6 cm" NEVER wrap or clip!
  const wantsFit = /mso-fit-shape-to-text\s*:\s*t/i.test(g);
  const wantsZeroInset = wantsFit || /inset="0\s*,\s*0\s*,\s*0\s*,\s*0"/i.test(g);
  g = g.replace(/<wps:bodyPr\b([^>]*?)(\/?)>/g, (m, attrs, selfClose) => {
    let a = attrs;
    if (wantsZeroInset) {
      a = a
        .replace(/\b(?:lIns|rIns|tIns|bIns|wrap|vertOverflow|horzOverflow)="[^"]*"/g, '')
        .trim();
      const wrapVal = wantsFit ? 'none' : 'square';
      a = ` ${a} wrap="${wrapVal}" lIns="0" tIns="0" rIns="0" bIns="0" vertOverflow="overflow" horzOverflow="overflow"`;
    } else {
      a = a
        .replace(/\blIns="91440"/g, 'lIns="68000"')
        .replace(/\brIns="91440"/g, 'rIns="68000"');
    }
    return `<wps:bodyPr${a}${selfClose}>`;
  });
  return g;
}

const FAST_TRIM_CS = `
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class FastTrim {
  public static string TrimSave(string srcPath, string dstPath, int pad) {
    using (var bmp = new Bitmap(srcPath)) {
      int w = bmp.Width, h = bmp.Height;
      var rect = new Rectangle(0, 0, w, h);
      var data = bmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      int bytes = Math.Abs(data.Stride) * h;
      byte[] buf = new byte[bytes];
      Marshal.Copy(data.Scan0, buf, 0, bytes);
      bmp.UnlockBits(data);
      int minX = w, minY = h, maxX = -1, maxY = -1;
      int stride = data.Stride;
      for (int y = 0; y < h; y++) {
        int row = y * stride;
        for (int x = 0; x < w; x++) {
          int off = row + x * 4;
          if (buf[off] < 246 || buf[off + 1] < 246 || buf[off + 2] < 246) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) return "EMPTY";
      int rw = maxX - minX + 1, rh = maxY - minY + 1;
      if (rw < 16 || rh < 12) return "TINY:" + rw + "x" + rh;
      int cx = Math.Max(0, minX - pad);
      int cy = Math.Max(0, minY - pad);
      int cw = Math.Min(w - cx, rw + 2 * pad);
      int ch = Math.Min(h - cy, rh + 2 * pad);
      string dir = Path.GetDirectoryName(dstPath);
      if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
      using (var outBmp = bmp.Clone(new Rectangle(cx, cy, cw, ch), PixelFormat.Format24bppRgb)) {
        outBmp.Save(dstPath, ImageFormat.Png);
      }
      return cw + "x" + ch;
    }
  }
}
`;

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

/**
 * Render an array of pure-vector XML snippets from a source .docx directly to trimmed PNGs.
 * Returns array of { outPath, ok, sizeStr }.
 */
function renderVectorGraphicsFromDocx(srcDocxPath, graphicsList, outPngPaths, tag = 'vec') {
  if (!graphicsList.length) return [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `tiku-vec-${tag}-`));
  try {
    // 1. Extract all entries from source .docx into tmpDir/doc
    const docx = openDocx(srcDocxPath);
    const workDocDir = path.join(tmpDir, 'doc');
    for (const [entryName] of docx.entries) {
      if (entryName.endsWith('/')) continue;
      const buf = docx.read(entryName);
      if (!buf) continue;
      const dst = path.join(workDocDir, entryName);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, buf);
    }

    // 2. Replace <w:body> with 1 normalized vector graphic per borderless page
    const origXml = docx.xml;
    const bodyOpenEnd = origXml.indexOf('>', origXml.indexOf('<w:body')) + 1;
    const bodyCloseStart = origXml.lastIndexOf('</w:body>');
    const cleanSectPr = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';
    const pages = graphicsList.map((gXml, idx) => {
      const norm = normalizeAnchorForSoloPage(gXml);
      const br = idx > 0 ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : '';
      return `${br}<w:p><w:r>${norm}</w:r></w:p>`;
    });
    const newXml = origXml.slice(0, bodyOpenEnd) + pages.join('') + cleanSectPr + origXml.slice(bodyCloseStart);
    fs.writeFileSync(path.join(workDocDir, 'word/document.xml'), newXml, 'utf8');

    // Blank out any headers/footers to guarantee pure white background
    const wordDir = path.join(workDocDir, 'word');
    for (const f of fs.readdirSync(wordDir)) {
      if (/^(header|footer)\d*\.xml$/i.test(f)) {
        const hp = path.join(wordDir, f);
        const hxml = fs.readFileSync(hp, 'utf8');
        fs.writeFileSync(hp, hxml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, '<w:t></w:t>'), 'utf8');
      }
    }

    const bundleDocx = path.join(tmpDir, 'bundle.docx');
    const bundlePdf = path.join(tmpDir, 'bundle.pdf');
    const pagesDir = path.join(tmpDir, 'pages');
    const manifestPath = path.join(tmpDir, 'outputs.json');
    const resultPath = path.join(tmpDir, 'results.json');
    fs.mkdirSync(pagesDir, { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(outPngPaths), 'utf8');

    const ps = `\uFEFF$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
${FAST_TRIM_CS}
"@

$workDir = $env:TIKU_WORK_DIR
$bundleDocx = $env:TIKU_BUNDLE_DOCX
$bundlePdf = $env:TIKU_BUNDLE_PDF
$pagesDir = $env:TIKU_PAGES_DIR
$outPaths = Get-Content -LiteralPath $env:TIKU_MANIFEST -Raw -Encoding UTF8 | ConvertFrom-Json

$zip = [System.IO.Compression.ZipFile]::Open($bundleDocx, [System.IO.Compression.ZipArchiveMode]::Create)
Get-ChildItem -LiteralPath $workDir -Recurse -File | ForEach-Object {
  $rel = $_.FullName.Substring($workDir.Length + 1).Replace('\\', '/')
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel) | Out-Null
}
$zip.Dispose()

$word = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open($bundleDocx, $false, $true)
  $doc.ExportAsFixedFormat($bundlePdf, 17)
  $doc.Close($false)
} finally {
  if ($word -ne $null) {
    try { $word.Quit($false) } catch {}
    try { [System.Runtime.Interopservices.Marshal]::ReleaseComObject($word) | Out-Null } catch {}
  }
}

${PDF_RENDER_HELPER_PS}

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($bundlePdf)) ([Windows.Storage.StorageFile])
$pdf = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$sf = Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($pagesDir)) ([Windows.Storage.StorageFolder])

$pageCount = [int]$pdf.PageCount
$results = @()
for ($i = 0; $i -lt $outPaths.Count; $i++) {
  if ($i -ge $pageCount) {
    $results += @{ outPath = $outPaths[$i]; ok = $false; sizeStr = 'NO_PAGE' }
    continue
  }
  $page = $pdf.GetPage($i)
  $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $opts.DestinationWidth = [uint32]1654
  $fname = ("p_{0:D3}.png" -f $i)
  $nf = Await ($sf.CreateFileAsync($fname, [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
  $stream = Await ($nf.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
  AwaitAction ($page.RenderToStreamAsync($stream, $opts))
  $stream.Dispose(); $page.Dispose()

  $sz = [FastTrim]::TrimSave((Join-Path $pagesDir $fname), $outPaths[$i], 16)
  $ok = -not ($sz -eq 'EMPTY' -or $sz.StartsWith('TINY:'))
  $results += @{ outPath = $outPaths[$i]; ok = $ok; sizeStr = $sz }
}
$results | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $env:TIKU_RESULT -Encoding UTF8
`;
    const psPath = path.join(tmpDir, 'run_vec.ps1');
    fs.writeFileSync(psPath, ps, 'utf8');
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...process.env,
        TIKU_WORK_DIR: workDocDir,
        TIKU_BUNDLE_DOCX: bundleDocx,
        TIKU_BUNDLE_PDF: bundlePdf,
        TIKU_PAGES_DIR: pagesDir,
        TIKU_MANIFEST: manifestPath,
        TIKU_RESULT: resultPath,
      },
    });
    const raw = JSON.parse(fs.readFileSync(resultPath, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(raw) ? raw : [raw];
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/** Export a full .docx to numbered PNG pages (page_01.png, page_02.png, ...) */
function exportDocxToPagePngs(srcDocxPath, outDir, destWidth = 1654) {
  fs.mkdirSync(outDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-pdf-'));
  try {
    const pdfPath = path.join(tmpDir, 'doc.pdf');
    const ps = `\uFEFF$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$word = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open($env:TIKU_SRC, $false, $true)
  $doc.ExportAsFixedFormat($env:TIKU_PDF, 17)
  $doc.Close($false)
} finally {
  if ($word -ne $null) {
    try { $word.Quit($false) } catch {}
    try { [System.Runtime.Interopservices.Marshal]::ReleaseComObject($word) | Out-Null } catch {}
  }
}
${PDF_RENDER_HELPER_PS}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:TIKU_PDF)) ([Windows.Storage.StorageFile])
$pdf = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$sf = Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($env:TIKU_OUT)) ([Windows.Storage.StorageFolder])
$n = [int]$pdf.PageCount
for ($i = 0; $i -lt $n; $i++) {
  $page = $pdf.GetPage($i)
  $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $opts.DestinationWidth = [uint32]$env:TIKU_W
  $fname = ("page_{0:D2}.png" -f ($i + 1))
  $nf = Await ($sf.CreateFileAsync($fname, [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
  $stream = Await ($nf.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
  AwaitAction ($page.RenderToStreamAsync($stream, $opts))
  $stream.Dispose(); $page.Dispose()
}
Write-Output $n
`;
    const psPath = path.join(tmpDir, 'export_pages.ps1');
    fs.writeFileSync(psPath, ps, 'utf8');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
      encoding: 'utf8',
      timeout: 180000,
      env: { ...process.env, TIKU_SRC: srcDocxPath, TIKU_PDF: pdfPath, TIKU_OUT: outDir, TIKU_W: String(destWidth) },
    }).trim();
    return parseInt(out, 10) || 0;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/** Batch convert WMF/EMF buffers or files to crisp 2.5x PNGs on white background */
function batchWmfToPng(jobs) {
  if (!jobs.length) return { ok: 0, fail: 0 };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-wmf-'));
  try {
    const manifestPath = path.join(tmpDir, 'jobs.json');
    const resolved = jobs.map((j, idx) => {
      if (j.wmfBuf) {
        const p = path.join(tmpDir, `in_${idx}.wmf`);
        fs.writeFileSync(p, j.wmfBuf);
        return { wmfPath: p, pngPath: j.pngPath, widthPt: j.widthPt || 120 };
      }
      return { wmfPath: j.wmfPath, pngPath: j.pngPath, widthPt: j.widthPt || 120 };
    });
    fs.writeFileSync(manifestPath, JSON.stringify(resolved), 'utf8');
    const ps = `\uFEFF$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
$jobs = Get-Content -LiteralPath $env:TIKU_WMF_MANIFEST -Raw -Encoding UTF8 | ConvertFrom-Json
$ok = 0; $fail = 0
foreach ($j in $jobs) {
  try {
    $dir = [System.IO.Path]::GetDirectoryName($j.pngPath)
    if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $img = [System.Drawing.Image]::FromFile($j.wmfPath)
    $w = [double]$j.widthPt; if ($w -le 0) { $w = 120 }
    $targetW = [int][Math]::Max(60, [Math]::Min(1400, [Math]::Round($w * 2.6)))
    $ratio = $img.Height / [double][Math]::Max(1, $img.Width)
    $targetH = [int][Math]::Max(22, [Math]::Min(1800, [Math]::Round($targetW * $ratio)))
    $bmp = New-Object System.Drawing.Bitmap($targetW, $targetH)
    $bmp.SetResolution(192, 192)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.Clear([System.Drawing.Color]::White)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.DrawImage($img, 0, 0, $targetW, $targetH)
    $bmp.Save($j.pngPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose(); $img.Dispose()
    $ok++
  } catch { $fail++ }
}
Write-Output "$ok,$fail"
`;
    const psPath = path.join(tmpDir, 'wmf_batch.ps1');
    fs.writeFileSync(psPath, ps, 'utf8');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
      encoding: 'utf8',
      timeout: 180000,
      env: { ...process.env, TIKU_WMF_MANIFEST: manifestPath },
    }).trim();
    const [ok, fail] = out.split(',').map(n => parseInt(n, 10) || 0);
    return { ok, fail };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/** Convert legacy binary .doc -> .docx via WPS/Word COM (16 = wdFormatDocumentDefault) */
function convertDocToDocx(docPath, outDocxPath) {
  fs.mkdirSync(path.dirname(outDocxPath), { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiku-doc-'));
  try {
    const ps = `\uFEFF$ErrorActionPreference = 'Stop'
$word = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open($env:TIKU_SRC, $false, $true)
  $doc.SaveAs2($env:TIKU_DST, 16)
  $doc.Close($false)
} finally {
  if ($word -ne $null) {
    try { $word.Quit($false) } catch {}
    try { [System.Runtime.Interopservices.Marshal]::ReleaseComObject($word) | Out-Null } catch {}
  }
}
`;
    const psPath = path.join(tmpDir, 'convert_doc.ps1');
    fs.writeFileSync(psPath, ps, 'utf8');
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, TIKU_SRC: docPath, TIKU_DST: outDocxPath },
    });
    return fs.existsSync(outDocxPath);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

module.exports = {
  renderVectorGraphicsFromDocx,
  exportDocxToPagePngs,
  batchWmfToPng,
  convertDocToDocx,
  normalizeAnchorForSoloPage,
};
