import type { Config } from 'tailwindcss';

const c = (v: string) => `rgb(var(--${v}) / <alpha-value>)`;

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  darkMode: ['class', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        bg: c('bg'),
        surface: c('surface'),
        subtle: c('subtle'),
        line: c('line'),
        fg: c('fg'),
        muted: c('muted'),
        accent: c('accent'),
        'accent-fg': c('accent-fg'),
        'accent-soft': c('accent-soft'),
        danger: c('danger'),
        'danger-soft': c('danger-soft'),
        warn: c('warn'),
        'warn-soft': c('warn-soft'),
        ok: c('ok'),
        'ok-soft': c('ok-soft'),
        info: c('info'),
        'info-soft': c('info-soft'),
      },
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'] },
      boxShadow: { card: '0 1px 2px rgb(0 0 0 / 0.05)', pop: '0 10px 30px rgb(0 0 0 / 0.15)' },
    },
  },
  plugins: [],
};

export default config;
