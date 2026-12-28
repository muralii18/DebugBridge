import { io, Socket } from 'socket.io-client';
import {
  getInMemoryAccessToken,
  performSingleFlightRefresh,
} from './api';

const resolveSocketBaseUrl = (): string | undefined => {
  const dedicatedSocketUrl = import.meta.env.VITE_SOCKET_BASE_URL?.trim().replace(/\/+$/, '');
  if (dedicatedSocketUrl) {
    return dedicatedSocketUrl;
  }

  const fallbackApiUrl = import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '');
  return fallbackApiUrl || undefined;
};

const SOCKET_BASE_URL = resolveSocketBaseUrl();

/**
 * Checks JWT expiration claim locally purely to trigger proactive refresh before
 * a Socket.IO handshake. Server still verifies signature, expiry, and DB session.
 */
const isAccessTokenExpiringSoon = (token: string, leewaySeconds = 20): boolean => {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return true;
    }
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    if (typeof payload.exp !== 'number') {
      return false;
    }
    return payload.exp * 1000 - Date.now() <= leewaySeconds * 1000;
  } catch {
    return true;
  }
};

/**
 * Creates a JWT-authenticated Socket.IO client using the in-memory access token
 * delivered exclusively via Socket.IO auth handshake (never in URL query strings).
 */
export const createAuthenticatedRoomSocket = (): Socket => {
  const target = SOCKET_BASE_URL || window.location.origin;
  const isSameOrigin = target === window.location.origin;

  return io(target, {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    autoConnect: false,
    // Cookies are only needed when same-origin; Socket.IO auth relies solely on the in-memory access JWT.
    withCredentials: isSameOrigin,
    reconnection: true,
    reconnectionAttempts: 8,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 8000,
    randomizationFactor: 0.3,
    auth: async (cb) => {
      let token = getInMemoryAccessToken();
      if (!token || isAccessTokenExpiringSoon(token)) {
        token = await performSingleFlightRefresh();
      }
      cb({ token: token ?? '' });
    },
  });
};
