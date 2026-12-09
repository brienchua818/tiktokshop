/**
 * Exports and photo filing, into dated folders in the shared drive.
 *
 * Structure, created on demand:
 *
 *   TikTok Livestream Buddy/
 *     Exports/2026/2026-09/2026-09-04/
 *       HOUZE - Katrin BJ Live - Brien Chua - 2026-09-04 1432.xlsx
 *     Product Photos/2026-09-04/HZ/
 *       A1 - Brien Chua - 1730.jpg
 *
 * Year and month levels exist so the folder list stays navigable — a flat
 * folder of dated exports is unusable after a few months of daily streams.
 * The creator's name is in the filename because Brien asked for files to carry
 * who made them, and a name in the filename survives being downloaded or
 * moved in a way that Drive metadata does not.
 */

function sgtDate_(d) {
  return Utilities.formatDate(d || new Date(), 'Asia/Singapore', 'yyyy-MM-dd');
}
function sgtStamp_(d) {
  return Utilities.formatDate(d || new Date(), 'Asia/Singapore', 'yyyy-MM-dd HHmm');
}

/**
 * The export naming convention, in one place so every file in the folder
 * sorts and reads the same way:
 *
 *     <what> - requested 2026-09-06 2359 by Brien Chua (brienchua@sheldonglobal.com).xlsx
 *
 * When it was produced and who asked for it are both in the name, because a
 * purchase order is something a factory is paid against, and "which one" and
 * "who sent it" are the two questions asked about it afterwards.
 */
function exportFilename_(what, requester) {
  return fileSafe_(what) + ' - requested ' + sgtStamp_() + ' by ' +
    fileSafe_(requester || 'unknown') + '.xlsx';
}

/**
 * Strip only what a filename cannot hold. Unlike safeName_, this keeps "@",
 * "." and brackets, so an email address survives into the name.
 */
function fileSafe_(text) {
  return String(text || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Exports/2026/2026-09/2026-09-06" — where the file went, for the screen. */
function folderPath_(folder) {
  var parts = [];
  var f = folder;
  var guard = 0;
  while (f && guard++ < 6) {
    parts.unshift(f.getName());
    if (f.getId() === EXPORTS_FOLDER_ID) break;
    var it = f.getParents();
    f = it.hasNext() ? it.next() : null;
  }
  return parts.join('/');
}

/**
 * Photo size in the purchase order, in pixels, as Excel draws it at 100%.
 *
 * 160 px is about 4.2 cm on screen: large enough to tell two similar bowls
 * apart without zooming, which is the whole point of the column. It was 128,
 * and Brien asked for 20-30% larger to cross-check against (29 Nov); 160 is
 * 25%, and still well under the 400 px copy it is drawn from. The row is made
 * a little taller than the picture so nothing is clipped.
 */
var PHOTO_PX = 160;
var PHOTO_ROW_PX = PHOTO_PX + 10;
var PHOTO_COL_PX = PHOTO_PX + 14;

/**
 * What Sheets will accept as an inserted image. Both limits are enforced by
 * insertImage and both are documented; the export on 7 Sep failed on the
 * second one with a 1600x1600 photo (2.56 million pixels) that was well under
 * the byte limit. So every candidate is measured before it is offered.
 *
 *   https://developers.google.com/apps-script/reference/spreadsheet/sheet#insertimageblob,-column,-row
 */
var SHEETS_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
var SHEETS_IMAGE_MAX_PIXELS = 1000000;

/** Side length asked of Drive when it resizes a photo for the export. */
var PHOTO_FETCH_PX = 400;

/** The file id inside a Drive link, in either of the two shapes Drive issues. */
function driveFileId_(url) {
  var m = String(url || '').match(/\/d\/([A-Za-z0-9_-]+)/) ||
    String(url || '').match(/[?&]id=([A-Za-z0-9_-]+)/);
  return m ? m[1] : '';
}

/**
 * Width and height of a PNG, JPEG or GIF from its bytes, or null if the format
 * is not one of those. Pure, and tested with hand-built headers.
 *
 * Apps Script has no image API, so the dimensions come from the file header:
 * PNG keeps them at a fixed offset, GIF too, and a JPEG holds them in its first
 * start-of-frame marker. Anything else is "unknown", and unknown is treated as
 * too big — the cost of a wrong guess is a failed export, the cost of a
 * cautious one is a resized copy.
 */
function imageDims_(bytes) {
  if (!bytes || bytes.length < 24) return null;
  var b = function (i) { return bytes[i] & 0xff; };
  // PNG: 8-byte signature, then IHDR with width and height as big-endian u32.
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) {
    return {
      width: (b(16) << 24 | b(17) << 16 | b(18) << 8 | b(19)) >>> 0,
      height: (b(20) << 24 | b(21) << 16 | b(22) << 8 | b(23)) >>> 0
    };
  }
  // GIF: "GIF8", then width and height as little-endian u16.
  if (b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x38) {
    return { width: b(6) | b(7) << 8, height: b(8) | b(9) << 8 };
  }
  // JPEG: walk the segments to the first SOFn marker.
  if (b(0) === 0xff && b(1) === 0xd8) {
    var i = 2;
    while (i + 9 < bytes.length) {
      if (b(i) !== 0xff) { i++; continue; }
      var marker = b(i + 1);
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      var len = b(i + 2) << 8 | b(i + 3);
      var isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        return { width: b(i + 7) << 8 | b(i + 8), height: b(i + 5) << 8 | b(i + 6) };
      }
      if (len < 2) return null;
      i += 2 + len;
    }
    return null;
  }
  return null;
}

/**
 * Whether Sheets will take this image, and if not, why — as a code.
 * Pure: takes the bytes, returns { ok, code, detail }.
 */
function sheetsImageFit_(bytes) {
  var size = bytes ? bytes.length : 0;
  if (!size) return { ok: false, code: 'TS-EXP-10', detail: 'empty image' };
  if (size > SHEETS_IMAGE_MAX_BYTES) {
    return { ok: false, code: 'TS-EXP-11', detail: Math.round(size / 1024) + ' KB exceeds the 2 MB limit' };
  }
  var dims = imageDims_(bytes);
  if (!dims) return { ok: false, code: 'TS-EXP-12', detail: 'unrecognised image format' };
  var pixels = dims.width * dims.height;
  if (pixels > SHEETS_IMAGE_MAX_PIXELS) {
    return {
      ok: false, code: 'TS-EXP-13',
      detail: dims.width + 'x' + dims.height + ' exceeds the 1,000,000-pixel limit'
    };
  }
  return { ok: true, code: '', detail: dims.width + 'x' + dims.height + ', ' + Math.round(size / 1024) + ' KB' };
}

/**
 * A copy of a Drive image no larger than `px` on its longest side, made by
 * Drive rather than here — Apps Script cannot resize an image, Drive can.
 *
 * The Drive API's thumbnailLink is a resizable URL: the trailing "=s220" is
 * the size, and asking for "=s400" returns a 400-pixel version. Null when
 * Drive has not generated a thumbnail yet (it lags a fresh upload by a few
 * seconds); the caller retries.
 */
function driveResized_(fileId, px) {
  var meta = UrlFetchApp.fetch(
    'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) +
      '?fields=thumbnailLink&supportsAllDrives=true',
    { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true }
  );
  if (meta.getResponseCode() !== 200) {
    throw fail_('TS-EXP-14', 'Drive metadata read failed for ' + fileId + ': HTTP ' + meta.getResponseCode());
  }
  var link = JSON.parse(meta.getContentText()).thumbnailLink;
  if (!link) return null;
  var sized = driveSizedLink_(link, px);
  var img = UrlFetchApp.fetch(sized, {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
  });
  if (img.getResponseCode() !== 200) {
    throw fail_('TS-EXP-15', 'Drive thumbnail fetch failed for ' + fileId + ': HTTP ' + img.getResponseCode());
  }
  return img.getBlob();
}

/**
 * A Drive thumbnailLink asked for at `px` on its longest side. Drive issues it
 * ending "=s220" (sometimes "=s220-c", cropped); the size is replaced, and the
 * crop dropped, so the picture keeps its shape. Pure, and shared by the slow
 * path (driveResized_) and the parallel one (prefetchPhotos_).
 */
function driveSizedLink_(link, px) {
  var l = String(link || '');
  return /=s\d+(-c)?$/.test(l) ? l.replace(/=s\d+(-c)?$/, '=s' + px) : l + '=s' + px;
}

