/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Inter',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'Roboto',
          'sans-serif',
        ],
        mono: [
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace',
        ],
      },
      colors: {
        canvas: {
          DEFAULT: '#0B1020',
          secondary: '#11182A',
          surface: '#151E33',
        },
        accent: {
          violet: '#8B5CF6',
          blue: '#3B82F6',
          cyan: '#22D3EE',
        },
        ink: {
          primary: '#F8FAFC',
          secondary: '#A1AFC4',
          muted: '#718096',
        },
        status: {
          success: '#34D399',
          warning: '#FBBF24',
          error: '#F87171',
        },
      },
      boxShadow: {
        glass: '0 8px 32px -12px rgba(2, 6, 23, 0.7)',
        'glass-hover': '0 14px 36px -12px rgba(2, 6, 23, 0.85), 0 0 0 1px rgba(139, 92, 246, 0.22)',
        'violet-glow': '0 0 24px -6px rgba(139, 92, 246, 0.45)',
      },
    },
  },
  plugins: [],
};
