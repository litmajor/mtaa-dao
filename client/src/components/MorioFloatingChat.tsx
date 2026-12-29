/**
 * MorioFloatingChat Component
 *
 * Always-visible persistent chat button in bottom-right corner
 * Minimizable, shows unread count, integrates with gating system
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { MessageCircle, X } from 'lucide-react';
import { useAuth } from '@/contexts/auth-context';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

const MORIO_MESSAGES_KEY_PREFIX = 'mtaa_dao_morio_messages:v1:';

export function getMorioMessagesStorageKey(userId: string): string {
  return `${MORIO_MESSAGES_KEY_PREFIX}${encodeURIComponent(userId)}`;
}

function createInitialGreeting(): Message {
  return {
    id: '1',
    role: 'assistant',
    content: 'Hi there! 👋 I\'m Morio, your AI guide. What can I help you with today?',
    timestamp: new Date(),
  };
}

export default function MorioFloatingChat() {
  const { isAuthenticated, identityTransition } = useAuth();
  const { userId, identityGeneration, isTransitionSettled } = identityTransition;
  const effectiveUserId = isAuthenticated && isTransitionSettled ? userId : null;

  const [isOpen, setIsOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [messages, setMessages] = useState<Message[]>(() => [createInitialGreeting()]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const requestAbortRef = useRef<AbortController | null>(null);
  const latestIdentityRef = useRef({
    userId: effectiveUserId,
    identityGeneration,
    isTransitionSettled,
  });
  latestIdentityRef.current = {
    userId: effectiveUserId,
    identityGeneration,
    isTransitionSettled,
  };

  // Load user-scoped chat history on identity settle; reset and abort on transition/logout
  useEffect(() => {
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;
    setIsLoading(false);
    setInputValue('');
    setUnreadCount(0);

    if (!effectiveUserId) {
      setIsOpen(false);
      setMessages([createInitialGreeting()]);
      return;
    }

    const storageKey = getMorioMessagesStorageKey(effectiveUserId);
    const savedMessages = localStorage.getItem(storageKey);
    if (savedMessages) {
      try {
        const parsed = JSON.parse(savedMessages);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setMessages(parsed.map((msg: any) => ({
            ...msg,
            timestamp: new Date(msg.timestamp),
          })));
          return;
        }
      } catch (e) {
        console.error('Failed to load chat history:', e);
      }
    }

    setMessages([createInitialGreeting()]);

    return () => {
      requestAbortRef.current?.abort();
      requestAbortRef.current = null;
    };
  }, [effectiveUserId, identityGeneration]);

  // Save messages to user-scoped localStorage
  const saveMessages = useCallback((targetUserId: string | null, msgs: Message[]) => {
    if (!targetUserId) return;
    localStorage.setItem(getMorioMessagesStorageKey(targetUserId), JSON.stringify(msgs));
  }, []);

  // Handle sending message
  const handleSendMessage = async () => {
    if (!effectiveUserId || !inputValue.trim()) return;

    const capturedUserId = effectiveUserId;
    const capturedGeneration = identityGeneration;
    const messageText = inputValue;

    const isStillCurrent = (signal: AbortSignal) => {
      const latest = latestIdentityRef.current;
      return (
        !signal.aborted &&
        latest.isTransitionSettled &&
        latest.userId === capturedUserId &&
        latest.identityGeneration === capturedGeneration
      );
    };

    requestAbortRef.current?.abort();
    const controller = new AbortController();
    requestAbortRef.current = controller;

    // Add user message
    const userMessage: Message = {
      id: Date.now().toString(),
      role: 'user',
      content: messageText,
      timestamp: new Date()
    };

    const updatedMessages = [...messages, userMessage];
    setMessages(updatedMessages);
    saveMessages(capturedUserId, updatedMessages);
    setInputValue('');
    setIsLoading(true);

    try {
      // Call Morio API
      const response = await fetch('/api/morio/respond', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ message: messageText }),
        signal: controller.signal,
      });

      if (!isStillCurrent(controller.signal)) return;
      const data = await response.json();
      if (!isStillCurrent(controller.signal)) return;

      // Add assistant response
      const assistantMessage: Message = {
        id: (Date.now() + 1).toString(),
        role: 'assistant',
        content: data.response || 'Sorry, I couldn\'t process that. Try asking differently!',
        timestamp: new Date()
      };

      const finalMessages = [...updatedMessages, assistantMessage];
      setMessages(finalMessages);
      saveMessages(capturedUserId, finalMessages);
    } catch (error) {
      if (
        (error instanceof DOMException && error.name === 'AbortError') ||
        (error instanceof Error && error.name === 'AbortError') ||
        !isStillCurrent(controller.signal)
      ) {
        return;
      }
      console.error('Failed to send message:', error);
      const errorMessage: Message = {
        id: (Date.now() + 1).toString(),
        role: 'assistant',
        content: 'Sorry, I\'m having trouble connecting. Please try again!',
        timestamp: new Date()
      };
      const errorMessages = [...updatedMessages, errorMessage];
      setMessages(errorMessages);
      saveMessages(capturedUserId, errorMessages);
    } finally {
      if (requestAbortRef.current === controller) {
        requestAbortRef.current = null;
      }
      if (isStillCurrent(controller.signal)) {
        setIsLoading(false);
      }
    }
  };

  // Handle unread count when closed
  useEffect(() => {
    if (!isOpen && unreadCount === 0) {
      setUnreadCount(0);
    }
  }, [isOpen]);

  if (!effectiveUserId) {
    return null;
  }

  return (
    <div className="fixed bottom-20 right-4 lg:bottom-6 lg:right-6 z-40 font-sans">
      {/* Floating Button */}
      <button
        onClick={() => {
          setIsOpen(!isOpen);
          if (!isOpen) {
            setUnreadCount(0); // Clear unread when opened
          }
        }}
        aria-label="Chat with Morio AI"
        aria-expanded={isOpen}
        className={`
          relative flex items-center justify-center gap-2 px-4 py-3 rounded-full
          font-medium text-white shadow-lg transition-all duration-200
          ${isOpen ? 'bg-blue-600 hover:bg-blue-700' : 'bg-gradient-to-r from-blue-500 to-cyan-500 hover:from-blue-600 hover:to-cyan-600'}
          hover:shadow-xl active:scale-95
        `}
        title="Chat with Morio"
      >
        <MessageCircle className="w-5 h-5" />
        {!isOpen && (
          <>
            <span className="hidden sm:inline">Morio</span>
            {unreadCount > 0 && (
              <span className="absolute top-0 right-0 bg-red-500 text-white text-xs font-bold w-6 h-6 rounded-full flex items-center justify-center">
                {unreadCount}
              </span>
            )}
          </>
        )}
      </button>

      {/* Chat Window */}
      {isOpen && (
        <div className="absolute bottom-16 sm:bottom-20 right-0 w-[calc(100vw-2rem)] sm:w-96 max-w-[384px] bg-white dark:bg-gray-900 rounded-lg shadow-2xl flex flex-col h-96 animate-in fade-in slide-in-from-bottom-4 border border-gray-200 dark:border-gray-800">
          {/* Header */}
          <div className="flex items-center justify-between p-4 border-b dark:border-gray-800 bg-gradient-to-r from-blue-50 to-cyan-50 dark:from-blue-900/20 dark:to-cyan-900/20">
            <div className="flex items-center gap-3">
              <div className="text-2xl">🤖</div>
              <div>
                <h3 className="font-semibold text-gray-900 dark:text-white">Morio</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400">AI Guide</p>
              </div>
            </div>
            <button
              onClick={() => setIsOpen(false)}
              className="p-1 hover:bg-gray-200 dark:hover:bg-gray-800 rounded transition-colors"
              title="Close chat"
              aria-label="Close chat"
            >
              <X className="w-5 h-5 text-gray-600 dark:text-gray-400" />
            </button>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`
                    max-w-xs px-4 py-2 rounded-lg text-sm
                    ${msg.role === 'user'
                      ? 'bg-blue-600 text-white rounded-br-none'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-white rounded-bl-none'
                    }
                  `}
                >
                  {msg.content}
                </div>
              </div>
            ))}

            {isLoading && (
              <div className="flex justify-start">
                <div className="bg-gray-100 dark:bg-gray-800 px-4 py-2 rounded-lg rounded-bl-none">
                  <div className="flex gap-2">
                    <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce"></div>
                    { }
                    <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0.1s' }}></div>
                    { }
                    <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0.2s' }}></div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Input */}
          <div className="p-4 border-t dark:border-gray-800 space-y-2">
            {/* Quick Actions */}
            <div className="flex gap-2 flex-wrap mb-2">
              {['Help', 'Features', 'Persona'].map((action) => (
                <button
                  key={action}
                  onClick={() => {
                    setInputValue(action);
                    // Optionally auto-send
                  }}
                  className="text-xs px-2 py-1 rounded bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 transition-colors"
                >
                  {action}
                </button>
              ))}
            </div>

            {/* Input Box */}
            <div className="flex gap-2">
              <input
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    handleSendMessage();
                  }
                }}
                placeholder="Ask Morio..."
                disabled={isLoading}
                className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-700 rounded bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              />
              <button
                onClick={handleSendMessage}
                disabled={isLoading || !inputValue.trim()}
                className="px-3 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white rounded font-medium text-sm transition-colors"
                title="Send message"
              >
                Send
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