/** How long to give Drive to produce a thumbnail for a file it has just received. */
var DRIVE_THUMB_ATTEMPTS = 5;
var DRIVE_THUMB_WAIT_MS = 1500;

/** driveResized_, retried across Drive's thumbnail lag. Null only after every attempt. */
function driveResizedWithRetry_(fileId, px) {
  for (var attempt = 1; attempt <= DRIVE_THUMB_ATTEMPTS; attempt++) {
    var blob = driveResized_(fileId, px);
    if (blob) return blob;
    if (attempt < DRIVE_THUMB_ATTEMPTS) Utilities.sleep(DRIVE_THUMB_WAIT_MS);
  }
  return null;
}

/**
 * The last resort resizer: render the image on a Google Slides page and take
 * the page's thumbnail through the Slides API, which is produced on demand
 * (no lag to wait out) at a fixed size — MEDIUM is 800 px wide, 360,000
 * pixels, a third of Sheets' cap. Slower than Drive and the result has the
 * page's white margins, so it is only used when both faster paths have
 * failed; but it depends on nothing that can lag or be missing.
 *
 * One temporary presentation per export, trashed in exportOrders_'s finally.
 */
var SLIDES_TEMP_ = null;

function slidesRender_(blob) {
  if (!SLIDES_TEMP_) SLIDES_TEMP_ = SlidesApp.create('tikshop-photo-render-temp');
  var pres = SLIDES_TEMP_;
  var slide = pres.appendSlide(SlidesApp.PredefinedLayout.BLANK);
  var w = pres.getPageWidth();
  var h = pres.getPageHeight();
  var side = Math.min(w, h);
  var img = slide.insertImage(blob);
  // Fit inside a centred square, keeping the photo's own aspect ratio.
  var ratio = img.getWidth() / img.getHeight();
  var iw = ratio >= 1 ? side : side * ratio;
  var ih = ratio >= 1 ? side / ratio : side;
  img.setWidth(iw).setHeight(ih).setLeft((w - iw) / 2).setTop((h - ih) / 2);
  pres.saveAndClose();
  SLIDES_TEMP_ = SlidesApp.openById(pres.getId());

  var url = 'https://slides.googleapis.com/v1/presentations/' + pres.getId() +
    '/pages/' + slide.getObjectId() + '/thumbnail?thumbnailProperties.thumbnailSize=MEDIUM';
  var res = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    throw fail_('TS-EXP-19', 'Slides thumbnail failed: HTTP ' + res.getResponseCode() + ' ' +
      res.getContentText().slice(0, 200));
  }
  var contentUrl = JSON.parse(res.getContentText()).contentUrl;
  if (!contentUrl) throw fail_('TS-EXP-20', 'Slides returned no thumbnail URL.');
  var png = UrlFetchApp.fetch(contentUrl, { muteHttpExceptions: true });
  if (png.getResponseCode() !== 200) {
    throw fail_('TS-EXP-21', 'Slides thumbnail download failed: HTTP ' + png.getResponseCode());
  }
  return png.getBlob();
}

/** Trash the Slides scratch file, if one was needed. Safe to call when it was not. */
function discardSlidesTemp_() {
  if (!SLIDES_TEMP_) return;
  try { DriveApp.getFileById(SLIDES_TEMP_.getId()).setTrashed(true); } catch (e) { /* already gone */ }
  SLIDES_TEMP_ = null;
}

/**
 * TikTok's picture of a variation, kept in Drive under Product Photos/_tiktok
 * so it is fetched from TikTok once and resized by Drive like our own photos.
 * The by-product is an archive of every variation ever sold, including ones
 * this app did not create.
 */
function tiktokPhotoFile_(url, key) {
  var root = DriveApp.getFolderById(PHOTOS_FOLDER_ID);
  var cache = childFolder_(root, '_tiktok');
  var name = fileSafe_(key) + '.jpg';
  var existing = cache.getFilesByName(name);
  if (existing.hasNext()) return existing.next();
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  if (res.getResponseCode() !== 200) {
    throw fail_('TS-EXP-16', 'TikTok image fetch failed for ' + key + ': HTTP ' + res.getResponseCode());
  }
  var blob = res.getBlob().setName(name);
  return cache.createFile(blob);
}

/**
 * identifier -> { photo } Drive link, from this listing's own SKU rows.
 *
 * photo_thumb_url is deliberately not read (29 Nov). Each push used to save a
 * 400 px "<id> - thumb" copy beside the photo; Brien wanted one file per
 * product, and is deleting every existing thumb from Drive, so those links
 * are about to die. A dead link tried first would cost every row a failed
 * read before its real photo — so the column is kept on the tab but never
 * consulted.
 */
function photoIndex_(listingId) {
  var idx = {};
  listSkus_(listingId).forEach(function (r) {
    if (!r.identifier) return;
    if (r.photo_url) idx[String(r.identifier)] = { photo: String(r.photo_url) };
  });
  return idx;
}

/**
 * Where a variation's picture can come from, best first. Pure, so the order
 * is tested rather than trusted.
 *
 *   photo    our full photo, resized by Drive
 *   tiktok   TikTok's image of the variation as sold, cached to Drive, resized
 *            by Drive
 *
 * Whichever file is reached first is also what the Slides renderer is handed
 * if Drive cannot resize any of them.
 *
 * There was a third, first of all: the 400 px "thumb" copy the phone made at
 * push time. Gone on 29 Nov (one photo per product) — Drive's own resize of
 * the photo replaces it, and an `ours.thumb` passed in is ignored, because
 * every one of those files is being deleted.
 */
function photoCandidates_(ours, v) {
  var out = [];
  if (ours && ours.photo) out.push({ source: 'photo', fileId: driveFileId_(ours.photo) });
  if (v && v.sku_image) out.push({ source: 'tiktok', url: String(v.sku_image) });
  return out;
}

/**
 * The picture for one variation, sized for Sheets, or the reason there is none.
 *
 * Returns { blob, code, detail }. Nothing here throws to the caller; every
 * path is tried in turn and every failure is kept in `detail` with its code,
 * so the Log tab says exactly which resizer failed and why.
 *
 * Two resizers, in order: Drive (with retries for its thumbnail lag), then
 * Slides (on demand). The photo itself is never inserted unless it measures
 * within both Sheets limits.
 */
function variantPhoto_(v, photos) {
  var out = { blob: null, code: '', detail: '' };
  var key = String(v.seller_sku || v.sku_id || v.variation || 'variation');
  var candidates = photoCandidates_(photos[String(v.seller_sku || '')], v);
  if (!candidates.length) {
    out.code = 'TS-EXP-17';
    out.detail = 'no photo on record for ' + key;
    return out;
  }

  var problems = [];
  var firstFile = null;
  var accept = function (blob, source) {
    var fit = sheetsImageFit_(blob.getBytes());
    if (fit.ok) { out.blob = blob; out.detail = source + ' ' + fit.detail; return true; }
    problems.push(source + ': ' + fit.detail + ' [' + fit.code + ']');
    out.code = fit.code;
    return false;
  };

  for (var i = 0; i < candidates.length && !out.blob; i++) {
    var c = candidates[i];
    try {
      var file = c.fileId ? DriveApp.getFileById(c.fileId) : tiktokPhotoFile_(c.url, key);
      if (!firstFile) firstFile = file;
      var resized = driveResizedWithRetry_(file.getId(), PHOTO_FETCH_PX);
      if (resized) { if (accept(resized, c.source + ' via Drive')) break; }
      else problems.push(c.source + ': Drive produced no thumbnail in ' +
        (DRIVE_THUMB_ATTEMPTS * DRIVE_THUMB_WAIT_MS / 1000) + 's [TS-EXP-22]');
    } catch (e) {
      problems.push(c.source + ': ' + (e && e.message ? e.message : e) + ' [' + codeOf_(e) + ']');
      out.code = codeOf_(e);
    }
  }

  // Both faster paths failed for every candidate; render the first file we
  // could reach through Slides, which does not depend on Drive's thumbnailer.
  if (!out.blob && firstFile) {
    try {
      accept(slidesRender_(firstFile.getBlob()), 'slides');
    } catch (e) {
      problems.push('slides: ' + (e && e.message ? e.message : e) + ' [' + codeOf_(e) + ']');
      out.code = codeOf_(e);
    }
  }

  if (!out.blob) {
    if (!out.code) out.code = 'TS-EXP-22';
    out.detail = key + ' — ' + problems.join('; ');
  }
  return out;
}

