import React from 'react';
import { BugSeverity, BugStatus, ProjectOverviewItem } from '../types/dashboard';
import { Badge, BadgeTone } from './ui/Badge';

const STATUS_TONES: Record<BugStatus, BadgeTone> = {
  Open: 'error',
  'In Progress': 'violet',
  Resolved: 'success',
};

const SEVERITY_CLASSES: Record<BugSeverity, string> = {
  Critical: 'bg-[#F87171]/15 text-[#F87171] border-[#F87171]/35',
  High: 'bg-[#FBBF24]/15 text-[#FBBF24] border-[#FBBF24]/35',
  Medium: 'bg-[#3B82F6]/15 text-[#93C5FD] border-[#3B82F6]/35',
  Low: 'bg-white/[0.06] text-[#A1AFC4] border-white/[0.12]',
};

const HEALTH_TONES: Record<ProjectOverviewItem['healthStatus'], BadgeTone> = {
  Healthy: 'success',
  Attention: 'warning',
  Critical: 'error',
};

export const BugStatusBadge: React.FC<{ status: BugStatus }> = ({ status }) => {
  return (
    <Badge tone={STATUS_TONES[status]} dot>
      {status}
    </Badge>
  );
};

export const BugSeverityBadge: React.FC<{ severity: BugSeverity }> = ({ severity }) => {
  return (
    <span
      className={[
        'inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium',
        SEVERITY_CLASSES[severity],
      ].join(' ')}
    >
      {severity}
    </span>
  );
};

export const ProjectHealthBadge: React.FC<{
  health: ProjectOverviewItem['healthStatus'];
}> = ({ health }) => {
  return (
    <Badge tone={HEALTH_TONES[health]} dot>
      {health}
    </Badge>
  );
};
