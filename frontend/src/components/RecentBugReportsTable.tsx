import React, { useMemo, useState } from 'react';
import { ArrowUpRight, Filter, Search, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BugReport, BugSeverity, BugStatus } from '../types/dashboard';
import { BugSeverityBadge, BugStatusBadge } from './StatusBadge';
import { SampleDataBadge } from './ui/Badge';
import { Button } from './ui/Button';
import { Input } from './ui/Input';

interface RecentBugReportsTableProps {
  reports: BugReport[];
  showViewAllLink?: boolean;
  enableSearchAndFilters?: boolean;
  searchQuery?: string;
  onSearchChange?: (value: string) => void;
}

type StatusFilter = 'All' | BugStatus;
type SeverityFilter = 'All' | BugSeverity;

const STATUS_OPTIONS: StatusFilter[] = ['All', 'Open', 'In Progress', 'Resolved'];
const SEVERITY_OPTIONS: SeverityFilter[] = ['All', 'Critical', 'High', 'Medium', 'Low'];

export const RecentBugReportsTable: React.FC<RecentBugReportsTableProps> = ({
  reports,
  showViewAllLink = true,
  enableSearchAndFilters = false,
  searchQuery,
  onSearchChange,
}) => {
  const [selectedStatus, setSelectedStatus] = useState<StatusFilter>('All');
  const [selectedSeverity, setSelectedSeverity] = useState<SeverityFilter>('All');
  const [selectedProject, setSelectedProject] = useState<string>('All');
  const [internalSearch, setInternalSearch] = useState('');

  const effectiveSearch = searchQuery !== undefined ? searchQuery : internalSearch;
  const setEffectiveSearch = onSearchChange ?? setInternalSearch;

  const projectOptions = useMemo(() => {
    const names = Array.from(new Set(reports.map((r) => r.project)));
    return ['All', ...names];
  }, [reports]);

  const filteredReports = useMemo(() => {
    const q = effectiveSearch.trim().toLowerCase();

    return reports.filter((report) => {
      if (selectedStatus !== 'All' && report.status !== selectedStatus) {
        return false;
      }
      if (enableSearchAndFilters && selectedSeverity !== 'All' && report.severity !== selectedSeverity) {
        return false;
      }
      if (enableSearchAndFilters && selectedProject !== 'All' && report.project !== selectedProject) {
        return false;
      }
      if (enableSearchAndFilters && q) {
        const matches =
          report.id.toLowerCase().includes(q) ||
          report.title.toLowerCase().includes(q) ||
          report.project.toLowerCase().includes(q) ||
          report.module.toLowerCase().includes(q) ||
          report.assignee.name.toLowerCase().includes(q);
        if (!matches) {
          return false;
        }
      }
      return true;
    });
  }, [
    reports,
    selectedStatus,
    selectedSeverity,
    selectedProject,
    effectiveSearch,
    enableSearchAndFilters,
  ]);

  const hasActiveFilters =
    selectedStatus !== 'All' ||
    selectedSeverity !== 'All' ||
    selectedProject !== 'All' ||
    effectiveSearch.trim().length > 0;

  const resetFilters = () => {
    setSelectedStatus('All');
    setSelectedSeverity('All');
    setSelectedProject('All');
    setEffectiveSearch('');
  };

  return (
    <section className="solid-surface overflow-hidden rounded-2xl shadow-glass">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-white/[0.10] bg-[#11182A]/90 px-5 py-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold tracking-tight text-[#F8FAFC]">
                Recent Bug Reports
              </h2>
              <SampleDataBadge />
              <span className="text-xs text-[#718096] tabular-nums">
                {filteredReports.length} of {reports.length} shown
              </span>
            </div>
            <p className="mt-1 text-xs text-[#A1AFC4]">
              High-contrast issue queue across active repositories and runtime services.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Status filter pills */}
            <div
              role="group"
              aria-label="Filter by bug status"
              className="inline-flex items-center rounded-xl border border-white/[0.12] bg-[#0B1020]/70 p-1"
            >
              <Filter className="ml-2 mr-1.5 h-3.5 w-3.5 text-[#718096]" />
              {STATUS_OPTIONS.map((option) => {
                const active = selectedStatus === option;
                return (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setSelectedStatus(option)}
                    aria-pressed={active}
                    className={[
                      'rounded-lg px-2.5 py-1 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]',
                      active
                        ? 'bg-[#8B5CF6]/20 text-[#F8FAFC] border border-[#8B5CF6]/40'
                        : 'border border-transparent text-[#A1AFC4] hover:text-[#F8FAFC]',
                    ].join(' ')}
                  >
                    {option}
                  </button>
                );
              })}
            </div>

            {showViewAllLink && (
              <Link
                to="/bugs"
                className="inline-flex items-center gap-1 rounded-xl border border-white/[0.12] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] hover:border-white/[0.2] hover:bg-white/[0.1] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
              >
                View all
                <ArrowUpRight className="h-3.5 w-3.5 text-[#A1AFC4]" />
              </Link>
            )}
          </div>
        </div>

        {/* Extended Search & Dropdown Filters (used on Bug Reports Page) */}
        {enableSearchAndFilters && (
          <div className="flex flex-col gap-3 pt-1 md:flex-row md:items-center">
            <div className="flex-1">
              <Input
                type="search"
                surface="solid"
                icon={Search}
                value={effectiveSearch}
                onChange={(e) => setEffectiveSearch(e.target.value)}
                placeholder="Filter by ID, title, module, project, or assignee..."
                aria-label="Filter bug reports"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="severity-filter">
                Filter by severity
              </label>
              <select
                id="severity-filter"
                value={selectedSeverity}
                onChange={(e) => setSelectedSeverity(e.target.value as SeverityFilter)}
                className="rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-xs font-medium text-[#F8FAFC] focus:border-[#8B5CF6] focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
              >
                {SEVERITY_OPTIONS.map((sev) => (
                  <option key={sev} value={sev} className="bg-[#11182A] text-[#F8FAFC]">
                    {sev === 'All' ? 'All Severities' : `Severity: ${sev}`}
                  </option>
                ))}
              </select>

              <label className="sr-only" htmlFor="project-filter">
                Filter by project
              </label>
              <select
                id="project-filter"
                value={selectedProject}
                onChange={(e) => setSelectedProject(e.target.value)}
                className="rounded-xl border border-white/[0.12] bg-[#11182A] px-3 py-2 text-xs font-medium text-[#F8FAFC] focus:border-[#8B5CF6] focus:outline-none focus:ring-2 focus:ring-[#8B5CF6]/40"
              >
                {projectOptions.map((proj) => (
                  <option key={proj} value={proj} className="bg-[#11182A] text-[#F8FAFC]">
                    {proj === 'All' ? 'All Projects' : proj}
                  </option>
                ))}
              </select>

              {hasActiveFilters && (
                <Button variant="ghost" size="sm" onClick={resetFilters}>
                  <X className="h-3.5 w-3.5" />
                  Clear
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* High-legibility Opaque Table */}
      <div className="overflow-x-auto bg-[#151E33]">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-white/[0.09] bg-[#11182A]/75 text-[11px] font-semibold uppercase tracking-[0.1em] text-[#A1AFC4]">
              <th className="px-5 py-3">Issue ID</th>
              <th className="px-4 py-3">Issue Title</th>
              <th className="px-4 py-3">Project</th>
              <th className="px-4 py-3">Severity</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Assignee</th>
              <th className="px-5 py-3 text-right">Last Updated</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.07] text-sm">
            {filteredReports.map((bug) => (
              <tr
                key={bug.id}
                className="group transition-colors duration-100 hover:bg-white/[0.04]"
              >
                <td className="whitespace-nowrap px-5 py-3.5 font-mono text-xs font-semibold text-[#22D3EE] group-hover:text-[#8B5CF6] transition-colors">
                  {bug.id}
                </td>
                <td className="px-4 py-3.5">
                  <div className="flex flex-col">
                    <span className="font-medium text-[#F8FAFC] line-clamp-1">{bug.title}</span>
                    <span className="mt-0.5 font-mono text-xs text-[#718096]">{bug.module}</span>
                  </div>
                </td>
                <td className="whitespace-nowrap px-4 py-3.5 text-xs font-medium text-[#A1AFC4]">
                  {bug.project}
                </td>
                <td className="whitespace-nowrap px-4 py-3.5">
                  <BugSeverityBadge severity={bug.severity} />
                </td>
                <td className="whitespace-nowrap px-4 py-3.5">
                  <BugStatusBadge status={bug.status} />
                </td>
                <td className="whitespace-nowrap px-4 py-3.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={[
                        'inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-semibold text-[#F8FAFC] ring-1 ring-white/20',
                        bug.assignee.avatarColor,
                      ].join(' ')}
                    >
                      {bug.assignee.initials}
                    </span>
                    <span className="text-xs font-medium text-[#F8FAFC]">{bug.assignee.name}</span>
                  </div>
                </td>
                <td className="whitespace-nowrap px-5 py-3.5 text-right text-xs text-[#A1AFC4] tabular-nums">
                  {bug.updatedAt}
                </td>
              </tr>
            ))}

            {filteredReports.length === 0 && (
              <tr>
                <td colSpan={7} className="px-5 py-12 text-center">
                  <p className="text-sm font-medium text-[#F8FAFC]">
                    No matching sample bug reports
                  </p>
                  <p className="mt-1 text-xs text-[#718096]">
                    Try adjusting the status, severity, or search query.
                  </p>
                  {hasActiveFilters && (
                    <Button variant="secondary" size="sm" onClick={resetFilters} className="mt-3">
                      Reset filters
                    </Button>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};
