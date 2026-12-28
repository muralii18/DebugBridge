import React from 'react';
import {
  Activity,
  Bug,
  CheckCircle2,
  FolderKanban,
  LayoutDashboard,
  Paperclip,
  Radio,
  Settings,
  Users,
} from 'lucide-react';
import { Badge } from '../ui/Badge';

const SIDEBAR_ITEMS = [
  { label: 'Dashboard', icon: LayoutDashboard, active: true },
  { label: 'Projects', icon: FolderKanban, active: false },
  { label: 'Bug Reports', icon: Bug, active: false },
  { label: 'Team', icon: Users, active: false },
  { label: 'Settings', icon: Settings, active: false },
];

const PREVIEW_BUGS = [
  {
    key: 'CORE-42',
    title: 'Single-flight refresh guard on parallel 401 calls',
    project: 'Core Platform',
    status: 'In Progress',
    statusTone: 'blue' as const,
    severity: 'High',
    severityTone: 'warning' as const,
    assignee: 'AR',
  },
  {
    key: 'API-19',
    title: 'Multipart upload extension mismatch on log preview',
    project: 'Ingestion API',
    status: 'Open',
    statusTone: 'violet' as const,
    severity: 'Critical',
    severityTone: 'error' as const,
    assignee: 'MK',
  },
  {
    key: 'WEB-87',
    title: 'Preserve table sort filter after assignee update',
    project: 'Client App',
    status: 'Resolved',
    statusTone: 'success' as const,
    severity: 'Medium',
    severityTone: 'neutral' as const,
    assignee: 'SL',
  },
];

export const LandingHeroPreview: React.FC = () => {
  return (
    <div className="relative mx-auto mt-14 max-w-6xl">
      {/* Subtle violet + blue ambient reflection behind preview frame */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-x-6 -top-8 bottom-4 rounded-3xl bg-gradient-to-r from-[#8B5CF6]/20 via-[#3B82F6]/15 to-[#22D3EE]/10 blur-3xl opacity-75"
      />

      <div className="relative overflow-hidden rounded-2xl border border-white/[0.14] bg-[#0F1629]/90 shadow-glass backdrop-blur-xl">
        {/* Top Window Chrome */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.10] bg-[#11182A]/95 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5" aria-hidden="true">
              <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
              <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
              <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
            </div>
            <span className="text-xs font-medium text-[#A1AFC4]">
              Workspace Preview · Acme Engineering
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Badge tone="cyan" dot>
              Debugging Room Active
            </Badge>
            <Badge tone="neutral">Sample Preview</Badge>
          </div>
        </div>

        {/* Workspace Shell */}
        <div className="grid grid-cols-1 lg:grid-cols-12">
          {/* Sidebar */}
          <aside className="hidden border-r border-white/[0.10] bg-[#11182A]/70 p-4 lg:col-span-3 lg:block">
            <div className="mb-4 flex items-center justify-between px-2">
              <span className="text-xs font-semibold uppercase tracking-[0.12em] text-[#718096]">
                Workspace
              </span>
              <span className="rounded-md border border-white/[0.10] bg-white/[0.05] px-2 py-0.5 text-[11px] font-medium text-[#F8FAFC]">
                Core
              </span>
            </div>

            <div className="space-y-1">
              {SIDEBAR_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.label}
                    className={[
                      'flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium',
                      item.active
                        ? 'border border-[#8B5CF6]/40 bg-[#8B5CF6]/15 text-[#F8FAFC]'
                        : 'border border-transparent text-[#A1AFC4]',
                    ].join(' ')}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 ${
                        item.active ? 'text-[#8B5CF6]' : 'text-[#718096]'
                      }`}
                    />
                    <span>{item.label}</span>
                  </div>
                );
              })}
            </div>

            <div className="mt-6 rounded-xl border border-white/[0.10] bg-white/[0.04] p-3">
              <div className="flex items-center gap-2 text-xs font-medium text-[#F8FAFC]">
                <Radio className="h-3.5 w-3.5 text-[#22D3EE]" />
                <span>Live Room · CORE-42</span>
              </div>
              <p className="mt-1 text-[11px] text-[#A1AFC4]">
                3 teammates synced with chat &amp; checklist
              </p>
            </div>
          </aside>

          {/* Dashboard Canvas */}
          <div className="space-y-5 p-4 sm:p-6 lg:col-span-9">
            {/* Stat Row */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { label: 'Total Bugs', value: '24', accent: 'text-[#F8FAFC]' },
                { label: 'Open', value: '8', accent: 'text-[#C4B5FD]' },
                { label: 'In Progress', value: '6', accent: 'text-[#93C5FD]' },
                { label: 'Resolved', value: '10', accent: 'text-[#34D399]' },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-xl border border-white/[0.10] bg-white/[0.05] px-3.5 py-3"
                >
                  <p className="text-[11px] font-medium uppercase tracking-wider text-[#718096]">
                    {stat.label}
                  </p>
                  <p className={`mt-1 text-xl font-semibold tabular-nums ${stat.accent}`}>
                    {stat.value}
                  </p>
                </div>
              ))}
            </div>

            {/* Table + Collaboration Side Column */}
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              <div className="rounded-xl border border-white/[0.10] bg-[#151E33]/95 xl:col-span-8">
                <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
                  <div className="flex items-center gap-2">
                    <Bug className="h-4 w-4 text-[#8B5CF6]" />
                    <span className="text-xs font-semibold text-[#F8FAFC]">
                      Recent Bug Reports
                    </span>
                  </div>
                  <span className="text-[11px] text-[#718096]">Active Queue</span>
                </div>

                <div className="divide-y divide-white/[0.07]">
                  {PREVIEW_BUGS.map((bug) => (
                    <div
                      key={bug.key}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] font-medium text-[#8B5CF6]">
                            {bug.key}
                          </span>
                          <span className="truncate font-medium text-[#F8FAFC]">
                            {bug.title}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#718096]">
                          {bug.project}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <Badge tone={bug.severityTone}>{bug.severity}</Badge>
                        <Badge tone={bug.statusTone}>{bug.status}</Badge>
                        <span className="flex h-6 w-6 items-center justify-center rounded-full border border-white/[0.14] bg-white/[0.08] text-[10px] font-semibold text-[#F8FAFC]">
                          {bug.assignee}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Project + Activity Collaboration Panel */}
              <div className="space-y-3 xl:col-span-4">
                <div className="rounded-xl border border-white/[0.10] bg-white/[0.05] p-3.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
                    <Activity className="h-3.5 w-3.5 text-[#3B82F6]" />
                    <span>Recent Activity</span>
                  </div>
                  <ul className="mt-2.5 space-y-2 text-[11px] text-[#A1AFC4]">
                    <li className="flex items-start gap-2">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#34D399]" />
                      <span>Checklist completed on CORE-42</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Paperclip className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#22D3EE]" />
                      <span>Crash trace log uploaded to API-19</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <Radio className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8B5CF6]" />
                      <span>Debugging room opened for CORE-42</span>
                    </li>
                  </ul>
                </div>

                <div className="rounded-xl border border-[#3B82F6]/25 bg-gradient-to-br from-[#8B5CF6]/10 to-[#3B82F6]/10 p-3.5">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-[#C4B5FD]">
                    Active Project
                  </p>
                  <p className="mt-1 text-xs font-semibold text-[#F8FAFC]">
                    Core Platform · Staging
                  </p>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.10]">
                    <div className="h-full w-2/3 rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#3B82F6]" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
