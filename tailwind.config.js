/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        forest: "#0F5132",
        leaf: "#15803D",
        harvest: "#D97706",
        canvas: "#F6F8F6",
      },
      fontFamily: {
        sans: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
        nastaliq: ["Noto Nastaliq Urdu", "Jameel Noori Nastaleeq", "Nafees Web Naskh", "serif"],
      },
    },
  },
  plugins: [],
};
