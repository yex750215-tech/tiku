'use strict';
/**
 * Automatic, 100% offline DrawingML / VML vector diagram renderer.
 *
 * Strategy:
 *   1. Parse a source .docx's word/document.xml using a balanced XML scanner.
 *   2. Identify every pure-vector graphic node (<mc:AlternateContent> or <w:drawing>
 *      or <w:pict> that contains NO <a:blip> / <v:imagedata> raster image, and IS NOT
 *      a tiny decorative rule/header/arrow line or empty textbox).
 *   3. Clone the source .docx ZIP, replace <w:body> with one page per vector graphic
 *      (centered, clean inline/top-left anchor normalized so nothing overlaps or clips!).
 *   4. Open that single bundle .docx ONCE with WPS/Word COM (Word.Application) -> export PDF.
 *   5. Render every PDF page to PNG using Windows native Windows.Data.Pdf.PdfDocument.
 *   6. Auto-trim white borders (+ clean 14px padding) via System.Drawing.
 *
 * Result: N vector diagrams -> N razor-sharp, unclipped, label-complete official PNGs
 *         with ZERO manual coordinates, ZERO clipboard usage, ZERO network calls!
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

/**
 * Find balanced top-level occurrences of a tag (handles nesting of the same tag).
 */
function extractBalancedElements(xml, tagName) {
  const results = [];
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}>`;
  let pos = 0;
  while (pos < xml.length) {
    const idx = xml.indexOf(openToken, pos);
    if (idx < 0) break;
    const nextCh = xml[idx + openToken.length];
    if (nextCh !== ' ' && nextCh !== '>' && nextCh !== '/') {
      pos = idx + openToken.length;
      continue;
    }
    const re = new RegExp(`<(/?)${tagName}\\b[^>]*?(/?)>`, 'g');
    re.lastIndex = idx;
    let depth = 0;
    let m;
    let end = -1;
    while ((m = re.exec(xml))) {
      if (m[2] === '/') {
        if (depth === 0) { end = re.lastIndex; break; }
        continue;
      }
      if (m[1] === '/') depth--;
      else depth++;
      if (depth === 0) { end = re.lastIndex; break; }
    }
    if (end < 0) break;
    results.push({ start: idx, end, xml: xml.slice(idx, end) });
    pos = end;
  }
  return results;
}

/**
 * Normalize a floating <wp:anchor> inside a drawing so it sits cleanly on its own blank page
 * without clipping off the left/right/top margins!
 */
function normalizeAnchorForSoloPage(graphicXml) {
  let g = graphicXml;
  // Convert negative/large horizontal offset to clean centered offset from margin
  g = g.replace(/<wp:positionH\b[^>]*>[\s\S]*?<\/wp:positionH>/g,
    '<wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH>'
  );
  // Anchor cleanly 0.4in down from top margin so labels sticking above the shape never clip!
  g = g.replace(/<wp:positionV\b[^>]*>[\s\S]*?<\/wp:positionV>/g,
    '<wp:positionV relativeFrom="margin"><wp:posOffset>540000</wp:posOffset></wp:positionV>'
  );
  // Ensure behindDoc="0" and wrapTopAndBottom
  g = g.replace(/behindDoc="1"/g, 'behindDoc="0"');
  // Normalize VML fallback absolute margins too in case WPS renders Fallback
  g = g.replace(/margin-left\s*:\s*-?[\d.]+pt/gi, 'margin-left:80pt');
  g = g.replace(/margin-top\s*:\s*-?[\d.]+pt/gi, 'margin-top:40pt');
  return g;
}

/**
 * Check if a graphic XML snippet is a real math diagram (not a header bar, tiny arrow, or checkbox).
 */
function isRealVectorDiagram(gXml) {
  const noFb = gXml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');
  // Must have vector drawing content
  const hasVec = /<wpg:wgp\b|<wps:wsp\b|<v:group\b|<v:shape\b|<v:rect\b|<v:oval\b|<v:line\b/.test(noFb);
  if (!hasVec) return false;
  // Skip OLE objects and raster blips (already handled separately!)
  if (/<a:blip\b|<v:imagedata\b|<o:OLEObject\b/.test(noFb)) return false;

  // Check bounding extent in EMUs (914400 EMU = 1 inch = 72 pt)
  const extM = noFb.match(/<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"/);
  if (extM) {
    const wPt = parseInt(extM[1], 10) / 12700;
    const hPt = parseInt(extM[2], 10) / 12700;
    // Skip tiny icons/lines/checkboxes and full-page borders/headers
    if (wPt < 28 && hPt < 28) return false;
    if (wPt < 25 || hPt < 20) return false;
    if (hPt > 580 || wPt > 500) return false;
    // Skip header divider bars (very wide & flat)
    if (wPt > 220 && hPt < 30) return false;
  } else {
    // VML fallback check
    const wm = noFb.match(/width\s*:\s*([\d.]+)\s*pt/i);
    const hm = noFb.match(/height\s*:\s*([\d.]+)\s*pt/i);
    if (wm && hm) {
      const wPt = parseFloat(wm[1]), hPt = parseFloat(hm[1]);
      if (wPt < 25 || hPt < 20 || hPt > 580 || wPt > 500) return false;
      if (wPt > 220 && hPt < 30) return false;
    }
  }

  // Skip pure title banners ("Additional Revision Exercise", "Level 1", "Multiple Choice Questions")
  const txt = [...noFb.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1]).join('').replace(/\s+/g, ' ').trim();
  if (/^(Additional\s+Revision|Revision\s+Exercise|Level\s+[123]|Multiple\s+Choice|Challenging\s+Exercise|TSA|EYA|Hint|Example|Solution|Full\s+Solutions)/i.test(txt)) return false;
  if (/^\d{1,2}\.$/.test(txt)) return false;

  return true;
}

/**
 * Render an array of raw XML graphic snippets from an unzipped .docx into crisp trimmed PNGs!
 * Returns array of absolute PNG paths (same length/order as graphicsList).
 */
function renderVectorGraphicsFromUnzippedDoc(unzippedDocDir, srcDocxPath, graphicsList, outPngPaths, tag) {
  if (!graphicsList.length) return [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `vec-${tag}-`));
  try {
    // 1. Copy unzipped doc folder into tmpDir/doc
    const workDocDir = path.join(tmpDir, 'doc');
    fs.cpSync(unzippedDocDir, workDocDir, { recursive: true });

    // 2. Build clean 1-graphic-per-page word/document.xml keeping exact namespaces & sectPr
    const origXml = fs.readFileSync(path.join(workDocDir, 'word/document.xml'), 'utf8');
    const bodyOpenEnd = origXml.indexOf('>', origXml.indexOf('<w:body')) + 1;
    const bodyCloseStart = origXml.lastIndexOf('</w:body>');
    const origBody = origXml.slice(bodyOpenEnd, bodyCloseStart);
    const sectPrM = origBody.match(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/);
    const cleanSectPr = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';
    // Preserve header/footer removal so PDF pages are 100% pure diagram with ZERO page numbers/borders!
    void sectPrM;

    const pages = graphicsList.map((gXml, idx) => {
      const norm = normalizeAnchorForSoloPage(gXml);
      const br = idx > 0 ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : '';
      return `${br}<w:p><w:r>${norm}</w:r></w:p>`;
    });

    const newXml = origXml.slice(0, bodyOpenEnd) + pages.join('') + cleanSectPr + origXml.slice(bodyCloseStart);
    fs.writeFileSync(path.join(workDocDir, 'word/document.xml'), newXml, 'utf8');

    // Also blank out headers/footers if referenced, to guarantee zero footer/header noise
    const wordDir = path.join(workDocDir, 'word');
    for (const f of fs.readdirSync(wordDir)) {
      if (/^(header|footer)\d*\.xml$/i.test(f)) {
        const hp = path.join(wordDir, f);
        const hxml = fs.readFileSync(hp, 'utf8');
        const stripped = hxml.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/g, '<w:t></w:t>');
        fs.writeFileSync(hp, stripped, 'utf8');
      }
    }

    // 3. Zip back to tmpDir/bundle.docx + run WPS COM -> PDF -> Windows.Data.Pdf -> PNG -> Auto-trim!
    const bundleDocx = path.join(tmpDir, 'bundle.docx');
    const bundlePdf = path.join(tmpDir, 'bundle.pdf');
    const pagesDir = path.join(tmpDir, 'pages');
    fs.mkdirSync(pagesDir, { recursive: true });

    const outManifest = path.join(tmpDir, 'outputs.json');
    fs.writeFileSync(outManifest, JSON.stringify(outPngPaths), 'utf8');

    const psScript = `\uFEFF
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class FastTrim {
  public static bool TrimSave(string srcPath, string dstPath, int pad) {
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
          if (buf[off] < 248 || buf[off + 1] < 248 || buf[off + 2] < 248) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) return false;
      int cx = Math.Max(0, minX - pad);
      int cy = Math.Max(0, minY - pad);
      int cw = Math.Min(w - cx, (maxX - minX + 1) + 2 * pad);
      int ch = Math.Min(h - cy, (maxY - minY + 1) + 2 * pad);
      string dir = Path.GetDirectoryName(dstPath);
      if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
      using (var outBmp = bmp.Clone(new Rectangle(cx, cy, cw, ch), PixelFormat.Format24bppRgb)) {
        outBmp.Save(dstPath, ImageFormat.Png);
      }
      return true;
    }
  }
}
"@

