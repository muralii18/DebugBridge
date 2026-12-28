import React from 'react';
import { Outlet } from 'react-router-dom';
import { Sidebar } from '../components/Sidebar';
import { TopNavbar } from '../components/TopNavbar';
import { useHealthStatus } from '../hooks/useHealthStatus';
import { useSidebar } from '../hooks/useSidebar';

export const DashboardLayout: React.FC = () => {
  const sidebar = useSidebar();
  const healthState = useHealthStatus();

  return (
    <div className="min-h-screen debugbridge-backdrop text-[#F8FAFC]">
      <Sidebar isOpen={sidebar.isOpen} onClose={sidebar.close} />

      <div className="flex min-h-screen flex-col lg:pl-64">
        <TopNavbar onOpenSidebar={sidebar.open} healthState={healthState} />

        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-7xl">
            <Outlet context={healthState} />
          </div>
        </main>
      </div>
    </div>
  );
};
