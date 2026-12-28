import React from 'react';
import { Loader2 } from 'lucide-react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

export const AuthLoadingScreen: React.FC = () => (
  <div className="flex min-h-screen items-center justify-center debugbridge-backdrop px-4 text-[#F8FAFC]">
    <div className="glass-panel flex items-center gap-3 rounded-2xl px-5 py-4 shadow-glass">
      <Loader2 className="h-5 w-5 animate-spin text-[#8B5CF6]" />
      <span className="text-sm font-medium text-[#A1AFC4]">Verifying workspace session...</span>
    </div>
  </div>
);

export const ProtectedRoute: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <AuthLoadingScreen />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <Outlet />;
};
