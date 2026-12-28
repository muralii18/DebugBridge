import React from 'react';

export type BadgeTone = 'neutral' | 'violet' | 'blue' | 'cyan' | 'success' | 'warning' | 'error';

interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  dot?: boolean;
  children: React.ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-white/[0.06] text-[#A1AFC4] border-white/[0.12]',
  violet: 'bg-[#8B5CF6]/15 text-[#C4B5FD] border-[#8B5CF6]/35',
  blue: 'bg-[#3B82F6]/15 text-[#93C5FD] border-[#3B82F6]/35',
  cyan: 'bg-[#22D3EE]/15 text-[#67E8F9] border-[#22D3EE]/35',
  success: 'bg-[#34D399]/15 text-[#34D399] border-[#34D399]/30',
  warning: 'bg-[#FBBF24]/15 text-[#FBBF24] border-[#FBBF24]/30',
  error: 'bg-[#F87171]/15 text-[#F87171] border-[#F87171]/30',
};

const DOT_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-[#A1AFC4]',
  violet: 'bg-[#8B5CF6]',
  blue: 'bg-[#3B82F6]',
  cyan: 'bg-[#22D3EE]',
  success: 'bg-[#34D399]',
  warning: 'bg-[#FBBF24]',
  error: 'bg-[#F87171]',
};

export const Badge: React.FC<BadgeProps> = ({
  tone = 'neutral',
  dot = false,
  children,
  className = '',
  ...rest
}) => {
  return (
    <span
      {...rest}
      className={[
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-tight',
        TONE_CLASSES[tone],
        className,
      ].join(' ')}
    >
      {dot && <span className={['h-1.5 w-1.5 rounded-full', DOT_CLASSES[tone]].join(' ')} />}
      {children}
    </span>
  );
};

export const SampleDataBadge: React.FC<{ label?: string }> = ({ label = 'Sample Data' }) => (
  <Badge tone="violet" dot>
    {label}
  </Badge>
);