/**
 * How long the export may spend on photos before it stops fetching them.
 *
 * Google ends a web-app run at six minutes, and a run that is ended saves
 * nothing: on 24 Sep a five-day HOUZE export (922 orders, 1,108 items) ran
 * out of time while still fetching photos, one at a time, and no file was
 * made at all. The photos are the only part of the export whose cost grows
 * without limit, so they are the part that stops. Everything after them —
 * the xlsx conversion and the save — is given the remaining two minutes,
 * and the workbook is always written. A photo not fetched says so in its
 * cell, with the code.
 */
var EXPORT_PHOTO_BUDGET_MS = 4 * 60 * 1000;

/** Requests per parallel batch. UrlFetchApp.fetchAll has no documented cap; this keeps each batch short. */
var PHOTO_BATCH = 20;

/**
 * The quick photos for a listing's variations, fetched in parallel.
 *
 * The slow path — open the file, ask Drive for a thumbnail, wait out Drive's
 * thumbnail lag, fall back to Slides — runs once per variation, in sequence:
 * seconds each, and minutes on a big stream. This does the same Drive resize
 * for every variation at once, so the slow path is left only what this could
 * not do.
 *
 * Until 29 Nov the fast path read the phone's 400 px "thumb" copy straight
 * from Drive. Those copies are no longer made and the old ones are being
 * deleted (one photo per product), so it now asks Drive to resize the FULL
 * photo — the same thumbnailLink "=s400" driveResized_ uses — in rounds of
 * UrlFetchApp.fetchAll:
 *
 *   1. Drive metadata (thumbnailLink) for every variation with our photo.
 *   2. The resized images for every link that came back. A file Drive has
 *      not made a thumbnail for yet (a photo pushed seconds ago) goes back to
 *      1 after DRIVE_THUMB_WAIT_MS, up to DRIVE_THUMB_ATTEMPTS in all — the
 *      slow path's retries, but waited out once for the whole listing.
 *   3. TikTok's image, for variations with no photo of ours and for those
 *      whose photo could not be had above.
 *
 * Timing, 60 variations: today's fast path sent 60 thumb reads + 60 TikTok
 * reads = 120 requests in six batches of PHOTO_BATCH. This sends 60 metadata
 * + 60 image requests (+ TikTok only for the misses) — the same six batches
 * when every photo has a thumbnail, which any photo older than a few seconds
 * does. A batch of 20 small reads in parallel takes about a second, so ~4-6 s
 * for the listing, as before; only a listing pushed seconds before the
 * export can add the retry wait, at most (ATTEMPTS-1) x WAIT = 6 s once.
 *
 * Whatever does not come back as an image Sheets will take is left to the
 * slow path in variantPhoto_, which reports it with its code. Returns
 * key -> { blob, source, first } where `first` says the blob came from the
 * variation's best candidate.
 */
function prefetchPhotos_(variations, photos, budget) {
  var auth = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  var out = {};
  var ours = [];       // { key, fileId, tiktok }  our photo first
  var tiktokOnly = []; // { key, url }             no photo of ours
  var seen = {};
  variations.forEach(function (v) {
    var key = photoKey_(v);
    if (seen[key]) return;
    seen[key] = true;
    var candidates = photoCandidates_(photos[String(v.seller_sku || '')], v);
    var photo = null, tiktok = null;
    candidates.forEach(function (c) {
      if (c.source === 'photo' && c.fileId && !photo) photo = c;
      if (c.source === 'tiktok' && c.url && !tiktok) tiktok = c;
    });
    if (photo) ours.push({ key: key, fileId: photo.fileId, tiktok: tiktok ? tiktok.url : '' });
    else if (tiktok) tiktokOnly.push({ key: key, url: tiktok.url });
  });

  var keep = function (job, res, source, first) {
    if (!res || res.getResponseCode() !== 200) return false;
    var blob = res.getBlob();
    if (!sheetsImageFit_(blob.getBytes()).ok) return false;
    var have = out[job.key];
    // The best candidate wins; otherwise the first usable one is kept.
    if (!have || (first && !have.first)) out[job.key] = { blob: blob, source: source, first: first };
    return true;
  };

  var missed = [];
  var pending = ours;
  for (var attempt = 1; attempt <= DRIVE_THUMB_ATTEMPTS && pending.length; attempt++) {
    if (attempt > 1) {
      // Past the photo budget the wait is not worth it; the slow path is
      // skipped too then, and a lesser picture (TikTok's) beats none.
      if (budget && Date.now() > budget.deadline) break;
      Utilities.sleep(DRIVE_THUMB_WAIT_MS);
    }
    var metas = fetchAllBatched_(pending.map(function (j) {
      return { url: 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(j.fileId) +
        '?fields=thumbnailLink&supportsAllDrives=true', headers: auth, muteHttpExceptions: true };
    }));
    var linked = [];
    var lagged = [];
    pending.forEach(function (j, i) {
      var res = metas[i];
      if (!res || res.getResponseCode() !== 200) { missed.push(j); return; }
      var link = '';
      try { link = JSON.parse(res.getContentText()).thumbnailLink || ''; } catch (e) { link = ''; }
      if (link) linked.push({ job: j, url: driveSizedLink_(link, PHOTO_FETCH_PX) });
      else lagged.push(j);
    });
    var imgs = fetchAllBatched_(linked.map(function (x) {
      return { url: x.url, headers: auth, muteHttpExceptions: true };
    }));
    linked.forEach(function (x, i) {
      if (!keep(x.job, imgs[i], 'photo', true)) missed.push(x.job);
    });
    pending = lagged;
  }
  missed = missed.concat(pending);

  var tiktokJobs = tiktokOnly.map(function (j) { return { key: j.key, url: j.url, first: true }; })
    .concat(missed.filter(function (j) { return j.tiktok; })
      .map(function (j) { return { key: j.key, url: j.tiktok, first: false }; }));
  var answers = fetchAllBatched_(tiktokJobs.map(function (j) {
    return { url: j.url, muteHttpExceptions: true, followRedirects: true };
  }));
  tiktokJobs.forEach(function (j, i) { keep(j, answers[i], 'tiktok', j.first); });
  return out;
}

/**
 * UrlFetchApp.fetchAll in batches of PHOTO_BATCH, answering in request order.
 * A batch that fails outright (one unreachable host fails them all) answers
 * null for each of its requests: the slow path still has every one of them,
 * one at a time, so nothing is lost but time.
 */
function fetchAllBatched_(reqs) {
  var out = [];
  for (var at = 0; at < reqs.length; at += PHOTO_BATCH) {
    var batch = reqs.slice(at, at + PHOTO_BATCH);
    var answers;
    try {
      answers = UrlFetchApp.fetchAll(batch);
    } catch (e) {
      answers = batch.map(function () { return null; });
    }
    for (var i = 0; i < batch.length; i++) out.push(answers[i] || null);
  }
  return out;
}

function photoKey_(v) {
  return String(v.seller_sku || v.sku_id || v.variation || 'variation');
}

/**
 * Put one variation's photo in its row.
 *
 * Whatever happens in here is recorded (a warn row in the Log tab, with the
 * code) and the export carries on. Returns true if a picture was placed. When
 * none could be, the cell says so with the code — the reason is in the Log
 * tab and on the cell's note.
 */
