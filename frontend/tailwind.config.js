/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  // Dark mode follows the "dark" class on <html>, set from Settings (see src/theme.js)
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // Ascent Transport brand: navy = trust and on-time delivery, teal = live tracking / tech,
        // slate neutrals. Amber and red are kept for warnings and SOS only.
        brand: {
          DEFAULT: "#0B2A5B",
          50: "#EEF3FA",
          100: "#D9E3F2",
          200: "#B3C7E5",
          500: "#24508F",
          600: "#163D78",
          700: "#0B2A5B",
          800: "#082048",
          900: "#061733",
        },
        // New design tokens based on specification
        navy: {
          DEFAULT: "#0f1a3c",
          dark: "#14213d",
        },
        accent: {
          DEFAULT: "#0E9384",
          light: "#E0F4F1",
        },
        background: "#F1F4F9",
        // Status colors
        status: {
          green: "#10b981",
          greenLight: "#d1fae5",
          amber: "#f59e0b",
          amberLight: "#fef3c7",
          red: "#ef4444",
          redLight: "#fee2e2",
          gray: "#6b7280",
          grayLight: "#f3f4f6",
        },
        // Keep existing colors for compatibility
        ink: {
          DEFAULT: "#12161C",
          800: "#1B2129",
          700: "#242C36",
        },
        paper: "#F1F4F9",
        line: "#DCE3EC",
        teal: {
          DEFAULT: "#0E9384",
          light: "#E0F4F1",
        },
        amber: {
          DEFAULT: "#C97A2B",
          light: "#F7E9D8",
        },
        rust: {
          DEFAULT: "#B4453A",
          light: "#F5DEDB",
        },
      },
      fontFamily: {
        display: ["'Space Grotesk'", "sans-serif"],
        body: ["'Inter'", "sans-serif"],
        mono: ["'JetBrains Mono'", "monospace"],
      },
      borderRadius: {
        'xl': '12px',
        '2xl': '16px',
      },
      boxShadow: {
        'card': '0 2px 8px rgba(0, 0, 0, 0.08)',
        'card-hover': '0 4px 16px rgba(0, 0, 0, 0.12)',
      },
    },
  },
  plugins: [],
}
