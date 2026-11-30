import React, { useId } from 'react';

/**
 * 造物 ZaoWu 全局唯一品牌标志：方向 B「开物 (Opening)」
 * 字标为全矢量字体轮廓转曲（Noto Serif CJK SC + Inter 400），零硬编码色值，全走 design tokens。
 */
const ZAOWU_SERIF_B_PATH =
  'M83 -819 74 -813C119 -751 161 -662 168 -583C282 -488 391 -725 83 -819ZM160 -104C121 -84 70 -55 31 -37L110 83C118 78 122 71 120 61C148 10 189 -48 208 -78C218 -95 230 -97 244 -79C326 26 411 67 619 67C709 67 821 67 893 67C899 21 925 -23 972 -32V-45C861 -38 767 -37 657 -37C458 -37 345 -51 269 -106V-409C297 -414 312 -421 320 -431L201 -527L145 -453H32L38 -424H160ZM552 -785 402 -831C388 -723 357 -611 319 -536L333 -529C378 -560 418 -602 452 -652H571V-504H303L311 -475H945C959 -475 971 -480 973 -491C931 -529 859 -585 859 -585L797 -504H688V-652H917C932 -652 942 -657 944 -668C903 -706 833 -760 833 -760L772 -681H688V-808C715 -813 723 -823 725 -837L571 -850V-681H471C487 -707 501 -735 514 -765C536 -765 549 -773 552 -785ZM510 -109V-149H758V-82H778C817 -82 873 -105 874 -114V-334C894 -338 908 -347 914 -354L802 -439L749 -381H516L396 -428V-75H413C459 -75 510 -99 510 -109ZM758 -352V-177H510V-352Z M1068 -309 1118 -177C1129 -181 1139 -191 1144 -204L1238 -255V88H1261C1302 88 1347 66 1347 56V-318C1401 -350 1445 -378 1480 -401L1477 -413L1347 -378V-579H1453C1430 -527 1403 -481 1375 -443L1386 -434C1460 -481 1522 -544 1571 -626H1601C1574 -471 1495 -305 1382 -188L1391 -177C1551 -283 1661 -448 1712 -626H1736C1708 -387 1610 -151 1415 14L1424 25C1685 -119 1808 -361 1856 -626H1864C1852 -305 1829 -102 1787 -65C1774 -55 1765 -51 1745 -51C1718 -51 1644 -56 1594 -61L1593 -47C1642 -37 1684 -21 1703 -2C1719 14 1725 43 1725 80C1792 80 1837 64 1876 26C1937 -35 1964 -229 1977 -606C2000 -609 2015 -616 2022 -625L1916 -719L1853 -654H1587C1609 -693 1628 -737 1644 -784C1667 -784 1679 -792 1684 -805L1531 -850C1519 -769 1498 -690 1470 -620C1440 -653 1403 -689 1403 -689L1353 -608H1347V-807C1375 -811 1382 -821 1384 -835L1238 -850V-756L1113 -779C1111 -656 1095 -521 1069 -423L1083 -416C1119 -460 1148 -516 1171 -579H1238V-349C1164 -330 1102 -316 1068 -309ZM1238 -737V-608H1182C1194 -647 1205 -688 1214 -730C1224 -730 1232 -733 1238 -737Z';

const ZAOWU_EN_UP_PATH =
  'M44 0V-70L400 -557Q422 -588 447 -619Q471 -650 496 -680L506 -650Q464 -648 421 -648Q378 -648 335 -648H51V-728H574V-657L225 -180Q201 -146 175 -113Q149 -80 122 -47L112 -78Q154 -79 196 -80Q238 -80 280 -80H578V0Z M757 0 1023 -728H1127L1393 0H1298L1144 -435Q1129 -477 1111 -535Q1092 -593 1064 -684H1086Q1058 -592 1039 -534Q1020 -476 1006 -435L852 0ZM893 -204V-283H1257V-204Z M1908 11Q1813 11 1739 -36Q1665 -83 1623 -167Q1580 -252 1580 -363Q1580 -476 1623 -560Q1665 -644 1739 -691Q1813 -738 1908 -738Q2003 -738 2077 -691Q2150 -644 2192 -560Q2235 -476 2235 -363Q2235 -252 2192 -167Q2150 -83 2077 -36Q2003 11 1908 11ZM1908 -73Q1973 -73 2027 -106Q2081 -140 2113 -205Q2146 -270 2146 -363Q2146 -458 2113 -523Q2081 -588 2027 -621Q1973 -655 1908 -655Q1842 -655 1788 -621Q1734 -587 1702 -522Q1669 -457 1669 -363Q1669 -270 1702 -205Q1734 -140 1788 -107Q1842 -73 1908 -73Z M2620 0 2422 -728H2514L2630 -277Q2639 -242 2648 -206Q2656 -170 2664 -133Q2672 -97 2679 -60H2668Q2675 -97 2683 -133Q2691 -170 2699 -206Q2708 -242 2717 -277L2836 -728H2940L3058 -277Q3067 -242 3076 -206Q3085 -170 3093 -133Q3101 -97 3108 -60H3096Q3103 -97 3111 -133Q3119 -170 3128 -206Q3137 -242 3145 -277L3262 -728H3354L3155 0H3050L2923 -465Q2911 -512 2900 -563Q2889 -614 2878 -672H2897Q2887 -615 2876 -565Q2866 -515 2852 -465L2726 0Z M3852 12Q3766 12 3702 -22Q3638 -56 3603 -114Q3568 -173 3568 -247V-728H3658V-254Q3658 -202 3681 -160Q3705 -119 3748 -96Q3791 -72 3852 -72Q3912 -72 3955 -96Q3999 -119 4022 -160Q4045 -202 4045 -254V-728H4135V-247Q4135 -173 4100 -114Q4065 -56 4001 -22Q3937 12 3852 12Z';