function placePhoto_(sheet, rowIndex, v, photos, brand, quick, budget) {
  sheet.setRowHeight(rowIndex, PHOTO_ROW_PX);
  var fast = quick && quick[photoKey_(v)];
  var photo;
  if (fast && fast.first) {
    // The variation's own best picture, already fetched.
    photo = { blob: fast.blob, code: '', detail: fast.source };
  } else if (budget && Date.now() > budget.deadline) {
    if (fast) {
      // Out of time for the slow path; a lesser picture beats none.
      photo = { blob: fast.blob, code: '', detail: fast.source };
    } else {
      budget.skipped++;
      photo = { blob: null, code: 'TS-EXP-27',
        detail: photoKey_(v) + ' — not fetched: the export stopped fetching photos to save the file ' +
          'within Google\u2019s six-minute limit. Export fewer days, or one listing, for every photo.' };
    }
  } else {
    photo = variantPhoto_(v, photos);
    if (!photo.blob && fast) photo = { blob: fast.blob, code: '', detail: fast.source };
  }
  if (photo.blob) {
    try {
      sheet.insertImage(photo.blob, 1, rowIndex, 6, 5).setWidth(PHOTO_PX).setHeight(PHOTO_PX);
      return true;
    } catch (e) {
      // Measured as fitting and still refused: that is the case to know about.
      photo.code = 'TS-EXP-18';
      photo.detail = (v.seller_sku || v.sku_id) + ' — insertImage refused a ' + photo.detail +
        ' image: ' + (e && e.message ? e.message : e);
    }
  }
  warn_(photo.code, 'export photo: ' + photo.detail, brand);
  sheet.getRange(rowIndex, 1)
    .setValue('photo unavailable [' + photo.code + ']')
    .setFontColor('#888888')
    .setNote('[' + photo.code + '] ' + photo.detail);
  return false;
}

/**
 * The public page of a TikTok Shop listing. What a factory or a colleague can
 * open without a Seller Center login; the id alone is not something anyone
 * can do anything with.
 */
function listingUrl_(listingId) {
  return 'https://shop.tiktok.com/view/product/' + String(listingId) + '?region=SG';
}

/** A clickable cell: shows `label` (the id by default), opens the listing. */
function listingLinkFormula_(listingId, label) {
  var id = String(listingId).replace(/"/g, '');
  var text = String(label === undefined ? id : label).replace(/"/g, '');
  return '=HYPERLINK("' + listingUrl_(id) + '","' + text + '")';
}

/** Find or create a child folder. Never creates a duplicate. */
function childFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/** Exports/YYYY/YYYY-MM/YYYY-MM-DD, created as needed. */
function datedExportFolder_(date) {
  var d = date || new Date();
  var day = sgtDate_(d);
  var root = DriveApp.getFolderById(EXPORTS_FOLDER_ID);
  var year = childFolder_(root, day.slice(0, 4));
  var month = childFolder_(year, day.slice(0, 7));
  return childFolder_(month, day);
}

/** Product Photos/YYYY-MM-DD/{shop}, created as needed. */
/**
 * Where a shop's photos go today, found once rather than on every save.
 *
 * Finding it took three Drive round trips — open the Photos root, search for
 * today's folder by name, search for the shop's folder inside it — and a push
 * saved TWO files there (the photo and its thumbnail, until 29 Nov), so it
 * searched for the same folder twice. Roughly eight Drive calls a push, in a row, before TikTok
 * was contacted at all.
 *
 * "Painting Matters, 23 Sep" does not move, so its id is kept: for the rest of
 * this execution in memory, and across executions in the script cache for six
 * hours. A later push opens the folder by id — one call.
 *
 * If the remembered folder has been permanently deleted, opening it fails and
 * it is looked up again, so a stale id costs one retry, never a lost photo. A
 * folder MOVED or renamed keeps its id and keeps receiving that day's photos
 * wherever it now is — the file is still saved and its link still works.
 *
 * The key names the Photos root as well as the shop and the day. The cache
 * outlives a re-paste, so without the root a changed PHOTOS_FOLDER_ID would
 * go on filing under the old tree for the rest of the day while the app's
 * Photos link pointed at the new one.
 * Folder creation stays inside the push lock (pushSku is a write action), so
 * two phones cannot race to create the same day's folder.
 */
var PHOTO_FOLDER_TTL_S = 6 * 3600;
var PHOTO_FOLDER_MEMO_ = {};

function datedPhotoFolder_(shopId, date) {
  var day = sgtDate_(date);
  var key = 'photofolder:' + PHOTOS_FOLDER_ID + ':' + shopId + ':' + day;
  if (PHOTO_FOLDER_MEMO_[key]) return PHOTO_FOLDER_MEMO_[key];

  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var id = cache.get(key);
    if (id) {
      try {
        var known = DriveApp.getFolderById(id);
        PHOTO_FOLDER_MEMO_[key] = known;
        return known;
      } catch (e) {
        // Deleted or moved since it was remembered. Look it up again below.
      }
    }
  } catch (e) {
    // No cache: resolve it the long way, which is always correct.
  }

  var root = DriveApp.getFolderById(PHOTOS_FOLDER_ID);
  var dayFolder = childFolder_(root, day);
  var shopFolder = childFolder_(dayFolder, shopId);
  PHOTO_FOLDER_MEMO_[key] = shopFolder;
  try { if (cache) cache.put(key, shopFolder.getId(), PHOTO_FOLDER_TTL_S); } catch (e) { /* best effort */ }
  return shopFolder;
}

/**
 * File a product photo under the creator's name.
 *
 * Returns the Drive URL. This is our own archive — TikTok refuses external
 * image URLs, so the copy it lists is uploaded to TikTok separately.
 */
function savePhoto_(shopId, identifier, base64, mimeType, creatorName) {
  var folder = datedPhotoFolder_(shopId);
  var ext = (mimeType || 'image/jpeg').indexOf('png') > -1 ? 'png' : 'jpg';
  var name = identifier + ' - ' + safeName_(creatorName) + ' - ' +
    Utilities.formatDate(new Date(), 'Asia/Singapore', 'HHmm') + '.' + ext;
  var blob = Utilities.newBlob(Utilities.base64Decode(base64), mimeType || 'image/jpeg', name);
  var file = folder.createFile(blob);
  return file.getUrl();
}

/**
 * Archive a photo, and never fail a listing because the archive failed.
 *
 * Brien, HOUZE, 16 Sep: WX11 and WX12 both stopped with
 * "Exception: Service error: Drive" and were never listed. Drive had a bad
 * minute — which it periodically does, and which this app cannot prevent —
 * and because `savePhoto_` then ran BEFORE the TikTok upload, a wobble in our own
 * record-keeping stopped two products going live mid-broadcast.
 *
 * That is the wrong way round. The archive is ours; the listing is the
 * business. The export already tries more than one source for a variation's
 * picture (`photoCandidates_`: our Drive copy, then TikTok's), so a missing
 * Drive copy costs a fallback, not a photo.
 *
 * Retried first, because "Service error: Drive" is transient by nature and one
 * more attempt a second later usually lands. If it still fails, the push
 * carries on with no archive URL and says so in the log, where TS-EXP-26 can
 * be matched against the SKU afterwards.
 *
 * Since 29 Nov a push calls this only once TikTok has taken it
 * (archivePhotos_ in Product.gs), so a refused push no longer pays for it.
 */
function savePhotoOptional_(shopId, identifier, base64, mimeType, creatorName) {
  var last = null;
  for (var attempt = 1; attempt <= 3; attempt++) {
    try {
      return savePhoto_(shopId, identifier, base64, mimeType, creatorName);
    } catch (e) {
      last = e;
      // Drive's own transient failures clear in about a second. Anything
      // structural — a missing folder, no permission — fails all three the
      // same way and is reported identically, which is correct: either way the
      // listing must not be held up by it.
      if (attempt < 3) Utilities.sleep(700 * attempt);
    }
  }
  warn_('TS-EXP-26', 'Could not archive the photo for ' + identifier + ' to Drive after 3 tries (' +
    (last && last.message ? last.message : last) + '). The SKU is being listed anyway; ' +
    'the export will fall back to TikTok\u2019s copy of the picture.');
  return '';
}

/**
 * Export a listing's SKUs as a real .xlsx into today's dated folder.
 *
 * Built by writing a temporary Google Sheet and exporting it, which is the
 * only way to produce genuine xlsx from Apps Script — a CSV renamed .xlsx
 * opens with a warning in Excel and Brien asked for Excel.
 */
function exportListing_(listingId, actor) {
  var skus = listSkus_(listingId).filter(function (s) { return String(s.status) === 'pushed'; });
  var listing = readAll_(TAB_LISTINGS).filter(function (l) {
    return String(l.listing_id) === String(listingId);
  })[0];
  if (!listing) throw fail_('TS-EXP-01', 'Unknown listing: ' + listingId);

  var header = ['Identifier', 'Title', 'Variant', 'Price (SGD)', 'Stock', 'Weight (kg)', 'Dimensions (cm)', 'TikTok product ID', 'Listed at (SGT)', 'Created by'];
  var rows = skus.map(function (s) {
    return [s.identifier, s.title, s.variant, s.price, s.stock, s.weight_kg, s.dims_cm, s.tiktok_product_id, s.pushed_at, s.created_by || ''];
  });

  var temp = SpreadsheetApp.create('tikshop-export-temp');
  try {
    var sh = temp.getActiveSheet();
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    if (rows.length) sh.getRange(2, 1, rows.length, header.length).setValues(rows);
    sh.setFrozenRows(1);
    SpreadsheetApp.flush();

    var url = 'https://docs.google.com/spreadsheets/d/' + temp.getId() +
      '/export?format=xlsx&portrait=false';
    var blob = UrlFetchApp.fetch(url, {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }
    }).getBlob();

    var filename = exportFilename_((listing.brand || listing.shop_id) + ' - ' +
      safeName_(listing.product_name || listingId), actor);
    blob.setName(filename);

    var file = datedExportFolder_().createFile(blob);
    logEvent_(actor, 'export', listing.brand, filename + ' (' + rows.length + ' SKUs)', 'ok');
    return { url: file.getUrl(), name: filename, rows: rows.length };
  } finally {
    // The temporary sheet is always removed, including when the export throws
    // — otherwise a failed export litters the drive with temp files.
    try { DriveApp.getFileById(temp.getId()).setTrashed(true); } catch (e) { /* already gone */ }
    discardSlidesTemp_();
  }
}


