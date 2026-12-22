// TypeScript 6 checks side-effect imports; Next bundles plain CSS, so let
// `import './globals.css'` resolve to nothing at type level.
declare module '*.css';
