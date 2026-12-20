'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DTCG_SCHEMA_VERSION,
  resolveDtcgTokens,
  validateDtcgTokens,
  toDtcgTokens,
  fromDtcgTokens,
  dtcgToCssVariables,
} = require('../shared/dtcg-tokens.cjs');

test('DTCG-01: 解析 W3C DTCG $value/$type 与多层别名引用，并拦截循环引用与缺失引用', () => {
  assert.ok(DTCG_SCHEMA_VERSION);
  const dtcg = {
    color: {
      primitive: {
        teal600: { $type: 'color', $value: '#2C6E69', $description: '造物青主色' },
        paper50: { $type: 'color', $value: '#F6F6F4' },
        ink900: { $type: 'color', $value: '#18181B' },
      },
      semantic: {
        primary: { $type: 'color', $value: '{color.primitive.teal600}' },
        bg: { $type: 'color', $value: '{color.primitive.paper50}' },
        text: { $type: 'color', $value: '{color.primitive.ink900}' },
      },
    },
    spacing: {
      md: { $type: 'dimension', $value: '16px' },
    },
  };

  const resolved = resolveDtcgTokens(dtcg);
  assert.equal(resolved.ok, true, `正常 DTCG 令牌应解析成功: ${(resolved.errors || []).join('; ')}`);
  assert.equal(resolved.flat['color.semantic.primary'].value, '#2C6E69');
  assert.equal(resolved.flat['color.semantic.bg'].value, '#F6F6F4');
  assert.equal(resolved.flat['spacing.md'].value, '16px');

  // 循环引用必须被拦截
  const circular = {
    color: {
      a: { $type: 'color', $value: '{color.b}' },
      b: { $type: 'color', $value: '{color.a}' },
    },
  };
  const circRes = resolveDtcgTokens(circular);
  assert.equal(circRes.ok, false);
  assert.equal(circRes.code, 'CIRCULAR_TOKEN_REF');

  // 缺失引用必须被拦截
  const broken = {
    color: {
      primary: { $type: 'color', $value: '{color.nonexistent}' },
    },
  };
  const brokenRes = validateDtcgTokens(broken);
  assert.equal(brokenRes.ok, false);
  assert.ok(brokenRes.errors.some((e) => e.includes('color.nonexistent')));
});

test('DTCG-02: 与造物既有扁平 Design Tokens 无损双向互转，并生成标准 CSS Variables', () => {
  const legacy = {
    colors: {
      bg: '#F6F6F4',
      surface: '#FFFFFF',
      text: '#18181B',
      textMuted: '#52525B',
      primary: '#2C6E69',
      onPrimary: '#FFFFFF',
      accent: '#D9774F',
      border: '#E2E2DE',
    },
    typography: {
      fontSans: 'Inter, sans-serif',
      baseSize: 14,
      scaleRatio: 1.25,
    },
    radius: { sm: 6, md: 10, lg: 16 },
    spacing: { unit: 4, cardPadding: 24, sectionGap: 48 },
  };

  const dtcg = toDtcgTokens(legacy);
  assert.equal(dtcg.color.primary.$type, 'color');
  assert.equal(dtcg.color.primary.$value, '#2C6E69');
  assert.equal(dtcg.radius.md.$type, 'dimension');
  assert.equal(dtcg.radius.md.$value, '10px');

  const roundTrip = fromDtcgTokens(dtcg);
  assert.equal(roundTrip.colors.primary, '#2C6E69');
  assert.equal(roundTrip.colors.bg, '#F6F6F4');
  assert.equal(roundTrip.radius.md, 10);
  assert.equal(roundTrip.typography.baseSize, 14);

  const css = dtcgToCssVariables(dtcg, { prefix: '--zw-dtcg', selector: ':root' });
  assert.match(css, /:root\s*\{/);
  assert.match(css, /--zw-dtcg-color-primary:\s*#2C6E69;/i);
  assert.match(css, /--zw-dtcg-radius-md:\s*10px;/);
});