function KaifuGlyph() {
  return (
    <g fill="currentColor">
      <rect x="16" y="26" width="28" height="60" rx="7" />
      <rect x="52" y="14" width="32" height="60" rx="7" />
    </g>
  );
}

/** 纯单色「开物」图形标 */
export function BrandMark({ size = 18, className = '' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      className={className}
      role="img"
      aria-label="造物"
    >
      <KaifuGlyph />
    </svg>
  );
}

/** 应用图标瓷砖版（侧栏 30px / Hero 52px / 设置与关于页使用） */
export function BrandTile({ size = 30, variant = 'tile', className = '' }) {
  const gradId = useId().replace(/:/g, '');
  const isWin = variant === 'win';
  const scale = isWin ? 0.54 : size <= 24 ? 0.74 : 0.58;
  const offset = isWin ? 23 : (100 - 100 * scale) / 2;
  const rx = isWin ? 12 : size <= 24 ? 22 : 26;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      className={`zw-brand-tile ${className}`.trim()}
      role="img"
      aria-label="造物 ZaoWu"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--tile-bg-a)" />
          <stop offset="1" stopColor="var(--tile-bg-b)" />
        </linearGradient>
      </defs>
      <rect
        x={isWin ? 4 : 0}
        y={isWin ? 4 : 0}
        width={isWin ? 92 : 100}
        height={isWin ? 92 : 100}
        rx={rx}
        fill={`url(#${gradId})`}
      />
      <g transform={`translate(${offset} ${offset}) scale(${scale})`} className="u-ctile">
        <KaifuGlyph />
      </g>
    </svg>
  );
}

/** 宋体转曲「造物」+ Inter「ZaoWu」组合标 */
export function BrandLockup({ height = 24, showMark = true, showEn = true, className = '' }) {
  const zhGap = 0.34;
  const ks = (height * 0.62) / 880;
  const zx = showMark ? height * (1 + zhGap) : 0;
  const zw = 2040 * ks;
  const es = (height * 0.235) / 727;
  const ex = zx + zw + height * 0.3;
  const ew = 4211.9 * es;
  const width = showEn ? ex + ew : zx + zw;
  const baseY = height * 0.8;

  return (
    <svg
      width={Math.ceil(width)}
      height={height}
      viewBox={`0 0 ${width.toFixed(1)} ${height}`}
      className={className}
      role="img"
      aria-label="造物 ZaoWu"
    >
      {showMark && (
        <g transform={`scale(${height / 100})`}>
          <KaifuGlyph />
        </g>
      )}
      <path
        fill="currentColor"
        transform={`translate(${zx.toFixed(2)} ${baseY.toFixed(2)}) scale(${ks.toFixed(5)})`}
        d={ZAOWU_SERIF_B_PATH}
      />
      {showEn && (
        <path
          fill="currentColor"
          fillOpacity="0.55"
          transform={`translate(${ex.toFixed(2)} ${baseY.toFixed(2)}) scale(${es.toFixed(5)})`}
          d={ZAOWU_EN_UP_PATH}
        />
      )}
    </svg>
  );
}

/** 侧栏顶部与关于页纯字标快捷组件 */
export function BrandWordmark({ height = 22, className = '' }) {
  return <BrandLockup height={height} showMark={false} showEn className={className} />;
}

export const BRAND_META = {
  key: 'b',
  name: '开物',
  en: 'Opening',
  tagline: '两块错落的画布，中间是一道照见对话的光。',
};
