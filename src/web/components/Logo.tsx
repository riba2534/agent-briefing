import { useId } from 'react';

/**
 * 品牌记号：色板底上一张白纸（方案），右下角一枚墨色对勾（你拍板）。
 * 颜色写死成十六进制，和 public/favicon.svg 保持一致。
 */
export function LogoMark({ className = 'logo-mark' }: { className?: string }) {
  const id = useId();
  const grad = `${id}-plate`;
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={grad} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#B4C4F2" />
          <stop offset="1" stopColor="#B9B2EE" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${grad})`} />
      <rect x="7.5" y="6" width="15" height="19" rx="3.4" fill="#fff" />
      <path d="M11 11.5h8M11 15h5" stroke="#262E48" strokeOpacity=".5" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="22.5" cy="22.5" r="6" fill="#262E48" stroke="#fff" strokeWidth="1.6" />
      <path d="M20 22.6l1.7 1.7 3.1-3.3" fill="none" stroke="#fff" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
