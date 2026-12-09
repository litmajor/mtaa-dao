import React from 'react';
import { cn } from '@/lib/utils';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Info,
  X,
  XCircle,
} from 'lucide-react';

export interface IconProps extends Omit<React.SVGAttributes<SVGElement>, 'children'> {
  name: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | number;
  strokeWidth?: number;
  color?: string;
  ariaHidden?: boolean;
  ariaLabel?: string;
}

const sizeMap = {
  xs: 16,
  sm: 20,
  md: 24,
  lg: 32,
  xl: 48,
};

const ICON_MAP: Record<string, React.ComponentType<any>> = {
  'alert-circle': AlertCircle,
  'alert-triangle': AlertTriangle,
  check: Check,
  'check-circle': CheckCircle2,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-up': ChevronUp,
  info: Info,
  x: X,
  'x-circle': XCircle,
};

const Icon = React.forwardRef<SVGSVGElement, IconProps>(
  (
    {
      name,
      size = 'md',
      strokeWidth = 2,
      color = 'currentColor',
      className,
      ariaHidden = true,
      ariaLabel,
      ...props
    },
    ref
  ) => {
    const sizeValue = typeof size === 'number' ? size : sizeMap[size];
    const key = name.trim().toLowerCase();
    const LucideIconComponent = ICON_MAP[key];

    if (!LucideIconComponent) {
      console.warn(`Icon "${name}" not found in icon map`);
      return null;
    }

    return (
      <LucideIconComponent
        ref={ref}
        size={sizeValue}
        strokeWidth={strokeWidth}
        color={color}
        className={cn('inline-block flex-shrink-0', className)}
        aria-hidden={ariaHidden}
        aria-label={ariaLabel}
        role={ariaLabel ? 'img' : undefined}
        {...props}
      />
    );
  }
);

Icon.displayName = 'Icon';

export { Icon };