/**
 * The purchase order: what each factory supplied, and what it is owed.
 *
 * One workbook, a summary sheet and one sheet per listing, filed in the same
 * dated folder as everything else. Scoped to a date and time window, because a
 * listing outlives the stream that filled it — the whole reason the Orders
 * screen has a clock on it.
 *
 * > [!important] Cost is recorded, not derived
 * > The cost on a factory sheet is the one typed when each variation was
 * > added, in SGD or USD (Brien, 29 Nov) or CNY (Brien, 9 Dec). The old "selling price / divisor"
 * > estimate is gone: Brien does not use it.
 */
/**
 * The columns a purchase order shows for one tally, and the values under them.
 *
 * Brien, 15 Sep: *"It should show on each variation or listing: total sold,
 * total cancelled, net sold, total sales, cancelled sales, net sales."* Those
 * six are always here, under his names.
 *
 * The other four buckets — refunded, awaiting return, on hold, unrecognised —
 * appear ONLY when something in this export is in one of them. They have to be
 * able to appear, because the six alone stop adding up the moment one is not
 * empty: net sold is total sold minus EVERY bucket, not just cancelled. A
 * sheet where the subtraction visibly fails and no column explains why is
 * worse than a wider sheet, and this one is paid against.
 *
 * One spec, used by both the Summary sheet and every factory's sheet, so the
 * two cannot show different columns for the same figures.
 */
var TALLY_COLUMNS = [
  { key: 'ordered_units', label: 'Total sold', always: true },
  { key: 'cancelled_units', label: 'Cancelled', always: true },
  { key: 'refunded_units', label: 'Refunded' },
  { key: 'at_risk_units', label: 'Awaiting return' },
  { key: 'held_units', label: 'On hold' },
  { key: 'unknown_units', label: 'Unrecognised' },
  { key: 'sold_units', label: 'Net sold', always: true },
  { key: 'ordered_value', label: 'Total sales (SGD)', always: true, money: true },
  { key: 'cancelled_value', label: 'Cancelled sales (SGD)', always: true, money: true },
  { key: 'refunded_value', label: 'Refunded sales (SGD)', money: true, showWith: 'refunded_units' },
  { key: 'at_risk_value', label: 'Awaiting return (SGD)', money: true, showWith: 'at_risk_units' },
  { key: 'held_value', label: 'On hold (SGD)', money: true, showWith: 'held_units' },
  { key: 'unknown_value', label: 'Unrecognised (SGD)', money: true, showWith: 'unknown_units' },
  { key: 'sold_value', label: 'Net sales (SGD)', always: true, money: true }
];

/** Which of those columns this export needs. Pure, so it is asserted. */
function tallyColumns_(tallies) {
  var live = {};
  (tallies || []).forEach(function (t) {
    TALLY_COLUMNS.forEach(function (c) {
      if (Number((t || {})[c.key] || 0) !== 0) live[c.key] = true;
    });
  });
  return TALLY_COLUMNS.filter(function (c) {
    return c.always || !!live[c.showWith || c.key];
  });
}

function tallyHeader_(cols) {
  return cols.map(function (c) { return c.label; });
}

function tallyValues_(cols, t) {
  return cols.map(function (c) {
    var n = Number((t || {})[c.key] || 0);
    return c.money ? round2_(n) : n;
  });
}

/**
 * How net sold was arrived at, in words, for whoever signs the sheet off.
 *
 * Written from the columns actually present, so it can never describe a
 * subtraction the sheet does not show.
 */
function netExplainer_(cols) {
  var taken = cols.filter(function (c) {
    return !c.money && c.key !== 'ordered_units' && c.key !== 'sold_units';
  }).map(function (c) { return c.label.toLowerCase(); });
  return 'Net sold = total sold \u2212 ' + taken.join(' \u2212 ') +
    '.   Net sales is the same subtraction in money, and is what the factory is paid on.';
}

/**
 * The rows themselves, as functions.
 *
 * setValues throws when an array is not exactly the width of its range, and
 * exportOrders_ has no per-sheet failsafe: one mismatch kills the whole
 * workbook AFTER every photo has been fetched, which on a stream night is the
 * export failing at the last step. The column count is now data-dependent —
 * it varies with which buckets are non-zero (the three cost columns are always
 * there since 29 Nov, blank where no cost was typed) — so
 * "the header and the row obviously match" stopped being something a reader
 * can check by eye.
 *
 * Pulled out of the sheet-writing loop so the tests call THESE rather than
 * re-implementing them. A test that rebuilds the header itself passes happily
 * while the export writes something else, which is the exact shape of a test
 * that cannot fail.
 */
/**
 * The block above the Summary table, and which of its rows must be bold.
 *
 * Returns `{ rows, alert }` — `alert` being the 1-based row the reconciliation
 * warning starts on, or 0 when there is nothing to warn about.
 *
 * It returns that index rather than the caller computing it, because the
 * caller used to bold row 5 on the assumption that the block was five rows
 * long. Adding the line that explains the subtraction made that assumption
 * silently wrong, and a warning that says CHECK BEFORE PAYING in the same
 * weight as the surrounding text is a warning nobody reads.
 */
function summaryHeadRows_(shop, window, actor, cols, reconciliation, factory) {
  var rows = [
    // A factory's own file says whose it is in its first line (9 Dec): the
    // file is forwarded on its own and the name is the first thing read.
    ['Purchase order \u2014 ' + shop.brand + (factory ? ' \u2014 ' + factory : '')],
    [window],
    ['Purchase cost: as typed for each variation, on its factory sheet, with each listing\u2019s total ' +
     'below (SGD, USD and CNY apart, never converted)'],
    ['Requested by ' + actor + ' on ' + sgtStamp_()],
    [netExplainer_(cols)],
    ['']
  ];

  /**
   * The reconciliation, on the face of the purchase order.
   *
   * Not in a log nobody opens. Whoever signs this off is the person who can
   * tell a cancelled order from one TikTok merely did not return, and they can
   * only do that if the question reaches them \u2014 so it sits above the
   * numbers it affects, not beside them.
   */
  var r = reconciliation || {};
  var at = 4;
  var alert = 0;
  if (r.error) {
    alert = at + 1;
    rows.splice(at, 0,
      ['NOT CHECKED against TikTok: ' + r.error],
      ['These figures are the Sheet as recorded, which may include orders TikTok has since dropped.'],
      ['']);
  } else if (missingCount_(r)) {
    // A batch of factory files carries the check once, cut to its first ids
    // and a count (EXPORT_QUEUE has to fit a Script Property), so the count
    // is read from `missing_count` when there is one, not from the list.
    var nMissing = missingCount_(r);
    var shown = (r.missing || []).slice(0, 12);
    alert = at + 1;
    rows.splice(at, 0,
      ['CHECK BEFORE PAYING: ' + nMissing + ' recorded order(s) are not in ' +
       'TikTok\u2019s list for this window'],
      ['They carry ' + r.units + ' unit(s) counted as sold below. They may have been ' +
       'cancelled and dropped, or may simply be missing from that response.'],
      ['Orders: ' + shown.join(', ') +
       (nMissing > shown.length
         ? ' and ' + (nMissing - shown.length) + ' more \u2014 see the Log tab'
         : '')],
      ['']);
  } else if (r.checked) {
    rows.splice(at, 0,
      ['Checked against TikTok: all ' + r.checked +
       ' recorded line(s) in this window are still on TikTok.'],
      ['']);
  }
  return { rows: rows, alert: alert };
}

