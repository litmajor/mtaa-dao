export const colorTokens = {
  // palette (raw)
  palette: {
    slate50: 'hsl(210 40% 98%)',
    slate100: 'hsl(210 30% 96%)',
    slate200: 'hsl(210 25% 92%)',
    orange400: 'hsl(24 95% 64%)',
    orange500: 'hsl(20 100% 62%)',
    orange600: 'hsl(20 80% 54%)',
    amber500: 'hsl(38 92% 50%)',
    teal500: 'hsl(173 80% 40%)',
    emerald500: 'hsl(150 60% 45%)',
  },

  // semantic (MtaaDAO Orange-first brand)
  background: 'hsl(220 10% 98%)',
  surface: 'hsl(0 0% 100%)',
  textPrimary: 'hsl(222 47% 11%)',
  textSecondary: 'hsl(220 10% 40%)',
  interactive: '#FF7F3F',
  interactiveHover: '#E56D2E',
  interactiveForeground: '#0F172A',
  accent: '#14B8A6',
  success: 'hsl(145 60% 40%)',
  warning: 'hsl(42 95% 55%)',
  danger: 'hsl(355 75% 55%)',
  border: 'hsl(214 32% 85%)',
  overlay: 'rgba(2,6,23,0.6)',

  // gradients (tokenized)
  gradients: {
    mtaa: 'linear-gradient(135deg, #FF7F3F 0%, #F59E0B 100%)',
    orangeAmber: 'linear-gradient(90deg, #FF7F3F 0%, #F59E0B 100%)',
    orangeEmerald: 'linear-gradient(135deg, #FF7F3F 0%, #10B981 100%)',
  },
} as const;

export type ColorTokens = typeof colorTokens;
