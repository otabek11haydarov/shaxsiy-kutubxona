/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        serif: ['"Playfair Display"', 'Georgia', 'Cambria', 'serif'],
        sans: ['"Inter"', 'system-ui', '-apple-system', 'sans-serif'],
      },
      colors: {
        app: 'var(--bg-app)',
        surface: 'var(--bg-surface)',
        elevated: 'var(--bg-elevated)',
        accent: 'var(--color-accent)',
        accentHover: 'var(--color-accent-hover)',
        secondary: 'var(--color-secondary)',
        primary: 'var(--text-primary)',
        muted: 'var(--text-muted)',
        line: 'var(--border-line)',
      },
      boxShadow: {
        editorial: '0 8px 30px -12px rgba(0, 0, 0, 0.35)',
        book: '4px 8px 20px -4px rgba(0, 0, 0, 0.45)',
      },
    },
  },
  plugins: [],
};