/** How many recorded orders TikTok did not return: the count when given, else the list's length. */
function missingCount_(r) {
  if (!r) return 0;
  if (r.missing_count != null && isFinite(Number(r.missing_count))) return Number(r.missing_count);
  return (r.missing || []).length;
}

/**
 * The block above one factory's table.
 *
 * Hardened the same way as `summaryRow_`, and for the same reason: setValues
 * throws on `undefined`, so a listing carrying neither a name nor an id would
 * have taken the whole workbook down rather than leaving one blank cell. The
 * first row used to be `l.product_name || l.listing_id` with nothing beneath
 * it.
 */
function listingTopRows_(l, window, cols) {
  var id = String(l.listing_id == null ? '' : l.listing_id);
  return [
    [String(l.product_name || id || '\u2014')],
    ['TikTok listing ' + (id || '\u2014') + '   \u00b7   ' + String(window || '')],
    [listingLinkFormula_(id, listingUrl_(id))],
    [netExplainer_(cols)],
    ['']
  ];
}

/**
 * Distinct orders across the listings this export actually includes.
 *
 * `summariseItems_` already warns that a basket holding two listings is ONE
 * order and must not be counted twice — and then the TOTAL line summed the
 * per-listing counts anyway, one function later, saying two.
 *
 * Per listing the count is right: each factory's sheet should say how many
 * orders touched it, and a shared basket touched both. It is only the TOTAL
 * that has to de-duplicate, and it cannot simply reuse `summary.total_orders`
 * either, because the export may have been asked for a subset of listings.
 */
function summaryOrderCount_(chosen, summary) {
  var seen = {};
  var complete = true;
  (chosen || []).forEach(function (l) {
    if (!l.order_ids) { complete = false; return; }
    l.order_ids.forEach(function (id) { seen[String(id)] = 1; });
  });
  // A backend that predates `order_ids` still has to produce a figure. The
  // window's own distinct count is the honest fallback: right when the export
  // covers every listing, and never the double-counted sum.
  if (!complete) return Number((summary || {}).total_orders || 0);
  return Object.keys(seen).length;
}

function summaryHeader_(cols, currencies) {
  // The id is a link (HYPERLINK survives the xlsx conversion; a rich-text link
  // may not) and the URL is also written out in plain text, so it can be
  // copied from a phone or a printout where a link cannot be tapped.
  var head = ['Listing', 'TikTok listing ID', 'Listing URL', 'Orders']
    .concat(tallyHeader_(cols))
    .concat(summaryCostHeader_(currencies));
  return head;
}

/**
 * The Summary's cost columns (Brien, 9 Dec: "the cost of goods columns are not
 * showing in the exported Summary tab"). One column per currency, always SGD,
 * USD and CNY (CNY from 9 Dec) — the same always-there rule as the factory sheet's — and never
 * added together. Then how many variations that sold have no cost typed, so a
 * part-costed listing's figure is not read as its whole cost.
 */
var SUMMARY_COST_CURRENCIES = ['SGD', 'USD', 'CNY'];
var SUMMARY_UNCOSTED_LABEL = 'Sold variations with no cost';

/**
 * The currencies the Summary shows: SGD, USD and CNY always, plus any other one a
 * cost in this export was recorded in. Only those three can be typed, but the
 * SKUs tab can be edited by hand, and the factory sheet shows whatever is
 * there — a currency the Summary had no column for would make the two
 * disagree without saying so.
 */
function summaryCostCurrencies_(listingCosts) {
  var extra = {};
  (listingCosts || []).forEach(function (lc) {
    Object.keys((lc || {}).by || {}).forEach(function (c) {
      if (SUMMARY_COST_CURRENCIES.indexOf(c) < 0) extra[c] = 1;
    });
  });
  return SUMMARY_COST_CURRENCIES.concat(Object.keys(extra).sort());
}

function summaryCostHeader_(currencies) {
  return (currencies || SUMMARY_COST_CURRENCIES)
    .map(function (c) { return 'Purchase cost (' + c + ')'; })
    .concat([SUMMARY_UNCOSTED_LABEL]);
}

/**
 * One listing's cost cells. `lc` is listingCost_ of the very rows its factory
 * sheet writes, so the two cannot disagree; absent for a line with no listing
 * id (no sheet, no variations, nothing to cost), which gets blanks.
 */
function summaryCostCells_(currencies, lc) {
  var cur = currencies || SUMMARY_COST_CURRENCIES;
  if (!lc) return cur.map(function () { return ''; }).concat(['']);
  return cur.map(function (c) {
    return Object.prototype.hasOwnProperty.call(lc.by, c) ? lc.by[c] : '';
  }).concat([Number(lc.uncosted || 0)]);
}

function summaryRow_(cols, l, currencies, lc) {
  /**
   * Every identity cell is coerced to a string it is not.
   *
   * setValues throws on `undefined`, and it throws AFTER the photos have been
   * fetched — so a listing missing a field it was assumed to have costs the
   * whole workbook rather than one blank cell. A blank cell is a question
   * somebody can ask; a failed export on a stream night is not.
   */
  var id = String(l.listing_id == null ? '' : l.listing_id);
  /**
   * The suffix belongs to a line with NO listing id, and only to one.
   *
   * It was keyed on whether the row had a product name, so every attributed
   * listing (which always has one) read "<name> \u2014 not attributed to a
   * listing" on the Summary a factory is paid from (bda6808, 16 Sep; found
   * 9 Dec). The test only covered the unattributed case.
   */
  var label = id
    ? String(l.product_name || id)
    : (l.product_name ? l.product_name + ' \u2014 not attributed to a listing' : 'Not attributed to a listing');
  var row = [
    String(label),
    id ? listingLinkFormula_(id) : '', id ? listingUrl_(id) : '',
    Number(l.order_count || 0)
  ].concat(tallyValues_(cols, l)).concat(summaryCostCells_(currencies, lc));
  return row;
}

/**
 * `listingCosts` are the per-listing cost figures already on the rows above,
 * so each currency's TOTAL is the sum of its column — blank where no listing
 * is costed in it, and never one currency added to another.
 */
function summaryTotalRow_(cols, totals, orderCount, currencies, listingCosts) {
  var sum = { by: {}, uncosted: 0 };
  var any = false;
  (listingCosts || []).forEach(function (lc) {
    if (!lc) return;
    any = true;
    Object.keys(lc.by).forEach(function (c) {
      sum.by[c] = round2_((sum.by[c] || 0) + lc.by[c]);
    });
    sum.uncosted += Number(lc.uncosted || 0);
  });
  return ['TOTAL', '', '', Number(orderCount || 0)].concat(tallyValues_(cols, totals))
    .concat(summaryCostCells_(currencies, any ? sum : null));
}

function itemHeader_(cols) {
  // The cost columns are always on the factory sheet, costed or not (Brien,
  // 29 Nov: "cost columns i want it to always show moving forward"). A sheet
  // whose shape depends on whether anyone typed a cost reads differently from
  // one export to the next, and a blank cell says "no cost yet" just as well.
  return ['Photo', 'SKU', 'Variation', 'Unit price (SGD)'].concat(tallyHeader_(cols))
    .concat(['Purchase cost currency', 'Purchase cost each', 'Purchase cost × net sold']);
}

/**
 * identifier -> { cost, currency }, from the cost typed when each variation
 * was added (Brien, 29 Nov). A listed row wins over a removed one with the
 * same identifier, and the newest listed row over an older one.
 */
function costIndex_(listingId, rows) {
  // Pick each identifier's row first, THEN read its cost: a newer listed row
  // with no cost must leave the cells blank, not let an older or removed
  // row's cost show through.
  var best = costRowIndex_(listingId, rows);
  var out = {};
  Object.keys(best).forEach(function (id) {
    var r = best[id];
    var cost = String(r.cost === undefined || r.cost === null ? '' : r.cost).trim();
    if (!cost || isNaN(Number(cost))) return;
    out[id] = { cost: Number(cost), currency: String(r.cost_currency || 'SGD').toUpperCase() };
  });
  return out;
}

