import React from 'react';
import { BugPriority, BugSeverity, BugStatus } from '../types/bug';
import { Badge, BadgeTone } from './ui/Badge';

const STATUS_LABEL: Record<BugStatus, string> = {
  open: 'Open',
  in_progress: 'In Progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

const STATUS_TONE: Record<BugStatus, BadgeTone> = {
  open: 'error',
  in_progress: 'violet',
  resolved: 'success',
  closed: 'neutral',
};

const SEVERITY_STYLE: Record<BugSeverity, string> = {
  critical: 'bg-[#F87171]/15 text-[#F87171] border-[#F87171]/35',
  high: 'bg-[#FBBF24]/15 text-[#FBBF24] border-[#FBBF24]/35',
  medium: 'bg-[#3B82F6]/15 text-[#93C5FD] border-[#3B82F6]/35',
  low: 'bg-white/[0.06] text-[#A1AFC4] border-white/[0.12]',
};

const PRIORITY_STYLE: Record<BugPriority, string> = {
  urgent: 'bg-[#EF4444]/15 text-[#FCA5A5] border-[#EF4444]/40',
  high: 'bg-[#F97316]/15 text-[#FDBA74] border-[#F97316]/35',
  medium: 'bg-[#22D3EE]/15 text-[#67E8F9] border-[#22D3EE]/30',
  low: 'bg-white/[0.05] text-[#A1AFC4] border-white/[0.12]',
};

const capitalize = (val: string) => val.charAt(0).toUpperCase() + val.slice(1);

export const LiveBugStatusBadge: React.FC<{ status: BugStatus }> = ({ status }) => (
  <Badge tone={STATUS_TONE[status]} dot>
    {STATUS_LABEL[status]}
  </Badge>
);

export const LiveBugSeverityBadge: React.FC<{ severity: BugSeverity }> = ({ severity }) => (
  <span
    className={[
      'inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium',
      SEVERITY_STYLE[severity],
    ].join(' ')}
  >
    {capitalize(severity)}
  </span>
);

export const LiveBugPriorityBadge: React.FC<{ priority: BugPriority }> = ({ priority }) => (
  <span
    className={[
      'inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium',
      PRIORITY_STYLE[priority],
    ].join(' ')}
  >
    P: {capitalize(priority)}
  </span>
);
