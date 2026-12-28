import React from 'react';
import { type LucideIcon } from 'lucide-react';
import { Badge, BadgeTone } from './ui/Badge';
import { GlassCard } from './ui/GlassCard';

interface StatCardProps {
  title: string;
  value: number | string;
  subtitle: string;
  trendLabel: string;
  trendTone?: BadgeTone;
  icon: LucideIcon;
  iconClassName?: string;
}

export const StatCard: React.FC<StatCardProps> = ({
  title,
  value,
  subtitle,
  trendLabel,
  trendTone = 'success',
  icon: Icon,
  iconClassName = 'bg-[#8B5CF6]/15 text-[#8B5CF6] border-[#8B5CF6]/30',
}) => {
  return (
    <GlassCard variant="glass" interactive padding="md" className="group flex flex-col justify-between">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#A1AFC4]">
            {title}
          </p>
          <p className="mt-2.5 text-3xl font-semibold tracking-tight text-[#F8FAFC] tabular-nums">
            {value}
          </p>
        </div>
        <div
          className={[
            'flex h-10 w-10 items-center justify-center rounded-xl border transition-transform duration-150 group-hover:scale-105',
            iconClassName,
          ].join(' ')}
        >
          <Icon className="h-5 w-5" />
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/[0.08] pt-3">
        <span className="text-xs text-[#718096]">{subtitle}</span>
        <Badge tone={trendTone}>{trendLabel}</Badge>
      </div>
    </GlassCard>
  );
};
