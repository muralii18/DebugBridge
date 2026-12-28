/**
 * Centralized DebugBridge design tokens for reusable UI primitives.
 */
export const DESIGN_TOKENS = {
  colors: {
    bgMain: '#0B1020',
    bgSecondary: '#11182A',
    bgSurface: '#151E33',
    glassBg: 'rgba(255, 255, 255, 0.06)',
    glassBorder: 'rgba(255, 255, 255, 0.12)',
    glassElevated: 'rgba(255, 255, 255, 0.09)',
    violet: '#8B5CF6',
    blue: '#3B82F6',
    cyan: '#22D3EE',
    textPrimary: '#F8FAFC',
    textSecondary: '#A1AFC4',
    textMuted: '#718096',
    success: '#34D399',
    warning: '#FBBF24',
    error: '#F87171',
  },
  surfaces: {
    glass: 'glass-panel shadow-glass',
    elevated: 'glass-panel-elevated shadow-glass',
    solid: 'solid-surface shadow-glass',
    secondary: 'bg-[#11182A] border border-white/[0.12] shadow-glass',
  },
  typography: {
    pageTitle: 'text-2xl font-semibold tracking-tight text-[#F8FAFC] sm:text-[26px]',
    sectionTitle: 'text-base font-semibold tracking-tight text-[#F8FAFC]',
    cardLabel: 'text-xs font-medium uppercase tracking-wider text-[#A1AFC4]',
    bodyMuted: 'text-sm text-[#A1AFC4]',
    caption: 'text-xs text-[#718096]',
  },
  transitions: {
    interactive: 'transition-all duration-150 ease-out',
  },
} as const;
