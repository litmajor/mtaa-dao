import React, { useEffect } from 'react';

export interface ModalProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  ariaLabel?: string;
  children?: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({ open, onOpenChange, ariaLabel = 'Modal dialog', children }) => {
  useEffect(() => {
    if (!open) {
      document.body.style.overflow = '';
      return;
    }
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onOpenChange?.(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onOpenChange]);

  if (!open) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label={ariaLabel} className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity" onClick={() => onOpenChange?.(false)} />
      <div className="relative bg-card text-card-foreground border border-border rounded-xl p-6 z-10 shadow-2xl max-w-lg w-full animate-in fade-in zoom-in-95">{children}</div>
    </div>
  );
};

export default Modal;
