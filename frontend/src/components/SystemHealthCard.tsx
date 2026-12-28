import React from 'react';
import { Database, RefreshCw, Server } from 'lucide-react';
import { UseHealthStatusResult } from '../hooks/useHealthStatus';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { GlassCard } from './ui/GlassCard';

interface SystemHealthCardProps {
  healthState: UseHealthStatusResult;
}

export const SystemHealthCard: React.FC<SystemHealthCardProps> = ({ healthState }) => {
  const { health, loading, error, refresh } = healthState;

  const serverUp = health?.server.status === 'up';
  const dbStatus = health?.database.status;
  const dbConnected = Boolean(health?.database.connected);

  return (
    <GlassCard variant="glass" padding="md" className="flex h-full flex-col justify-between">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#A1AFC4]">
              System Health
            </p>
            <h2 className="mt-1 text-base font-semibold tracking-tight text-[#F8FAFC]">
              Live Infrastructure
            </h2>
          </div>

          <Button
            variant="secondary"
            size="sm"
            onClick={refresh}
            disabled={loading}
            aria-label="Refresh system health"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#8B5CF6]' : ''}`} />
            Refresh
          </Button>
        </div>

        <div className="mt-4 space-y-2.5">
          {/* Express Server Row */}
          <div className="flex items-center justify-between rounded-xl border border-white/[0.10] bg-[#11182A]/75 px-3.5 py-2.5">
            <div className="flex items-center gap-2.5">
              <Server className="h-4 w-4 text-[#3B82F6]" />
              <div>
                <p className="text-xs font-medium text-[#F8FAFC]">Express API</p>
                <p className="text-[11px] text-[#718096]">
                  {health
                    ? `${health.server.environment} · ${health.server.uptimeSeconds}s uptime`
                    : error
                      ? 'Endpoint unreachable'
                      : 'Checking /api/health...'}
                </p>
              </div>
            </div>
            <Badge tone={serverUp ? 'success' : error ? 'error' : 'neutral'} dot>
              {serverUp ? 'Up' : error ? 'Offline' : 'Checking'}
            </Badge>
          </div>

          {/* PostgreSQL Row */}
          <div className="flex items-center justify-between rounded-xl border border-white/[0.10] bg-[#11182A]/75 px-3.5 py-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <Database className="h-4 w-4 shrink-0 text-[#22D3EE]" />
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#F8FAFC]">PostgreSQL</p>
                <p className="truncate text-[11px] text-[#718096]">
                  {health?.database.latencyMs !== undefined
                    ? `${health.database.latencyMs}ms query latency`
                    : health?.database.message || 'Live status from /api/health'}
                </p>
              </div>
            </div>
            <Badge
              tone={
                dbConnected
                  ? 'success'
                  : dbStatus === 'unconfigured'
                    ? 'warning'
                    : dbStatus === 'disconnected'
                      ? 'error'
                      : 'neutral'
              }
              dot
            >
              {dbStatus ?? 'Unknown'}
            </Badge>
          </div>
        </div>
      </div>

      <p className="mt-3 text-[11px] text-[#718096]">
        Reported directly from <code className="font-mono text-[#A1AFC4]">GET /api/health</code>.
      </p>
    </GlassCard>
  );
};
