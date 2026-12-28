import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Check,
  ChevronDown,
  Database,
  Layers,
  LogOut,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  ShieldOff,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { UseHealthStatusResult } from '../hooks/useHealthStatus';
import { Badge } from './ui/Badge';
import { Input } from './ui/Input';

interface TopNavbarProps {
  onOpenSidebar: () => void;
  healthState: UseHealthStatusResult;
}

export const TopNavbar: React.FC<TopNavbarProps> = ({ onOpenSidebar, healthState }) => {
  const { health, loading, error, refresh } = healthState;
  const { user, workspaces, activeWorkspace, selectWorkspace, logout, logoutAll } = useAuth();
  const navigate = useNavigate();
  const [searchValue, setSearchValue] = useState('');
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const wsContainerRef = useRef<HTMLDivElement>(null);
  const notifContainerRef = useRef<HTMLDivElement>(null);
  const profileContainerRef = useRef<HTMLDivElement>(null);

  // Cmd/Ctrl + K focuses global search; Escape closes popovers
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
      } else if (event.key === 'Escape') {
        setWorkspaceMenuOpen(false);
        setNotificationsOpen(false);
        setProfileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Close popovers on outside click
  useEffect(() => {
    if (!workspaceMenuOpen && !notificationsOpen && !profileMenuOpen) {
      return;
    }
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (wsContainerRef.current && !wsContainerRef.current.contains(target)) {
        setWorkspaceMenuOpen(false);
      }
      if (notifContainerRef.current && !notifContainerRef.current.contains(target)) {
        setNotificationsOpen(false);
      }
      if (profileContainerRef.current && !profileContainerRef.current.contains(target)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [workspaceMenuOpen, notificationsOpen, profileMenuOpen]);

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = searchValue.trim();
    navigate(trimmed ? `/bugs?q=${encodeURIComponent(trimmed)}` : '/bugs');
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    setProfileMenuOpen(false);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  const handleLogoutAll = async () => {
    setLoggingOut(true);
    setProfileMenuOpen(false);
    try {
      await logoutAll();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  const renderHealthPill = () => {
    if (loading) {
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-[#A1AFC4]">
          <RefreshCw className="h-3 w-3 animate-spin text-[#8B5CF6]" />
          <span className="hidden sm:inline">Checking API</span>
        </span>
      );
    }

    if (error || !health) {
      return (
        <button
          type="button"
          onClick={refresh}
          title="Backend /api/health unreachable. Click to retry."
          className="inline-flex items-center gap-2 rounded-full border border-[#F87171]/30 bg-[#F87171]/10 px-2.5 py-1 text-xs font-medium text-[#F87171] hover:bg-[#F87171]/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-[#F87171]" />
          <span className="hidden sm:inline">API Offline</span>
        </button>
      );
    }

    const dbConnected = health.database.connected;
    const dbLabel =
      health.database.status === 'connected'
        ? 'DB Connected'
        : health.database.status === 'unconfigured'
          ? 'DB Unconfigured'
          : 'DB Disconnected';

    return (
      <button
        type="button"
        onClick={refresh}
        title={`Server: ${health.server.status} | PostgreSQL: ${health.database.status}. Click to refresh.`}
        className="inline-flex items-center gap-2 rounded-full border border-white/[0.12] bg-white/[0.06] px-2.5 py-1 text-xs font-medium text-[#F8FAFC] hover:border-white/[0.2] hover:bg-white/[0.09] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
      >
        <span className="inline-flex items-center gap-1.5">
          <Server className="h-3 w-3 text-[#34D399]" />
          <span className="hidden md:inline text-[#A1AFC4]">API</span>
          <span className="h-1.5 w-1.5 rounded-full bg-[#34D399]" />
        </span>
        <span className="h-3 w-px bg-white/[0.12]" />
        <span className="inline-flex items-center gap-1.5">
          <Database className={dbConnected ? 'h-3 w-3 text-[#22D3EE]' : 'h-3 w-3 text-[#FBBF24]'} />
          <span className="hidden xl:inline text-[#A1AFC4]">{dbLabel}</span>
          <span className="hidden md:inline xl:hidden text-[#A1AFC4]">DB</span>
          <span
            className={[
              'h-1.5 w-1.5 rounded-full',
              dbConnected ? 'bg-[#34D399]' : 'bg-[#FBBF24]',
            ].join(' ')}
          />
        </span>
      </button>
    );
  };

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-white/[0.10] bg-[#0B1020]/75 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
      {/* Left: Mobile Trigger, Workspace Selector & Search */}
      <div className="flex flex-1 items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenSidebar}
          className="inline-flex shrink-0 items-center justify-center rounded-xl border border-white/[0.12] bg-white/[0.06] p-2 text-[#A1AFC4] hover:bg-white/[0.1] hover:text-[#F8FAFC] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] lg:hidden"
          aria-label="Open navigation menu"
        >
          <Menu className="h-4 w-4" />
        </button>

        {/* Workspace Selector */}
        <div className="relative shrink-0" ref={wsContainerRef}>
          <button
            type="button"
            onClick={() => {
              setNotificationsOpen(false);
              setProfileMenuOpen(false);
              setWorkspaceMenuOpen((prev) => !prev);
            }}
            aria-expanded={workspaceMenuOpen}
            aria-label="Select workspace"
            className="flex items-center gap-2 rounded-xl border border-white/[0.12] bg-white/[0.05] px-2.5 py-1.5 text-xs hover:border-white/[0.2] hover:bg-white/[0.08] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
          >
            <Layers className="h-3.5 w-3.5 shrink-0 text-[#8B5CF6]" />
            <span className="max-w-[130px] truncate font-medium text-[#F8FAFC]">
              {activeWorkspace ? activeWorkspace.name : 'No workspace'}
            </span>
            {activeWorkspace && (
              <span className="hidden xl:inline text-[#718096]">/ {activeWorkspace.region}</span>
            )}
            <ChevronDown className="h-3.5 w-3.5 text-[#718096]" />
          </button>

          {workspaceMenuOpen && (
            <div
              role="menu"
              aria-label="Workspaces"
              className="absolute left-0 mt-2 w-72 rounded-2xl border border-white/[0.14] bg-[#11182A]/95 p-2 shadow-glass backdrop-blur-xl"
            >
              <div className="flex items-center justify-between border-b border-white/[0.08] px-2.5 pb-2 pt-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">
                  Workspaces
                </span>
                <span className="text-[11px] text-[#A1AFC4] tabular-nums">
                  {workspaces.length}
                </span>
              </div>

              {workspaces.length === 0 ? (
                <p className="px-2.5 py-3 text-xs text-[#A1AFC4]">
                  No active workspaces yet.
                </p>
              ) : (
                <div className="mt-1.5 max-h-56 space-y-1 overflow-y-auto">
                  {workspaces.map((ws) => {
                    const selected = ws.id === activeWorkspace?.id;
                    return (
                      <button
                        key={ws.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          selectWorkspace(ws.id);
                          setWorkspaceMenuOpen(false);
                        }}
                        className={[
                          'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors',
                          selected
                            ? 'bg-[#8B5CF6]/15 text-[#F8FAFC] border border-[#8B5CF6]/35'
                            : 'border border-transparent text-[#A1AFC4] hover:bg-white/[0.06] hover:text-[#F8FAFC]',
                        ].join(' ')}
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-[#F8FAFC]">{ws.name}</p>
                          <p className="truncate text-[11px] text-[#718096]">
                            {ws.slug} · {ws.role}
                          </p>
                        </div>
                        {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[#8B5CF6]" />}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="mt-2 space-y-1 border-t border-white/[0.08] pt-2">
                <Link
                  to="/workspaces?create=1"
                  role="menuitem"
                  onClick={() => setWorkspaceMenuOpen(false)}
                  className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[#C4B5FD] hover:bg-white/[0.06] hover:text-[#F8FAFC] transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create workspace
                </Link>
                <Link
                  to="/workspaces"
                  role="menuitem"
                  onClick={() => setWorkspaceMenuOpen(false)}
                  className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[#A1AFC4] hover:bg-white/[0.06] hover:text-[#F8FAFC] transition-colors"
                >
                  <Layers className="h-3.5 w-3.5" />
                  Manage all workspaces
                </Link>
              </div>
            </div>
          )}
        </div>

        <form onSubmit={handleSearchSubmit} className="hidden sm:block w-full max-w-md">
          <Input
            ref={searchInputRef}
            type="search"
            value={searchValue}
            onChange={(e) => setSearchValue(e.target.value)}
            icon={Search}
            shortcut="⌘K"
            placeholder="Search bugs, projects, or IDs..."
            aria-label="Search bug reports, projects, or IDs"
          />
        </form>
      </div>

      {/* Right: Health Status, Notifications, Authenticated Profile */}
      <div className="flex items-center gap-2.5 sm:gap-3">
        {renderHealthPill()}

        {/* Notifications */}
        <div className="relative" ref={notifContainerRef}>
          <button
            type="button"
            onClick={() => {
              setWorkspaceMenuOpen(false);
              setProfileMenuOpen(false);
              setNotificationsOpen((prev) => !prev);
            }}
            aria-expanded={notificationsOpen}
            aria-label="Notifications"
            className="relative rounded-xl border border-white/[0.12] bg-white/[0.06] p-2 text-[#A1AFC4] hover:border-white/[0.2] hover:bg-white/[0.09] hover:text-[#F8FAFC] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
          >
            <Bell className="h-4 w-4" />
          </button>

          {notificationsOpen && (
            <div
              role="dialog"
              aria-label="Recent Workspace Notifications"
              className="absolute right-0 mt-2 w-80 rounded-2xl border border-white/[0.14] bg-[#11182A]/95 p-3 shadow-glass backdrop-blur-xl"
            >
              <div className="flex items-center justify-between border-b border-white/[0.08] pb-2.5 px-1">
                <span className="text-xs font-semibold text-[#F8FAFC]">Notifications</span>
              </div>
              <div
                data-testid="notifications-empty-state"
                className="px-3 py-6 text-center"
              >
                <Bell className="mx-auto h-5 w-5 text-[#718096]" />
                <p className="mt-2 text-xs font-medium text-[#F8FAFC]">
                  No notifications yet.
                </p>
                <p className="mt-1 text-[11px] text-[#718096]">
                  Workspace alerts and mentions will appear here.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Authenticated User Profile Menu */}
        <div className="relative" ref={profileContainerRef}>
          <button
            type="button"
            onClick={() => {
              setWorkspaceMenuOpen(false);
              setNotificationsOpen(false);
              setProfileMenuOpen((prev) => !prev);
            }}
            aria-expanded={profileMenuOpen}
            aria-label="User account menu"
            className="flex items-center gap-2.5 rounded-xl border border-white/[0.12] bg-white/[0.06] py-1 pl-1.5 pr-2.5 hover:border-white/[0.2] hover:bg-white/[0.09] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
          >
            <div
              className={[
                'flex h-7 w-7 items-center justify-center rounded-lg text-xs font-semibold text-[#F8FAFC]',
                user?.avatarColor || 'bg-gradient-to-br from-[#8B5CF6] to-[#3B82F6]',
              ].join(' ')}
            >
              {user?.initials ?? 'U'}
            </div>
            <div className="hidden text-left sm:block">
              <p className="text-xs font-semibold text-[#F8FAFC] leading-none">
                {user?.fullName ?? 'Authenticated User'}
              </p>
              <p className="mt-0.5 text-[11px] text-[#A1AFC4] leading-none">
                {user?.jobTitle || user?.email || 'Member'}
              </p>
            </div>
            <ChevronDown className="h-3.5 w-3.5 text-[#718096]" />
          </button>

          {profileMenuOpen && (
            <div
              role="menu"
              aria-label="Account actions"
              className="absolute right-0 mt-2 w-64 rounded-2xl border border-white/[0.14] bg-[#11182A]/95 p-2 shadow-glass backdrop-blur-xl"
            >
              <div className="border-b border-white/[0.08] px-3 py-2.5">
                <p className="truncate text-xs font-semibold text-[#F8FAFC]">
                  {user?.fullName}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-[#A1AFC4]">{user?.email}</p>
                {activeWorkspace && (
                  <div className="mt-2">
                    <Badge tone="violet">
                      {activeWorkspace.name} · {activeWorkspace.role}
                    </Badge>
                  </div>
                )}
              </div>

              <div className="mt-1.5 space-y-1">
                <Link
                  to="/settings"
                  role="menuitem"
                  onClick={() => setProfileMenuOpen(false)}
                  className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium text-[#A1AFC4] hover:bg-white/[0.06] hover:text-[#F8FAFC] transition-colors"
                >
                  <Settings className="h-3.5 w-3.5 text-[#8B5CF6]" />
                  Workspace & Settings
                </Link>

                <button
                  type="button"
                  role="menuitem"
                  disabled={loggingOut}
                  onClick={() => void handleLogout()}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[#A1AFC4] hover:bg-white/[0.06] hover:text-[#F8FAFC] transition-colors disabled:opacity-50"
                >
                  <LogOut className="h-3.5 w-3.5 text-[#22D3EE]" />
                  Sign out
                </button>

                <button
                  type="button"
                  role="menuitem"
                  disabled={loggingOut}
                  onClick={() => void handleLogoutAll()}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[#F87171] hover:bg-[#F87171]/10 transition-colors disabled:opacity-50"
                >
                  <ShieldOff className="h-3.5 w-3.5" />
                  Sign out all devices
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
