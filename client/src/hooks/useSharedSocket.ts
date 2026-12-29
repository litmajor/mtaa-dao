import { useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useAuth } from '@/contexts/auth-context';
import { WS_PATHS } from '../../../server/websocket/websocket-events';

let sharedSocket: Socket | null = null;
let activeSocketSubscribers = 0;
let activeSocketIdentityKey: string | null = null;

function createSharedSocket(): Socket {
  const socketUrl = (import.meta.env as any)?.VITE_API_URL || undefined;
  const socket = io(socketUrl, {
    path: WS_PATHS.NOTIFICATIONS,
    withCredentials: true,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    reconnectionAttempts: 5,
  });

  return socket;
}

export function getSharedSocket(): Socket {
  if (typeof window === 'undefined') {
    throw new Error('Shared socket can only be used in the browser');
  }

  if (!sharedSocket) {
    sharedSocket = createSharedSocket();
    if (typeof window !== 'undefined') {
      (window as any).__mtaaSharedSocket = sharedSocket;
    }
  } else if (!sharedSocket.active) {
    sharedSocket.connect();
  }

  return sharedSocket;
}

export function disconnectSharedSocket(): void {
  sharedSocket?.disconnect();
}

export function useSharedSocket() {
  const { isAuthenticated, identityTransition } = useAuth();
  const { userId, identityGeneration, isTransitionSettled } = identityTransition;
  const effectiveUserId = isAuthenticated && isTransitionSettled ? userId : null;
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);

  useEffect(() => {
    if (!effectiveUserId || typeof window === 'undefined') {
      activeSocketIdentityKey = null;
      disconnectSharedSocket();
      setSocket(null);
      setIsConnected(false);
      return;
    }

    const identityKey = `${effectiveUserId}:${identityGeneration}`;
    if (activeSocketIdentityKey && activeSocketIdentityKey !== identityKey) {
      disconnectSharedSocket();
    }
    activeSocketIdentityKey = identityKey;
    activeSocketSubscribers += 1;

    const currentSocket = getSharedSocket();
    setSocket(currentSocket);
    setIsConnected(currentSocket.connected);

    const handleConnect = () => setIsConnected(true);
    const handleDisconnect = () => setIsConnected(false);
    const handleConnectError = (err: Error) => {
      console.warn('[sharedSocket] connect_error:', err.message);
    };

    currentSocket.on('connect', handleConnect);
    currentSocket.on('disconnect', handleDisconnect);
    currentSocket.on('connect_error', handleConnectError);

    return () => {
      currentSocket.off('connect', handleConnect);
      currentSocket.off('disconnect', handleDisconnect);
      currentSocket.off('connect_error', handleConnectError);
      activeSocketSubscribers = Math.max(0, activeSocketSubscribers - 1);
      if (activeSocketSubscribers === 0) {
        activeSocketIdentityKey = null;
        disconnectSharedSocket();
      }
    };
  }, [effectiveUserId, identityGeneration]);

  return { socket, isConnected };
}
