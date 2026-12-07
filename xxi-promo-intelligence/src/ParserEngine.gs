/**
 * ParserEngine.gs
 *  Parser        : format parsers (RSS/Atom, JSON, HTML, Gmail) -> RawItem[]
 *  RuleExtractor : deterministic Indonesian/English promo field extraction
 *  Classifier    : multi-label category classification
 *
 * RawItem = { externalId, title, text, url, imageUrl, publishedAt, hints:{} }
 * All external content is treated as untrusted DATA: it is parsed, never
 * executed, and never interpreted as instructions.
 */
var Parser = (function () {
  var NS_ATOM = 'http://www.w3.org/2005/Atom';
  var NS_MEDIA = 'http://search.yahoo.com/mrss/';
  var NS_CONTENT = 'http://purl.org/rss/1.0/modules/content/';

  function child_(el, name, ns) {
    var c = ns ? el.getChild(name, XmlService.getNamespace(ns)) : el.getChild(name);
    return c ? c.getText() : '';
  }

  function rss(xmlText, baseUrl) {
    var items = [];
    try {
      var doc = XmlService.parse(xmlText);
      var root = doc.getRootElement();
      var name = root.getName().toLowerCase();
      if (name === 'rss' || name === 'rdf') {
        var channel = root.getChild('channel') || root;
        var list = channel.getChildren('item');
        if (!list.length) list = root.getChildren('item');
        list.forEach(function (it) {
          var html = child_(it, 'encoded', NS_CONTENT) || child_(it, 'description');
          var img = '';
          var mc = it.getChild('content', XmlService.getNamespace(NS_MEDIA)) || it.getChild('thumbnail', XmlService.getNamespace(NS_MEDIA));
          if (mc && mc.getAttribute('url')) img = mc.getAttribute('url').getValue();
          var enc = it.getChild('enclosure');
          if (!img && enc && enc.getAttribute('url') && /image/i.test((enc.getAttribute('type') || { getValue: function () { return ''; } }).getValue())) img = enc.getAttribute('url').getValue();
          if (!img) img = firstImg_(html, baseUrl);
          var link = child_(it, 'link');
          items.push({
            externalId: child_(it, 'guid') || link || Utils.sha256(child_(it, 'title')),
            title: Utils.stripHtml(child_(it, 'title')), text: Utils.stripHtml(html), url: Utils.absoluteUrl(link, baseUrl),
            imageUrl: img, publishedAt: child_(it, 'pubDate') || child_(it, 'date', 'http://purl.org/dc/elements/1.1/'), hints: {}
          });
        });
      } else if (name === 'feed') {
        var ns = XmlService.getNamespace(NS_ATOM);
        root.getChildren('entry', ns).forEach(function (e) {
          var linkEl = e.getChildren('link', ns).filter(function (l) {
            var rel = l.getAttribute('rel'); return !rel || rel.getValue() === 'alternate';
          })[0];
          var html = child_(e, 'content', NS_ATOM) || child_(e, 'summary', NS_ATOM);
          var link = linkEl && linkEl.getAttribute('href') ? linkEl.getAttribute('href').getValue() : '';
          items.push({
            externalId: child_(e, 'id', NS_ATOM) || link, title: Utils.stripHtml(child_(e, 'title', NS_ATOM)),
            text: Utils.stripHtml(html), url: Utils.absoluteUrl(link, baseUrl), imageUrl: firstImg_(html, baseUrl),
            publishedAt: child_(e, 'published', NS_ATOM) || child_(e, 'updated', NS_ATOM), hints: {}
          });
        });
      }
    } catch (e) {
      items = rssRegex_(xmlText, baseUrl); // tolerate malformed feeds
    }
    return items;
  }

  function rssRegex_(xml, baseUrl) {
    var out = [];
    var rx = /<(item|entry)\b[\s\S]*?<\/\1>/gi, m;
    while ((m = rx.exec(xml)) && out.length < 500) {
      var block = m[0];
      var tag = function (t) {
        var r = new RegExp('<' + t + '\\b[^>]*>([\\s\\S]*?)<\\/' + t + '>', 'i').exec(block);
        return r ? r[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1') : '';
      };
      var href = (/<link[^>]+href="([^"]+)"/i.exec(block) || [])[1] || tag('link');
      var html = tag('content:encoded') || tag('description') || tag('content') || tag('summary');
      out.push({
        externalId: tag('guid') || tag('id') || href, title: Utils.stripHtml(tag('title')), text: Utils.stripHtml(html),
        url: Utils.absoluteUrl(href.trim(), baseUrl), imageUrl: firstImg_(html, baseUrl),
        publishedAt: tag('pubDate') || tag('published') || tag('updated'), hints: {}
      });
    }
    return out;
  }

  function firstImg_(html, baseUrl) {
    var m = /<img[^>]+src=["']([^"']+)["']/i.exec(Utils.decodeEntities(html || ''));
    return m ? Utils.absoluteUrl(m[1], baseUrl) : '';
  }

  function getPath(obj, path) {
    if (!path) return undefined;
    var parts = String(path).replace(/\[(\d+)\]/g, '.$1').split('.');
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || cur === undefined) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  /**
   * mapping = { itemsPath: 'data.items', fields: { externalId:'id', title:'name', text:'desc',
   *             url:'link', imageUrl:'banner', publishedAt:'created_at', startDate:'start', endDate:'end' } }
   */
  function json(text, mapping, baseUrl) {
    var data = Utils.safeJson(text, null);
    if (data === null) throw new Error('Respons bukan JSON yang valid');
    mapping = mapping || {};
    var list = mapping.itemsPath ? getPath(data, mapping.itemsPath) : data;
    if (!Array.isArray(list)) throw new Error('itemsPath "' + (mapping.itemsPath || '(root)') + '" bukan array');
    var f = mapping.fields || {};
    return list.slice(0, 1000).map(function (it) {
      var v = function (k, d) { var x = getPath(it, f[k] || d); return x === undefined || x === null ? '' : x; };
      var hints = {};
      ['startDate', 'endDate', 'promoCode', 'partnerName', 'terms'].forEach(function (k) {
        if (f[k]) { var x = getPath(it, f[k]); if (x !== undefined && x !== null && x !== '') hints[k] = String(x); }
      });
      var title = Utils.stripHtml(String(v('title', 'title')));
      return {
        externalId: String(v('externalId', 'id') || Utils.sha256(title)), title: title,
        text: Utils.stripHtml(String(v('text', 'description'))), url: Utils.absoluteUrl(String(v('url', 'url')), baseUrl),
        imageUrl: Utils.absoluteUrl(String(v('imageUrl', 'image')), baseUrl), publishedAt: String(v('publishedAt', 'publishedAt')),
        hints: hints
      };
    });
  }

  function meta_(html, prop) {
    var rx = new RegExp('<meta[^>]+(?:property|name)=["\']' + prop.replace('.', '\\.') + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
    var rx2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + prop.replace('.', '\\.') + '["\']', 'i');
    var m = rx.exec(html) || rx2.exec(html);
    return m ? Utils.decodeEntities(m[1]).trim() : '';
  }

  /** schema.org JSON-LD (public structured data). */
  function jsonLd(html, baseUrl) {
    var out = [];
    var rx = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi, m;
    while ((m = rx.exec(html))) {
      var data = Utils.safeJson(m[1].trim(), null);
      if (!data) continue;
      var nodes = [];
      var walk = function (n) {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { n.forEach(walk); return; }
        if (n['@graph']) walk(n['@graph']);
        if (n.itemListElement) walk(n.itemListElement.map ? n.itemListElement.map(function (e) { return e.item || e; }) : n.itemListElement);
        nodes.push(n);
      };
      walk(data);
      nodes.forEach(function (n) {
        var type = [].concat(n['@type'] || []).join(',');
        if (!/Offer|Event|Article|Product|SaleEvent|BlogPosting|NewsArticle/i.test(type)) return;
        var name = n.name || n.headline;
        if (!name) return;
        var img = n.image; if (img && typeof img === 'object') img = img.url || img[0];
        var offer = n.offers && (Array.isArray(n.offers) ? n.offers[0] : n.offers) || {};
        var hints = {};
        var sd = n.startDate || n.validFrom || offer.validFrom; var ed = n.endDate || n.validThrough || offer.validThrough;
        if (sd) hints.startDate = String(sd).substring(0, 10);
        if (ed) hints.endDate = String(ed).substring(0, 10);
        out.push({
          externalId: String(n['@id'] || n.url || Utils.sha256(name)), title: Utils.stripHtml(String(name)),
          text: Utils.stripHtml(String(n.description || n.articleBody || '')), url: Utils.absoluteUrl(String(n.url || ''), baseUrl) || baseUrl,
          imageUrl: Utils.absoluteUrl(String(img || ''), baseUrl), publishedAt: String(n.datePublished || ''), hints: hints
        });
      });
    }
    return out;
  }

  /** Whole page as one item (detail pages). */
  function page(html, url) {
    var title = meta_(html, 'og:title') || Utils.stripHtml((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
    var main = (/<main\b[\s\S]*?<\/main>/i.exec(html) || /<article\b[\s\S]*?<\/article>/i.exec(html) || /<body\b[\s\S]*?<\/body>/i.exec(html) || [html])[0];
    var text = Utils.stripHtml(main);
    var desc = meta_(html, 'og:description') || meta_(html, 'description');
    var canonical = (/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(html) || [])[1];
    var pub = meta_(html, 'article:published_time');
    return {
      externalId: Utils.absoluteUrl(canonical || url, url) || url, title: title,
      text: (desc && text.indexOf(desc) < 0 ? desc + '\n' : '') + text, url: Utils.absoluteUrl(canonical || url, url) || url,
      imageUrl: Utils.absoluteUrl(meta_(html, 'og:image'), url), publishedAt: pub, hints: {}
    };
  }

  /**
   * HTML list extraction.
   * cfg.itemPattern : admin-defined regex with named groups (?<url>) (?<title>) (?<image>) (?<text>) (?<date>)
   * cfg.linkPattern : regex matched against hrefs to discover detail pages to follow
   */
  function html(htmlText, cfg, baseUrl) {
    cfg = cfg || {};
    var src = String(htmlText || '').substring(0, 2000000);
    var items = cfg.useJsonLd === false ? [] : jsonLd(src, baseUrl);
    var links = [];
    if (cfg.itemPattern) {
      var rx = new RegExp(cfg.itemPattern, 'gi'), m, guard = 0;
      while ((m = rx.exec(src)) && guard++ < 500) {
        if (m.index === rx.lastIndex) rx.lastIndex++;
        var g = m.groups || {};
        var url = Utils.absoluteUrl(g.url || '', baseUrl);
        var title = Utils.stripHtml(g.title || '');
        if (!title) continue;
        items.push({ externalId: url || Utils.sha256(title), title: title, text: Utils.stripHtml(g.text || ''),
          url: url || baseUrl, imageUrl: Utils.absoluteUrl(g.image || '', baseUrl), publishedAt: g.date || '', hints: {} });
      }
    }
    if (cfg.linkPattern) {
      var lrx = new RegExp(cfg.linkPattern, 'i');
      var arx = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>/gi, a, seen = {};
      while ((a = arx.exec(src)) && links.length < 200) {
        var abs = Utils.absoluteUrl(a[1], baseUrl);
        if (abs && lrx.test(abs) && !seen[abs]) { seen[abs] = true; links.push(abs); }
      }
    }
    if (!items.length && !links.length && cfg.pageAsItem !== false) items.push(page(src, baseUrl));
    return { items: items, links: links };
  }

  /** Discovery helpers for the feasibility probe. */
  function discover(htmlText, baseUrl) {
    var feeds = [], rx = /<link[^>]+type=["']application\/(rss|atom)\+xml["'][^>]*>/gi, m;
    while ((m = rx.exec(htmlText))) {
      var href = (/href=["']([^"']+)["']/i.exec(m[0]) || [])[1];
      if (href) feeds.push(Utils.absoluteUrl(href, baseUrl));
    }
    var promoLinks = [], arx = /<a\b[^>]*href=["']([^"'#]+)["']/gi, a, seen = {};
    while ((a = arx.exec(htmlText)) && promoLinks.length < 30) {
      var abs = Utils.absoluteUrl(a[1], baseUrl);
      if (abs && /promo|offer|deal|cashback|diskon/i.test(abs) && !seen[abs]) { seen[abs] = true; promoLinks.push(abs); }
    }
    var text = Utils.stripHtml(htmlText);
    return {
      feeds: feeds, promoLinks: promoLinks, jsonLdCount: jsonLd(htmlText, baseUrl).length,
      hasOg: !!meta_(htmlText, 'og:title'), textLength: text.length,
      likelyClientRendered: text.length < 400 && /<script[^>]+src=/i.test(htmlText)
    };
  }

  function gmail(messages) {
    return messages.map(function (m) {
      return {
        externalId: m.id, title: Utils.sanitize(m.subject, 300), text: Utils.truncate(Utils.stripHtml(m.html || m.plain || ''), 20000),
        url: 'https://mail.google.com/mail/u/0/#all/' + m.id, imageUrl: firstImg_(m.html || '', 'https://mail.google.com/'),
        publishedAt: m.date, hints: { from: m.from }
      };
    });
  }

  return { rss: rss, json: json, html: html, page: page, jsonLd: jsonLd, discover: discover, gmail: gmail, getPath: getPath };
})();

// =====================================================================
var RuleExtractor = (function () {
  var MONTH_RX = '(januari|februari|pebruari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|' +
    'january|february|march|may|june|july|august|october|december|jan|feb|mar|apr|jun|jul|agu|agt|agst|aug|sept|sep|okt|oct|nov|nop|des|dec)\\.?';
  var SEP = '\\s*(?:-|–|—|s\\.?\\s?\\/?\\s?d\\.?|sampai(?:\\s+dengan)?|hingga|until|to)\\s*';
  var AMT = 'rp\\.?\\s*(\\d{1,3}(?:[.,]\\d{3})+|\\d+(?:[.,]\\d+)?)\\s*(rb|ribu|k|jt|juta)?';
  var DAYS = ['senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu', 'minggu'];
  var DAY_LABEL = { senin: 'Senin', selasa: 'Selasa', rabu: 'Rabu', kamis: 'Kamis', jumat: 'Jumat', sabtu: 'Sabtu', minggu: 'Minggu' };

  var PAYMENT_RULES = [
    ['CREDIT_CARD', /kartu kredit|credit card|cc\b|visa|mastercard|jcb|amex/],
    ['DEBIT_CARD', /kartu debit|debit card|debit\b|gpn/],
    ['EWALLET', /e-?wallet|dompet digital|\bdana\b|gopay|\bovo\b|shopeepay|linkaja|astrapay|i\.saku|sakuku/],
    ['QRIS', /qris/],
    ['VIRTUAL_ACCOUNT', /virtual account|\bva\b/],
    ['POINTS', /\bpoin\b|\bpoint(s)?\b|rewards?\b|miles\b/]
  ];
  var PLATFORM_RULES = [
    ['XXI_APP', /m\.?\s?tix|aplikasi cinema xxi|cinema xxi app|xxi app|aplikasi xxi|app cinema xxi/],
    ['TIX_ID', /tix\.?\s?id|tixid/],
    ['XXI_WEB', /21cineplex\.com|website cinema xxi|situs cinema xxi/],
    ['BOX_OFFICE', /box office|loket|langsung di bioskop|on-?site|kasir bioskop/]
  ];
  var TICKET_TYPES = [['IMAX', /imax/], ['The Premiere', /the premiere|premiere class/], ['4DX', /4dx/],
    ['ScreenX', /screen ?x/], ['Dolby Atmos', /dolby atmos/], ['Reguler', /reguler|regular|2d/]];

  function toNumber(numStr, suffix) {
    var s = String(numStr);
    var n;
    if (/^\d{1,3}([.,]\d{3})+$/.test(s)) n = Number(s.replace(/[.,]/g, ''));
    else n = parseFloat(s.replace(',', '.'));
    var sf = String(suffix || '').toLowerCase();
    if (sf === 'rb' || sf === 'ribu' || sf === 'k') n *= 1000;
    if (sf === 'jt' || sf === 'juta') n *= 1000000;
    return isNaN(n) ? null : Math.round(n);
  }

  function monthNum_(name) { return Utils.MONTHS[String(name).replace('.', '').toLowerCase()] || null; }

  function inferYear_(month, ref) {
    var refY = Number(Utils.fmt(ref, 'yyyy')), refM = Number(Utils.fmt(ref, 'M'));
    if (month < refM - 6) return refY + 1;
    if (month > refM + 6) return refY - 1;
    return refY;
  }

  /** Extract {startDate, endDate, evidence} from Indonesian / English text. */
  function dates(text, refDate) {
    var t = ' ' + String(text || '').toLowerCase().replace(/\s+/g, ' ') + ' ';
    var ref = refDate || new Date();
    var m, rx;
    // 1. 28 November 2026 - 5 Januari 2027  |  28 Nov - 5 Jan 2027
    rx = new RegExp('(\\d{1,2})\\s+' + MONTH_RX + '\\s*(\\d{4})?' + SEP + '(\\d{1,2})\\s+' + MONTH_RX + '\\s+(\\d{4})', 'i');
    if ((m = rx.exec(t))) {
      var m1 = monthNum_(m[2]), m2 = monthNum_(m[5]), y2 = +m[6];
      var y1 = m[3] ? +m[3] : (m1 > m2 ? y2 - 1 : y2);
      var r1 = { startDate: Utils.ymd(y1, m1, +m[1]), endDate: Utils.ymd(y2, m2, +m[4]), evidence: m[0].trim() };
      if (r1.startDate && r1.endDate) return r1;
    }
    // 2. 1 - 31 Desember 2026
    rx = new RegExp('(\\d{1,2})' + SEP + '(\\d{1,2})\\s+' + MONTH_RX + '\\s+(\\d{4})', 'i');
    if ((m = rx.exec(t))) {
      var mm = monthNum_(m[3]);
      var r2 = { startDate: Utils.ymd(+m[4], mm, +m[1]), endDate: Utils.ymd(+m[4], mm, +m[2]), evidence: m[0].trim() };
      if (r2.startDate && r2.endDate) return r2;
    }
    // 3. 01/12/2026 - 31/12/2026 (dd/mm/yyyy)
    rx = new RegExp('(\\d{1,2})[\\/.\\-](\\d{1,2})[\\/.\\-](\\d{4})' + SEP + '(\\d{1,2})[\\/.\\-](\\d{1,2})[\\/.\\-](\\d{4})');
    if ((m = rx.exec(t))) {
      var r3 = { startDate: Utils.ymd(+m[3], +m[2], +m[1]), endDate: Utils.ymd(+m[6], +m[5], +m[4]), evidence: m[0].trim() };
      if (r3.startDate && r3.endDate) return r3;
    }
    // 4. ISO range 2026-12-01 - 2026-12-31
    rx = new RegExp('(\\d{4})-(\\d{2})-(\\d{2})' + SEP + '(\\d{4})-(\\d{2})-(\\d{2})');
    if ((m = rx.exec(t))) {
      var r4 = { startDate: Utils.ymd(+m[1], +m[2], +m[3]), endDate: Utils.ymd(+m[4], +m[5], +m[6]), evidence: m[0].trim() };
      if (r4.startDate && r4.endDate) return r4;
    }
    // 5. range without year: 1 - 31 Desember
    rx = new RegExp('(\\d{1,2})' + SEP + '(\\d{1,2})\\s+' + MONTH_RX + '(?!\\s*\\d{4})', 'i');
    if ((m = rx.exec(t))) {
      var mo = monthNum_(m[3]), y = inferYear_(mo, ref);
      var r5 = { startDate: Utils.ymd(y, mo, +m[1]), endDate: Utils.ymd(y, mo, +m[2]), evidence: m[0].trim(), yearInferred: true };
      if (r5.startDate && r5.endDate) return r5;
    }
    // 6. "berlaku hingga / s.d. 31 Desember 2026" -> end only
    rx = new RegExp('(?:s\\.?\\s?\\/?\\s?d\\.?|sampai(?:\\s+dengan)?|hingga|until|valid (?:until|thru|through)|berakhir(?:\\s+pada)?|batas waktu)\\s*(?:tanggal\\s*|tgl\\.?\\s*)?(\\d{1,2})\\s+' + MONTH_RX + '\\s+(\\d{4})', 'i');
    if ((m = rx.exec(t))) {
      var r6 = { startDate: null, endDate: Utils.ymd(+m[3], monthNum_(m[2]), +m[1]), evidence: m[0].trim() };
      if (r6.endDate) return r6;
    }
    // 7. single-day: "hanya berlaku pada (tanggal) 12 Desember 2026" / "khusus tanggal ..."
    rx = new RegExp('(?:hanya berlaku(?:\\s+pada)?|khusus|only on)\\s*(?:tanggal\\s*|tgl\\.?\\s*)?(\\d{1,2})\\s+' + MONTH_RX + '\\s+(\\d{4})', 'i');
    if ((m = rx.exec(t))) {
      var d7 = Utils.ymd(+m[3], monthNum_(m[2]), +m[1]);
      if (d7) return { startDate: d7, endDate: d7, evidence: m[0].trim() };
    }
    // 8. "mulai 1 Desember 2026" -> start only
    rx = new RegExp('(?:mulai|starting|start from|berlaku mulai)\\s*(?:tanggal\\s*)?(\\d{1,2})\\s+' + MONTH_RX + '\\s+(\\d{4})', 'i');
    if ((m = rx.exec(t))) {
      var d8 = Utils.ymd(+m[3], monthNum_(m[2]), +m[1]);
      if (d8) return { startDate: d8, endDate: null, evidence: m[0].trim() };
    }
    return { startDate: null, endDate: null, evidence: null };
  }

  function firstAmount_(t, prefixRx) {
    var rx = new RegExp(prefixRx + '\\s*(?:hingga|s\\.?\\s?d\\.?|sampai|up to|sebesar|senilai|of|maks(?:imal)?\\.?)?\\s*' + AMT, 'i');
    var m = rx.exec(t);
    return m ? { value: toNumber(m[1], m[2]), evidence: m[0].trim() } : null;
  }

  function money(text) {
    var t = String(text || '').toLowerCase().replace(/\s+/g, ' ');
    var r = {}, ev = {}, m;
    var pct = /(?:diskon|discount|potongan|disc\.?|hemat|off|cashback)\s*(?:hingga|s\.?\s?d\.?|sampai|up to|sebesar)?\s*(\d{1,3}(?:[.,]\d+)?)\s*%/i.exec(t) ||
      /(\d{1,3}(?:[.,]\d+)?)\s*%\s*(?:off|diskon|discount|potongan|cashback)/i.exec(t);
    if (pct) {
      var pv = parseFloat(pct[1].replace(',', '.'));
      if (pv > 0 && pv <= 100) {
        if (/cashback/i.test(pct[0])) { r.cashbackPercent = pv; ev.cashbackPercent = pct[0]; }
        else { r.discountPercent = pv; ev.discountPercent = pct[0]; }
      }
    }
    var cb = firstAmount_(t, '(?:cashback|kembali(?:an)?\\s*(?:dana|saldo)?|bonus saldo)');
    if (cb) { r.cashbackAmount = cb.value; ev.cashbackAmount = cb.evidence; }
    var da = firstAmount_(t, '(?:diskon|discount|potongan(?:\\s+harga)?|hemat|off)');
    if (da) { r.discountAmount = da.value; ev.discountAmount = da.evidence; }
    var mt = firstAmount_(t, '(?:min(?:\\.|imal|imum)?\\.?\\s*(?:transaksi|trx|pembelian|belanja|pembayaran|transaction|purchase|spending)|min\\.?\\s*trx)');
    if (mt) { r.minTransaction = mt.value; ev.minTransaction = mt.evidence; }
    var mx = firstAmount_(t, '(?:maks(?:\\.|imal|imum)?|max(?:\\.|imum)?)\\.?\\s*(?:diskon|potongan|cashback|discount|benefit)?');
    if (!mx) {
      m = new RegExp('\\d{1,3}\\s*%\\s*(?:hingga|s\\.?\\s?d\\.?|up to|sampai|maks\\.?)\\s*' + AMT, 'i').exec(t);
      if (m) mx = { value: toNumber(m[1], m[2]), evidence: m[0] };
    }
    if (mx) { r.maxDiscount = mx.value; ev.maxDiscount = mx.evidence; }
    // a "discount amount" that is really the cap of a % discount
    if (r.discountAmount && r.maxDiscount && r.discountAmount === r.maxDiscount && r.discountPercent) delete r.discountAmount;
    if (r.cashbackAmount && r.maxDiscount && r.cashbackAmount === r.maxDiscount && r.cashbackPercent) delete r.cashbackAmount;
    return { values: r, evidence: ev };
  }

  function promoCode(text) {
    var rx = /(?:(?:gunakan|masukkan|input|pakai)\s*kode(?:\s*(?:promo|voucher|kupon))?|kode\s*(?:promo|voucher|kupon)?|promo\s*code|voucher\s*code)\s*[:：\-]?\s*["“'‘]?([A-Za-z0-9]{4,20})\b/gi, m;
    var BAD = /^(PROMO|VOUCHER|BERIKUT|TERSEBUT|BERLAKU|DISKON|YANG|UNTUK|AKAN|INI)$/i;
    while ((m = rx.exec(String(text || '')))) {
      var code = m[1];
      if (code === code.toUpperCase() && /[A-Z]/.test(code) && !BAD.test(code)) return { value: code, evidence: m[0].trim() };
      rx.lastIndex = m.index + 1; // retry from the next position (e.g. 'kode promo: CODE')
    }
    return null;
  }

  function days(text) {
    var t = String(text || '').toLowerCase().replace(/jum'at/g, 'jumat');
    if (/setiap hari|tiap hari|every ?day|7 hari/.test(t)) return DAYS.map(function (d) { return DAY_LABEL[d]; });
    var out = [];
    if (/weekdays?|hari kerja/.test(t)) out = out.concat(['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat']);
    if (/weekends?|akhir pekan|sabtu\s*(?:-|dan|&|,)\s*minggu/.test(t)) out = out.concat(['Sabtu', 'Minggu']);
    var dn = '(senin|selasa|rabu|kamis|jumat|sabtu|minggu)';
    var rx = new RegExp('(?:setiap|tiap|khusus|hanya|every|berlaku(?:\\s+(?:pada|di))?)\\s+(?:hari\\s+)?' + dn +
      '((?:\\s*(?:,|dan|&|-|s\\.?d\\.?|sampai|hingga)\\s*' + dn + ')*)', 'g'), m;
    while ((m = rx.exec(t))) {
      var seq = (m[1] + m[2]).split(/\s*(,|dan|&|-|s\.?d\.?|sampai|hingga)\s*/).filter(Boolean);
      for (var i = 0; i < seq.length; i++) {
        var tok = seq[i];
        if (DAYS.indexOf(tok) >= 0) {
          var isRange = /^(-|s\.?d\.?|sampai|hingga)$/.test(seq[i + 1] || '') && DAYS.indexOf(seq[i + 2]) >= 0;
          if (isRange) {
            var a = DAYS.indexOf(tok), b = DAYS.indexOf(seq[i + 2]);
            for (var k = a; k <= b; k++) out.push(DAY_LABEL[DAYS[k]]);
            i += 2;
          } else out.push(DAY_LABEL[tok]);
        }
      }
    }
    return Utils.uniq(out);
  }

  function hours(text) {
    var m = /(\d{1,2})[.:](\d{2})\s*(?:-|–|s\.?\s?d\.?|hingga|sampai)\s*(\d{1,2})[.:](\d{2})\s*(wib|wita|wit)?/i.exec(String(text || ''));
    if (!m || +m[1] > 24 || +m[3] > 24) return null;
    var p = function (h, mm) { return (h.length < 2 ? '0' + h : h) + ':' + mm; };
    return p(m[1], m[2]) + '–' + p(m[3], m[4]) + (m[5] ? ' ' + m[5].toUpperCase() : '');
  }

  function section_(text, startRx, maxLen) {
    var s = String(text || '');
    var m = startRx.exec(s);
    if (!m) return null;
    var rest = s.substring(m.index + m[0].length);
    var stop = /\n\s*(?:cara\s+(?:mendapatkan|menggunakan|redeem|klaim|ikut|penukaran)|mekanisme|how to|syarat\s*(?:&|dan)\s*ketentuan|s\s*&\s*k|terms|periode promo|lokasi)\b/i.exec(rest);
    var out = (stop ? rest.substring(0, stop.index) : rest).trim();
    return out ? Utils.truncate(out, maxLen) : null;
  }

  function dictMatch_(normText, entries) {
    // entries: [{id, keys:[normalized phrases]}]
    var hits = [];
    entries.forEach(function (e) {
      var count = 0;
      e.keys.forEach(function (k) {
        if (!k || k.length < 2) return;
        var rx = new RegExp('(^| )' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( |$)', 'g');
        var mm = normText.match(rx);
        if (mm) count += mm.length;
      });
      if (count) hits.push({ id: e.id, count: count, entry: e });
    });
    return hits.sort(function (a, b) { return b.count - a.count; });
  }

  /**
   * Extract promo fields from a RawItem.
   * ctx = { partners:[MASTER_PARTNER], outlets:[MASTER_OUTLET], source:SOURCE_CONFIG, refDate:Date }
   */
  function extract(item, ctx) {
    ctx = ctx || {};
    var full = [item.title, item.text].filter(Boolean).join('\n');
    var lower = full.toLowerCase();
    var norm = Utils.normalizeText(full);
    var f = {}, evidence = {};

    f.title = Utils.sanitize(item.title, 300);
    var terms = section_(full, /(syarat\s*(?:&|dan)\s*ketentuan|s\s*&\s*k|syarat ketentuan|terms\s*(?:&|and)\s*conditions|t\s*&\s*c)\s*(?:berlaku)?\s*[:\n]/i, 4000);
    var mech = section_(full, /(cara\s+(?:mendapatkan|menggunakan|redeem|klaim|ikut|penukaran)(?:\s+promo)?|mekanisme(?:\s+promo)?|how to (?:redeem|get|use))\s*[:\n]?/i, 3000);
    f.terms = terms; f.mechanism = mech;
    var body = String(item.text || '');
    var cut = body.search(/syarat\s*(?:&|dan)\s*ketentuan|s\s*&\s*k\b|cara\s+(?:mendapatkan|menggunakan)|mekanisme/i);
    f.description = Utils.truncate((cut > 0 ? body.substring(0, cut) : body).replace(/\s+/g, ' ').trim(), 600) || null;

    var hints = item.hints || {};
    var d = dates(full, ctx.refDate);
    f.startDate = (hints.startDate && Utils.isValidYmd(hints.startDate)) ? hints.startDate : d.startDate;
    f.endDate = (hints.endDate && Utils.isValidYmd(hints.endDate)) ? hints.endDate : d.endDate;
    if (d.evidence) evidence.period = d.evidence;
    if (d.yearInferred) evidence.yearInferred = true;

    var mo = money(full);
    Object.keys(mo.values).forEach(function (k) { f[k] = mo.values[k]; evidence[k] = mo.evidence[k]; });
    var code = hints.promoCode ? { value: hints.promoCode, evidence: 'structured' } : promoCode(full);
    if (code) { f.promoCode = code.value; evidence.promoCode = code.evidence; }
    f.applicableDays = days(full);
    f.applicableHours = hours(full);
    f.b1g1 = /buy\s*1\s*get\s*1|beli\s*1\s*(?:gratis|dapat|get)\s*1|b1g1|buy one get one|\b1\s*\+\s*1\b/i.test(lower);

    f.paymentMethods = PAYMENT_RULES.filter(function (r) { return r[1].test(lower); }).map(function (r) { return r[0]; });
    f.platforms = PLATFORM_RULES.filter(function (r) { return r[1].test(lower); }).map(function (r) { return r[0]; });
    f.ticketType = TICKET_TYPES.filter(function (r) { return r[1].test(lower); }).map(function (r) { return r[0]; }).join(', ') || null;
    var prod = /(popcorn[^.,;\n]{0,40}|combo[^.,;\n]{0,40}|paket[^.,;\n]{0,40}|minuman[^.,;\n]{0,30}|cafe xxi[^.,;\n]{0,30})/i.exec(full);
    f.productName = prod ? Utils.truncate(prod[1].trim(), 80) : null;

    // partner
    var partners = (ctx.partners || []).map(function (p) {
      return { id: p.partnerId, keys: [Utils.normalizeText(p.name)].concat((p.aliases || []).map(Utils.normalizeText)), p: p };
    });
    // Cinema XXI / platforms are the host, not the partner: prefer bank / e-wallet / merchant hits
    var ph = dictMatch_(norm, partners);
    var external = ph.filter(function (h) { return ['CINEMA', 'PLATFORM'].indexOf(h.entry.p.partnerType) < 0; });
    if (external.length) ph = external;
    if (ph.length) { f.partnerId = ph[0].id; f.partnerName = ph[0].entry.p.name; }
    else if (hints.partnerName) f.partnerName = Utils.sanitize(hints.partnerName, 120);
    if (!f.partnerId && ctx.source && ctx.source.partnerId) {
      var sp = (ctx.partners || []).filter(function (p) { return p.partnerId === ctx.source.partnerId; })[0];
      if (sp) { f.partnerId = sp.partnerId; f.partnerName = sp.name; evidence.partner = 'source-default'; }
    }
    if (f.partnerId) {
      var pobj = (ctx.partners || []).filter(function (p) { return p.partnerId === f.partnerId; })[0];
      if (pobj && pobj.defaultPaymentMethods && pobj.defaultPaymentMethods.length && !f.paymentMethods.length) {
        f.paymentMethods = pobj.defaultPaymentMethods.slice();
        evidence.paymentMethods = 'partner-default';
      }
    }
    if (ctx.source) {
      f.platforms = Utils.uniq(f.platforms.concat(ctx.source.defaultPlatforms || []));
      if (!f.paymentMethods.length && (ctx.source.defaultPaymentMethods || []).length) f.paymentMethods = ctx.source.defaultPaymentMethods.slice();
    }

    // outlets & regions -> scope
    var outletEntries = (ctx.outlets || []).map(function (o) {
      return { id: o.outletId, keys: [Utils.normalizeText(o.name)].concat((o.aliases || []).map(Utils.normalizeText)), o: o };
    });
    var oh = dictMatch_(norm, outletEntries);
    f.outlets = oh.map(function (h) { return h.id; });
    var regionSet = {};
    var hasRegionCue = /khusus|hanya (?:berlaku )?di|wilayah|area|kota|regional|berlaku di/i.test(lower);
    if (hasRegionCue) {
      (ctx.outlets || []).forEach(function (o) {
        [o.city, o.province, o.area].forEach(function (r) {
          if (!r) return;
          var k = Utils.normalizeText(r);
          if (k.length > 2 && new RegExp('(^| )' + k + '( |$)').test(norm)) regionSet[r] = true;
        });
      });
    }
    f.regions = Object.keys(regionSet);
    var national = /seluruh (?:bioskop|cinema|outlet|indonesia)|semua (?:bioskop|outlet|lokasi)|all (?:cinemas|outlets|locations)|nasional|nationwide|seluruh cinema xxi/i.test(lower);
    if (national) f.scope = SCOPE.NATIONAL;
    else if (f.outlets.length && /khusus|hanya|exclusive|eksklusif|berlaku di/i.test(lower)) f.scope = SCOPE.OUTLET;
    else if (f.regions.length) f.scope = SCOPE.REGIONAL;
    else f.scope = null;

    f.imageUrl = Utils.isHttpUrl(item.imageUrl) ? item.imageUrl : null;
    f.primarySourceUrl = Utils.isHttpUrl(item.url) ? item.url : null;
    var pub = Utils.parseIso(item.publishedAt);
    f.publishedDate = pub ? Utils.fmt(pub, APP.DATE_FMT) : null;
    f.categories = Classifier.classify(f, lower);
    return { fields: f, evidence: evidence, method: 'RULE' };
  }

  return { extract: extract, dates: dates, money: money, promoCode: promoCode, days: days, hours: hours, toNumber: toNumber };
})();

// =====================================================================
var Classifier = (function () {
  var RULES = [
    ['CINEMA_TICKET', /tiket|ticket|nonton|film|movie|bioskop|cinema/],
    ['FNB', /f\s?&\s?b|food|makanan|minuman|popcorn|cafe xxi|snack|beverage|kuliner|combo/],
    ['CASHBACK', /cashback|kembalian dana|bonus saldo/],
    ['DISCOUNT', /diskon|discount|potongan|hemat|\boff\b|harga spesial|special price/],
    ['BUNDLING', /bundling|bundle|paket|combo/],
    ['MEMBERSHIP', /member|membership|keanggotaan|poin|loyalty/],
    ['SPECIAL_EVENT', /premiere|gala|festival|special screening|nobar|nonton bareng|meet and greet|event|marathon/]
  ];

  /** Returns array of CATEGORIES keys (multi-label). */
  function classify(f, lowerText) {
    var t = lowerText || '';
    var out = [];
    RULES.forEach(function (r) { if (r[1].test(t)) out.push(r[0]); });
    if (f.b1g1) out.push('B1G1');
    if (f.cashbackAmount || f.cashbackPercent) out.push('CASHBACK');
    if (f.discountAmount || f.discountPercent) out.push('DISCOUNT');
    (f.paymentMethods || []).forEach(function (p) {
      if (p === 'CREDIT_CARD' || p === 'DEBIT_CARD' || p === 'EWALLET' || p === 'QRIS') out.push(p);
    });
    if (f.scope === SCOPE.OUTLET) out.push('OUTLET_EXCLUSIVE');
    if (f.scope === SCOPE.NATIONAL) out.push('NATIONAL');
    if (f.scope === SCOPE.REGIONAL) out.push('REGIONAL');
    return Utils.uniq(out).filter(function (k) { return CATEGORIES[k]; });
  }

  return { classify: classify };
})();
