import React from 'react';

function BrandSvg({ size = 16, strokeWidth = 1.6, className = '', children }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`zw-brand-icon ${className}`.trim()}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** 造物 Agent 图标（一帧画面与焦点圆点） */
export function BrandIconAgent({ size = 16, strokeWidth = 1.6, className = '' }) {
  return (
    <BrandSvg size={size} strokeWidth={strokeWidth} className={className}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="3" />
      <circle cx="16" cy="14" r="1.6" fill="currentColor" stroke="none" />
    </BrandSvg>
  );
}

/** 专家画布图标（三步骤拓扑连线） */
export function BrandIconExpert({ size = 16, strokeWidth = 1.6, className = '' }) {
  return (
    <BrandSvg size={size} strokeWidth={strokeWidth} className={className}>
      <rect x="3" y="4" width="6" height="5" rx="1.5" />
      <rect x="15" y="4" width="6" height="5" rx="1.5" />
      <rect x="9" y="15" width="6" height="5" rx="1.5" />
      <path d="M9 6.5h6M18 9v2.5a1 1 0 0 1-1 1h-4.5V15M6 9v2.5a1 1 0 0 0 1 1h4.5" />
    </BrandSvg>
  );
}

/** 无限画布图标（双层堆叠帧与标尺） */
export function BrandIconInfinite({ size = 16, strokeWidth = 1.6, className = '' }) {
  return (
    <BrandSvg size={size} strokeWidth={strokeWidth} className={className}>
      <rect x="3" y="7" width="11" height="8" rx="2" />
      <rect x="10" y="10" width="11" height="8" rx="2" />
      <path d="M6 4h6" />
    </BrandSvg>
  );
}
