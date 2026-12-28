import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  bumpAuthEpochAndClearToken,
  createWorkspaceRequest,
  fetchCurrentUserRequest,
  fetchWorkspacesRequest,
  getInMemoryAccessToken,
  loginRequest,
  logoutAllRequest,
  logoutRequest,
  performSingleFlightRefresh,
  registerRequest,
  setOnUnauthorizedHandler,
} from '../services/api';
import {
  AuthUser,
  CreateWorkspacePayload,
  LoginPayload,
  RegisterPayload,
  UserWorkspaceSummary,
} from '../types/auth';

export interface AuthContextValue {
  user: AuthUser | null;
  workspaces: UserWorkspaceSummary[];
  activeWorkspace: UserWorkspaceSummary | null;
  activeWorkspaceId: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  selectWorkspace: (workspaceId: string) => void;
  refreshWorkspaces: () => Promise<UserWorkspaceSummary[]>;
  createWorkspace: (payload: CreateWorkspacePayload) => Promise<UserWorkspaceSummary>;
  login: (payload: LoginPayload) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshSession: () => Promise<string | null>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [workspaces, setWorkspaces] = useState<UserWorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const syncWorkspaces = useCallback((nextWorkspaces: UserWorkspaceSummary[], preferredId?: string) => {
    setWorkspaces(nextWorkspaces);
    setActiveWorkspaceId((prev) => {
      if (preferredId && nextWorkspaces.some((w) => w.id === preferredId)) {
        return preferredId;
      }
      if (prev && nextWorkspaces.some((w) => w.id === prev)) {
        return prev;
      }
      return nextWorkspaces[0]?.id ?? null;
    });
  }, []);

  const clearClientAuthState = useCallback(() => {
    bumpAuthEpochAndClearToken();
    setUser(null);
    setWorkspaces([]);
    setActiveWorkspaceId(null);
  }, []);

  useEffect(() => {
    setOnUnauthorizedHandler(() => {
      setUser(null);
      setWorkspaces([]);
      setActiveWorkspaceId(null);
    });

    return () => {
      setOnUnauthorizedHandler(null);
    };
  }, []);

  // On initial load, attempt silent refresh via HTTP-only cookie and hydrate user via GET /api/auth/me
  useEffect(() => {
    let cancelled = false;

    const bootstrapAuth = async (): Promise<void> => {
      try {
        let token = getInMemoryAccessToken();
        if (!token) {
          token = await performSingleFlightRefresh();
        }

        if (!token || cancelled) {
          if (!cancelled) {
            setUser(null);
            setWorkspaces([]);
            setActiveWorkspaceId(null);
          }
          return;
        }

        const me = await fetchCurrentUserRequest();
        if (!cancelled) {
          setUser(me.user);
          syncWorkspaces(me.workspaces);
        }
      } catch {
        if (!cancelled) {
          clearClientAuthState();
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void bootstrapAuth();

    return () => {
      cancelled = true;
    };
  }, [clearClientAuthState, syncWorkspaces]);

  const refreshWorkspaces = useCallback(async (): Promise<UserWorkspaceSummary[]> => {
    const res = await fetchWorkspacesRequest();
    syncWorkspaces(res.workspaces);
    return res.workspaces;
  }, [syncWorkspaces]);

  const createWorkspace = useCallback(
    async (payload: CreateWorkspacePayload): Promise<UserWorkspaceSummary> => {
      const created = await createWorkspaceRequest(payload);
      const listRes = await fetchWorkspacesRequest();
      syncWorkspaces(listRes.workspaces, created.workspace.id);
      return created.workspace;
    },
    [syncWorkspaces]
  );

  const selectWorkspace = useCallback((workspaceId: string) => {
    setActiveWorkspaceId(workspaceId);
  }, []);

  const login = useCallback(
    async (payload: LoginPayload): Promise<void> => {
      const authData = await loginRequest(payload);
      try {
        const me = await fetchCurrentUserRequest();
        setUser(me.user);
        syncWorkspaces(me.workspaces);
      } catch {
        if (getInMemoryAccessToken()) {
          setUser(authData.user);
          syncWorkspaces([]);
        } else {
          clearClientAuthState();
        }
      }
    },
    [clearClientAuthState, syncWorkspaces]
  );

  const register = useCallback(
    async (payload: RegisterPayload): Promise<void> => {
      const authData = await registerRequest(payload);
      try {
        const me = await fetchCurrentUserRequest();
        setUser(me.user);
        syncWorkspaces(me.workspaces);
      } catch {
        if (getInMemoryAccessToken()) {
          setUser(authData.user);
          syncWorkspaces([]);
        } else {
          clearClientAuthState();
        }
      }
    },
    [clearClientAuthState, syncWorkspaces]
  );

  const logout = useCallback(async (): Promise<void> => {
    const tokenSnapshot = getInMemoryAccessToken();
    clearClientAuthState();
    try {
      await logoutRequest(tokenSnapshot);
    } catch {
      // Local state is already cleared; ignore network errors during logout
    }
  }, [clearClientAuthState]);

  const logoutAll = useCallback(async (): Promise<void> => {
    try {
      await logoutAllRequest();
    } finally {
      clearClientAuthState();
    }
  }, [clearClientAuthState]);

  const refreshSession = useCallback(async (): Promise<string | null> => {
    return performSingleFlightRefresh();
  }, []);

  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === activeWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, activeWorkspaceId]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      workspaces,
      activeWorkspace,
      activeWorkspaceId: activeWorkspace?.id ?? null,
      isLoading,
      isAuthenticated: Boolean(user && getInMemoryAccessToken()),
      selectWorkspace,
      refreshWorkspaces,
      createWorkspace,
      login,
      register,
      logout,
      logoutAll,
      refreshSession,
    }),
    [
      user,
      workspaces,
      activeWorkspace,
      isLoading,
      selectWorkspace,
      refreshWorkspaces,
      createWorkspace,
      login,
      register,
      logout,
      logoutAll,
      refreshSession,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }
  return ctx;
};
