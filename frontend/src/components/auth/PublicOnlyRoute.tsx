import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { AuthLoadingScreen } from './ProtectedRoute';

interface LocationState {
  from?: {
    pathname?: string;
    search?: string;
  };
}

export const PublicOnlyRoute: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <AuthLoadingScreen />;
  }

  if (isAuthenticated) {
    const state = location.state as LocationState | null;
    const redirectTo = state?.from?.pathname
      ? `${state.from.pathname}${state.from.search ?? ''}`
      : '/dashboard';
    return <Navigate to={redirectTo} replace />;
  }

  return <Outlet />;
};
