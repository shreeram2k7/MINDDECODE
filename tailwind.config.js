/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'Consolas', 'monospace']
      },
      colors: {
        navy: {
          950: '#050b18',
          900: '#0a1428',
          800: '#10203d',
          700: '#18305a'
        }
      }
    }
  },
  plugins: []
};
