import React from 'react';
import { DESIGN_TOKENS } from '../../styles/tokens';

export type CardVariant = 'glass' | 'elevated' | 'solid' | 'secondary';

interface GlassCardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: CardVariant;
  interactive?: boolean;
  padding?: 'none' | 'sm' | 'md' | 'lg';
}

const PADDING_CLASSES: Record<NonNullable<GlassCardProps['padding']>, string> = {
  none: '',
  sm: 'p-4',
  md: 'p-5',
  lg: 'p-6',
};

/**
 * Reusable surface container supporting frosted glass, elevated glass,
 * and opaque dark surfaces for dense tabular data.
 */
export const GlassCard: React.FC<GlassCardProps> = ({
  variant = 'glass',
  interactive = false,
  padding = 'md',
  className = '',
  children,
  ...rest
}) => {
  return (
    <div
      className={[
        'rounded-2xl',
        DESIGN_TOKENS.surfaces[variant],
        PADDING_CLASSES[padding],
        interactive
          ? 'transition-all duration-150 ease-out hover:-translate-y-0.5 hover:border-white/[0.2] hover:shadow-glass-hover'
          : '',
        className,
      ].join(' ')}
      {...rest}
    >
      {children}
    </div>
  );
};
