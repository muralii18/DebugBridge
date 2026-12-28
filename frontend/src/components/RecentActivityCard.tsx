import React from 'react';
import { Activity } from 'lucide-react';
import { RecentActivityItem } from '../types/dashboard';
import { SampleDataBadge } from './ui/Badge';
import { GlassCard } from './ui/GlassCard';

interface RecentActivityCardProps {
  items: RecentActivityItem[];
}

const TONE_DOT: Record<RecentActivityItem['tone'], string> = {
  violet: 'bg-[#8B5CF6]',
  blue: 'bg-[#3B82F6]',
  success: 'bg-[#34D399]',
  warning: 'bg-[#FBBF24]',
  error: 'bg-[#F87171]',
};

export const RecentActivityCard: React.FC<RecentActivityCardProps> = ({ items }) => {
  return (
    <GlassCard variant="glass" padding="none" className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-white/[0.10] px-5 py-4">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-[#22D3EE]" />
          <h2 className="text-base font-semibold tracking-tight text-[#F8FAFC]">
            Recent Activity
          </h2>
        </div>
        <SampleDataBadge />
      </div>

      <div className="flex-1 divide-y divide-white/[0.07] px-5 py-2">
        {items.map((item) => (
          <div key={item.id} className="flex items-start gap-3 py-3.5">
            <div className="relative mt-0.5 shrink-0">
              <span
                className={[
                  'inline-flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-semibold text-[#F8FAFC] ring-1 ring-white/20',
                  item.avatarColor,
                ].join(' ')}
              >
                {item.initials}
              </span>
              <span
                className={[
                  'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#11182A]',
                  TONE_DOT[item.tone],
                ].join(' ')}
              />
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-xs leading-relaxed text-[#A1AFC4]">
                <span className="font-semibold text-[#F8FAFC]">{item.actor}</span>{' '}
                {item.action}{' '}
                <span className="font-mono font-medium text-[#22D3EE]">{item.targetId}</span>
              </p>
              <div className="mt-1 flex items-center gap-2 text-[11px] text-[#718096]">
                <span>{item.project}</span>
                <span>·</span>
                <span className="tabular-nums">{item.timestamp}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </GlassCard>
  );
};