/**
 * identifier -> the one SKUs row whose cost Orders and the export read (see
 * costIndex_). Apart so a cost correction can tell which row that is, and
 * refuse rather than report success when it cannot write that row.
 */
function costRowIndex_(listingId, rows) {
  var best = {};
  var rank = {};
  // `rows`, when the caller already has the listing's SKU rows, saves a
  // second listSkus_ (review, 29 Nov: the orders summary read them twice).
  (rows || listSkus_(listingId)).forEach(function (r) {
    var id = String(r.identifier || '');
    if (!id) return;
    var score = (String(r.status) === 'pushed' ? 2e13 : 0) + (Date.parse(isoOf_(r.created_at)) || 0);
    if (rank[id] !== undefined && rank[id] >= score) return;
    rank[id] = score;
    best[id] = r;
  });
  return best;
}

/**
 * The TOTAL line's cost: one figure when every cost is in one currency, else
 * one per currency in words. SGD, USD and CNY are never added together.
 */
function costTotal_(rows) {
  var byCurrency = listingCost_(rows).by;
  var currencies = Object.keys(byCurrency).sort();
  if (!currencies.length) return ['', '', ''];
  if (currencies.length === 1) return [currencies[0], '', byCurrency[currencies[0]]];
  return ['Mixed', '', currencies.map(function (c) { return c + ' ' + byCurrency[c].toFixed(2); }).join(' + ')];
}

/**
 * A factory sheet's cost, per currency, from the rows it writes: each row's
 * rounded "cost × net sold" summed, exactly as its TOTAL line shows it. Both
 * that TOTAL (costTotal_) and the Summary read this, so they cannot differ.
 *
 * `uncosted` counts the variations that sold (net) with no cost typed — the
 * ones missing from the figure. One costed at 0 is costed.
 */
function listingCost_(rows) {
  var by = {};
  var uncosted = 0;
  (rows || []).forEach(function (v) {
    if (!v.cost_each && v.cost_each !== 0) {
      if (Number(v.sold_units || 0) > 0) uncosted++;
      return;
    }
    var c = v.cost_currency || 'SGD';
    by[c] = round2_((by[c] || 0) + round2_(v.cost_each * Number(v.sold_units || 0)));
  });
  return { by: by, uncosted: uncosted };
}

/** Puts each variation's typed cost (costIndex_) on it, for itemRow_. */
function applyCosts_(variations, costs) {
  (variations || []).forEach(function (v) {
    var c = (costs || {})[String(v.seller_sku || '')];
    if (c) { v.cost_each = c.cost; v.cost_currency = c.currency; }
  });
  return variations;
}

/**
 * Per unit of what was ORDERED, so cancelling a unit cannot move the price.
 *
 * Dividing net sales by net units gives the same answer while both are
 * non-zero, and a wrong one the moment a line is cancelled at a different
 * price — or a divide-by-zero the moment everything was cancelled.
 */
function unitPriceOf_(v) {
  var ordered = Number(v.ordered_units || 0);
  if (ordered > 0) return Number(v.ordered_value || 0) / ordered;
  var listed = Number(v.price || 0);
  return isFinite(listed) ? listed : 0;
}

function itemRow_(cols, v) {
  var unitPrice = unitPriceOf_(v);
  var row = ['', String(v.seller_sku || ''), String(v.variation || ''), round2_(unitPrice)]
    .concat(tallyValues_(cols, v));
  // Always the three cost cells, blank where no cost was typed, so every row
  // stays the header's width (29 Nov).
  var has = v.cost_each || v.cost_each === 0;
  row.push(has ? String(v.cost_currency || 'SGD') : '',
           has ? round2_(v.cost_each) : '',
           has ? round2_(v.cost_each * Number(v.sold_units || 0)) : '');
  return row;
}

function itemTotalRow_(cols, totals, rows) {
  // Every figure here is the sum of the column above it, taken from the same
  // spec that wrote the column. Adding a column can no longer leave a TOTAL
  // that does not match it — and nor can the cost column, which is summed from
  // the rounded per-row figures rather than re-derived from the grand total.
  var row = ['', 'TOTAL', '', ''].concat(tallyValues_(cols, totals));
  // costTotal_ answers three blanks when nothing is costed, so the TOTAL is
  // the header's width either way.
  return row.concat(costTotal_(rows));
}

/**
 * `opts` (all optional) is how the factory queue (Factories.gs) asks for one
 * factory's file:
 *
 *   reconciliation  the batch's check against TikTok, made once for every
 *                   factory of the window: skips this run's own
 *   folder          where to save, instead of today's dated folder
 *   filename        the file's name, instead of exportFilename_'s
 *   factory         named in the Summary's first line
 *   replace         trash any older file of the same name in that folder,
 *                   once the new one is saved
 *
 * Without it, the export is exactly what it always was.
 */
