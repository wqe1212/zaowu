'use strict';
/**
 * ZaoWu Design Studio 工程级无损 Handoff 导出模块（PPTX / PDF PrintSpec / React+Tailwind / Vue 3）。
 */
const {
  normalizeTokens,
  tokensToCssVariables,
} = require('../../../shared/design-token-contract.cjs');

let __zwJSZip = null;
function loadJSZip() {
  if (!__zwJSZip) __zwJSZip = require('jszip');
  return __zwJSZip;
}

function safeId(raw, fallback = 'artifact') {
  const cleaned = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hexNoHash(hex, fallback = '2C6E69') {
  const m = String(hex || '').trim().match(/^#?([0-9a-fA-F]{6})$/);
  return m ? m[1].toUpperCase() : fallback;
}

function extractDocumentStructureFromHtml(html = '', meta = {}) {
  const src = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');
  const cleanText = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();

  const h1Match = src.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const heroTitle = cleanText(h1Match?.[1]) || String(meta.title || 'ZaoWu Design');

  const paragraphs = [];
  const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let pm;
  while ((pm = pRe.exec(src)) !== null && paragraphs.length < 16) {
    const t = cleanText(pm[1]);
    if (t && t.length >= 4) paragraphs.push(t);
  }
  const heroSubtitle = paragraphs[0] || String(meta.brief || '');

  const buttons = [];
  const btnRe = /<(?:button|a)\b[^>]*>([\s\S]*?)<\/(?:button|a)>/gi;
  let bm;
  while ((bm = btnRe.exec(src)) !== null && buttons.length < 8) {
    const t = cleanText(bm[1]);
    if (t && t.length >= 2 && t.length <= 28 && !buttons.includes(t)) buttons.push(t);
  }

  const sections = [];
  const secRe = /<(?:section|article)\b[^>]*>([\s\S]*?)<\/(?:section|article)>/gi;
  let sm;
  while ((sm = secRe.exec(src)) !== null && sections.length < 8) {
    const block = sm[1];
    const headM = block.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i);
    const secTitle = cleanText(headM?.[1]);
    const secBullets = [];
    const itemRe = /<(?:p|li|h3|h4)\b[^>]*>([\s\S]*?)<\/(?:p|li|h3|h4)>/gi;
    let im;
    while ((im = itemRe.exec(block)) !== null && secBullets.length < 4) {
      const txt = cleanText(im[1]);
      if (txt && txt.length >= 4 && txt !== secTitle && !secBullets.includes(txt)) {
        secBullets.push(txt.slice(0, 120));
      }
    }
    if (secTitle || secBullets.length > 0) {
      sections.push({
        title: secTitle || `核心模块 ${sections.length + 1}`,
        bullets: secBullets.length > 0 ? secBullets : [heroSubtitle || heroTitle],
      });
    }
  }

  if (sections.length === 0) {
    const headings = [];
    const hRe = /<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/gi;
    let hm;
    while ((hm = hRe.exec(src)) !== null && headings.length < 6) {
      const t = cleanText(hm[1]);
      if (t) headings.push(t);
    }
    if (headings.length > 0 || paragraphs.length > 1) {
      sections.push({
        title: headings[0] || '核心要点',
        bullets: (paragraphs.slice(1, 5).length > 0 ? paragraphs.slice(1, 5) : headings.slice(0, 4)).map((s) => s.slice(0, 120)),
      });
    }
  }

  return {
    heroTitle,
    heroSubtitle,
    buttons: buttons.length > 0 ? buttons : ['开始体验'],
    sections,
  };
}

/**
 * 构建真实可编辑的 OpenXML PPTX（基于 JSZip）。
 * 16:9 宽屏画布（12192000 x 6858000 EMU），从当前真实 HTML 提取页面结构生成可编辑幻灯片与色板页。
 */
async function buildRealPptxBuffer({ title, brief, designSystem, templateId, html = '' }) {
  const JSZip = loadJSZip();
  const zip = new JSZip();
  const tokens = normalizeTokens(designSystem?.tokens || {});
  const c = tokens.colors;
  const bgHex = hexNoHash(c.bg, 'F6F6F4');
  const surfaceHex = hexNoHash(c.surface, 'FFFFFF');
  const textHex = hexNoHash(c.text, '18181B');
  const mutedHex = hexNoHash(c.textMuted, '52525B');
  const primaryHex = hexNoHash(c.primary, '2C6E69');
  const accentHex = hexNoHash(c.accent, 'D9774F');
  const onPrimaryHex = hexNoHash(c.onPrimary, 'FFFFFF');

  const docStruct = extractDocumentStructureFromHtml(html, { title, brief });
  const deckSlides = [];
  if (String(html || '').trim().length >= 40) {
    deckSlides.push({
      layout: 'cover',
      kicker: `${designSystem?.name || 'DESIGN STUDIO'} · LIVE ARTIFACT`,
      title: docStruct.heroTitle,
      subtitle: docStruct.heroSubtitle,
      meta: `模板类型：${templateId || 'prototype'} · 交互动作：${docStruct.buttons.slice(0, 3).join(' / ')}`,
    });
    docStruct.sections.slice(0, 5).forEach((sec, idx) => {
      deckSlides.push({
        layout: 'bullets',
        kicker: `SECTION 0${idx + 1}`,
        title: sec.title,
        bullets: sec.bullets.slice(0, 4),
      });
    });
  } else {
    deckSlides.push({
      layout: 'cover',
      kicker: `${designSystem?.name || 'DESIGN STUDIO'} · DECK`,
      title: title || 'ZaoWu Design Deck',
      subtitle: brief || '',
      meta: `模板类型：${templateId || 'deck'}`,
    });
  }
  // 追加一页真实 Token 色板规范页，确保 PPTX 与设计系统无缝同步
  deckSlides.push({
    layout: 'tokens',
    kicker: 'DESIGN TOKENS · 色板规范',
    title: `${designSystem?.name || '品牌设计系统'} 核心色彩令牌`,
    swatches: [
      { label: '画布背景 bg', hex: c.bg },
      { label: '卡片表面 surface', hex: c.surface },
      { label: '主文本 text', hex: c.text },
      { label: '品牌主色 primary', hex: c.primary },
      { label: '辅助强调 accent', hex: c.accent },
      { label: '成功语义 success', hex: c.success },
    ],
    notes: `对应产物模板：${templateId}`,
  });

  const shapeRect = (id, name, x, y, cx, cy, fillHex, lineHex = null) => `
    <p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr>
        <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        <a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>
        ${lineHex ? `<a:ln w="12700"><a:solidFill><a:srgbClr val="${lineHex}"/></a:solidFill></a:ln>` : '<a:ln><a:noFill/></a:ln>'}
      </p:spPr>
    </p:sp>`;

  const shapeText = (id, name, x, y, cx, cy, text, { sizePt = 18, bold = false, color = textHex, align = 'l' } = {}) => `
    <p:sp>
      <p:nvSpPr><p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr>
        <a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        <a:noFill/>
      </p:spPr>
      <p:txBody>
        <a:bodyPr wrap="square" lIns="63500" tIns="38100" rIns="63500" bIns="38100"/>
        <a:lstStyle/>
        <a:p>
          <a:pPr algn="${align}"/>
          <a:r>
            <a:rPr lang="zh-CN" sz="${Math.round(sizePt * 100)}" b="${bold ? '1' : '0'}" dirty="0">
              <a:solidFill><a:srgbClr val="${color}"/></a:solidFill>
              <a:latin typeface="Microsoft YaHei"/>
              <a:ea typeface="Microsoft YaHei"/>
            </a:rPr>
            <a:t>${escapeXml(text)}</a:t>
          </a:r>
        </a:p>
      </p:txBody>
    </p:sp>`;

  const buildSlideXml = (slide, index) => {
    const shapes = [];
    let sid = 2;
    // 顶部细强调条
    shapes.push(shapeRect(sid++, 'AccentBar', 0, 0, 12192000, 114300, primaryHex));
    shapes.push(shapeRect(sid++, 'AccentDot', 0, 0, 2600000, 114300, accentHex));

    if (slide.layout === 'cover' || slide.layout === 'closing') {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 1400000, 9000000, 480000, slide.kicker, { sizePt: 14, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 1980000, 10200000, 1700000, slide.title, { sizePt: 40, bold: true, color: textHex }));
      shapes.push(shapeText(sid++, 'Subtitle', 762000, 3850000, 9600000, 900000, slide.subtitle || '', { sizePt: 18, color: mutedHex }));
      shapes.push(shapeText(sid++, 'Meta', 762000, 5600000, 9000000, 450000, slide.meta || '', { sizePt: 12, color: mutedHex }));
    } else if (slide.layout === 'metrics') {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 560000, 9000000, 420000, slide.kicker, { sizePt: 13, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 980000, 10600000, 820000, slide.title, { sizePt: 30, bold: true, color: textHex }));
      (slide.metrics || []).forEach((m, i) => {
        const x = 762000 + i * 3650000;
        shapes.push(shapeRect(sid++, `MetricCard${i}`, x, 2200000, 3360000, 2900000, surfaceHex, primaryHex));
        shapes.push(shapeText(sid++, `MetricLabel${i}`, x + 220000, 2480000, 2900000, 450000, m.label, { sizePt: 14, color: mutedHex }));
        shapes.push(shapeText(sid++, `MetricVal${i}`, x + 220000, 3020000, 2900000, 1000000, m.value, { sizePt: 44, bold: true, color: primaryHex }));
        shapes.push(shapeText(sid++, `MetricNote${i}`, x + 220000, 4120000, 2900000, 700000, m.note, { sizePt: 13, color: mutedHex }));
      });
    } else if (slide.layout === 'roadmap') {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 560000, 9000000, 420000, slide.kicker, { sizePt: 13, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 980000, 10600000, 820000, slide.title, { sizePt: 30, bold: true, color: textHex }));
      (slide.steps || []).forEach((st, i) => {
        const x = 762000 + i * 2720000;
        shapes.push(shapeRect(sid++, `StepCard${i}`, x, 2250000, 2480000, 3000000, surfaceHex, primaryHex));
        shapes.push(shapeRect(sid++, `StepTop${i}`, x, 2250000, 2480000, 95000, i % 2 === 0 ? primaryHex : accentHex));
        shapes.push(shapeText(sid++, `StepPhase${i}`, x + 160000, 2520000, 2160000, 400000, st.phase, { sizePt: 13, bold: true, color: accentHex }));
        shapes.push(shapeText(sid++, `StepLabel${i}`, x + 160000, 2960000, 2160000, 540000, st.label, { sizePt: 20, bold: true, color: textHex }));
        shapes.push(shapeText(sid++, `StepDesc${i}`, x + 160000, 3600000, 2160000, 1300000, st.desc, { sizePt: 13, color: mutedHex }));
      });
    } else if (slide.layout === 'tokens') {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 560000, 9000000, 420000, slide.kicker, { sizePt: 13, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 980000, 10600000, 820000, slide.title, { sizePt: 28, bold: true, color: textHex }));
      (slide.swatches || []).forEach((sw, i) => {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const x = 762000 + col * 3650000;
        const y = 2150000 + row * 1850000;
        shapes.push(shapeRect(sid++, `Swatch${i}`, x, y, 3360000, 1050000, hexNoHash(sw.hex, primaryHex), textHex));
        shapes.push(shapeRect(sid++, `SwatchMetaBg${i}`, x, y + 1050000, 3360000, 580000, surfaceHex, primaryHex));
        shapes.push(shapeText(sid++, `SwatchMeta${i}`, x + 160000, y + 1120000, 3040000, 440000, `${sw.label}  ${sw.hex}`, { sizePt: 13, bold: true, color: textHex }));
      });
    } else {
      shapes.push(shapeText(sid++, 'Kicker', 762000, 560000, 9000000, 420000, slide.kicker, { sizePt: 13, bold: true, color: accentHex }));
      shapes.push(shapeText(sid++, 'Title', 762000, 980000, 10600000, 820000, slide.title, { sizePt: 30, bold: true, color: textHex }));
      (slide.bullets || []).forEach((b, i) => {
        const y = 2150000 + i * 1180000;
        shapes.push(shapeRect(sid++, `BulletBg${i}`, 762000, y, 10600000, 960000, surfaceHex, primaryHex));
        shapes.push(shapeRect(sid++, `BulletNoBg${i}`, 762000, y, 760000, 960000, i === 0 ? accentHex : primaryHex));
        shapes.push(shapeText(sid++, `BulletNo${i}`, 762000, y + 220000, 760000, 500000, `0${i + 1}`, { sizePt: 18, bold: true, color: onPrimaryHex, align: 'ctr' }));
        shapes.push(shapeText(sid++, `BulletText${i}`, 1720000, y + 220000, 9300000, 540000, b, { sizePt: 17, color: textHex }));
      });
    }

    // 页脚编号
    shapes.push(shapeText(sid++, 'Footer', 762000, 6320000, 8000000, 360000, `${designSystem?.name || 'ZaoWu Design Studio'}`, { sizePt: 10, color: mutedHex }));
    shapes.push(shapeText(sid++, 'PageNum', 10200000, 6320000, 1200000, 360000, `${index + 1} / ${deckSlides.length}`, { sizePt: 10, color: mutedHex, align: 'r' }));

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapes.join('\n')}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
  };

  const slideContentTypes = deckSlides.map((_, i) =>
    `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('\n  ');

  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>
  <Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>
  <Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  ${slideContentTypes}
</Types>`);

  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`);

  const nowIso = new Date().toISOString();
  zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(title || 'ZaoWu Design Deck')}</dc:title>
  <dc:creator>ZaoWu Design Studio</dc:creator>
  <dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>
</cp:coreProperties>`);

  zip.file('docProps/app.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>ZaoWu Design Studio</Application>
  <Slides>${deckSlides.length}</Slides>
</Properties>`);

  const sldIds = deckSlides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('\n    ');
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>
    ${sldIds}
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`);

  const slideRels = deckSlides.map((_, i) =>
    `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('\n  ');
  const nextBase = deckSlides.length + 2;
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  ${slideRels}
  <Relationship Id="rId${nextBase}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>
  <Relationship Id="rId${nextBase + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/>
  <Relationship Id="rId${nextBase + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  <Relationship Id="rId${nextBase + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>
</Relationships>`);

  zip.file('ppt/presProps.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`);
  zip.file('ppt/viewProps.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:viewPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`);
  zip.file('ppt/tableStyles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`);

  zip.file('ppt/theme/theme1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="ZaoWuTheme">
  <a:themeElements>
    <a:clrScheme name="ZaoWuColors">
      <a:dk1><a:srgbClr val="${textHex}"/></a:dk1>
      <a:lt1><a:srgbClr val="${surfaceHex}"/></a:lt1>
      <a:dk2><a:srgbClr val="${mutedHex}"/></a:dk2>
      <a:lt2><a:srgbClr val="${bgHex}"/></a:lt2>
      <a:accent1><a:srgbClr val="${primaryHex}"/></a:accent1>
      <a:accent2><a:srgbClr val="${accentHex}"/></a:accent2>
      <a:accent3><a:srgbClr val="2F8F62"/></a:accent3>
      <a:accent4><a:srgbClr val="B7801C"/></a:accent4>
      <a:accent5><a:srgbClr val="3E7FA6"/></a:accent5>
      <a:accent6><a:srgbClr val="7462B0"/></a:accent6>
      <a:hlink><a:srgbClr val="${primaryHex}"/></a:hlink>
      <a:folHlink><a:srgbClr val="${accentHex}"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="ZaoWuFonts">
      <a:majorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Microsoft YaHei"/></a:majorFont>
      <a:minorFont><a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Microsoft YaHei"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="ZaoWuFmt">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`);

  zip.file('ppt/slideMasters/slideMaster1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`);

  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`);

  zip.file('ppt/slideLayouts/slideLayout1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`);

  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`);

  deckSlides.forEach((sl, i) => {
    zip.file(`ppt/slides/slide${i + 1}.xml`, buildSlideXml(sl, i));
    zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`);
  });

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function buildPrintSpecHtml({ meta, tokens, designMd, html }) {
  const swatches = Object.entries(tokens.colors).map(([k, v]) => `
    <div style="border:1px solid #DDD;border-radius:8px;overflow:hidden;">
      <div style="height:56px;background:${v};"></div>
      <div style="padding:8px;font-size:12px;"><strong>${escapeHtml(k)}</strong><br/><code>${escapeHtml(v)}</code></div>
    </div>`).join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(meta.title)} · 打印级 PDF 设计规范包</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: "Inter", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif; color: #18181B; margin: 0; padding: 24px; line-height: 1.6; }
    h1, h2 { margin: 0 0 12px; }
    .page-break { page-break-before: always; margin-top: 32px; padding-top: 24px; border-top: 1px solid #E5E5E5; }
    .swatch-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 16px 0; }
    pre { background: #F5F5F3; padding: 14px; border-radius: 8px; overflow-x: auto; font-size: 12px; }
    @media print { .no-print { display: none; } body { padding: 0; } }
  </style>
</head>
<body>
  <div class="no-print" style="margin-bottom:16px;padding:10px 14px;background:#F0F0EE;border-radius:8px;">
    提示：在浏览器中按 Ctrl+P / Cmd+P 选择「另存为 PDF」即可输出标准打印级规范册。
  </div>
  <h1>${escapeHtml(meta.title)} · 品牌设计规范包</h1>
  <p>设计系统：<strong>${escapeHtml(meta.designSystemName)}</strong> · 模板：${escapeHtml(meta.templateId)} · 生成时间：${escapeHtml(new Date().toLocaleString('zh-CN'))}</p>
  <h2>一、色彩语义令牌</h2>
  <div class="swatch-grid">${swatches}</div>
  <h2>二、排版、间距与视频字幕规范</h2>
  <ul>
    <li>基准字号：${tokens.typography.baseSize}px / 字阶比例：${tokens.typography.scaleRatio} / 正文行高：${tokens.typography.lineHeightBody}</li>
    <li>圆角体系：sm=${tokens.radius.sm}px · md=${tokens.radius.md}px · lg=${tokens.radius.lg}px · xl=${tokens.radius.xl}px</li>
    <li>视频安全区：上 ${tokens.videoSpec.safeMarginTopPct}% / 下 ${tokens.videoSpec.safeMarginBottomPct}% / 左右 ${tokens.videoSpec.safeMarginSidePct}%</li>
    <li>字幕规范：${tokens.videoSpec.subtitleSizePx}px · 单行最多 ${tokens.videoSpec.maxCharsPerLine} 字</li>
  </ul>
  <div class="page-break">
    <h2>三、DESIGN.md 完整契约</h2>
    <pre>${escapeHtml(designMd)}</pre>
  </div>
  <div class="page-break">
    <h2>四、源码快照大小</h2>
    <p>内联活交互 HTML 总字节数：${Buffer.byteLength(html || '', 'utf8')} Bytes</p>
  </div>
</body>
</html>`;
}

function buildReactTailwindZip({ meta, tokens, designMd, html }) {
  const JSZip = loadJSZip();
  const zip = new JSZip();
  const compName = safeId(meta.id, 'ZaoWuArtifact').split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('') || 'ZaoWuArtifact';
  const cssVars = tokensToCssVariables(tokens, ':root');
  const docStruct = extractDocumentStructureFromHtml(html, meta);

  zip.file('tokens.css', `${cssVars}\n`);
  zip.file('tokens.json', JSON.stringify(tokens, null, 2));
  zip.file('DESIGN.md', designMd);
  zip.file('tailwind.config.js', `/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./**/*.{js,jsx,ts,tsx,html}'],
  theme: {
    extend: {
      colors: {
        brand: {
          bg: 'var(--zw-ds-bg)',
          surface: 'var(--zw-ds-surface)',
          text: 'var(--zw-ds-text)',
          primary: 'var(--zw-ds-primary)',
          accent: 'var(--zw-ds-accent)',
        },
      },
      borderRadius: {
        sm: '${tokens.radius.sm}px',
        md: '${tokens.radius.md}px',
        lg: '${tokens.radius.lg}px',
      },
    },
  },
  plugins: [],
};
`);
  zip.file(`${compName}.jsx`, `import React, { useState } from 'react';
import './tokens.css';

const SECTIONS = ${JSON.stringify(docStruct.sections, null, 2)};
const ACTIONS = ${JSON.stringify(docStruct.buttons, null, 2)};

/**
 * 由 ZaoWu Design Studio 从真实设计稿结构提取生成的 React + Tailwind 组件。
 * 标题：${meta.title}
 * 模板：${meta.templateId}
 */
export default function ${compName}({
  title = ${JSON.stringify(docStruct.heroTitle)},
  subtitle = ${JSON.stringify(docStruct.heroSubtitle)},
}) {
  const [activeIdx, setActiveIdx] = useState(0);
  return (
    <main className="min-h-screen bg-[var(--zw-ds-bg)] text-[var(--zw-ds-text)] p-6">
      <section className="mx-auto max-w-5xl rounded-lg border border-[var(--zw-ds-border)] bg-[var(--zw-ds-surface)] p-8">
        <span className="inline-flex rounded-full bg-[var(--zw-ds-surface-muted)] px-3 py-1 text-xs">
          ${meta.designSystemName}
        </span>
        <h1 className="mt-4 text-3xl font-semibold">{title}</h1>
        {subtitle && <p className="mt-3 text-[var(--zw-ds-text-muted)]">{subtitle}</p>}
        <div className="mt-6 flex flex-wrap gap-3">
          {ACTIONS.slice(0, 4).map((label, i) => (
            <button
              key={label + i}
              type="button"
              onClick={() => setActiveIdx(i % Math.max(1, SECTIONS.length))}
              className={i === 0
                ? 'rounded-md bg-[var(--zw-ds-primary)] px-5 py-2.5 text-[var(--zw-ds-on-primary)]'
                : 'rounded-md border border-[var(--zw-ds-border)] px-5 py-2.5'}
            >
              {label}
            </button>
          ))}
        </div>
      </section>
      {SECTIONS.length > 0 && (
        <section className="mx-auto mt-6 grid max-w-5xl gap-4 md:grid-cols-2">
          {SECTIONS.map((sec, idx) => (
            <article
              key={sec.title + idx}
              className={\`rounded-lg border p-6 \${idx === activeIdx ? 'border-[var(--zw-ds-accent)]' : 'border-[var(--zw-ds-border)]'} bg-[var(--zw-ds-surface)]\`}
            >
              <h2 className="text-lg font-semibold">{sec.title}</h2>
              <ul className="mt-3 space-y-2 text-sm text-[var(--zw-ds-text-muted)]">
                {(sec.bullets || []).map((b, bi) => <li key={bi}>{b}</li>)}
              </ul>
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
`);
  zip.file('preview.html', html);
  zip.file('README.md', `# ${meta.title} (React + Tailwind Handoff)\n\n包含：\n- \`${compName}.jsx\`（基于当前设计稿真实区块提取）\n- \`tailwind.config.js\`\n- \`tokens.css\` / \`tokens.json\`\n- \`DESIGN.md\`\n- \`preview.html\`（完整离线交互参考稿）\n`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function buildVue3Zip({ meta, tokens, designMd, html }) {
  const JSZip = loadJSZip();
  const zip = new JSZip();
  const cssVars = tokensToCssVariables(tokens, ':root');
  const docStruct = extractDocumentStructureFromHtml(html, meta);
  zip.file('tokens.css', `${cssVars}\n`);
  zip.file('tokens.json', JSON.stringify(tokens, null, 2));
  zip.file('DESIGN.md', designMd);
  zip.file('ZaoWuArtifact.vue', `<script setup>
import { ref } from 'vue';
defineProps({
  title: { type: String, default: ${JSON.stringify(docStruct.heroTitle)} },
  subtitle: { type: String, default: ${JSON.stringify(docStruct.heroSubtitle)} },
});
const sections = ${JSON.stringify(docStruct.sections, null, 2)};
const actions = ${JSON.stringify(docStruct.buttons.slice(0, 4), null, 2)};
const activeIdx = ref(0);
</script>

<template>
  <main class="zw-export-shell">
    <section class="zw-export-card">
      <span class="zw-export-pill">${escapeHtml(meta.designSystemName)}</span>
      <h1>{{ title }}</h1>
      <p v-if="subtitle">{{ subtitle }}</p>
      <div class="zw-export-actions">
        <button
          v-for="(label, idx) in actions"
          :key="label + idx"
          type="button"
          :class="idx === 0 ? 'zw-export-btn-primary' : 'zw-export-btn-ghost'"
          @click="activeIdx = idx % Math.max(1, sections.length)"
        >
          {{ label }}
        </button>
      </div>
    </section>
    <section v-if="sections.length" class="zw-export-grid">
      <article
        v-for="(sec, idx) in sections"
        :key="sec.title + idx"
        class="zw-export-card"
        :data-active="idx === activeIdx"
      >
        <h2>{{ sec.title }}</h2>
        <ul>
          <li v-for="(b, bi) in sec.bullets" :key="bi">{{ b }}</li>
        </ul>
      </article>
    </section>
  </main>
</template>

<style scoped>
@import './tokens.css';
.zw-export-shell { min-height: 100vh; background: var(--zw-ds-bg); color: var(--zw-ds-text); padding: 24px; }
.zw-export-card { max-width: 980px; margin: 0 auto; background: var(--zw-ds-surface); border: 1px solid var(--zw-ds-border); border-radius: var(--zw-ds-r-lg); padding: 28px; }
.zw-export-grid { max-width: 980px; margin: 20px auto 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
.zw-export-pill { display: inline-flex; padding: 4px 10px; border-radius: 999px; background: var(--zw-ds-surface-muted); font-size: 12px; }
.zw-export-actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 24px; }
.zw-export-btn-primary { background: var(--zw-ds-primary); color: var(--zw-ds-on-primary); border: none; border-radius: var(--zw-ds-r-md); padding: 10px 18px; }
.zw-export-btn-ghost { background: transparent; color: var(--zw-ds-text); border: 1px solid var(--zw-ds-border); border-radius: var(--zw-ds-r-md); padding: 10px 18px; }
</style>
`);
  zip.file('preview.html', html);
  zip.file('README.md', `# ${meta.title} (Vue 3 Handoff)\n\n包含：\n- \`ZaoWuArtifact.vue\`（基于当前设计稿真实区块提取）\n- \`tokens.css\` / \`tokens.json\`\n- \`DESIGN.md\`\n- \`preview.html\`\n`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = {
  extractDocumentStructureFromHtml,
  buildRealPptxBuffer,
  buildPrintSpecHtml,
  buildReactTailwindZip,
  buildVue3Zip,
};
