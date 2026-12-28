import React from 'react';
import logoMark from '../assets/debugbridge-mark.svg';

interface BrandLogoProps {
  compact?: boolean;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ compact = false }) => {
  return (
    <div className="flex items-center gap-3 select-none">
      <div className="relative flex items-center justify-center">
        <img
          src={logoMark}
          alt="DebugBridge logo"
          className="h-8 w-8 rounded-[9px] ring-1 ring-white/20 shadow-violet-glow"
        />
      </div>
      {!compact && (
        <div className="flex flex-col">
          <span className="text-[15px] font-semibold tracking-tight text-[#F8FAFC] leading-none">
            DebugBridge
          </span>
          <span className="mt-1 text-[10px] font-medium uppercase tracking-[0.14em] text-[#A1AFC4] leading-none">
            Engineering OS
          </span>
        </div>
      )}
    </div>
  );
};
