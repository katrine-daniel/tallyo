/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#effcf8', 100: '#d7f7ec', 200: '#b1eedb', 300: '#7cdfc4', 400: '#45c8a8',
          500: '#22ad8f', 600: '#158b75', 700: '#136f60', 800: '#13594e', 900: '#124a42', 950: '#052a26',
        },
        ink: {
          50: '#f6f7f9', 100: '#eceef2', 200: '#d5d9e2', 300: '#b0b8c9', 400: '#8592ab', 500: '#667491',
          600: '#515d78', 700: '#424c62', 800: '#394153', 900: '#232836', 950: '#161a24',
        },
        coral: { 400: '#ff8a65', 500: '#f4683f', 600: '#d9502a' },
      },
      fontFamily: { sans: ['"Inter var"', 'Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'] },
    },
  },
  plugins: [],
};
