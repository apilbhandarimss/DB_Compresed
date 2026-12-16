interface ImportMetaEnv {
  readonly VITE_GITHUB_BANK_BASE_URL?: string;
  readonly [key: string]: string | undefined;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module '*.css' {
  const styles: Record<string, string>;
  export default styles;
}
