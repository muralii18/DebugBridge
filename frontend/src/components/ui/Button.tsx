import React from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'subtle';
export type ButtonSize = 'sm' | 'md';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[#8B5CF6] text-[#F8FAFC] border border-[#8B5CF6]/80 hover:bg-[#7C3AED] shadow-violet-glow',
  secondary:
    'bg-white/[0.06] text-[#F8FAFC] border border-white/[0.12] hover:bg-white/[0.1] hover:border-white/[0.2]',
  subtle:
    'bg-[#151E33] text-[#A1AFC4] border border-white/[0.12] hover:text-[#F8FAFC] hover:border-white/[0.2]',
  ghost:
    'bg-transparent text-[#A1AFC4] border border-transparent hover:bg-white/[0.06] hover:text-[#F8FAFC]',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'px-3 py-1.5 text-xs rounded-lg gap-1.5',
  md: 'px-4 py-2 text-sm rounded-xl gap-2',
};

export const Button: React.FC<ButtonProps> = ({
  variant = 'secondary',
  size = 'sm',
  className = '',
  type = 'button',
  children,
  ...rest
}) => {
  return (
    <button
      type={type}
      className={[
        'inline-flex items-center justify-center font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0B1020] disabled:opacity-50 disabled:pointer-events-none',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      ].join(' ')}
      {...rest}
    >
      {children}
    </button>
  );
};