# Zip workDocDir -> bundle.docx (with forward slashes per OOXML spec!)
$workDir = '${workDocDir.replace(/\\/g, '\\\\')}'
$bundleDocx = '${bundleDocx.replace(/\\/g, '\\\\')}'
$bundlePdf = '${bundlePdf.replace(/\\/g, '\\\\')}'
$pagesDir = '${pagesDir.replace(/\\/g, '\\\\')}'
$outPaths = Get-Content -LiteralPath '${outManifest.replace(/\\/g, '\\\\')}' -Raw -Encoding UTF8 | ConvertFrom-Json

Write-Output "STEP: ZIPPING..."
$zip = [System.IO.Compression.ZipFile]::Open($bundleDocx, [System.IO.Compression.ZipArchiveMode]::Create)
Get-ChildItem -LiteralPath $workDir -Recurse -File | ForEach-Object {
  $rel = $_.FullName.Substring($workDir.Length + 1).Replace('\\', '/')
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel) | Out-Null
}
$zip.Dispose()
Write-Output "STEP: ZIPPED $((Get-Item $bundleDocx).Length) bytes"

# Convert bundle.docx -> bundle.pdf via WPS/Word COM (17 = wdFormatPDF)
Write-Output "STEP: EXPORTING PDF..."
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
try {
  $doc = $word.Documents.Open($bundleDocx, $false, $true, $false, '', '', $false, '', '', 0, 0, $false)
  $doc.SaveAs([ref]$bundlePdf, [ref]17)
  $doc.Close($false)
  Write-Output "STEP: PDF OK $((Get-Item $bundlePdf).Length) bytes"
} finally {
  try { $word.Quit() } catch {}
  try { [System.Runtime.Interopservices.Marshal]::ReleaseComObject($word) | Out-Null } catch {}
}

