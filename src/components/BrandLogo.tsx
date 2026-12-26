import React from 'react';

interface BrandLogoProps {
  variant?: 'dark' | 'light';
  size?: 'sm' | 'md' | 'lg';
  showSubtitle?: boolean;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  variant = 'dark',
  size = 'md',
  showSubtitle = true
}) => {
  const iconSize = size === 'sm' ? 'h-9 w-9' : size === 'lg' ? 'h-14 w-14' : 'h-11 w-11';
  const titleSize =
    size === 'sm' ? 'text-lg' : size === 'lg' ? 'text-3xl' : 'text-xl';
  const subtitleSize = size === 'lg' ? 'text-xs' : 'text-[10px]';

  const titleColor = variant === 'dark' ? 'text-white' : 'text-navy-900';
  const subtitleColor = variant === 'dark' ? 'text-cyan-400' : 'text-cyan-700';

  return (
    <div className="flex items-center gap-3 select-none">
      <div
        className={`${iconSize} relative flex items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500/20 via-navy-800 to-purple-600/30 border border-cyan-400/40 shadow-lg shadow-cyan-500/10`}
      >
        <svg
          viewBox="0 0 64 64"
          className="w-3/4 h-3/4"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          {/* Brain left & right hemispheres with circuit nodes */}
          <path
            d="M31 12C24 12 19 16.5 19 22C15.5 23 13 26.5 13 30.5C13 34.5 15.5 38 19 39C19.5 45 24 50 31 50V12Z"
            stroke="#22d3ee"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M33 12C40 12 45 16.5 45 22C48.5 23 51 26.5 51 30.5C51 34.5 48.5 38 45 39C44.5 45 40 50 33 50V12Z"
            stroke="#a855f7"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Circuit traces */}
          <path d="M25 22H21M27 31H18M25 40H21" stroke="#67e8f9" strokeWidth="2" strokeLinecap="round" />
          <path d="M39 22H43M37 31H46M39 40H43" stroke="#c084fc" strokeWidth="2" strokeLinecap="round" />
          <circle cx="21" cy="22" r="2" fill="#22d3ee" />
          <circle cx="18" cy="31" r="2" fill="#22d3ee" />
          <circle cx="21" cy="40" r="2" fill="#22d3ee" />
          <circle cx="43" cy="22" r="2" fill="#a855f7" />
          <circle cx="46" cy="31" r="2" fill="#a855f7" />
          <circle cx="43" cy="40" r="2" fill="#a855f7" />
        </svg>
      </div>
      <div className="flex flex-col leading-tight">
        <span className={`${titleSize} font-extrabold tracking-tight ${titleColor}`}>
          MIND <span className="text-cyan-400">DECODE</span>
        </span>
        {showSubtitle && (
          <span className={`${subtitleSize} font-semibold tracking-[0.2em] uppercase ${subtitleColor}`}>
            CODE PREDICTION CHALLENGE
          </span>
        )}
      </div>
    </div>
  );
};
