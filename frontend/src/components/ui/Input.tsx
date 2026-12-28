import React from 'react';
import { type LucideIcon } from 'lucide-react';

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  icon?: LucideIcon;
  shortcut?: string;
  surface?: 'glass' | 'solid';
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ icon: Icon, shortcut, surface = 'glass', className = '', ...rest }, ref) => {
    return (
      <div className="relative w-full">
        {Icon && (
          <Icon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
        )}
        <input
          ref={ref}
          className={[
            'w-full rounded-xl py-2 text-sm text-[#F8FAFC] placeholder:text-[#718096] transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40 focus:border-[#8B5CF6]/70',
            surface === 'solid'
              ? 'bg-[#11182A] border border-white/[0.12]'
              : 'bg-white/[0.06] border border-white/[0.12] hover:border-white/[0.18]',
            Icon ? 'pl-9' : 'pl-3.5',
            shortcut ? 'pr-12' : 'pr-3.5',
            className,
          ].join(' ')}
          {...rest}
        />
        {shortcut && (
          <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded-md border border-white/[0.12] bg-[#151E33] px-1.5 py-0.5 text-[10px] font-medium text-[#A1AFC4] sm:inline-block">
            {shortcut}
          </kbd>
        )}
      </div>
    );
  }
);

Input.displayName = 'Input';