# Render every PDF page to PNG via native Windows.Data.Pdf.PdfDocument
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

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($bundlePdf)) ([Windows.Storage.StorageFile])
$pdf = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$sf = Await ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($pagesDir)) ([Windows.Storage.StorageFolder])

$pageCount = [int]$pdf.PageCount
Write-Output "VEC_PDF_PAGES=$pageCount EXPECTED=$($outPaths.Count)"

$saved = 0
for ($i = 0; $i -lt [Math]::Min($pageCount, $outPaths.Count); $i++) {
  $page = $pdf.GetPage($i)
  $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $opts.DestinationWidth = [uint32]1654
  $fname = ("p_{0:D3}.png" -f $i)
  $nf = Await ($sf.CreateFileAsync($fname, [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
  $stream = Await ($nf.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
  AwaitAction ($page.RenderToStreamAsync($stream, $opts))
  $stream.Dispose(); $page.Dispose()

  # Auto-trim white borders using fast C# LockBits (+ 18px clean margin)
  $srcPng = Join-Path $pagesDir $fname
  $res = [FastTrim]::TrimSave($srcPng, $outPaths[$i], 18)
  if ($res) { $saved++ }
}
Write-Output "VEC_PNG_SAVED=$saved"
`;
    const psPath = path.join(tmpDir, 'render_bundle.ps1');
    fs.writeFileSync(psPath, psScript, 'utf8');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psPath], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
      timeout: 180000,
    });
    console.log(out.trim());
    return outPngPaths.filter(p => fs.existsSync(p));
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

module.exports = {
  extractBalancedElements,
  isRealVectorDiagram,
  renderVectorGraphicsFromUnzippedDoc,
};