function exportOrders_(shopId, listingIds, fromDate, fromTime, toDate, toTime, actor, opts) {
  var o = opts || {};
  var startedMs = Date.now();
  var budget = { deadline: Date.now() + EXPORT_PHOTO_BUDGET_MS, skipped: 0 };
  var shop = shopById_(shopId);
  if (!shop) throw fail_('TS-EXP-02', 'Unknown shop: ' + shopId);

  /**
   * Check the window against TikTok before building anything from it.
   *
   * This is the moment the number decides what a factory is paid, and until
   * now nothing had ever compared the Sheet against TikTok. An order that
   * stopped being returned sat at its last-seen status for ever and was
   * counted as sold in every export made afterwards.
   *
   * It never blocks the export. The check cannot tell a cancelled-and-dropped
   * order from one merely absent from that response, so refusing to build
   * would be as wrong as building silently. It reports, on the sheet where the
   * money is, and the person paying decides.
   */
  var reconciliation = { checked: 0, missing: [], units: 0 };
  try {
    reconciliation = o.reconciliation ? o.reconciliation : reconcileWindow_(
      shopId,
      sgtEpoch_(fromDate, fromTime || '00:00'),
      sgtEndEpoch_(toDate, toTime)
    );
  } catch (e) {
    warn_('TS-EXP-23', 'Could not reconcile this window against TikTok: ' + e +
      '. The export is built from the Sheet as recorded.');
    reconciliation.error = String(e && e.message ? e.message : e);
  }

  var summary = orderSummary_(shopId, fromDate, fromTime, toDate, toTime);
  var wanted = {};
  (listingIds || []).forEach(function (id) { wanted[String(id)] = 1; });

  var chosen = summary.listings.filter(function (l) {
    return !listingIds || !listingIds.length || wanted[l.listing_id];
  });
  if (!chosen.length) throw fail_('TS-EXP-04', 'No orders in that window for those listings.');

  var photosPlaced = 0;
  var photosMissing = 0;
  // Chosen once, so the line that explains the subtraction and the columns
  // that perform it can never describe different sheets.
  var sumCols = tallyColumns_(chosen);

  /**
   * Each listing's variations, costed, read ONCE and used for both its
   * factory sheet and its Summary cost cells — so the Summary's cost for a
   * listing is its factory sheet's TOTAL by construction, not by a second
   * computation that happens to agree. A line with no listing id has no
   * sheet and gets null (blank cost cells).
   */
  var details = chosen.map(function (l) {
    if (!String(l.listing_id || '')) return null;
    var detail = listingOrders_(l.listing_id, fromDate, fromTime, toDate, toTime);
    // The cost typed when each variation was added, if any were. The cost
    // columns are always written (Brien, 29 Nov: "cost columns i want it to
    // always show moving forward"); a variation with none gets blank cells.
    applyCosts_(detail.variations, costIndex_(l.listing_id));
    return detail;
  });
  var listingCosts = details.map(function (d) { return d ? listingCost_(d.variations) : null; });
  var costCurrencies = summaryCostCurrencies_(listingCosts);

  var temp = SpreadsheetApp.create('tikshop-orders-temp');
  try {
    var book = temp;
    var sh = book.getActiveSheet();
    sh.setName('Summary');

    var window = summary.from + '  to  ' + summary.to + '  (Singapore time)';
    var block = summaryHeadRows_(shop, window, actor, sumCols, reconciliation, o.factory || '');
    var head = block.rows;

    sh.getRange(1, 1, head.length, 1).setValues(head);
    sh.getRange(1, 1).setFontWeight('bold').setFontSize(13);
    // The row the block itself says the warning is on, not a row this code
    // assumes it is on.
    if (block.alert) sh.getRange(block.alert, 1).setFontWeight('bold');

    // The id is a link (HYPERLINK survives the xlsx conversion; a rich-text
    // link may not) and the URL is also written out in plain text, so it can
    // be copied from a phone or a printout where a link cannot be tapped.
    var sumHeader = summaryHeader_(sumCols, costCurrencies);
    var sumRows = chosen.map(function (l, i) {
      return summaryRow_(sumCols, l, costCurrencies, listingCosts[i]);
    });

    var r0 = head.length + 1;
    sh.getRange(r0, 1, 1, sumHeader.length).setValues([sumHeader]).setFontWeight('bold');
    if (sumRows.length) sh.getRange(r0 + 1, 1, sumRows.length, sumHeader.length).setValues(sumRows);

    // Totals from the source figures, not from row positions, so adding a
    // column here cannot silently sum the wrong one.
    var sumTotals = chosen.reduce(function (t, l) { return addTally_(t, l); }, emptyTally_());
    var totalRow = summaryTotalRow_(sumCols, sumTotals, summaryOrderCount_(chosen, summary),
      costCurrencies, listingCosts);
    sh.getRange(r0 + 1 + sumRows.length, 1, 1, totalRow.length)
      .setValues([totalRow]).setFontWeight('bold');

    sh.setFrozenRows(r0);
    for (var c = 1; c <= sumHeader.length; c++) sh.autoResizeColumn(c);

    // One sheet per listing: this is what a factory actually receives, and a
    // factory should not be handed another factory's figures.
    chosen.forEach(function (l, li) {
      /**
       * Lines TikTok gave us with no listing id get a row on the Summary, and
       * no sheet of their own.
       *
       * There is no listing to open, no photo to place and no factory to send
       * it to, and asking listingOrders_ for a blank id produces a sheet with
       * a TOTAL and no lines under it. The Summary row still carries their
       * units and money, so nothing is hidden — it is simply not pretending to
       * be a purchase order for a factory nobody can name.
       */
      if (!String(l.listing_id || '')) {
        warn_('TS-EXP-25', l.ordered_units + ' unit(s) of "' + (l.product_name || 'an unnamed product') +
          '" carry no listing id. They are on the Summary but have no sheet of their own.');
        return;
      }
      var detail = details[li];
      // Same hazard as the cells: a blank name must not become the string
      // "undefined" on the tab of a document a factory receives.
      var name = safeName_(String(l.product_name || l.listing_id || 'Listing'))
        .slice(0, 90) || String(l.listing_id || 'Listing');
      var s2 = book.insertSheet(uniqueSheetName_(book, name));

      // Columns from the same spec as the Summary sheet, chosen from THIS
      // listing's rows — a factory with no refunds is not shown a refund
      // column just because another factory in the same export had one.
      var itemCols = tallyColumns_(detail.variations);
      // Already costed above (applyCosts_), the same rows the Summary read.
      var itemHeader = itemHeader_(itemCols);
      var itemRows = detail.variations.map(function (v) {
        return itemRow_(itemCols, v);
      });

      var top = listingTopRows_(l, window, itemCols);
      s2.getRange(1, 1, top.length, 1).setValues(top);
      s2.getRange(1, 1).setFontWeight('bold').setFontSize(12);

      var h0 = top.length + 1;
      s2.getRange(h0, 1, 1, itemHeader.length).setValues([itemHeader]).setFontWeight('bold');
      if (itemRows.length) {
        s2.getRange(h0 + 1, 1, itemRows.length, itemHeader.length).setValues(itemRows);
      }

      var tot = itemTotalRow_(itemCols, detail.totals, detail.variations);
      s2.getRange(h0 + 1 + itemRows.length, 1, 1, tot.length)
        .setValues([tot]).setFontWeight('bold');

      s2.setFrozenRows(h0);
      // Text columns fit themselves; the photo column is fixed to the picture.
      for (var k = 2; k <= itemHeader.length; k++) s2.autoResizeColumn(k);
      s2.setColumnWidth(1, PHOTO_COL_PX);

      // One picture per variation, anchored to its row. Over-grid images are
      // what the xlsx export keeps as pictures; an IMAGE() formula would not
      // survive the conversion, and a Drive link is not a photo. Each one is
      // measured against Sheets' limits first and can only ever degrade to a
      // link in its own cell — never fail the workbook.
      var photos = photoIndex_(l.listing_id);
      var quick = Date.now() < budget.deadline ? prefetchPhotos_(detail.variations, photos, budget) : {};
      detail.variations.forEach(function (v, i) {
        if (placePhoto_(s2, h0 + 1 + i, v, photos, shop.brand, quick, budget)) photosPlaced++;
        else photosMissing++;
      });
      // Numbers read best against the top of a tall row's picture.
      if (itemRows.length) {
        s2.getRange(h0 + 1, 2, itemRows.length, itemHeader.length - 1).setVerticalAlignment('middle');
      }
    });

    SpreadsheetApp.flush();

    var url = 'https://docs.google.com/spreadsheets/d/' + book.getId() +
      '/export?format=xlsx';
    var blob = UrlFetchApp.fetch(url, {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }
    }).getBlob();

    var filename = o.filename || exportFilename_(
      shop.brand + ' - Purchase order ' + fromDate +
        (fromDate === toDate ? '' : ' to ' + toDate),
      actor);
    blob.setName(filename);

    var folder = o.folder || datedExportFolder_();
    var file = folder.createFile(blob);
    // Who asked and when, on the file itself: a factory file's name no longer
    // carries them (9 Dec), and the Summary may not be opened.
    try { file.setDescription('Requested by ' + actor + ' on ' + sgtStamp_() + ' (SGT)'); } catch (e) { /* cosmetic */ }
    var replaced = o.replace ? replaceOlderFiles_(folder, filename, file.getId()) : 0;
    var secs = Math.round((Date.now() - startedMs) / 1000);
    logEvent_(actor, 'export_orders', shop.brand,
      filename + ' (' + chosen.length + ' listings, ' + photosPlaced + ' photos, ' +
      photosMissing + ' missing' + (budget.skipped ? ', ' + budget.skipped + ' skipped for time' : '') +
      (replaced ? ', replaced ' + replaced + ' older copy' : '') +
      ', ' + secs + 's)', 'ok');

    return {
      url: file.getUrl(),
      file_id: file.getId(),
      elapsed_s: secs,
      name: filename,
      folder: folderPath_(folder),
      folder_url: folder.getUrl(),
      photos_placed: photosPlaced,
      photos_missing: photosMissing,
      photos_skipped: budget.skipped,
      listings: chosen.length,
      units: summary.total_units,
      revenue: summary.total_revenue
    };
  } finally {
    try { DriveApp.getFileById(temp.getId()).setTrashed(true); } catch (e) { /* already gone */ }
  }
}

/**
 * Trash every other file called `name` in `folder`, keeping `keepId`. Run
 * after the new file is saved, so there is never a moment with no copy. A
 * failure leaves two copies and says so (TS-FAC-04); it never fails the export.
 */
function replaceOlderFiles_(folder, name, keepId) {
  var n = 0;
  try {
    var it = folder.getFilesByName(name);
    while (it.hasNext()) {
      var f = it.next();
      if (f.getId() === keepId) continue;
      f.setTrashed(true);
      n++;
    }
  } catch (e) {
    warn_('TS-FAC-04', 'Saved "' + name + '" but could not trash the older copy beside it (' + e +
      '). Both are in the folder; the newer one is the one to send.');
  }
  return n;
}

/** Money, to cents. Float addition otherwise leaves 0.30000000000000004 on a PO. */
function round2_(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

/**
 * A sheet name that is free, and legal.
 *
 * Two factories can share a product name, and Sheets refuses a duplicate name
 * with an exception that would lose the whole export at the last step.
 */
function uniqueSheetName_(book, base) {
  var name = String(base || 'Listing').slice(0, 90);
  var n = 2;
  while (book.getSheetByName(name)) {
    name = String(base).slice(0, 85) + ' (' + n + ')';
    n++;
  }
  return name;
}
