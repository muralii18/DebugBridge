import React from 'react';
import { ArrowUpRight, GitBranch } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ProjectOverviewItem } from '../types/dashboard';
import { ProjectHealthBadge } from './StatusBadge';
import { SampleDataBadge } from './ui/Badge';
import { GlassCard } from './ui/GlassCard';

interface ProjectOverviewSectionProps {
  projects: ProjectOverviewItem[];
  showAllLink?: boolean;
  showExtendedDetails?: boolean;
}

export const ProjectOverviewSection: React.FC<ProjectOverviewSectionProps> = ({
  projects,
  showAllLink = true,
  showExtendedDetails = true,
}) => {
  return (
    <GlassCard variant="glass" padding="none" className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-white/[0.10] px-5 py-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-semibold tracking-tight text-[#F8FAFC]">
              Project Overview
            </h2>
            <SampleDataBadge />
          </div>
          <p className="mt-1 text-xs text-[#A1AFC4]">
            Resolution throughput, active backlog, and assigned engineering ownership.
          </p>
        </div>

        {showAllLink && (
          <Link
            to="/projects"
            className="inline-flex items-center gap-1 rounded-xl border border-white/[0.12] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] hover:border-white/[0.2] hover:bg-white/[0.1] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
          >
            All projects
            <ArrowUpRight className="h-3.5 w-3.5 text-[#A1AFC4]" />
          </Link>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 p-5 md:grid-cols-2">
        {projects.map((project) => {
          const total = project.openBugs + project.inProgressBugs + project.resolvedBugs;
          const resolutionRate = total > 0 ? Math.round((project.resolvedBugs / total) * 100) : 0;

          return (
            <div
              key={project.id}
              className="group rounded-2xl border border-white/[0.10] bg-[#11182A]/75 p-4 transition-all duration-150 hover:border-[#8B5CF6]/40 hover:bg-[#151E33]/90"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-[#F8FAFC] group-hover:text-[#C4B5FD] transition-colors">
                      {project.name}
                    </h3>
                    <span className="rounded-md border border-white/[0.10] bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-[#A1AFC4]">
                      {project.environment}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 font-mono text-xs text-[#718096]">
                    <GitBranch className="h-3 w-3 shrink-0 text-[#8B5CF6]" />
                    <span className="truncate">{project.repository}</span>
                  </div>
                </div>

                <ProjectHealthBadge health={project.healthStatus} />
              </div>

              {showExtendedDetails && project.description && (
                <p className="mt-3 text-xs leading-relaxed text-[#A1AFC4] line-clamp-2">
                  {project.description}
                </p>
              )}

              {/* Resolution Progress */}
              <div className="mt-4">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#A1AFC4]">Resolution progress</span>
                  <span className="font-semibold text-[#F8FAFC] tabular-nums">
                    {resolutionRate}%
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#8B5CF6] via-[#3B82F6] to-[#22D3EE] transition-all duration-300"
                    style={{ width: `${resolutionRate}%` }}
                  />
                </div>
              </div>

              {/* Footer: Bug Counts & Team */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] pt-3 text-xs">
                <div className="flex items-center gap-3 tabular-nums">
                  <span className="text-[#A1AFC4]">
                    <strong className="font-semibold text-[#F87171]">{project.openBugs}</strong> open
                  </span>
                  <span className="text-[#A1AFC4]">
                    <strong className="font-semibold text-[#8B5CF6]">
                      {project.inProgressBugs}
                    </strong>{' '}
                    active
                  </span>
                  <span className="text-[#A1AFC4]">
                    <strong className="font-semibold text-[#34D399]">
                      {project.resolvedBugs}
                    </strong>{' '}
                    resolved
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {project.team && project.team.length > 0 && (
                    <div className="flex -space-x-1.5">
                      {project.team.map((member) => (
                        <span
                          key={member.name}
                          title={member.name}
                          className={[
                            'inline-flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-semibold text-[#F8FAFC] ring-2 ring-[#11182A]',
                            member.avatarColor,
                          ].join(' ')}
                        >
                          {member.initials}
                        </span>
                      ))}
                    </div>
                  )}
                  <span className="text-[11px] text-[#718096]">{project.lastUpdated}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </GlassCard>
  );
};
