import React from 'react';
import {
  Bug,
  FolderKanban,
  Layers,
  LayoutDashboard,
  Settings,
  Sparkles,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { BrandLogo } from './BrandLogo';
import { Badge } from './ui/Badge';

interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  badge?: string;
}

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({ isOpen, onClose }) => {
  const { workspaces, activeWorkspace } = useAuth();

  const navItems: NavItem[] = [
    { label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard },
    {
      label: 'Workspaces',
      to: '/workspaces',
      icon: Layers,
      badge: workspaces.length > 0 ? String(workspaces.length) : undefined,
    },
    { label: 'Projects', to: '/projects', icon: FolderKanban },
    { label: 'Bug Reports', to: '/bugs', icon: Bug },
    { label: 'Team', to: '/team', icon: Users },
    { label: 'Settings', to: '/settings', icon: Settings },
  ];

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[#11182A]/80 backdrop-blur-xl text-[#A1AFC4] border-r border-white/[0.12]">
      {/* Brand Header */}
      <div className="flex h-16 items-center justify-between px-5 border-b border-white/[0.10]">
        <BrandLogo />
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-[#A1AFC4] hover:bg-white/[0.08] hover:text-[#F8FAFC] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] lg:hidden"
          aria-label="Close navigation menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Navigation */}
      <div className="flex-1 overflow-y-auto px-3.5 py-5">
        <div className="px-2.5 pb-2.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#718096]">
          Workspace
        </div>
        <nav className="space-y-1.5" aria-label="Primary Navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/dashboard'}
                onClick={onClose}
                className={({ isActive }) =>
                  [
                    'group relative flex items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]',
                    isActive
                      ? 'bg-[#8B5CF6]/15 text-[#F8FAFC] border border-[#8B5CF6]/40 shadow-violet-glow'
                      : 'border border-transparent text-[#A1AFC4] hover:bg-white/[0.06] hover:text-[#F8FAFC]',
                  ].join(' ')
                }
              >
                {({ isActive }) => (
                  <>
                    {isActive && (
                      <span
                        className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-[#8B5CF6]"
                        aria-hidden="true"
                      />
                    )}
                    <span className="flex items-center gap-3 pl-0.5">
                      <Icon
                        className={[
                          'h-4 w-4 transition-colors duration-150',
                          isActive
                            ? 'text-[#8B5CF6]'
                            : 'text-[#718096] group-hover:text-[#F8FAFC]',
                        ].join(' ')}
                      />
                      <span>{item.label}</span>
                    </span>
                    {item.badge && (
                      <span
                        className={[
                          'rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums transition-colors',
                          isActive
                            ? 'bg-[#8B5CF6]/25 text-[#F8FAFC] border border-[#8B5CF6]/30'
                            : 'bg-white/[0.06] text-[#A1AFC4] border border-white/[0.08] group-hover:text-[#F8FAFC]',
                        ].join(' ')}
                      >
                        {item.badge}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>
      </div>

      {/* Workspace Status Footer */}
      <div className="p-4 border-t border-white/[0.10]">
        <Link
          to="/workspaces"
          onClick={onClose}
          className="block rounded-2xl bg-white/[0.05] p-3.5 border border-white/[0.12] hover:border-white/[0.2] hover:bg-white/[0.08] transition-all"
        >
          {activeWorkspace ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-[#F8FAFC]">
                  {activeWorkspace.name}
                </span>
                <Badge tone="violet">{activeWorkspace.role}</Badge>
              </div>
              <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#A1AFC4]">
                <Sparkles className="h-3 w-3 shrink-0 text-[#22D3EE]" />
                <span className="truncate">
                  {activeWorkspace.slug} · {activeWorkspace.region}
                </span>
              </p>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-[#F8FAFC]">
                  No workspace yet
                </span>
                <Badge tone="neutral">Setup</Badge>
              </div>
              <p className="mt-1.5 text-[11px] text-[#C4B5FD]">
                Create a workspace →
              </p>
            </>
          )}
        </Link>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:block lg:w-64">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#0B1020]/75 backdrop-blur-sm lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      {/* Mobile Drawer Sidebar */}
      <aside
        className={[
          'fixed inset-y-0 left-0 z-50 w-64 transform transition-transform duration-200 ease-out lg:hidden',
          isOpen ? 'translate-x-0' : '-translate-x-full',
        ].join(' ')}
        aria-label="Mobile Navigation"
      >
        {sidebarContent}
      </aside>
    </>
  );
};
